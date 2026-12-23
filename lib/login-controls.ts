import { db } from "./db";
import { type Tx } from "./login-methods";
import type { AccessImpact } from "./method-policy";

export async function lockLoginConfig(tx: Tx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('telegram:bot-config',0))`;
}

export async function lockoutCount(affected: string[], tx: Tx = db): Promise<AccessImpact> {
  if (!affected.length) return { administrators: 0, others: 0 };
  const { countDisabled } = await import("./method-policy");
  return countDisabled(tx, affected);
}
/** Callers have already had the loss for everyone else confirmed. */
export async function disable(tx: Tx, affected: string[], replace = false) {
  if (!affected.length) return;
  await lockLoginConfig(tx);
  if ((await lockoutCount(affected, tx)).administrators) throw new Error("Sign-in required");
  await retireProofs(tx, affected);
  if (replace) {
    await tx.signInMethod.updateMany({
      where: { revokedAt: null, service: { in: affected } },
      data: { revokedAt: new Date() },
    });
  }
}

export async function retireProofs(tx: Tx, affected: string[]) {
  if (!affected.length) return;
  if (affected.includes("passkey"))
    await tx.authTransaction.deleteMany({ where: { provider: "passkey" } });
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
