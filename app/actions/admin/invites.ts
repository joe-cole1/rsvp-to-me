"use server";

import { revalidatePath } from "next/cache";
import { getRequestTranslator } from "@/i18n/server";
import { assertAdmin } from "@/lib/auth-guards";
import { db } from "@/lib/db";

export async function getInviteCodes() {
  await assertAdmin();

  return db.hostInviteCode.findMany({
    orderBy: { createdAt: "desc" },
  });
}

export async function createInviteCode(data: {
  code: string;
  maxUses?: number | null;
  expiresAt?: Date | null;
  note?: string | null;
}) {
  const tr = await getRequestTranslator();

  await assertAdmin();

  const code = data.code.trim();
  if (!code) throw new Error(tr("Ui.Errors.Admin.inviteCodeCannotBeEmpty"));

  const existing = await db.hostInviteCode.findUnique({ where: { code } });
  if (existing) throw new Error(tr("Ui.Errors.Admin.anInviteCodeWithThisTextAlreadyExists"));

  const newCode = await db.hostInviteCode.create({
    data: {
      code,
      maxUses: data.maxUses ?? null,
      expiresAt: data.expiresAt ?? null,
      note: data.note ?? null,
    },
  });

  revalidatePath("/admin");
  return { success: true, code: newCode };
}

export async function revokeInviteCode(id: string) {
  await assertAdmin();

  await db.hostInviteCode.delete({ where: { id } });

  revalidatePath("/admin");
  return { success: true };
}
