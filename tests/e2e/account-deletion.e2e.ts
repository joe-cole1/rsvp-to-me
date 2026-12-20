import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { sealData } from "iron-session";
import { Pool } from "pg";

const COOKIE_NAME = "rsvp-session";
const SESSION_TTL = 60 * 60 * 24 * 7;

// #1032: when final deletion wins the race against self-service requestAccountDeletion(),
// the real Server Action clears the session cookie and redirects to sign-in with an
// explicit localized notice instead of letting Profile's auth redirect swallow the error.
test("refused self-service deletion clears the session cookie and shows a notice on sign-in", async ({
  page,
  context,
  baseURL,
}) => {
  const secret = process.env.SESSION_SECRET;
  const databaseUrl = process.env.DATABASE_URL;
  if (!secret || secret.length < 32 || !databaseUrl) {
    throw new Error("SESSION_SECRET (>= 32 chars) and DATABASE_URL are required");
  }

  const pool = new Pool({ connectionString: databaseUrl });
  const lockClient = await pool.connect();
  const userId = randomUUID();
  const sessionId = randomUUID();
  const email = `e2e-del-${userId}@test.internal`;
  let holdingLock = false;

  try {
    // Seed passkeyOfferedAt so Profile does not fire the competing passkey-offer Server Action
    // that acquires the same profile:<userId> advisory lock on mount.
    await pool.query(
      `INSERT INTO "User" (id, email, name, role, "passkeyOfferedAt", "createdAt")
       VALUES ($1, $2, 'Delete Race', 'HOST'::"Role", now(), now())`,
      [userId, email]
    );
    await pool.query(
      `INSERT INTO "Session" (id, token, "userId", "expiresAt", "createdAt")
       VALUES ($1, $1, $2, now() + interval '7 days', now())`,
      [sessionId, userId]
    );

    const sealed = await sealData(
      { userId, email, role: "HOST", sessionId },
      { password: secret, ttl: SESSION_TTL }
    );
    const originUrl = new URL(baseURL ?? "http://localhost:3000");
    await context.addCookies([
      {
        name: COOKIE_NAME,
        value: sealed,
        domain: originUrl.hostname,
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
        expires: Math.floor(Date.now() / 1000) + SESSION_TTL,
      },
    ]);

    // Record mount-time Server Action IDs (e.g. contactMethods(), getNotificationManagement())
    // so the lock check below tracks only the requestAccountDeletion() action itself.
    const mountActionIds = new Set<string>();
    let recordingMountActions = true;
    page.on("request", (req) => {
      if (!recordingMountActions) return;
      const actionId = req.headers()["next-action"];
      if (actionId && req.method() === "POST" && new URL(req.url()).pathname === "/profile") {
        mountActionIds.add(actionId);
      }
    });

    await page.goto("/profile");
    await expect(page.getByRole("heading", { name: "Contact methods" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    recordingMountActions = false;

    await page.getByRole("button", { name: "Delete my account" }).click();
    await page.getByLabel("Type DELETE to confirm:").fill("DELETE");

    // Hold profile:<userId> so the real Server Action passes getSession() and queues
    // inside scheduleUserDeletion()'s lockAccount() call.
    await lockClient.query("BEGIN");
    await lockClient.query(`SELECT pg_advisory_xact_lock(hashtextextended('profile:' || $1, 0))`, [
      userId,
    ]);
    holdingLock = true;

    // Confirm no background action is already queued on profile:<userId> before triggering delete.
    const { rows: preWaiters } = await pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count
       FROM pg_locks
       WHERE locktype = 'advisory'
         AND objsubid = 1
         AND granted = false
         AND ((classid::bigint << 32) | (objid::bigint & 4294967295::bigint)) = hashtextextended('profile:' || $1, 0)`,
      [userId]
    );
    expect(Number(preWaiters[0].count)).toBe(0);

    // Match the exact zero-argument requestAccountDeletion() request (excluding mount-time IDs)
    // and track completion of that exact Request instance.
    let deleteActionRequest: import("@playwright/test").Request | null = null;
    let actionFinished = false;
    let resolveRequest!: () => void;
    let resolveResponse!: () => void;
    const actionRequestPromise = new Promise<void>((resolve) => {
      resolveRequest = resolve;
    });
    const actionResponsePromise = new Promise<void>((resolve) => {
      resolveResponse = resolve;
    });
    page.on("request", (req) => {
      if (deleteActionRequest !== null) return;
      const actionId = req.headers()["next-action"];
      if (
        actionId &&
        !mountActionIds.has(actionId) &&
        req.method() === "POST" &&
        new URL(req.url()).pathname === "/profile" &&
        req.postData()?.trim() === "[]"
      ) {
        deleteActionRequest = req;
        resolveRequest();
      }
    });
    page.on("response", (res) => {
      if (deleteActionRequest !== null && res.request() === deleteActionRequest) {
        actionFinished = true;
        resolveResponse();
      }
    });

    await page.getByRole("button", { name: "Confirm delete" }).click();
    await actionRequestPromise;

    const deadline = Date.now() + 10_000;
    let waiting = false;
    while (Date.now() < deadline) {
      const { rows } = await pool.query<{ found: number }>(
        `SELECT 1 AS found
         FROM pg_locks
         WHERE locktype = 'advisory'
           AND objsubid = 1
           AND granted = false
           AND ((classid::bigint << 32) | (objid::bigint & 4294967295::bigint)) = hashtextextended('profile:' || $1, 0)
         LIMIT 1`,
        [userId]
      );
      if (rows.length > 0) {
        waiting = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(waiting).toBe(true);
    expect(actionFinished).toBe(false);

    // Finalize deletion while requestAccountDeletion() is waiting on profile:<userId>.
    await lockClient.query(
      `UPDATE "User"
       SET "deletedAt" = now(),
           email = NULL,
           name = 'Deleted User',
           "deletionRequestedAt" = NULL,
           "deletionScheduledAt" = NULL
       WHERE id = $1`,
      [userId]
    );
    await lockClient.query(`DELETE FROM "Session" WHERE "userId" = $1`, [userId]);
    await lockClient.query("COMMIT");
    holdingLock = false;
    await actionResponsePromise;

    await expect(page).toHaveURL(/\/auth\/sign-in\?error=account-delete-failed/);
    await expect(
      page.getByRole("alert").filter({
        hasText: "Could not schedule account deletion. Your session has been signed out.",
      })
    ).toBeVisible();
    const cookies = await context.cookies();
    expect(cookies.find((c) => c.name === COOKIE_NAME)).toBeUndefined();

    await page.goto("/profile");
    await expect(page).toHaveURL(/\/auth\/sign-in/);
  } finally {
    if (holdingLock) {
      await lockClient.query("ROLLBACK").catch(() => {});
    }
    lockClient.release();
    await pool.query(`DELETE FROM "Session" WHERE "userId" = $1`, [userId]).catch(() => {});
    await pool.query(`DELETE FROM "User" WHERE id = $1`, [userId]).catch(() => {});
    await pool.end();
  }
});
