"use server";

import { randomBytes } from "crypto";
import { revalidatePath } from "next/cache";
import type { Prisma } from "@/app/generated/prisma/client";
import { getInstallationLocale } from "@/i18n/installation";
import { getRequestTranslator } from "@/i18n/server";
import {
  cancelUserDeletion,
  performImmediateUserDeletion,
  scheduleUserDeletion,
} from "@/lib/account-deletion";
import {
  ADMIN_PAGE_SIZE,
  adminPageSchema,
  adminUserFiltersSchema,
  type AdminUserFilters,
} from "@/lib/admin-pagination";
import { hasCountryCode, normalizePhone } from "@/lib/phone";
import { assertAdmin } from "@/lib/auth-guards";
import { db } from "@/lib/db";
import { deliveryErrorFields } from "@/lib/delivery-error";
import { sendWelcomeEmail } from "@/lib/email";
import { hashToken } from "@/lib/hash";
import { logger } from "@/lib/logger";
import { lockAccount } from "@/lib/login-methods";
import { alertAdminRole } from "@/lib/notifications/role-alert";

export async function getAdminUsers(
  query: string = "",
  page = 1,
  rawFilters: AdminUserFilters = {}
) {
  page = adminPageSchema.parse(page);
  const filters = adminUserFiltersSchema.parse(rawFilters);
  await assertAdmin();

  const trimmedQuery = query.trim();
  const where: Prisma.UserWhereInput = {
    id: { not: "system" },
    ...(filters.role === "ALL" ? {} : { role: filters.role }),
    AND: [
      ...(trimmedQuery
        ? [
            {
              OR: [
                { name: { contains: trimmedQuery, mode: "insensitive" as const } },
                { email: { contains: trimmedQuery, mode: "insensitive" as const } },
                { phone: { contains: trimmedQuery } },
              ],
            },
          ]
        : []),
      ...(filters.status === "PENDING_DELETE" ? [{ deletionScheduledAt: { not: null } }] : []),
      ...(filters.status === "ACTIVE" ? [{ deletionScheduledAt: null, deletedAt: null }] : []),
      ...(filters.status === "DELETED" ? [{ deletedAt: { not: null } }] : []),
    ],
  };
  const users = await db.user.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    skip: (page - 1) * ADMIN_PAGE_SIZE,
    take: ADMIN_PAGE_SIZE + 1,
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      role: true,
      createdAt: true,
      deletedAt: true,
      deletionRequestedAt: true,
      deletionScheduledAt: true,
      _count: {
        select: {
          events: true,
          rsvps: true,
        },
      },
    },
  });

  return { items: users.slice(0, ADMIN_PAGE_SIZE), page, hasMore: users.length > ADMIN_PAGE_SIZE };
}

export async function updateUserRole(userId: string, role: "GUEST" | "HOST" | "ADMIN") {
  const tr = await getRequestTranslator();

  const session = await assertAdmin();
  if (userId === session.userId) {
    throw new Error(tr("Ui.Errors.Admin.youCannotChangeYourOwnAdminRole"));
  }
  if (userId === "system") {
    throw new Error(tr("Ui.Errors.Admin.youCannotChangeTheRoleOfTheSystemUser"));
  }

  const prior = await db.$transaction(async (tx) => {
    await lockAccount(tx, userId);
    const current = await tx.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (!current) throw new Error(tr("Ui.Errors.Admin.accountNotFound"));
    await tx.user.update({ where: { id: userId, role: current.role }, data: { role } });
    // Saved recovery codes end with the role and stay dead if it returns.
    if (role !== "ADMIN")
      await tx.adminRecoveryCode.deleteMany({ where: { userId, usedAt: null } });
    return current.role;
  });
  if (prior !== role && (prior === "ADMIN" || role === "ADMIN"))
    alertAdminRole(role === "ADMIN" ? "grant" : "revoke");

  revalidatePath("/admin");
  return { success: true };
}

export async function deleteUserAccount(userId: string) {
  const tr = await getRequestTranslator();

  const session = await assertAdmin();
  if (userId === session.userId) {
    throw new Error(tr("Ui.Errors.Admin.youCannotDeleteYourOwnAdminAccount"));
  }
  if (userId === "system") {
    throw new Error(tr("Ui.Errors.Admin.youCannotDeleteTheSystemUser"));
  }

  const result = await scheduleUserDeletion(userId);

  revalidatePath("/admin");
  return result;
}

export async function createAdminUser(data: {
  name?: string;
  email: string;
  phone?: string;
  role: "GUEST" | "HOST" | "ADMIN";
}): Promise<{ success: true; welcomeEmailSent: boolean } | { success: false; error: string }> {
  const tr = await getRequestTranslator();

  await assertAdmin();

  const email = data.email.trim().toLowerCase();
  if (!email) {
    return { success: false, error: tr("Ui.Errors.Admin.emailIsRequired") };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { success: false, error: tr("Ui.Errors.Admin.pleaseEnterAValidEmailAddress") };
  }

  const rawPhone = data.phone?.trim() || undefined;
  const phone = rawPhone ? normalizePhone(rawPhone) : undefined;
  if (phone && !hasCountryCode(phone))
    return { success: false, error: tr("Ui.Common.phoneCountryCode") };
  const name = data.name?.trim() || undefined;
  const role = data.role;

  if (!["GUEST", "HOST", "ADMIN"].includes(role)) {
    return { success: false, error: tr("Ui.Errors.Admin.invalidRole") };
  }

  const existingEmail = await db.user.findUnique({ where: { email } });
  if (existingEmail) {
    return { success: false, error: tr("Ui.Errors.Admin.aUserWithThisEmailAlreadyExists") };
  }

  if (phone) {
    const existingPhone = await db.user.findUnique({ where: { phone } });
    if (existingPhone) {
      return { success: false, error: tr("Ui.Errors.Admin.aUserWithThisPhoneNumberAlreadyExists") };
    }
  }

  const newUser = await db.user.create({
    data: { name, email, phone, role },
  });

  if (role === "ADMIN") alertAdminRole("grant");

  let welcomeEmailSent = false;
  try {
    const token = randomBytes(32).toString("hex");
    const hashedToken = hashToken(token);
    await db.welcomeReference.create({
      data: {
        userId: newUser.id,
        hash: hashedToken,
        expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
      },
    });

    const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
    const magicLink = `${appUrl}/auth/sign-in?welcome=${token}`;

    // A new account has no saved language yet.
    const outcome = await sendWelcomeEmail(email, magicLink, await getInstallationLocale());
    welcomeEmailSent = outcome?.status === "accepted";
  } catch (err) {
    logger.error("admin.welcome_failed", deliveryErrorFields(err));
  }

  revalidatePath("/admin");
  return { success: true, welcomeEmailSent };
}

export async function cancelAccountDeletion(userId: string) {
  await assertAdmin();
  const restored = await cancelUserDeletion(userId);
  revalidatePath("/admin");
  return { success: restored };
}

export async function deleteUserAccountImmediately(userId: string) {
  const tr = await getRequestTranslator();

  const session = await assertAdmin();
  if (userId === session.userId) {
    throw new Error(tr("Ui.Errors.Admin.youCannotDeleteYourOwnAdminAccount"));
  }
  if (userId === "system") {
    throw new Error(tr("Ui.Errors.Admin.youCannotDeleteTheSystemUser"));
  }

  await performImmediateUserDeletion(userId);

  revalidatePath("/admin");
  return { success: true };
}
