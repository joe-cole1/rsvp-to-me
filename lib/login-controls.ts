import { db } from "./db";
import { type Tx } from "./login-methods";

export async function lockLoginConfig(tx: Tx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('telegram:bot-config',0))`;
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
