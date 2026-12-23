"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { lockAndRecheckAdmin } from "@/app/actions/admin/session";
import { assertAdmin } from "@/lib/auth-guards";
import { db } from "@/lib/db";
import { configDigest } from "@/lib/crypto";
import { config } from "@/lib/login-methods";
import { applyAuthChange, previewAuthChange } from "@/lib/method-policy";
import { passkeyOrigin } from "@/lib/passkey-origin";

const change = z.strictObject({ id: z.literal("passkey"), enabled: z.boolean() });
type Settings = Record<string, string>;

function version(map: Settings) {
  return configDigest("signin-version", map.passkeys_enabled ?? "");
}

function summary(map: Settings) {
  return {
    rpID: passkeyOrigin({ ...map, passkeys_enabled: "true" })?.rpID,
    passkeys: !!passkeyOrigin(map),
    version: version(map),
  };
}
export async function loadSignInSettings() {
  await assertAdmin();
  return summary(await config());
}

export async function changeSignInSettings(raw: unknown, expected: string, confirmation?: string) {
  const admin = await assertAdmin();
  try {
    const op = change.parse(raw);
    const result = await db.$transaction(async (tx) => {
      if (!(await lockAndRecheckAdmin(tx, admin))) throw new Error("Session expired");
      const before = await config(tx);
      if (version(before) !== expected) return { state: "stale" } as const;
      const patch = { passkeys_enabled: String(op.enabled) };
      const after = { ...before, ...patch };
      if (op.enabled && !passkeyOrigin(after)) return { state: "invalid" } as const;
      const { blocked, affected, revision } = await previewAuthChange(tx, before, after);
      const token = configDigest("signin-confirm", admin.sessionId, revision, JSON.stringify(op));
      if (!confirmation || blocked) return { state: "preview", blocked, affected, token } as const;
      if (confirmation !== token) return { state: "stale" } as const;
      await applyAuthChange(tx, before, after, revision);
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
