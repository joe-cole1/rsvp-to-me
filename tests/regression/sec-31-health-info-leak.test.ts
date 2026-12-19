// SEC-31 / M-8 — Health endpoint leaked migration/DB state to anonymous callers.
//
// Bug (found 2026-07, security review): GET /api/health returned
// `{status:"degraded", migrations:"pending"|"unreachable"}` to anyone, plus a
// timestamp on the healthy path. That told unauthenticated observers when a
// deploy/migration was in flight or the DB was down — useful for timing
// attacks against deploys and for fingerprinting outages.
//
// Fix: anonymous callers now get a minimal liveness signal only — 200
// `{status:"ok"}` or 503 `{status:"unavailable"}` with no further fields. The
// detailed body is gated behind the operator-configured HEALTH_CHECK_TOKEN
// presented in the `x-health-token` header (timing-safe comparison); with the
// env var unset every caller is anonymous.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { mockQueryRaw } = vi.hoisted(() => ({
  mockQueryRaw: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: { $queryRaw: mockQueryRaw },
}));

import { GET } from "@/app/api/health/route";

const TOKEN = "sec-31-regression-token";
const originalToken = process.env.HEALTH_CHECK_TOKEN;

function request(headers?: Record<string, string>) {
  return new Request("http://localhost:3000/api/health", { headers });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.HEALTH_CHECK_TOKEN = TOKEN;
});

afterEach(() => {
  if (originalToken === undefined) delete process.env.HEALTH_CHECK_TOKEN;
  else process.env.HEALTH_CHECK_TOKEN = originalToken;
});

describe("SEC-31 health disclosure by caller and database state", () => {
  it.each([
    ["healthy", 0, 200],
    ["pending", 1, 503],
    ["unreachable", null, 503],
  ] as const)(
    "exposes %s details only to the configured operator",
    async (state, count, status) => {
      if (count === null) mockQueryRaw.mockRejectedValue(new Error("connection refused"));
      else mockQueryRaw.mockResolvedValue([{ count }]);
      const minimal = { status: status === 200 ? "ok" : "unavailable" };
      async function checkPublic(headers?: Record<string, string>) {
        const response = await GET(request(headers));
        expect(response.status).toBe(status);
        expect(await response.json()).toEqual(minimal);
      }
      await checkPublic();
      await checkPublic({ "x-health-token": "wrong-token" });
      await checkPublic({ "x-health-token": "x".repeat(TOKEN.length) });
      const internal = await GET(request({ "x-health-token": TOKEN }));
      const body = await internal.json();
      expect(internal.status).toBe(status);
      if (count === 0) {
        expect(body).toEqual({ status: "ok", migrations: "ok", timestamp: expect.any(String) });
        expect(new Date(body.timestamp).toISOString()).toBe(body.timestamp);
      } else expect(body).toEqual({ status: "degraded", migrations: state });
      delete process.env.HEALTH_CHECK_TOKEN;
      await checkPublic({ "x-health-token": "" });
      await checkPublic({ "x-health-token": TOKEN });
    }
  );
  it("keeps anonymous probes minimal as new failures appear", async () => {
    for (const count of [0, 1, 2, 3]) {
      mockQueryRaw.mockResolvedValue([{ count }]);
      const response = await GET(request());
      expect(response.status).toBe(count ? 503 : 200);
      expect(await response.json()).toEqual({ status: count ? "unavailable" : "ok" });
    }
  });
});
