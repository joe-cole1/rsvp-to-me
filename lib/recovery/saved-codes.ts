import "server-only";
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@/app/generated/prisma/client";
import { getInstallationLocale } from "@/i18n/installation";
import { resolveLocale } from "@/i18n/config";
import { authRateKey } from "../auth-rate-key";
import { getClientIp, isTrustedIpConfigured } from "../clientIp";
import { configDigest, getConfigEncryptionSecret } from "../crypto";
import { db } from "../db";
import { logger, safeErrorFields } from "../logger";
import { enqueue } from "../login-delivery";
import { binding, lockAccount, type Tx } from "../login-methods";
import { rateLimit } from "../rateLimit";
import type { SavedCodes } from "./flow";

// Codes an administrator saves in advance (ADR 0011). One code replaces the
// server code and opens the recovery wizard, so treat it as an administrator
// credential. The paused upgrade listener never loads this module.
export const codesPerSet = 5;
const length = 28; // 140 random bits
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const dayMs = 24 * 60 * 60 * 1000;

function keyed(...data: string[]) {
  return createHmac("sha256", getConfigEncryptionSecret())
    .update(JSON.stringify(["admin-recovery-codes:v1", ...data]))
    .digest("hex");
}
export function hashSavedCode(code: string) {
  return keyed("code", code);
}
function generate() {
  // 32 symbols divide a byte evenly, so every symbol is equally likely.
  const code = Array.from(randomBytes(length), (byte) => alphabet[byte & 31]).join("");
  return code.match(/.{4}/g)!.join("-");
}
// Server codes have 24 characters, so the two kinds can share one field. Forgive
// spacing, case and the letters this alphabet leaves out.
export function parseSavedCode(text: string) {
  const code = text.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return code.length === length && [...code].every((c) => alphabet.includes(c)) ? code : null;
}

// Restoring a dump recreates the table in the same or another database, which
// changes these identifiers and ends every code in the dump, including spent ones.
// A volume snapshot keeps them: the guide asks for a new set after any restore.
async function installation(tx: Tx) {
  const [{ allowed }] = await tx.$queryRaw<{ allowed: boolean }[]>`
    SELECT has_function_privilege('pg_control_system()', 'execute') AS allowed`;
  const cluster = allowed
    ? (
        await tx.$queryRaw<
          { id: string }[]
        >`SELECT system_identifier::text AS id FROM pg_control_system()`
      )[0].id
    : "";
  const [row] = await tx.$queryRaw<{ database: string; relation: string }[]>`
    SELECT oid::text AS database, '"AdminRecoveryCode"'::regclass::oid::text AS relation
    FROM pg_database WHERE datname = current_database()`;
  return keyed("installation", cluster, row.database, row.relation);
}
const administrator = {
  role: "ADMIN",
  deletedAt: null,
  deletionScheduledAt: null,
  id: { not: "system" },
} satisfies Prisma.UserWhereInput;
const usable = (place: string) =>
  ({
    installation: place,
    confirmedAt: { not: null },
    usedAt: null,
    user: administrator,
  }) satisfies Prisma.AdminRecoveryCodeWhereInput;

// The caller holds the account lock and has checked the session. The new set does
// nothing until confirmSet, so an abandoned page leaves the previous set working.
export async function createSet(tx: Tx, userId: string) {
  await tx.user.findFirstOrThrow({ where: { AND: [{ id: userId }, administrator] } });
  await tx.adminRecoveryCode.deleteMany({ where: { userId, confirmedAt: null } });
  const setId = randomUUID();
  const place = await installation(tx);
  const codes = Array.from({ length: codesPerSet }, generate);
  await tx.adminRecoveryCode.createMany({
    data: codes.map((code) => ({
      userId,
      setId,
      installation: place,
      hash: hashSavedCode(parseSavedCode(code)!),
    })),
  });
  return { setId, codes };
}
// Null means this set can never work. "active" answers a retry after a lost
// response; it changes nothing and brings no spent code back.
export async function confirmSet(
  tx: Tx,
  userId: string,
  setId: string
): Promise<"confirmed" | "active" | null> {
  await tx.user.findFirstOrThrow({ where: { AND: [{ id: userId }, administrator] } });
  const place = await installation(tx);
  const { count } = await tx.adminRecoveryCode.updateMany({
    where: {
      userId,
      setId,
      confirmedAt: null,
      installation: place,
      createdAt: { gt: new Date(Date.now() - dayMs) },
    },
    data: { confirmedAt: new Date() },
  });
  if (!count) {
    const active = await tx.adminRecoveryCode.count({ where: { ...usable(place), userId, setId } });
    return active ? "active" : null;
  }
  // Used rows stay as a short-lived record for Admin → Overview.
  await tx.adminRecoveryCode.deleteMany({
    where: { userId, usedAt: null, setId: { not: setId } },
  });
  return "confirmed";
}

export async function savedCodeStatus(userId: string) {
  const where = usable(await installation(db));
  const [own, admins, covered, last] = await Promise.all([
    db.adminRecoveryCode.aggregate({
      where: { ...where, userId },
      _count: true,
      _max: { createdAt: true },
    }),
    db.user.count({ where: administrator }),
    db.user.count({ where: { AND: [administrator, { recoveryCodes: { some: where } }] } }),
    db.adminRecoveryCode.findFirst({
      where: { usedAt: { gt: new Date(Date.now() - 30 * dayMs) } },
      orderBy: { usedAt: "desc" },
      select: { usedAt: true },
    }),
  ]);
  return {
    remaining: own._count,
    total: codesPerSet,
    createdAt: own._max.createdAt,
    admins,
    covered,
    lastUsedAt: last?.usedAt ?? null,
  };
}
export type SavedCodeStatus = Awaited<ReturnType<typeof savedCodeStatus>>;

// Recovery often starts because delivery is broken, so a notice can fail here.
// Admin → Overview shows the use as well. A notice never blocks recovery.
async function notifyAdministrators() {
  try {
    const fallback = await getInstallationLocale();
    const admins = await db.user.findMany({
      where: { role: "ADMIN", deletedAt: null, id: { not: "system" } },
      select: {
        id: true,
        preferredLocale: true,
        methods: {
          where: { kind: "delivery", verifiedAt: { not: null }, revokedAt: null },
          select: { delivery: true },
        },
      },
    });
    for (const { id, preferredLocale, methods } of admins)
      for (const { delivery } of methods)
        if (delivery && !delivery.revokedAt)
          enqueue({
            userId: id,
            target: binding(delivery),
            locale: resolveLocale(preferredLocale, fallback),
            notice: "recoveryUsed",
          });
  } catch (err) {
    logger.warn("admin.recovery.notice_failed", safeErrorFields(err));
  }
}

async function redeem(code: string) {
  const expected = Buffer.from(hashSavedCode(code), "hex");
  const where = usable(await installation(db));
  const rows = await db.adminRecoveryCode.findMany({
    where,
    select: { id: true, userId: true, hash: true },
  });
  // Compare every active hash in constant time and never stop early.
  let match: (typeof rows)[number] | undefined;
  for (const row of rows) if (timingSafeEqual(Buffer.from(row.hash, "hex"), expected)) match = row;
  if (!match) return null;
  const { id, userId } = match;
  const remaining = await db.$transaction(async (tx) => {
    // Serializes with another use, replacement, role changes and deletion.
    await lockAccount(tx, userId);
    const { count } = await tx.adminRecoveryCode.updateMany({
      where: { ...where, id },
      data: { usedAt: new Date() },
    });
    return count === 1 ? tx.adminRecoveryCode.count({ where: { ...where, userId } }) : null;
  });
  if (remaining === null) return null;
  logger.warn("admin.recovery.code_used", {
    account: configDigest("recovery-audit", userId),
    remaining,
  });
  await notifyAdministrators();
  return userId;
}

export const savedCodes: SavedCodes = {
  parse: parseSavedCode,
  // Without a trusted header every visitor shares one address. The wizard's
  // site-wide limit still applies.
  async allowed() {
    if (!isTrustedIpConfigured()) return true;
    const key = authRateKey("ip", "recovery-code", await getClientIp());
    return (await rateLimit(key, 10, 900)).success;
  },
  redeem,
  completed: notifyAdministrators,
};
