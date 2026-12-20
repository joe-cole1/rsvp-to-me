import type { Prisma } from "@/app/generated/prisma/client";
import { db } from "../db";
import { configDigest, encryptConfig } from "../crypto";
import {
  normalizeLoginSource,
  resolveEffectiveAuthRoutesSync,
  resolveAppriseConfigSync,
  validateGateway,
  isValidAppriseEmailFrom,
} from "../delivery-policy.cjs";
import { lockLoginConfig, retireProofs } from "../login-controls";
import { retireChangedAccountConnection } from "../notifications/lifecycle";
import { logger } from "../logger";
import { createHmac } from "node:crypto";
import { getConfigEncryptionSecret } from "../crypto";
import { currentGeneration } from "./grant";

type Tx = Prisma.TransactionClient;
type Settings = Record<string, string>;
export type Proposal = {
  id: string;
  email: string;
  previous: string | null;
  changes: Settings;
  revision: string;
  provider: "smtp" | "cloudflare_api" | "apprise";
  upgrade: boolean;
};

export async function administrators(tx: Tx = db) {
  // Both the last supported upgrade floor and the current schema.
  return tx.$queryRaw<{ id: string; email: string | null; name: string | null }[]>`
 SELECT id,email,name FROM "User" u WHERE role='ADMIN' AND id<>'system'
 AND to_jsonb(u)->>'deletedAt' IS NULL
 AND NOT (email IS NULL AND phone IS NULL AND name IS NOT DISTINCT FROM 'Deleted User')
 ORDER BY id`;
}

export async function settings(tx: Tx = db): Promise<Settings> {
  return Object.fromEntries(
    (await tx.systemConfig.findMany({ orderBy: { key: "asc" } })).map((r) => [r.key, r.value])
  );
}

export function replacement(form: URLSearchParams, map: Settings): Settings {
  const field = (key: string) => form.get(key)?.trim() || "";
  const provider = field("provider");
  if (provider === "keep") return {};
  const from = field("from");
  if (!isValidAppriseEmailFrom(from)) throw Error("sender");
  const changes: Settings = { email_provider: provider, email_from: from };
  if (provider === "smtp") {
    const host = field("host"),
      port = Number(field("port")),
      user = field("user"),
      pass = form.get("pass") ?? "";
    if (
      !host ||
      /[\s\/\\@]/.test(host) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      Boolean(user) !== Boolean(pass)
    )
      throw Error("smtp");
    Object.assign(changes, {
      smtp_host: host,
      smtp_port: String(port),
      smtp_secure: field("secure") === "true" ? "true" : "false",
      smtp_auth_mode: user ? "credentials" : "none",
      smtp_user: user,
      smtp_pass: pass ? encryptConfig(pass) : "",
    });
  } else if (provider === "cloudflare_api") {
    if (!field("token") || !field("account")) throw Error("credentials");
    changes.cloudflare_account_id = field("account");
    changes.cloudflare_api_token = encryptConfig(field("token"));
  } else if (provider === "apprise") {
    // Reusing the installed sidecar keeps SMS, bots and personal gateways intact.
    const server = resolveAppriseConfigSync(map);
    const raw = field("gateway");
    if (server.status !== "configured" || !validateGateway("email", raw)) throw Error("gateway");
    changes.apprise_email_url = encryptConfig(
      JSON.stringify({ server: server.url, channel: "email", raw })
    );
  } else throw Error("provider");
  return changes;
}

export async function preview(
  tx: Tx,
  id: string,
  email: string,
  changes: Settings,
  upgrade: boolean
) {
  const admin = (await administrators(tx)).find((a) => a.id === id);
  const destination = normalizeLoginSource("email", email);
  if (!admin || !destination || destination.length > 100) throw Error("account");
  const collision =
    await tx.$queryRaw`SELECT 1 FROM "User" WHERE id<>${id} AND lower(btrim(email))=${destination} LIMIT 1`;
  if ((collision as unknown[]).length) throw Error("occupied");
  const before = await settings(tx);
  const map = { ...before, ...changes };
  const policy = { mode: upgrade ? ("readiness" as const) : ("runtime" as const) };
  const { routes, details } = resolveEffectiveAuthRoutesSync(map, process.env, policy);
  const provider = details.emailSelection.provider;
  if (
    !routes.email ||
    (provider !== "smtp" && provider !== "cloudflare_api" && provider !== "apprise")
  )
    throw Error("unavailable");
  const [{ modern, transactions }] = await tx.$queryRaw<
    { modern: boolean; transactions: boolean }[]
  >`
 SELECT to_regclass('"SignInMethod"') IS NOT NULL AS modern,to_regclass('"AuthTransaction"') IS NOT NULL AS transactions`;
  if ((upgrade && modern) || (!upgrade && !transactions)) throw Error("schema");
  const method = modern
    ? await tx.signInMethod.findFirst({
        where: { userId: id, service: "email", revokedAt: null },
        select: { id: true, verifiedAt: true, delivery: { select: { destination: true } } },
      })
    : null;
  if (
    modern &&
    (await tx.accountLoginIdentity.findFirst({
      where: { channel: "email", destination, revokedAt: null, method: { userId: { not: id } } },
      select: { id: true },
    }))
  )
    throw Error("occupied");
  const revision = configDigest(
    "recovery-v1",
    JSON.stringify([
      admin,
      method,
      modern,
      transactions,
      before,
      changes,
      routes.email,
      destination,
      upgrade,
    ])
  );
  const proposal: Proposal = {
    id,
    email: destination,
    previous: admin.email,
    changes,
    revision,
    provider,
    upgrade,
  };
  return { proposal, details, modern, transactions, method, before };
}

export async function commitRepair(
  p: Proposal,
  expires: number,
  generation: string,
  issuer?: string
) {
  await db.$transaction(
    async (tx) => {
      await lockLoginConfig(tx);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"profile:" + p.id},0))`;
      await tx.$executeRaw`SELECT id FROM "User" WHERE id=${p.id} FOR UPDATE`;
      await tx.$executeRaw`LOCK TABLE "SystemConfig" IN SHARE ROW EXCLUSIVE MODE`;
      const { proposal, modern, transactions, method, before } = await preview(
        tx,
        p.id,
        p.email,
        p.changes,
        p.upgrade
      );
      if (
        expires <= Date.now() ||
        proposal.revision !== p.revision ||
        !currentGeneration(generation)
      )
        throw Error("stale");
      // A saved code carries its owner's authority, which can end mid-recovery.
      // Role changes and deletion wait for the configuration lock held here.
      if (
        issuer &&
        !(await tx.user.findFirst({
          where: { id: issuer, role: "ADMIN", deletedAt: null, deletionScheduledAt: null },
          select: { id: true },
        }))
      )
        throw Error("stale");
      const now = new Date();
      if (modern) {
        const old = resolveEffectiveAuthRoutesSync(before, process.env, {
          mode: "runtime",
        }).routes.email;
        const next = resolveEffectiveAuthRoutesSync({ ...before, ...p.changes }, process.env).routes
          .email;
        if (old && JSON.stringify(old) !== JSON.stringify(next)) await retireProofs(tx, ["email"]);
        if (method && method.delivery?.destination !== p.email) {
          await tx.signInMethod.update({ where: { id: method.id }, data: { revokedAt: now } });
          await retireChangedAccountConnection(
            p.id,
            "email",
            method.delivery?.destination ?? null,
            tx
          );
        }
        if (!method || method.delivery?.destination !== p.email) {
          await tx.signInMethod.create({
            data: {
              userId: p.id,
              service: "email",
              verifiedAt: now,
              delivery: { create: { channel: "email", destination: p.email } },
            },
            select: { id: true },
          });
        } else
          await tx.signInMethod.update({ where: { id: method.id }, data: { verifiedAt: now } });
        await tx.user.updateMany({
          where: { id: p.id, activatedAt: null },
          data: { activatedAt: now },
        });
        await tx.welcomeReference.deleteMany({ where: { userId: p.id } });
        if (transactions) await tx.authTransaction.deleteMany({ where: { userId: p.id } });
        const key = createHmac("sha256", getConfigEncryptionSecret())
          .update(JSON.stringify(["auth:v3", "account", p.id]))
          .digest("hex");
        await tx.authFailure.updateMany({ where: { key }, data: { consecutive: 0 } });
      }
      // A repaired account starts clean. The table is missing before migrations.
      const [{ codes }] = await tx.$queryRaw<{ codes: boolean }[]>`
        SELECT to_regclass('"AdminRecoveryCode"') IS NOT NULL AS codes`;
      if (codes) await tx.adminRecoveryCode.deleteMany({ where: { userId: p.id, usedAt: null } });
      await tx.session.deleteMany({ where: { userId: p.id } });
      await tx.magicToken.deleteMany({ where: { userId: p.id } });
      await tx.user.updateMany({ where: { id: p.id }, data: { email: p.email } });
      for (const [key, value] of Object.entries(p.changes))
        await tx.systemConfig.upsert({ where: { key }, create: { key, value }, update: { value } });
    },
    { timeout: 15000 }
  );
  logger.warn("admin.recovery.completed", {
    account: configDigest("recovery-audit", p.id),
    addressChanged: p.previous !== p.email,
    provider: p.provider,
    upgrade: p.upgrade,
    proof: issuer ? "saved" : "server",
  });
}
