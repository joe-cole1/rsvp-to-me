import { beforeEach, describe, expect, it, vi } from "vitest";

// #346: GET /api/account/export — a signed-in user's own data as a download.

vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: vi.fn() }));
vi.mock("@/lib/account-export", () => ({ buildAccountExport: vi.fn() }));

import { getSession } from "@/lib/session";
import { rateLimit } from "@/lib/rateLimit";
import { buildAccountExport } from "@/lib/account-export";
import { GET } from "@/app/api/account/export/route";

const mockSession = vi.mocked(getSession);
const mockRateLimit = vi.mocked(rateLimit);
const mockBuild = vi.mocked(buildAccountExport);

const get = () => GET(new Request("http://localhost:3000/api/account/export?userId=someone-else"));

describe("GET /api/account/export", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mockSession.mockReset().mockResolvedValue({ userId: "user-1", role: "GUEST" } as never);
    mockRateLimit.mockReset().mockResolvedValue({
      success: true,
      limit: 5,
      remaining: 4,
      reset: new Date(Date.now() + 3_600_000),
    });
    mockBuild.mockReset().mockResolvedValue({
      format: "rsvp-to-me.account-export",
      version: 1,
      exportedAt: "2026-12-02T10:00:00.000Z",
      account: { id: "user-1" },
    } as never);
  });

  it("requires a session", async () => {
    mockSession.mockResolvedValue(null);
    const res = await get();
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(mockBuild).not.toHaveBeenCalled();
  });

  it("is limited per account", async () => {
    mockRateLimit.mockResolvedValue({
      success: false,
      limit: 5,
      remaining: 0,
      reset: new Date(Date.now() + 120_000),
    });
    const res = await get();
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(mockRateLimit).toHaveBeenCalledWith("account-export:user-1", 5, 3600);
    expect(mockBuild).not.toHaveBeenCalled();
  });

  it("downloads only the session's own account, uncached", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(mockBuild).toHaveBeenCalledWith("user-1");
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="rsvp-to-me-account-2026-12-02.json"'
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-request-id")).toBeTruthy();
    expect(await res.json()).toMatchObject({ account: { id: "user-1" } });
  });

  it("returns 404 when the account no longer exists", async () => {
    mockBuild.mockResolvedValue(null);
    expect((await get()).status).toBe(404);
  });
});
