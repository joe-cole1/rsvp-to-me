import "server-only";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { db } from "./db";
import { binding, config, lockAccount, type Tx } from "./login-methods";
import {
  completeMethodChange,
  completeMethodLogin,
  markIdentityCheck,
  requireRecentSession,
} from "./method-policy";
import { passkeyOrigin } from "./passkey-origin";
import { logger } from "./logger";

export const passkeyLifetimeMs = 5 * 60 * 1000;
export const passkeyRequest = z
  .strictObject({
    purpose: z.enum(["login", "enroll", "check"]),
    methodId: z.string().min(1).max(128).optional(),
  })
  .refine((input) => input.purpose === "check" || input.methodId === undefined);
type Request = z.infer<typeof passkeyRequest>;
type Owner = { userId: string; sessionId: string } | null;

const encoded = z
  .string()
  .min(1)
  .max(65536)
  .regex(/^[A-Za-z0-9_-]+$/);
const credential = z.object({
  id: encoded.max(1364),
  rawId: encoded.max(1364),
  type: z.literal("public-key"),
  clientExtensionResults: z.object({}),
});
const attestation = credential.extend({
  response: z.object({
    clientDataJSON: encoded,
    attestationObject: encoded,
    transports: z.array(z.string().max(32)).max(16).optional(),
  }),
});
const assertion = credential.extend({
  response: z.object({
    clientDataJSON: encoded,
    authenticatorData: encoded,
    signature: encoded,
    userHandle: z.union([encoded.max(86), z.literal("")]).optional(),
  }),
});
const challengeData = z.object({ challenge: encoded, methodId: z.string().optional() });
const active = { kind: "passkey", service: "passkey", revokedAt: null, verifiedAt: { not: null } };

async function relyingParty(tx: Tx, origin: string) {
  const rp = passkeyOrigin(await config(tx));
  if (!rp || rp.origin !== origin) throw new Error("Passkeys unavailable");
  return rp;
}

export async function beginPasskey(
  { purpose, methodId }: Request,
  owner: Owner,
  browserHash: string,
  origin: string
) {
  return db.$transaction(async (tx) => {
    if (purpose !== "login") {
      if (!owner) return null;
      if (purpose === "enroll") {
        await requireRecentSession(tx, owner.userId, owner.sessionId);
      } else {
        await lockAccount(tx, owner.userId);
        await tx.session.findFirstOrThrow({
          where: { id: owner.sessionId, userId: owner.userId, expiresAt: { gt: new Date() } },
        });
      }
    } else {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('telegram:bot-config',0))`;
    }
    const { rpID } = await relyingParty(tx, origin);
    const credentials = owner
      ? await tx.passkey.findMany({
          where: { id: methodId, rpId: rpID, method: { ...active, userId: owner.userId } },
          select: { credentialId: true, transports: true },
        })
      : [];
    const descriptors = credentials.map(({ credentialId, transports }) => ({
      id: credentialId,
      transports,
    }));
    if (purpose === "check" && !descriptors.length) return null;
    const flowId = randomBytes(24).toString("hex");
    async function remember(challenge: string) {
      await tx.authTransaction.create({
        data: {
          id: flowId,
          purpose,
          provider: "passkey",
          browserHash,
          userId: owner?.userId,
          sessionId: owner?.sessionId,
          revision: origin,
          data: JSON.stringify({ challenge, methodId }),
          expiresAt: new Date(Date.now() + passkeyLifetimeMs),
        },
      });
    }
    if (purpose === "enroll" && owner) {
      const user = await tx.user.findUniqueOrThrow({
        where: { id: owner.userId },
        select: { passkeyHandle: true, name: true },
      });
      const options = await generateRegistrationOptions({
        rpID,
        rpName: "RSVP to Me",
        userID: Buffer.from(user.passkeyHandle),
        userName: "RSVP to Me " + user.passkeyHandle.slice(0, 8),
        userDisplayName: user.name?.trim() || "RSVP to Me",
        timeout: passkeyLifetimeMs,
        attestationType: "none",
        excludeCredentials: descriptors,
        authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
      });
      await remember(options.challenge);
      return { purpose, flowId, options } as const;
    }
    const options = await generateAuthenticationOptions({
      rpID,
      timeout: passkeyLifetimeMs,
      userVerification: "preferred",
      allowCredentials: purpose === "check" ? descriptors : undefined,
    });
    await remember(options.challenge);
    return { purpose: "authenticate", flowId, options } as const;
  });
}

export async function finishPasskey(
  flowId: string,
  raw: unknown,
  owner: Owner,
  browserHash: string,
  origin: string,
  defaultName: string
) {
  const flow = await db.authTransaction.findFirst({
    where: {
      id: flowId,
      provider: "passkey",
      browserHash,
      revision: origin,
      expiresAt: { gt: new Date() },
    },
  });
  if (!flow) return null;
  const { purpose } = flow;
  if (
    purpose !== "login" &&
    (!owner || flow.sessionId !== owner.sessionId || flow.userId !== owner.userId)
  )
    return null;
  const { challenge, methodId } = challengeData.parse(JSON.parse(flow.data));
  const { rpID } = await relyingParty(db, origin);
  const expected = {
    expectedChallenge: challenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: false,
  };

  // Verify the signature outside the transaction. Only one request may consume
  // the browser-bound challenge after rechecking mutable state under the lock.
  async function take(tx: Tx) {
    await relyingParty(tx, origin);
    const { count } = await tx.authTransaction.deleteMany({
      where: {
        id: flowId,
        provider: "passkey",
        browserHash,
        revision: origin,
        purpose,
        expiresAt: { gt: new Date() },
      },
    });
    return count === 1;
  }
  if (purpose === "enroll" && owner) {
    const response = attestation.parse(raw);
    const result = await verifyRegistrationResponse({ ...expected, response });
    if (!result.verified) return null;
    const {
      credential: key,
      aaguid,
      credentialDeviceType,
      credentialBackedUp,
    } = result.registrationInfo;
    if (key.id !== response.id) return null;
    return db.$transaction(async (tx) => {
      const { userId, sessionId } = owner;
      await requireRecentSession(tx, userId, sessionId);
      if (!(await take(tx))) return null;
      const number = await tx.signInMethod.count({ where: { userId, kind: "passkey" } });
      const method = await tx.signInMethod.create({
        data: {
          userId,
          kind: "passkey",
          service: "passkey",
          verifiedAt: new Date(),
          passkey: {
            create: {
              credentialId: key.id,
              publicKey: Buffer.from(key.publicKey),
              counter: BigInt(key.counter),
              transports: key.transports ?? [],
              aaguid,
              backupEligible: credentialDeviceType === "multiDevice",
              backedUp: credentialBackedUp,
              name: defaultName + " " + (number + 1),
              rpId: rpID,
            },
          },
        },
      });
      await tx.user.update({ where: { id: userId }, data: { passkeyOfferedAt: new Date() } });
      const notices = await tx.accountLoginIdentity.findMany({
        where: { revokedAt: null, method: { userId, revokedAt: null, verifiedAt: { not: null } } },
      });
      return {
        kind: "enroll",
        session: await completeMethodChange(tx, userId, method.id),
        notices: notices.map(binding),
      } as const;
    });
  }
  if (purpose !== "login" && purpose !== "check") return null;
  const response = assertion.parse(raw);
  const key = await db.passkey.findUnique({
    where: { credentialId: response.id },
    include: { method: { select: { userId: true, user: { select: { passkeyHandle: true } } } } },
  });
  if (!key || key.rpId !== rpID || (methodId && methodId !== key.id)) return null;
  const { userId, user } = key.method;
  if (purpose === "check" && owner?.userId !== userId) return null;
  // Discoverable assertions MUST identify the enrolled user. A named credential
  // check can omit userHandle, but must still match whenever it is supplied.
  const handle = response.response.userHandle;
  if (
    (purpose === "login" || !!handle) &&
    handle !== Buffer.from(user.passkeyHandle).toString("base64url")
  )
    return null;
  const result = await verifyAuthenticationResponse({
    ...expected,
    response,
    credential: {
      id: key.credentialId,
      publicKey: Buffer.from(key.publicKey),
      // Check counter monotonic/anomaly policy transactionally below so single-device
      // regressions log auth.passkey_counter and fail closed under the account lock.
      counter: 0,
    },
  });
  const { newCounter, credentialBackedUp, credentialDeviceType } = result.authenticationInfo;
  if (!result.verified || (credentialDeviceType === "multiDevice") !== key.backupEligible)
    return null;
  return db.$transaction(async (tx) => {
    await lockAccount(tx, userId);
    const current = await tx.passkey.findFirst({
      where: {
        id: key.id,
        credentialId: key.credentialId,
        rpId: rpID,
        method: { ...active, userId, user: { deletedAt: null } },
      },
    });
    if (!current || !(await take(tx))) return null;
    const counter = BigInt(newCounter);
    if (current.counter > BigInt(0) && counter <= current.counter) {
      logger.warn("auth.passkey_counter");
      if (!current.backupEligible) return null;
    }
    await tx.passkey.update({
      where: { id: key.id },
      data: {
        counter: counter > current.counter ? counter : current.counter,
        lastUsedAt: new Date(),
        backedUp: credentialBackedUp,
      },
    });
    if (purpose === "check" && owner) {
      await markIdentityCheck(tx, userId, owner.sessionId, key.id);
      return { kind: "check" } as const;
    }
    return { kind: "login", session: await completeMethodLogin(tx, userId, key.id) } as const;
  });
}
