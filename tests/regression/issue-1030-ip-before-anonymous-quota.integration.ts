// Issue #1030 — With TRUSTED_IP_HEADER configured, an abusive IP hitting its
// per-IP passkey start quota still drained the shared anonymous
// RateLimit bucket before failing, locking out legitimate anonymous visitors
// from other IPs.
//
// Fix: check per-IP limits before charging the shared anonymous bucket while
// keeping the shared anonymous cap active for distributed multi-IP traffic.

import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "@/tests/integration/helpers/db";
import { digest } from "@/lib/login-methods";
import { startPasskeyAction } from "@/app/actions/passkeys";

const m = vi.hoisted(() => ({
  origin: "https://events.example.test",
  ip: "198.51.100.10",
  cookies: new Map<string, string>(),
  set: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ origin: m.origin, "x-forwarded-for": m.ip }),
  cookies: async () => ({
    get: (name: string) => (m.cookies.has(name) ? { value: m.cookies.get(name)! } : undefined),
    set: m.set,
  }),
}));
const ORIGIN = "https://events.example.test";
const ABUSIVE_IP = "198.51.100.10";
const LEGIT_IP = "203.0.113.42";

async function seedRateLimit(key: string, points: number) {
  await db.rateLimit.create({
    data: { key, points, expireAt: new Date(Date.now() + 60_000) },
  });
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
});
