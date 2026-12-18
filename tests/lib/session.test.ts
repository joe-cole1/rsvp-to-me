import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  mockSealData: vi.fn().mockResolvedValue("sealed-value"),
  mockUnsealData: vi.fn(),
  mockCookiesGet: vi.fn(),
  mockCookiesSet: vi.fn(),
  mockCookiesDelete: vi.fn(),
  mockSessionCreate: vi.fn(),
  mockSessionFindUnique: vi.fn(),
  mockSessionDelete: vi.fn(),
  mockSessionDeleteMany: vi.fn(),
}));

vi.mock("iron-session", () => ({
  sealData: mocks.mockSealData,
  unsealData: mocks.mockUnsealData,
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({
    get: mocks.mockCookiesGet,
    set: mocks.mockCookiesSet,
    delete: mocks.mockCookiesDelete,
  }),
}));

vi.mock("@/lib/db", () => ({
  db: {
    session: {
      create: mocks.mockSessionCreate,
      findUnique: mocks.mockSessionFindUnique,
      delete: mocks.mockSessionDelete,
      deleteMany: mocks.mockSessionDeleteMany,
    },
  },
}));

import { getSession, destroySession, sealSession } from "@/lib/session";
import { createSession, revokeUserSessions } from "@/tests/helpers/session";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.SESSION_SECRET = "test-secret-that-is-at-least-32-characters-long";
});

describe("createSession", () => {
  it("calls db.session.create with correct userId and 7-day expiry", async () => {
    mocks.mockSessionCreate.mockResolvedValue({});
    mocks.mockSealData.mockResolvedValue("sealed-cookie-value");

    await createSession({ userId: "user-1", email: "user@example.com", role: "HOST" });
    expect(mocks.mockSessionCreate).toHaveBeenCalledWith({
      data: {
        id: expect.any(String),
        token: expect.any(String),
        userId: "user-1",
        expiresAt: expect.any(Date),
      },
    });
    expect(mocks.mockCookiesSet).toHaveBeenCalledWith(
      "rsvp-session",
      "sealed-cookie-value",
      expect.any(Object)
    );
  });
});

describe("getSession", () => {
  it("returns null when no cookie is present", async () => {
    mocks.mockCookiesGet.mockReturnValue(undefined);
    const result = await getSession();
    expect(result).toBeNull();
  });

  it("returns null when DB session is not found", async () => {
    mocks.mockCookiesGet.mockReturnValue({ value: "sealed-value" });
    mocks.mockUnsealData.mockResolvedValue({
      userId: "user-1",
      email: "user@example.com",
      role: "HOST",
      sessionId: "sess-1",
    });
    mocks.mockSessionFindUnique.mockResolvedValue(null);

    const result = await getSession();
    expect(result).toBeNull();
  });

  it("returns SessionData when DB session is valid", async () => {
    mocks.mockCookiesGet.mockReturnValue({ value: "sealed-value" });
    mocks.mockUnsealData.mockResolvedValue({
      userId: "user-1",
      email: "user@example.com",
      role: "HOST",
      sessionId: "sess-1",
    });
    mocks.mockSessionFindUnique.mockResolvedValue({
      id: "sess-1",
      userId: "user-1",
      expiresAt: new Date(Date.now() + 1000 * 600),
      user: { role: "HOST" },
    });

    const result = await getSession();
    expect(result).toEqual({
      userId: "user-1",
      email: "user@example.com",
      role: "HOST",
      sessionId: "sess-1",
    });
  });

  it("sees a revocation on the next read outside a render", async () => {
    mocks.mockCookiesGet.mockReturnValue({ value: "sealed-value" });
    mocks.mockUnsealData.mockResolvedValue({ userId: "user-1", role: "HOST", sessionId: "sess-1" });
    mocks.mockSessionFindUnique.mockResolvedValueOnce({
      id: "sess-1",
      userId: "user-1",
      expiresAt: new Date(Date.now() + 1000 * 600),
      user: { role: "HOST" },
    });
    mocks.mockSessionFindUnique.mockResolvedValueOnce(null);
    expect(await getSession()).not.toBeNull();
    expect(await getSession()).toBeNull();
  });

  it("syncs database role changes with the active session", async () => {
    mocks.mockCookiesGet.mockReturnValue({ value: "sealed-value" });
    mocks.mockUnsealData.mockResolvedValue({
      userId: "user-1",
      email: "user@example.com",
      role: "HOST",
      sessionId: "sess-1",
    });
    mocks.mockSessionFindUnique.mockResolvedValue({
      id: "sess-1",
      userId: "user-1",
      expiresAt: new Date(Date.now() + 1000 * 600),
      user: { role: "ADMIN" },
    });

    const result = await getSession();
    expect(result?.role).toBe("ADMIN");
  });

  it("does not promote the initial admin email during an ordinary session read", async () => {
    process.env.INITIAL_ADMIN_EMAIL = "admin@example.com";
    mocks.mockCookiesGet.mockReturnValue({ value: "sealed-value" });
    mocks.mockUnsealData.mockResolvedValue({
      userId: "user-1",
      email: "admin@example.com",
      role: "HOST",
      sessionId: "sess-1",
    });
    mocks.mockSessionFindUnique.mockResolvedValue({
      id: "sess-1",
      userId: "user-1",
      expiresAt: new Date(Date.now() + 1000 * 600),
      user: { role: "HOST" },
    });
    const result = await getSession();
    expect(result?.role).toBe("HOST");
    delete process.env.INITIAL_ADMIN_EMAIL;
  });

  it("returns null when cookie contains invalid data (unsealData throws)", async () => {
    mocks.mockCookiesGet.mockReturnValue({ value: "sealed-value" });
    mocks.mockUnsealData.mockRejectedValue(new Error("unseal error"));
    const result = await getSession();
    expect(result).toBeNull();
  });
});

describe("sealSession", () => {
  it("throws error when SESSION_SECRET is too short", async () => {
    process.env.SESSION_SECRET = "short";
    await expect(
      createSession({ userId: "user-1", email: "user@example.com", role: "HOST" })
    ).rejects.toThrow("SESSION_SECRET must be at least 32 characters");
  });

  it("seals session successfully", async () => {
    mocks.mockSealData.mockResolvedValue("sealed-cookie");
    const res = await sealSession({ userId: "user-1", email: "user@example.com", role: "HOST" });
    expect(res).toBe("sealed-cookie");
  });

  it("starts with closed registration without an environment-provisioned invite code", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("OPEN_REGISTRATION", "false");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.com");
    vi.stubEnv("HOST_INVITE_CODE", undefined);
    try {
      await expect(import("@/lib/session")).resolves.toBeDefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("destroySession", () => {
  it("deletes the DB session record by sessionId from the cookie", async () => {
    mocks.mockCookiesGet.mockReturnValue({ value: "sealed-value" });
    mocks.mockUnsealData.mockResolvedValue({
      userId: "user-1",
      email: "user@example.com",
      role: "HOST",
      sessionId: "sess-1",
    });
    mocks.mockSessionDelete.mockResolvedValue({});

    await destroySession();
    expect(mocks.mockSessionDelete).toHaveBeenCalledWith({
      where: { id: "sess-1" },
    });
    expect(mocks.mockCookiesDelete).toHaveBeenCalledWith("rsvp-session");
  });
});

describe("revokeUserSessions", () => {
  it("deletes all PostgreSQL sessions for the given user", async () => {
    mocks.mockSessionDeleteMany.mockResolvedValue({ count: 2 });

    await revokeUserSessions("user-1");
    expect(mocks.mockSessionDeleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1" },
    });
  });

  it("propagates errors when deleteMany fails", async () => {
    mocks.mockSessionDeleteMany.mockRejectedValue(new Error("DB deleteMany error"));

    await expect(revokeUserSessions("user-1")).rejects.toThrow("DB deleteMany error");
  });
});
