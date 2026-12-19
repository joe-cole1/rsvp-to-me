import "server-only";
import type { Prisma } from "@/app/generated/prisma/client";
import {
  config,
  digest,
  lockAccount,
  newSession,
  normalizeSource,
  recentMs,
  starts,
  type Tx,
} from "./login-methods";
import { passkeyOrigin, providerIds, resolveProvider } from "./oidc-config";
import { configDigest } from "./crypto";
import { deliveryRoutes, supportsDestination } from "./delivery-routes";
import { retireProofs } from "./login-controls";

type Settings = Record<string, string>;
const select = {
  id: true,
  kind: true,
  service: true,
  verifiedAt: true,
  delivery: { select: { channel: true, destination: true, botId: true, revokedAt: true } },
  passkey: { select: { rpId: true } },
  federated: { select: { provider: true, issuer: true, botId: true } },
} satisfies Prisma.SignInMethodSelect;
type Method = Prisma.SignInMethodGetPayload<{ select: typeof select }>;
type Owner = { activatedAt: Date | null; email: string | null; phone: string | null };

async function routes(map: Settings, fingerprintRoutes = true) {
  const result = await deliveryRoutes(map, fingerprintRoutes);
  const rp = passkeyOrigin(map);
  if (rp) result.passkey = rp.rpID;
  for (const id of providerIds) {
    const provider = resolveProvider(id, map);
    if (provider) result["oidc:" + id] = provider.issuer;
  }
  return result;
}

function usable(owner: Owner, method: Method, map: Settings, active: Settings) {
  const { kind, service, delivery, passkey, federated, verifiedAt } = method;
  if (!active[service] || (!verifiedAt && (owner.activatedAt || kind !== "delivery"))) return false;
  if (kind === "passkey") return service === "passkey" && passkey?.rpId === active.passkey;
  if (kind === "federated")
    return (
      federated &&
      service === "oidc:" + federated.provider &&
      federated.issuer === active[service] &&
      (federated.provider !== "telegram" ||
        (!!federated.botId && federated.botId === map.telegram_bot_id))
    );
  if (
    kind !== "delivery" ||
    !starts(service) ||
    !delivery?.destination ||
    delivery.revokedAt ||
    delivery.channel !== service
  )
    return false;
  const dest = delivery.destination;
  return (
    normalizeSource(service, dest) === dest &&
    supportsDestination(map, service, dest) &&
    (service !== "email" || dest === owner.email) &&
    (service !== "sms" || dest === owner.phone) &&
    (service !== "telegram" || (!!delivery.botId && delivery.botId === map.telegram_bot_id))
  );
}

const accountSelect = {
  id: true,
  email: true,
  phone: true,
  activatedAt: true,
  methods: { where: { revokedAt: null }, select },
} satisfies Prisma.UserSelect;

export async function usableMethodIds(tx: Tx, userId: string, map?: Settings) {
  const owner = await tx.user.findFirst({
    where: { id: userId, deletedAt: null },
    select: accountSelect,
  });
  if (!owner || owner.id === "system") return [];
  const settings = map ?? (await config(tx));
  const active = await routes(settings, false);
  return owner.methods.filter((m) => usable(owner, m, settings, active)).map((m) => m.id);
}

// Limit the scan to owners of the affected services. Only counts and a keyed
// digest of the operation leave the server, never identifiers or configuration.
async function lostAccess(
  tx: Tx,
  affected: string[],
  before: Settings,
  after: Settings,
  current: Settings,
  proposed: Settings
) {
  if (!affected.some((s) => starts(s) || s === "passkey" || s.startsWith("oidc:"))) return 0;
  let cursor: string | undefined;
  let blocked = 0;
  for (;;) {
    const page: Prisma.UserGetPayload<{ select: typeof accountSelect }>[] = await tx.user.findMany({
      where: {
        id: { not: "system", gt: cursor },
        deletedAt: null,
        OR: [
          { activatedAt: { not: null } },
          { role: { not: "GUEST" } },
          { events: { some: {} } },
          { coHostedEvents: { some: {} } },
          { rsvps: { some: {} } },
          { notificationConnections: { some: { revokedAt: null } } },
        ],
        methods: { some: { service: { in: affected }, revokedAt: null } },
      },
      select: accountSelect,
      orderBy: { id: "asc" },
      take: 250,
    });
    for (const owner of page) {
      if (
        owner.methods.some((m) => usable(owner, m, before, current)) &&
        !owner.methods.some((m) => usable(owner, m, after, proposed))
      )
        blocked++;
    }
    if (page.length < 250) break;
    cursor = page[page.length - 1].id;
  }
  return blocked;
}

export async function countDisabled(tx: Tx, affected: string[]) {
  const map = await config(tx);
  const current = await routes(map, false);
  const proposed = { ...current };
  for (const key of affected) delete proposed[key];
  return lostAccess(tx, affected, map, map, current, proposed);
}

async function evaluate(tx: Tx, before: Settings, after: Settings) {
  const current = await routes(before);
  const proposed = await routes(after);
  const changed = Object.keys(current)
    .filter((key) => current[key] !== proposed[key])
    .sort();
  if (
    before.telegram_bot_id !== after.telegram_bot_id &&
    current["oidc:telegram"] &&
    !changed.includes("oidc:telegram")
  )
    changed.push("oidc:telegram");
  const blocked = await lostAccess(tx, changed, before, after, current, proposed);
  const sorted = (settings: Settings) =>
    JSON.stringify(
      Object.keys(settings)
        .sort()
        .map((key) => [key, settings[key]])
    );
  const revision = configDigest(
    "config-preview",
    sorted(before),
    sorted(current),
    sorted(proposed),
    String(blocked)
  );
  return { changed, blocked, revision };
}
export async function previewAuthChange(tx: Tx, before: Settings, after: Settings) {
  const { blocked, revision } = await evaluate(tx, before, after);
  return { blocked, revision };
}

// The caller holds the exclusive configuration lock, has re-read before and
// bound any supplied input to its confirmation. No network I/O under this lock.
export async function applyAuthChange(
  tx: Tx,
  before: Settings,
  after: Settings,
  expectedRevision: string
) {
  const { blocked, revision, changed } = await evaluate(tx, before, after);
  if (revision !== expectedRevision) throw new Error("Stale sign-in settings");
  if (blocked) throw new Error("Sign-in required");
  await retireProofs(tx, changed);
}

async function liveSession(tx: Tx, userId: string, sessionId: string) {
  const session = await tx.session.findFirst({
    where: {
      id: sessionId,
      userId,
      expiresAt: { gt: new Date() },
      user: { deletedAt: null, deletionScheduledAt: null },
      method: { userId, revokedAt: null, verifiedAt: { not: null } },
    },
  });
  if (!session?.methodId || userId === "system") throw new Error("Session required");
  return session;
}

export async function requireLiveSession(tx: Tx, userId: string, sessionId: string) {
  await lockAccount(tx, userId);
  return liveSession(tx, userId, sessionId);
}

export async function requireRecentSession(tx: Tx, userId: string, sessionId: string) {
  await lockAccount(tx, userId);
  const session = await liveSession(tx, userId, sessionId);
  if (Date.now() - session.authenticatedAt.getTime() > recentMs)
    throw new Error("Identity check required");
  return session;
}

async function verifiedMethod(tx: Tx, userId: string, methodId: string) {
  await tx.signInMethod.findFirstOrThrow({
    where: {
      id: methodId,
      userId,
      revokedAt: null,
      verifiedAt: { not: null },
      user: { deletedAt: null, id: { not: "system" } },
    },
    select: { id: true },
  });
}
export async function markIdentityCheck(
  tx: Tx,
  userId: string,
  sessionId: string,
  methodId: string
) {
  await liveSession(tx, userId, sessionId);
  await verifiedMethod(tx, userId, methodId);
  await tx.session.update({
    where: { id: sessionId },
    data: { methodId, authenticatedAt: new Date() },
  });
  await tx.authFailure.updateMany({
    where: { key: digest("account", userId) },
    data: { consecutive: 0 },
  });
}

// Callers verify their specific challenge and lock the account before completion.
// Neither provider claims nor passkey labels prove an RSVP or an email address.
export async function completeMethodLogin(tx: Tx, userId: string, methodId: string) {
  await verifiedMethod(tx, userId, methodId);
  await tx.user.updateMany({
    where: { id: userId, activatedAt: null },
    data: { activatedAt: new Date() },
  });
  await tx.authFailure.updateMany({
    where: { key: digest("account", userId) },
    data: { consecutive: 0 },
  });
  await tx.magicToken.updateMany({
    where: { userId, type: "LOGIN", used: false },
    data: { used: true, usedAt: new Date() },
  });
  return newSession(tx, userId, methodId);
}

export async function completeMethodChange(
  tx: Tx,
  userId: string,
  methodId: string,
  authenticatedAt = new Date()
) {
  await verifiedMethod(tx, userId, methodId);
  await tx.session.deleteMany({ where: { userId } });
  await tx.magicToken.updateMany({
    where: { userId, used: false },
    data: { used: true, usedAt: new Date() },
  });
  await tx.authTransaction.deleteMany({ where: { userId } });
  await tx.welcomeReference.deleteMany({ where: { userId } });
  return newSession(tx, userId, methodId, authenticatedAt);
}
