import { randomBytes, createHash, createHmac, randomUUID } from "node:crypto";
import type { Pool } from "pg";
export function proofHash(...parts: string[]) {
  const secret = process.env.ENCRYPTION_KEY || process.env.SESSION_SECRET;
  if (!secret) throw new Error("Missing test key");
  return createHmac("sha256", secret)
    .update(JSON.stringify(["auth:v3", ...parts]))
    .digest("hex");
}
export async function seedLoginProof(pool: Pool, userId: string) {
  const raw = randomBytes(32).toString("hex");
  const flow = randomBytes(24).toString("hex");
  const id = randomUUID();
  const {
    rows: [identity],
  } = await pool.query(
    'SELECT m.id,d.destination FROM "SignInMethod" m JOIN "AccountLoginIdentity" d ON d.id=m.id WHERE m."userId"=$1 AND m.service=$2 AND m."revokedAt" IS NULL',
    [userId, "email"]
  );
  await pool.query(
    `INSERT INTO "AuthFlow" (id,source,target,"identifierHash","tokenId","expiresAt") VALUES ($1,'email','email',$2,$3,now()+interval '15 minutes')`,
    [flow, proofHash("email", identity.destination), id]
  );
  await pool.query(
    `INSERT INTO "MagicToken"(id,"userId",token,"expiresAt","methodId",channel,destination,"flowId") VALUES ($1,$2,$3,now()+interval '15 minutes',$4,'email',$5,$6)`,
    [
      id,
      userId,
      createHash("sha256").update(raw).digest("hex"),
      identity.id,
      identity.destination,
      flow,
    ]
  );
  return raw;
}
