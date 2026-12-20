"use server";

import { ProfileSettingsSchema } from "@/lib/schemas";
import { getRequestTranslator } from "@/i18n/server";
import { db } from "@/lib/db";
import { withUploadLock, assertUploadExists, releaseUpload } from "@/lib/uploads";
import { getSession, destroySession } from "@/lib/session";
import { getSessionUser } from "@/lib/session-user";
import { scheduleUserDeletion, cancelUserDeletion } from "@/lib/account-deletion";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { assertCaptcha } from "@/lib/captcha";

export async function updateProfileSettings(
  data: {
    name: string;
    avatarUrl?: string | null;
    email?: string;
    phone?: string;
  },
  captchaToken?: string | null
) {
  data = ProfileSettingsSchema.parse(data);
  const t = await getRequestTranslator();
  const sessionUser = await getSessionUser();
  if (!sessionUser) throw new Error(t("Ui.Errors.Profile.unauthorized"));
  await assertCaptcha("profile_edit", captchaToken);

  const user = await db.user.findUnique({ where: { id: sessionUser.id } });
  if (!user) throw new Error(t("Ui.Errors.Profile.userNotFound"));

  // Serialize image assignment with garbage collection. Name-only saves need
  // no file access, and removing an avatar is allowed even if its file is gone.
  if (data.avatarUrl !== undefined) {
    const previous = await withUploadLock(async (tx) => {
      if (data.avatarUrl) await assertUploadExists(data.avatarUrl);
      const current = await tx.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { avatarUrl: true },
      });
      await tx.user.update({
        where: { id: user.id },
        data: { name: data.name, avatarUrl: data.avatarUrl },
      });
      return current.avatarUrl;
    });
    await releaseUpload(previous);
  } else {
    await db.user.update({ where: { id: user.id }, data: { name: data.name } });
  }

  revalidatePath("/profile");
  return { success: true, messages: [] as string[] };
}

export async function getUserProfile() {
  const sessionUser = await getSessionUser();
  if (!sessionUser) return null;

  const user = await db.user.findUnique({
    where: { id: sessionUser.id },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      avatarUrl: true,
      role: true,
      deletionRequestedAt: true,
      deletionScheduledAt: true,
    },
  });

  return user;
}

export async function requestAccountDeletion() {
  const t = await getRequestTranslator();
  const session = await getSession();
  if (!session) throw new Error(t("Ui.Errors.Profile.unauthorized"));

  const result = await scheduleUserDeletion(session.userId);

  if ("blocked" in result) return result;

  await destroySession();
  if (!result.success) {
    redirect("/auth/sign-in?error=account-delete-failed");
  }
  redirect("/auth/sign-in");
}

export async function cancelMyAccountDeletion() {
  const t = await getRequestTranslator();
  const session = await getSession();
  if (!session) throw new Error(t("Ui.Errors.Profile.unauthorized"));

  const cancelled = await cancelUserDeletion(session.userId);

  revalidatePath("/profile");
  return { success: cancelled };
}
