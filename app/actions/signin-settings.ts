"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { assertAdmin } from "@/lib/auth-guards";
import { db } from "@/lib/db";
import { lockLoginConfig } from "@/lib/login-controls";
import { configDigest } from "@/lib/crypto";
import { config } from "@/lib/login-methods";
import { applyAuthChange, previewAuthChange } from "@/lib/method-policy";
import {
  discoverProvider,
  passkeyOrigin,
  providerFields,
  providerIds,
  providerInput,
  providerPatch,
  resolveProvider,
} from "@/lib/oidc-config";
import { rateLimit } from "@/lib/rateLimit";

const change = z.union([
  providerInput,
  z.strictObject({ id: z.literal("passkey"), enabled: z.boolean() }),
]);
type Change = z.infer<typeof change>;
type Settings = Record<string, string>;

function version(map: Settings, id: Change["id"]) {
  const keys = Object.keys(map)
    .filter((k) =>
      id === "passkey"
        ? k === "passkeys_enabled"
        : k.startsWith("oidc_" + id + "_") || (id === "telegram" && k === "telegram_bot_id")
    )
    .sort();
  return configDigest("signin-version", id, JSON.stringify(keys.map((key) => [key, map[key]])));
}

function summary(map: Settings) {
  return {
    rpID: passkeyOrigin({ ...map, passkeys_enabled: "true" })?.rpID,
    passkeys: !!passkeyOrigin(map),
    version: version(map, "passkey"),
    providers: providerIds.map((id) => ({
      ...providerFields(id, map),
      version: version(map, id),
      available: !!resolveProvider(id, map),
    })),
  };
}
export async function loadSignInSettings() {
  await assertAdmin();
  return summary(await config());
}

export async function testSignInProvider(raw: unknown) {
  const admin = await assertAdmin();
  try {
    if (!(await rateLimit("oidc:test:" + admin.userId, 10, 600)).success) return false;
    const before = await config();
    const op = providerInput.parse(raw);
    const provider = resolveProvider(op.id, {
      ...before,
      ...providerPatch({ ...op, enabled: true }, before),
    });
    if (!provider) return false;
    await discoverProvider(provider, true);
    return true;
  } catch {
    return false;
  }
}

// Never send ciphertext, endpoint responses or raw provider errors back to the browser.
export async function changeSignInSettings(raw: unknown, expected: string, confirmation?: string) {
  const admin = await assertAdmin();
  try {
    const op = change.parse(raw);
    const result = await db.$transaction(async (tx) => {
      await lockLoginConfig(tx);
      if (
        !admin.sessionId ||
        !(await tx.session.findFirst({
          where: {
            id: admin.sessionId,
            userId: admin.userId,
            expiresAt: { gt: new Date() },
            user: { role: "ADMIN", deletedAt: null, deletionScheduledAt: null },
          },
          select: { id: true },
        }))
      )
        throw new Error("Session expired");
      const before = await config(tx);
      if (version(before, op.id) !== expected) return { state: "stale" } as const;
      const patch =
        op.id === "passkey" ? { passkeys_enabled: String(op.enabled) } : providerPatch(op, before);
      const after = { ...before, ...patch };
      if (op.id === "passkey" && op.enabled && !passkeyOrigin(after))
        return { state: "invalid" } as const;
      const { blocked, revision } = await previewAuthChange(tx, before, after);
      const token = configDigest("signin-confirm", admin.sessionId, revision, JSON.stringify(op));
      if (!confirmation || blocked) return { state: "preview", blocked, token } as const;
      if (confirmation !== token) return { state: "stale" } as const;
      await applyAuthChange(tx, before, after, revision);
      if (
        op.id !== "passkey" &&
        resolveProvider(op.id, before)?.revision !== resolveProvider(op.id, after)?.revision
      ) {
        await tx.authTransaction.deleteMany({ where: { provider: op.id } });
      }
      for (const [key, value] of Object.entries(patch)) {
        await tx.systemConfig.upsert({ where: { key }, create: { key, value }, update: { value } });
      }
      return { state: "saved", settings: summary(after) } as const;
    });
    if (result.state === "saved") revalidatePath("/admin");
    return result;
  } catch {
    return { state: "invalid" } as const;
  }
}
