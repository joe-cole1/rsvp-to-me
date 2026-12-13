import { beforeEach, describe, expect, it, vi } from "vitest";
import { beginPasskey, finishPasskey, passkeyLifetimeMs, passkeyRequest } from "@/lib/passkeys";

const stubs = vi.hoisted(() => {
  const tx = {
    $executeRaw: vi.fn(),
    authTransaction: { create: vi.fn(), findFirst: vi.fn(), deleteMany: vi.fn() },
    passkey: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    session: { findFirstOrThrow: vi.fn() },
    user: { findUniqueOrThrow: vi.fn(), update: vi.fn() },
    signInMethod: { count: vi.fn(), create: vi.fn() },
    accountLoginIdentity: { findMany: vi.fn() },
  };
  return {
    tx,
    cfg: vi.fn(),
    login: vi.fn(),
    change: vi.fn(),
    check: vi.fn(),
    recent: vi.fn(),
    assertion: vi.fn(),
    attestation: vi.fn(),
    warn: vi.fn(),
  };
});
vi.mock("@/lib/db", () => ({
  db: { ...stubs.tx, $transaction: (fn: (tx: typeof stubs.tx) => unknown) => fn(stubs.tx) },
}));
vi.mock("@/lib/login-methods", () => ({
  config: stubs.cfg,
  lockAccount: vi.fn(),
  binding: vi.fn(),
}));
vi.mock("@/lib/method-policy", () => ({
  completeMethodLogin: stubs.login,
  completeMethodChange: stubs.change,
  markIdentityCheck: stubs.check,
  requireRecentSession: stubs.recent,
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: stubs.warn } }));
vi.mock("@simplewebauthn/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@simplewebauthn/server")>()),
  verifyAuthenticationResponse: stubs.assertion,
  verifyRegistrationResponse: stubs.attestation,
}));

const { tx } = stubs;
const origin = "https://party.example.org";
const owner = { userId: "owner", sessionId: "session" };
const user = { passkeyHandle: "opaque-id", name: "Guest" };
const key = {
  id: "method",
  credentialId: "cGFzc2tleQ",
  publicKey: new Uint8Array([1, 2]),
  counter: BigInt(4),
  rpId: "party.example.org",
  backupEligible: true,
  method: { userId: owner.userId, user },
};
const basic = {
  type: "public-key",
  id: key.credentialId,
  rawId: key.credentialId,
  clientExtensionResults: {},
};
const response = {
  ...basic,
  response: {
    authenticatorData: "YQ",
    signature: "YQ",
    clientDataJSON: "YQ",
    userHandle: Buffer.from(user.passkeyHandle).toString("base64url"),
  },
};
const signup = { ...basic, response: { attestationObject: "YQ", clientDataJSON: "YQ" } };
const start = (purpose: "enroll" | "login" | "check", methodId?: string) =>
  beginPasskey({ purpose, methodId }, purpose === "login" ? null : owner, "browser", origin);
const finish = (data: unknown = response, session: typeof owner | null = null) =>
  finishPasskey("flow", data, session, "browser", origin, "Passkey");

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
  stubs.cfg.mockResolvedValue({});
  tx.passkey.findMany.mockResolvedValue([
    { credentialId: key.credentialId, transports: ["internal"] },
  ]);
  tx.user.findUniqueOrThrow.mockResolvedValue(user);
  tx.signInMethod.count.mockResolvedValue(1);
  tx.signInMethod.create.mockResolvedValue({ id: "new-key" });
  tx.accountLoginIdentity.findMany.mockResolvedValue([]);
  tx.authTransaction.create.mockImplementation(({ data }) =>
    tx.authTransaction.findFirst.mockResolvedValue(data)
  );
  tx.authTransaction.deleteMany.mockResolvedValue({ count: 1 });
  tx.passkey.findUnique.mockResolvedValue(key);
  tx.passkey.findFirst.mockResolvedValue(key);
  stubs.assertion.mockResolvedValue({
    verified: true,
    authenticationInfo: {
      newCounter: 7,
      credentialDeviceType: "multiDevice",
      credentialBackedUp: true,
    },
  });
  stubs.attestation.mockResolvedValue({
    verified: true,
    registrationInfo: {
      credential: { id: key.credentialId, publicKey: key.publicKey, counter: 0 },
      aaguid: "device",
      credentialDeviceType: "multiDevice",
      credentialBackedUp: true,
    },
  });
});

describe("passkey ceremonies", () => {
  it("binds enrollment to a recent session, excludes enrolled credentials and renews the initiating session", async () => {
    const now = Date.now();
    const result = await start("enroll");
    expect(result?.options).toMatchObject({
      rp: { id: key.rpId },
      user: { id: response.response.userHandle },
      authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
      excludeCredentials: [{ id: key.credentialId }],
    });
    const flow = tx.authTransaction.create.mock.calls[0][0].data;
    expect(flow).toMatchObject({
      ...owner,
      provider: "passkey",
      browserHash: "browser",
      revision: origin,
      purpose: "enroll",
    });
    expect(flow.expiresAt.getTime()).toBeGreaterThanOrEqual(now + passkeyLifetimeMs);
    expect(await finish(signup, { ...owner, sessionId: "another" })).toBeNull();
    expect(stubs.attestation).not.toHaveBeenCalled();
    expect(await finish(signup, owner)).toMatchObject({ kind: "enroll" });
    expect(stubs.recent).toHaveBeenCalledTimes(2);
    expect(stubs.attestation).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedOrigin: origin,
        expectedRPID: key.rpId,
        expectedChallenge: result?.options.challenge,
      })
    );
    expect(tx.signInMethod.create.mock.calls[0][0].data.passkey.create).toMatchObject({
      credentialId: key.credentialId,
      name: "Passkey 2",
      rpId: key.rpId,
      backupEligible: true,
    });
    expect(stubs.change).toHaveBeenCalledWith(tx, owner.userId, "new-key");
  });
  it("never accepts a chosen login method or a client-supplied account on anonymous login", async () => {
    expect(passkeyRequest.safeParse({ purpose: "login", methodId: "other" }).success).toBe(false);
    expect(passkeyRequest.safeParse({ purpose: "login", userId: "other" }).success).toBe(false);
    const result = await start("login");
    expect(result?.options).toMatchObject({ rpId: key.rpId, userVerification: "preferred" });
    expect(tx.passkey.findMany).not.toHaveBeenCalled();
    expect(await finish()).toMatchObject({ kind: "login" });
    expect(stubs.assertion).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedOrigin: origin,
        expectedRPID: key.rpId,
        expectedChallenge: result?.options.challenge,
      })
    );
    expect(tx.passkey.update.mock.calls[0][0].data.counter).toBe(BigInt(7));
    expect(stubs.login).toHaveBeenCalledWith(tx, owner.userId, key.id);
  });
  it("restricts an identity check to the selected method and the live session", async () => {
    await start("check", "other");
    expect(await finish(response, owner)).toBeNull();
    await start("check", key.id);
    expect(await finish(response, owner)).toEqual({ kind: "check" });
    expect(stubs.check).toHaveBeenCalledWith(tx, owner.userId, owner.sessionId, key.id);
    expect(stubs.login).not.toHaveBeenCalled();
  });
  it("checks browser, expiry, origin and configuration again at completion", async () => {
    await start("login");
    tx.authTransaction.deleteMany.mockResolvedValue({ count: 0 });
    expect(await finish()).toBeNull();
    expect(tx.authTransaction.deleteMany.mock.calls[0][0].where).toMatchObject({
      browserHash: "browser",
      revision: origin,
      purpose: "login",
      expiresAt: { gt: expect.any(Date) },
    });
    expect(stubs.login).not.toHaveBeenCalled();
    stubs.cfg.mockResolvedValueOnce({}).mockResolvedValueOnce({ passkeys_enabled: "false" });
    await expect(finish()).rejects.toThrow();
    expect(stubs.login).not.toHaveBeenCalled();
    await expect(
      beginPasskey({ purpose: "login" }, null, "browser", "https://other.example")
    ).rejects.toThrow();
  });
  it("rejects an invalid assertion, wrong handle, revoked method or stale registration", async () => {
    await start("login");
    expect(
      await finish({ ...response, response: { ...response.response, userHandle: "YXNk" } })
    ).toBeNull();
    expect(stubs.assertion).not.toHaveBeenCalled();
    stubs.assertion.mockResolvedValueOnce({ verified: false, authenticationInfo: {} });
    expect(await finish()).toBeNull();
    tx.passkey.findFirst.mockResolvedValueOnce(null);
    expect(await finish()).toBeNull();
    expect(stubs.login).not.toHaveBeenCalled();
    await start("enroll");
    stubs.recent.mockRejectedValueOnce(new Error("stale"));
    await expect(finish(signup, owner)).rejects.toThrow();
    expect(stubs.change).not.toHaveBeenCalled();
  });
  it("preserves a synced high-water mark and reports anomalies without credential material", async () => {
    await start("login");
    tx.passkey.findFirst.mockResolvedValue({ ...key, counter: BigInt(9) });
    expect(await finish()).toMatchObject({ kind: "login" });
    expect(tx.passkey.update.mock.calls[0][0].data.counter).toBe(BigInt(9));
    expect(stubs.warn).toHaveBeenCalledWith("auth.passkey_counter");
  });
  it("accepts empty userHandle on named check, rejects it on login, and logs single-device counter regressions", async () => {
    await start("login");
    expect(
      await finish({ ...response, response: { ...response.response, userHandle: "" } })
    ).toBeNull();
    expect(stubs.assertion).not.toHaveBeenCalled();

    await start("check", key.id);
    expect(
      await finish({ ...response, response: { ...response.response, userHandle: "" } }, owner)
    ).toEqual({ kind: "check" });

    tx.passkey.update.mockClear();
    await start("login");
    const singleDevice = { ...key, backupEligible: false, counter: BigInt(4) };
    tx.passkey.findUnique.mockResolvedValueOnce(singleDevice);
    tx.passkey.findFirst.mockResolvedValueOnce(singleDevice);
    stubs.assertion.mockResolvedValueOnce({
      verified: true,
      authenticationInfo: {
        newCounter: 4,
        credentialDeviceType: "singleDevice",
        credentialBackedUp: false,
      },
    });
    expect(await finish()).toBeNull();
    expect(stubs.warn).toHaveBeenCalledWith("auth.passkey_counter");
    expect(tx.passkey.update).not.toHaveBeenCalled();
    expect(stubs.login).not.toHaveBeenCalled();
  });
});
