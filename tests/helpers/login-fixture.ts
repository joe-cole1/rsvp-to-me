import { vi } from "vitest";
import { encryptConfig } from "@/lib/crypto";
import { digest } from "@/lib/login-methods";
import { hashToken } from "@/lib/hash";
const fixture = vi.hoisted(() => {
  const user = {
    id: "u",
    email: "user@example.com",
    phone: "+15550123456",
    role: "HOST",
    preferredLocale: null as null | string,
    activatedAt: null,
  };
  const stored = {
    id: "challenge",
    userId: user.id,
    channel: "email",
    destination: user.email,
    methodId: "identity",
    flowId: "a".repeat(48),
    originSessionId: null,
    used: false,
    expiresAt: new Date(Date.now() + 600000),
    type: "LOGIN",
    codeAttempts: 0,
    codeHash: "",
    token: "",
    metadata: null,
  };
  const store = {
    user: {
      findUnique: vi.fn(async () => user),
      findFirst: vi.fn(async () => user),
      findUniqueOrThrow: vi.fn(async () => user),
      updateMany: vi.fn(),
      update: vi.fn(),
      count: vi.fn(async () => 0),
    },
    magicToken: {
      findUnique: vi.fn(async () => stored),
      findFirst: vi.fn(async () => stored),
      updateMany: vi.fn(async () => ({ count: 1 })),
      update: vi.fn(),
      create: vi.fn(({ data }) => ({ ...data, id: stored.id })),
    },
    authFailure: { findMany: vi.fn(async () => []), updateMany: vi.fn(), upsert: vi.fn() },
    signInMethod: { findFirst: vi.fn(async () => ({ id: "identity" })), update: vi.fn() },
    accountLoginIdentity: {
      findFirst: vi.fn(async () => ({
        id: "identity",
        channel: stored.channel,
        destination: stored.destination,
        method: { userId: user.id },
      })),
    },
    authFlow: {
      findFirst: vi.fn(async () => ({ source: stored.channel, target: stored.channel })),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    rSVP: { findMany: vi.fn(async () => []) },
    session: { create: vi.fn(), deleteMany: vi.fn() },
    systemConfig: {
      findUnique: vi.fn(),
      findMany: vi.fn(async () => [
        { key: "smtp_host", value: "127.0.0.1" },
        { key: "email_provider", value: "smtp" },
        { key: "sms_provider", value: "apprise" },
        { key: "apprise_api_url", value: "http://apprise:8000" },
        {
          key: "apprise_sms_url",
          value: encryptConfig(
            JSON.stringify({
              server: "http://apprise:8000",
              channel: "sms",
              raw: "msgbird://" + "a".repeat(25) + "/+15550001000",
            })
          ),
        },
      ]),
    },
    hostInviteCode: { findFirst: vi.fn() },
    $executeRaw: vi.fn(),
    $transaction: vi.fn(async (run) => run(store)),
  };
  return {
    store,
    user,
    stored,
    write: vi.fn(),
    seal: vi.fn(async () => "sealed"),
    rate: vi.fn(async () => ({ success: true })),
    set: vi.fn(),
    browser: undefined as string | undefined,
  };
});
vi.mock("@/lib/db", () => ({ db: fixture.store }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: fixture.rate }));
vi.mock("@/lib/session", () => ({
  writeSessionCookie: fixture.write,
  sealSession: fixture.seal,
  SESSION_TTL: 604800,
  COOKIE_NAME: "rsvp-session",
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => (fixture.browser ? { value: fixture.browser } : undefined),
    set: fixture.set,
  }),
}));
export const token = "f".repeat(64);
export function resetProof(channel: "sms" | "email" = "email") {
  vi.clearAllMocks();
  const { stored, user, store } = fixture;
  const destination = channel === "sms" ? user.phone : user.email;
  Object.assign(stored, {
    channel,
    destination,
    token: hashToken(token),
    codeHash: digest("LOGIN", stored.flowId, "012345"),
    type: "LOGIN",
    used: false,
    codeAttempts: 0,
    expiresAt: new Date(Date.now() + 600000),
  });
  store.authFlow.findUnique.mockResolvedValue({
    tokenId: stored.id,
    source: channel,
    identifierHash: digest(channel, destination),
    expiresAt: stored.expiresAt,
  });
  store.magicToken.updateMany.mockResolvedValue({ count: 1 });
  store.user.count.mockResolvedValue(0);
}

export { fixture };
