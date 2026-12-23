import { seedLoginProof, proofHash } from "./login-proof";
import { test, expect } from "@playwright/test";
import { Pool } from "pg";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { sealData } from "iron-session";
import { readMagicToken } from "./fixtures";
import { openProfileMenu } from "./profile-menu";

test.describe("Auth flow", () => {
  // Verify test must run before sign-in test: createMagicLink invalidates all
  // existing tokens for a user, so submitting the sign-in form burns the seeded token.
  test("magic link creates a session that can be signed out", async ({ page }) => {
    const rawToken = readMagicToken();
    await page.goto(`/auth/verify?token=${rawToken}`);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL("**/dashboard**", { timeout: 15_000 });
    await expect(page).toHaveURL(/dashboard/);

    expect((await page.request.get("/auth/sign-out")).status()).toBe(405);
    await openProfileMenu(page);
    await page.getByRole("menuitem", { name: /Sign Out/ }).click();
    await expect(page).toHaveURL(/\/auth\/sign-in/);
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/auth\/sign-in/);
  });

  test("invalid magic link is rejected without creating a session", async ({ page }) => {
    await page.goto("/auth/verify?token=not-a-valid-e2e-token");
    await expect(page).toHaveURL(/\/auth\/sign-in\?error=invalid-token/);
    await expect(page.getByText(/expired or already been used/i)).toBeVisible();
  });

  test("anonymous dashboard access redirects to sign-in", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/auth\/sign-in/);
  });

  test("sign-in page renders and accepts email input", async ({ page }) => {
    await page.goto("/auth/sign-in");
    await expect(page.getByRole("button", { name: "Send email code" })).toBeVisible();
    await page.getByRole("textbox").fill("e2e-host@test.internal");
    await page.getByRole("button", { name: /send/i }).click();
    // Should show a "check your email/phone" confirmation state
    await expect(page.getByText(/check your/i)).toBeVisible({ timeout: 10_000 });
  });
});

test("keyboard recovery and a stale-session contact change keep only the renewed session", async ({
  page,
}) => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const id = randomUUID(),
    email = id + "@test.internal";
  async function setProof(type: string) {
    const {
      rows: [row],
    } = await pool.query(
      'SELECT id,"flowId" FROM "MagicToken" WHERE "userId"=$1 AND type=$2 AND NOT used',
      [id, type]
    );
    expect(row).toBeTruthy();
    await pool.query('UPDATE "MagicToken" SET "codeHash"=$1 WHERE id=$2', [
      proofHash(type, row.flowId, "012345"),
      row.id,
    ]);
  }
  try {
    await pool.query(`INSERT INTO "User" (id,email,role,"createdAt") VALUES ($1,$2,'HOST',now())`, [
      id,
      email,
    ]);
    await page.goto("/auth/sign-in");
    await page.getByRole("textbox", { name: /^Email( or phone number)?$/ }).fill(email);
    await expect(page.getByRole("button", { name: "Send code another way" })).toHaveCount(0);
    await page.getByRole("button", { name: "Send email code" }).press("Enter");
    const input = page.getByLabel("6-digit code", { exact: true });
    await expect(input).toBeVisible();
    await setProof("LOGIN");
    await input.fill("012345");
    await page.getByRole("button", { name: "Sign in", exact: true }).press("Enter");
    await expect(page).toHaveURL(/dashboard/);
    const {
      rows: [before],
    } = await pool.query(
      `UPDATE "Session" SET "authenticatedAt"=now()-interval '16 minutes' WHERE "userId"=$1 RETURNING id`,
      [id]
    );
    await page.goto("/profile");
    await expect(page.getByRole("heading", { name: "Contact methods" })).toBeVisible();
    await page.getByRole("button", { name: "Change sign-in" }).press("Enter");
    await page.getByRole("textbox", { name: "Email address" }).fill("new-" + email);
    const send = page.getByRole("button", { name: "Send code", exact: true });
    await send.click();
    const picker = page.getByRole("combobox", { name: "Confirm your identity" });
    await expect(picker.locator("option:checked")).toHaveText("Email");
    await send.press("Enter");
    const check = page
      .getByRole("form", { name: "Confirm your identity" })
      .getByLabel("6-digit code", { exact: true });
    await expect(check).toBeVisible();
    await setProof("IDENTITY_CHECK");
    await check.fill("012345");
    const verify = page.getByRole("button", { name: "Confirm code" });
    await verify.click();
    await expect(check).toBeHidden();
    await expect(input).toBeVisible();
    await setProof("METHOD_CHANGE");
    await input.fill("012345");
    await verify.press("Enter");
    await expect(page.getByText("new-" + email, { exact: true }).first()).toBeVisible();
    const { rows } = await pool.query('SELECT id FROM "Session" WHERE "userId"=$1', [id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].id !== before.id).toBe(true);
  } finally {
    await pool.query('DELETE FROM "User" WHERE id=$1', [id]);
    await pool.end();
  }
});

// Root cause: the sign-out steps clicked the profile menu as soon as it was visible. Under
// load that was before the page's scripts had run, so the click was lost.
test("the profile menu opens when the page's scripts arrive late", async ({ page, baseURL }) => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const userId = randomUUID();
  const sessionId = randomUUID();
  const email = `${userId}@test.internal`;
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  try {
    await pool.query(`INSERT INTO "User" (id,email,role,"createdAt") VALUES ($1,$2,'HOST',now())`, [
      userId,
      email,
    ]);
    await pool.query(
      `INSERT INTO "Session" (id,token,"userId","expiresAt","createdAt") VALUES ($1,$1,$2,now()+interval '1 day',now())`,
      [sessionId, userId]
    );
    await page.context().addCookies([
      {
        name: "rsvp-session",
        value: await sealData(
          { userId, email, role: "HOST", sessionId },
          { password: process.env.SESSION_SECRET!, ttl: 86400 }
        ),
        url: baseURL!,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    await page.route("**/_next/static/**/*.js*", async (route) => {
      await released;
      await route.continue();
    });
    await page.goto("/dashboard", { waitUntil: "commit" });
    const button = page.getByRole("button", { name: "Open profile menu" });
    await expect(button).toBeVisible();
    // The old steps clicked here: the button is ready to the eye, but nothing listens yet.
    await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "false");

    const opened = openProfileMenu(page);
    release();
    await opened;
    await expect(page.getByRole("menuitem", { name: /Sign Out/ })).toBeVisible();
  } finally {
    release();
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await pool.query('DELETE FROM "User" WHERE id=$1', [userId]);
    await pool.end();
  }
});

// Replace only the submitted challenge's secrets with known test fixtures. The
// production app never logs credentials, and no test-only endpoint is needed.
test.describe("code sign-in (#844)", () => {
  const email = "e2e-code-signin@test.internal";
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  async function prepareUser() {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    try {
      await pool.query(
        `INSERT INTO "User" (id, email, role, "createdAt") VALUES ($1, $2, 'HOST', now()) ON CONFLICT (email) DO NOTHING`,
        [randomUUID(), email]
      );
    } finally {
      await pool.end();
    }
  }
  async function fixtureChallenge() {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const raw = randomBytes(32).toString("hex");
    try {
      const {
        rows: [row],
      } = await pool.query(
        `SELECT t."flowId" FROM "MagicToken" t JOIN "User" u ON t."userId"=u.id WHERE u.email=$1 AND NOT t.used AND t.type='LOGIN' ORDER BY t."createdAt" DESC LIMIT 1`,
        [email]
      );
      const result = await pool.query(
        `UPDATE "MagicToken" SET token = $1, "codeHash" = $2 WHERE id = (SELECT t.id FROM "MagicToken" t JOIN "User" u ON t."userId" = u.id WHERE u.email = $3 AND t.type = 'LOGIN' AND NOT t.used AND t."codeHash" IS NOT NULL ORDER BY t."createdAt" DESC LIMIT 1) RETURNING "expiresAt", "createdAt"`,
        [hash(raw), proofHash("LOGIN", row.flowId, "012345"), email]
      );
      expect(result.rowCount).toBe(1);
      expect(
        result.rows[0].expiresAt.getTime() - result.rows[0].createdAt.getTime()
      ).toBeGreaterThan(14 * 60 * 1000);
      expect(
        result.rows[0].expiresAt.getTime() - result.rows[0].createdAt.getTime()
      ).toBeLessThanOrEqual(15 * 60 * 1000 + 1000);
      return raw;
    } finally {
      await pool.end();
    }
  }
  test("signs in with a code and invalidates its paired magic link", async ({ page }) => {
    await prepareUser();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/auth/sign-in");
    await page.getByRole("textbox").fill(email);
    await page.getByRole("button", { name: "Send email code" }).click();
    await expect(page.getByRole("heading", { name: "Check your messages" })).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
      )
    ).toBe(true);
    const raw = await fixtureChallenge();
    const submit = page.getByRole("button", { name: "Sign in", exact: true });
    await expect(submit).toBeDisabled();
    await page.getByLabel("6-digit code", { exact: true }).fill("012345");
    await submit.click();
    await expect(page).toHaveURL(/dashboard/);
    await openProfileMenu(page);
    await page.getByRole("menuitem", { name: /Sign Out/ }).click();
    await page.goto(`/auth/verify?token=${raw}`);
    await expect(page).toHaveURL(/error=invalid-token/);
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/auth\/sign-in/);
  });
  test("using the magic link invalidates code entry in the original browser", async ({
    page,
    browser,
  }) => {
    await prepareUser();
    await page.goto("/auth/sign-in");
    await page.getByRole("textbox").fill(email);
    await page.getByRole("button", { name: "Send email code" }).click();
    await expect(page.getByRole("heading", { name: "Check your messages" })).toBeVisible();
    const raw = await fixtureChallenge();
    const other = await browser.newContext();
    try {
      const otherPage = await other.newPage();
      await otherPage.goto(`${new URL(page.url()).origin}/auth/verify?token=${raw}`);
      await otherPage.getByRole("button", { name: "Sign in" }).click();
      await expect(otherPage).toHaveURL(/dashboard/);
      await page.getByLabel("6-digit code", { exact: true }).fill("012345");
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(
        page.getByRole("alert").filter({ hasText: "Invalid or expired code" })
      ).toHaveText("Invalid or expired code. Check your code or request a new one.");
      await page.goto("/dashboard");
      await expect(page).toHaveURL(/auth\/sign-in/);
    } finally {
      await other.close();
    }
  });
});

test("co-host invitation requires sign-in and explicit acceptance", async ({ page }) => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const recipientId = randomUUID();
  const hostId = randomUUID();
  const eventId = randomUUID();
  const invitationId = randomUUID();
  const slug = `cohost-proof-${randomUUID()}`;
  const token = randomBytes(32).toString("hex");

  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  try {
    await pool.query(
      `INSERT INTO "User" (id, email, role, "createdAt") VALUES ($1, $2, 'HOST', now()), ($3, $4, 'GUEST', now())`,
      [hostId, `${hostId}@test.internal`, recipientId, `${recipientId}@test.internal`]
    );
    await pool.query(
      `INSERT INTO "Event" (id, slug, title, "hostId", "startAt", status, "createdAt", "updatedAt") VALUES ($1, $2, 'Co-host acceptance', $3, now() + interval '1 day', 'PUBLISHED', now(), now())`,
      [eventId, slug, hostId]
    );
    await pool.query(
      `INSERT INTO "CoHostInvitation" (id, "eventId", email, token, "expiresAt", "createdAt") VALUES ($1, $2, $3, $4, now() + interval '1 day', now())`,
      [invitationId, eventId, `${recipientId}@test.internal`, hash(token)]
    );
    const login = await seedLoginProof(pool, recipientId);
    await page.goto(`/auth/verify-cohost?token=${token}`);
    await expect(page).toHaveURL(/auth\/sign-in\?redirect=/);
    expect(
      (await pool.query('SELECT id FROM "EventCoHost" WHERE "eventId" = $1', [eventId])).rowCount
    ).toBe(0);
    expect(
      (await pool.query('SELECT id FROM "Session" WHERE "userId" = $1', [recipientId])).rowCount
    ).toBe(0);
    const destination = `/auth/accept-cohost?token=${token}`;
    await page.goto(`/auth/verify?token=${login}&redirect=${encodeURIComponent(destination)}`);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("button", { name: "Accept invitation" })).toBeVisible();
    expect(
      (await pool.query('SELECT id FROM "EventCoHost" WHERE "eventId" = $1', [eventId])).rowCount
    ).toBe(0);
    await page.getByRole("button", { name: "Accept invitation" }).click();
    await expect(page).toHaveURL(new RegExp(`/e/${slug}/settings`));
    expect(
      (await pool.query('SELECT "userId" FROM "EventCoHost" WHERE "eventId" = $1', [eventId])).rows
    ).toEqual([{ userId: recipientId }]);
    expect(
      (await pool.query('SELECT id FROM "CoHostInvitation" WHERE id = $1', [invitationId])).rowCount
    ).toBe(0);
  } finally {
    await pool.query('DELETE FROM "Event" WHERE id = $1', [eventId]);
    await pool.query('DELETE FROM "User" WHERE id IN ($1, $2)', [hostId, recipientId]);
    await pool.end();
  }
});
