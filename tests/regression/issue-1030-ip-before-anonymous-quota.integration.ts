// Issue #1030 — With TRUSTED_IP_HEADER configured, an abusive IP hitting its
// per-IP OIDC or passkey start quota still drained the shared anonymous
// RateLimit bucket before failing, locking out legitimate anonymous visitors
// from other IPs.
//
// Fix: check per-IP limits before charging the shared anonymous bucket while
// keeping the shared anonymous cap active for distributed multi-IP traffic.

import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Configuration } from "openid-client";
import { db, truncateAll } from "@/tests/integration/helpers/db";
import { digest } from "@/lib/login-methods";
import { rateLimit, rateLimitPrimaryAndShared } from "@/lib/rateLimit";
import { startPasskeyAction } from "@/app/actions/passkeys";
import { startAuthorization } from "@/lib/oidc";
import { providerPatch } from "@/lib/oidc-config";

const m = vi.hoisted(() => ({
  origin: "https://events.example.test",
  ip: "198.51.100.10",
  cookies: new Map<string, string>(),
  set: vi.fn(),
  discover: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ origin: m.origin, "x-forwarded-for": m.ip }),
  cookies: async () => ({
    get: (name: string) => (m.cookies.has(name) ? { value: m.cookies.get(name)! } : undefined),
    set: m.set,
  }),
}));
vi.mock("@/lib/oidc-config", async (original) => ({
  ...(await original<typeof import("@/lib/oidc-config")>()),
  discoverProvider: m.discover,
}));

const ORIGIN = "https://events.example.test";
const ABUSIVE_IP = "198.51.100.10";
const LEGIT_IP = "203.0.113.42";

async function seedRateLimit(key: string, points: number) {
  await db.rateLimit.create({
    data: { key, points, expireAt: new Date(Date.now() + 60_000) },
  });
}

async function setupCustomOidcProvider() {
  const settings = providerPatch(
    {
      id: "custom",
      enabled: true,
      clientId: "client-id",
      secret: "client-secret",
      issuer: "https://id.example.org",
      label: "Example",
      scopes: "openid profile",
    },
    {}
  );
  await db.systemConfig.createMany({
    data: Object.entries(settings).map(([key, value]) => ({ key, value })),
  });
  m.discover.mockResolvedValue(
    new Configuration(
      {
        issuer: "https://id.example.org",
        authorization_endpoint: "https://id.example.org/authorize",
      },
      "client-id"
    )
  );
}

describe("#1030: PostgreSQL rate-limit ordering with TRUSTED_IP_HEADER", () => {
  beforeEach(async () => {
    await truncateAll();
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
    vi.stubEnv("TRUSTED_IP_HEADER", "x-forwarded-for");
    m.ip = ABUSIVE_IP;
    m.cookies.clear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("blocks an abusive IP on OIDC starts without consuming the shared anonymous quota", async () => {
    await setupCustomOidcProvider();
    await seedRateLimit(digest("oidc:start:ip", ABUSIVE_IP), 20);
    await seedRateLimit(digest("oidc:anonymous", "custom"), 59);

    for (let i = 0; i < 3; i++) {
      await expect(startAuthorization({ provider: "custom", purpose: "login" })).rejects.toThrow(
        "Slow down"
      );
    }

    const sharedAfterAbuse = await db.rateLimit.findUniqueOrThrow({
      where: { key: digest("oidc:anonymous", "custom") },
    });
    expect(sharedAfterAbuse.points).toBe(59);

    // A second distinct IP still gets the final remaining anonymous slot.
    m.ip = LEGIT_IP;
    const authUrl = await startAuthorization({ provider: "custom", purpose: "login" });
    expect(authUrl).toContain("https://id.example.org/authorize");

    // Distributed traffic from another distinct IP still hits the 60/60s anonymous cap.
    m.ip = "203.0.113.99";
    await expect(startAuthorization({ provider: "custom", purpose: "login" })).rejects.toThrow(
      "Slow down"
    );
  });

  it("blocks an abusive IP on passkey starts without consuming the shared anonymous quota or minting cookies", async () => {
    await seedRateLimit(digest("passkey", "begin", "ip", ABUSIVE_IP), 120);
    await seedRateLimit(digest("passkey", "begin", "anonymous"), 299);

    for (let i = 0; i < 3; i++) {
      expect(await startPasskeyAction({ purpose: "login" })).toBeNull();
    }

    expect(m.set).not.toHaveBeenCalled();
    const sharedAfterAbuse = await db.rateLimit.findUniqueOrThrow({
      where: { key: digest("passkey", "begin", "anonymous") },
    });
    expect(sharedAfterAbuse.points).toBe(299);

    // A second distinct IP still succeeds using the last anonymous slot.
    m.ip = LEGIT_IP;
    expect(await startPasskeyAction({ purpose: "login" })).not.toBeNull();
    expect(m.set).toHaveBeenCalledTimes(1);

    // Distributed traffic from a third distinct IP still hits the 300/60s anonymous cap.
    m.ip = "203.0.113.99";
    expect(await startPasskeyAction({ purpose: "login" })).toBeNull();
  });

  it("rejects an already-exhausted OIDC browser cookie without charging the shared cap when TRUSTED_IP_HEADER is unset", async () => {
    vi.stubEnv("TRUSTED_IP_HEADER", "");
    await setupCustomOidcProvider();

    const exhaustedCookie = "e".repeat(64);
    const forgedCookie = "f".repeat(64);
    await seedRateLimit(digest("oidc:start:browser", exhaustedCookie), 20);
    await seedRateLimit(digest("oidc:anonymous", "custom"), 59);

    m.cookies.set("__Host-rsvp-oidc", exhaustedCookie);
    for (let i = 0; i < 3; i++) {
      await expect(startAuthorization({ provider: "custom", purpose: "login" })).rejects.toThrow(
        "Slow down"
      );
    }

    const sharedAfterExhausted = await db.rateLimit.findUniqueOrThrow({
      where: { key: digest("oidc:anonymous", "custom") },
    });
    expect(sharedAfterExhausted.points).toBe(59);

    // Another browser without that cookie still succeeds using the final anonymous slot.
    m.cookies.clear();
    const authUrl = await startAuthorization({ provider: "custom", purpose: "login" });
    expect(authUrl).toContain("https://id.example.org/authorize");

    // A forged cookie after the shared cap is exhausted must not allocate a RateLimit row.
    m.cookies.set("__Host-rsvp-oidc", forgedCookie);
    await expect(startAuthorization({ provider: "custom", purpose: "login" })).rejects.toThrow(
      "Slow down"
    );
    expect(
      await db.rateLimit.findUnique({ where: { key: digest("oidc:start:browser", forgedCookie) } })
    ).toBeNull();
  });

  it("isolates anonymous cookie values from user and IP namespaces and rolls back shared charges on primary overflow", async () => {
    vi.stubEnv("TRUSTED_IP_HEADER", "");
    await setupCustomOidcProvider();

    const victimUserId = "a".repeat(64);
    await seedRateLimit(digest("oidc:start:user", victimUserId), 0);
    await seedRateLimit(digest("oidc:anonymous", "custom"), 0);

    // A 64-hex anonymous cookie matching a victim userId hits oidc:start:browser, never oidc:start:user.
    m.cookies.set("__Host-rsvp-oidc", victimUserId);
    await expect(startAuthorization({ provider: "custom", purpose: "login" })).resolves.toContain(
      "https://id.example.org/authorize"
    );
    expect(
      (
        await db.rateLimit.findUniqueOrThrow({
          where: { key: digest("oidc:start:user", victimUserId) },
        })
      ).points
    ).toBe(0);
    expect(
      (
        await db.rateLimit.findUniqueOrThrow({
          where: { key: digest("oidc:start:browser", victimUserId) },
        })
      ).points
    ).toBe(1);

    // A non-hex cookie matching a raw userId is ignored completely.
    m.cookies.set("__Host-rsvp-oidc", "victim-user");
    await expect(startAuthorization({ provider: "custom", purpose: "login" })).resolves.toContain(
      "https://id.example.org/authorize"
    );
    expect(
      await db.rateLimit.findUnique({ where: { key: digest("oidc:start:user", "victim-user") } })
    ).toBeNull();
    expect(
      await db.rateLimit.findUnique({ where: { key: digest("oidc:start:browser", "victim-user") } })
    ).toBeNull();

    // If final primary admission fails after charging shared (e.g., an out-of-band writer
    // increments primary between the pre-check and the paired upsert), PostgreSQL rolls back
    // both the shared charge and the over-limit primary increment.
    const primaryKey = digest("oidc:start:browser", "1".repeat(64));
    const sharedKey = digest("oidc:anonymous", "custom");
    await seedRateLimit(primaryKey, 19);
    await db.rateLimit.update({ where: { key: sharedKey }, data: { points: 5 } });

    let releaseSharedLock!: () => void;
    let sharedLocked!: () => void;
    const lockedPromise = new Promise<void>((resolve) => {
      sharedLocked = resolve;
    });
    const waitToRelease = new Promise<void>((resolve) => {
      releaseSharedLock = resolve;
    });

    const barrierTx = db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT "key" FROM "RateLimit" WHERE "key" = ${sharedKey} FOR UPDATE`;
      sharedLocked();
      await waitToRelease;
    });

    await lockedPromise;
    const pairedPromise = rateLimitPrimaryAndShared(
      { key: primaryKey, limit: 20, windowSeconds: 600 },
      { key: sharedKey, limit: 60, windowSeconds: 60 }
    );

    const deadline = Date.now() + 5_000;
    let waiting = false;
    while (Date.now() < deadline) {
      const rows = await db.$queryRaw<{ found: number }[]>`
        SELECT 1 AS found
        FROM pg_locks
        WHERE locktype = 'transactionid' AND granted = false
        LIMIT 1
      `;
      if (rows.length > 0) {
        waiting = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    expect(waiting).toBe(true);

    // Commit an out-of-band increment to primary while paired call is blocked on sharedKey.
    expect((await rateLimit(primaryKey, 20, 600)).success).toBe(true);

    releaseSharedLock();
    const [, pairedResult] = await Promise.all([barrierTx, pairedPromise]);
    expect(pairedResult).toEqual({ success: false });
    expect((await db.rateLimit.findUniqueOrThrow({ where: { key: sharedKey } })).points).toBe(5);
    expect((await db.rateLimit.findUniqueOrThrow({ where: { key: primaryKey } })).points).toBe(20);
  });

  it("serializes concurrent OIDC browser rejections so shared quota is charged only once when TRUSTED_IP_HEADER is unset", async () => {
    vi.stubEnv("TRUSTED_IP_HEADER", "");
    await setupCustomOidcProvider();

    const cookie = "b".repeat(64);
    await seedRateLimit(digest("oidc:start:browser", cookie), 19);
    await seedRateLimit(digest("oidc:anonymous", "custom"), 58);

    m.cookies.set("__Host-rsvp-oidc", cookie);
    const outcomes = await Promise.allSettled(
      Array.from({ length: 4 }, () => startAuthorization({ provider: "custom", purpose: "login" }))
    );

    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((o) => o.status === "rejected")).toHaveLength(3);

    const browserBucket = await db.rateLimit.findUniqueOrThrow({
      where: { key: digest("oidc:start:browser", cookie) },
    });
    const sharedBucket = await db.rateLimit.findUniqueOrThrow({
      where: { key: digest("oidc:anonymous", "custom") },
    });
    expect(browserBucket.points).toBe(20);
    expect(sharedBucket.points).toBe(59);

    // Another browser without that cookie still succeeds using the 60th anonymous slot.
    m.cookies.clear();
    const authUrl = await startAuthorization({ provider: "custom", purpose: "login" });
    expect(authUrl).toContain("https://id.example.org/authorize");
  });
});
