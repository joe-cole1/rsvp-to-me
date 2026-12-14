import { resolveEffectiveEmailProvider, resolveEffectiveSmsProvider } from "./delivery-policy.cjs";
import { gatewayKey, type Gateway } from "./apprise/gateways";
import { db } from "./db";
import { config, services, starts, type Tx } from "./login-methods";
import { loginServices } from "./notifications/channels";

export const personalServices = loginServices.filter((k) => !starts(k));
export async function lockLoginConfig(tx: Tx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('telegram:bot-config',0))`;
}

// A stored gateway need not be the selected transport. An individual removal
// also cannot remove a route configured solely through the environment.
export async function appriseRoutes(tx: Tx = db, gateway?: Gateway) {
  const map = await config(tx);
  const routes = [
    "telegram",
    "signal",
    ...personalServices,
    ...(resolveEffectiveSmsProvider(map, process.env).provider === "apprise" ? ["sms"] : []),
    ...(resolveEffectiveEmailProvider(map, process.env).provider === "apprise" ? ["email"] : []),
  ];
  if (!gateway) return routes;
  return map[gatewayKey(gateway)] && routes.includes(gateway) ? [gateway] : [];
}
export async function disableApprise(tx: Tx) {
  await lockLoginConfig(tx);
  await disable(tx, await appriseRoutes(tx));
}
export async function lockoutCount(affected: string[], tx: Tx = db) {
  if (!affected.length) return 0;
  const { countDisabled } = await import("./method-policy");
  return countDisabled(tx, affected);
}
export async function disable(tx: Tx, affected: string[], replace = false) {
  if (!affected.length) return;
  await lockLoginConfig(tx);
  if (await lockoutCount(affected, tx)) throw new Error("Sign-in required");
  await retireProofs(tx, affected);
  if (replace) {
    await tx.signInMethod.deleteMany({ where: { kind: "federated", service: { in: affected } } });
    await tx.signInMethod.updateMany({
      where: { revokedAt: null, service: { in: affected } },
      data: { revokedAt: new Date() },
    });
  }
}

export async function retireProofs(tx: Tx, affected: string[]) {
  if (!affected.length) return;
  const providers = affected.filter((s) => s.startsWith("oidc:")).map((s) => s.slice(5));
  if (affected.includes("passkey")) providers.push("passkey");
  if (providers.length)
    await tx.authTransaction.deleteMany({ where: { provider: { in: providers } } });
  // A different delivery service can depend on this source or identity check.
  // Retire those proofs too, even if the operator immediately re-enables it.
  await tx.$executeRaw`
    DELETE FROM "MagicToken" t WHERE NOT t.used AND (
      EXISTS (SELECT 1 FROM "AuthFlow" f WHERE f.id=t."flowId" AND f.source=ANY(${affected}::text[]))
      OR CASE WHEN t.type IN ('IDENTITY_CHECK','METHOD_CHANGE') THEN (
        t.metadata::jsonb->>'service'=ANY(${affected}::text[])
        OR EXISTS (SELECT 1 FROM "SignInMethod" m WHERE m.id=t.metadata::jsonb->>'authority'
                   AND m.service=ANY(${affected}::text[]))
      ) ELSE false END
    )`;
  await tx.magicToken.deleteMany({ where: { channel: { in: affected }, used: false } });
}
export async function setLoginConfig(key: string, value: string, affected: string[]) {
  return db.$transaction(async (tx) => {
    await lockLoginConfig(tx);
    if (value === "false") await disable(tx, affected);
    else if (key.endsWith("_login")) {
      const enabled = await services({ ...(await config(tx)), [key]: value });
      if (!affected.some((s) => enabled.some((k) => k === s)))
        throw new Error("Missing configuration");
    }
    await tx.systemConfig.upsert({ where: { key }, create: { key, value }, update: { value } });
    return true;
  });
}
