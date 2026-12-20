import { removePush } from "./notifications/push";
import { alertAdminRole } from "./notifications/role-alert";
import { db } from "./db";
import { lockAccount, digest } from "./login-methods";
import { releaseUpload, releaseAccountUploads } from "./uploads";

export async function scheduleUserDeletion(userId: string) {
  const now = new Date();
  const scheduledAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const outcome = await db.$transaction(async (tx) => {
    await lockAccount(tx, userId);
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { role: true, deletedAt: true, deletionScheduledAt: true },
    });
    if (!user || user.deletedAt !== null) {
      return { blocked: false as const, deleted: true as const };
    }
    const upcomingEvents = await tx.event.findMany({
      where: { hostId: userId, status: "PUBLISHED", startAt: { gt: now } },
      select: { id: true, title: true, slug: true },
    });
    if (upcomingEvents.length > 0) {
      return { blocked: true as const, events: upcomingEvents };
    }
    // An administrator already pending deletion was reported when it was scheduled.
    const wasAdmin = user.role === "ADMIN" && !user.deletionScheduledAt;
    const updated = await tx.user.updateMany({
      where: { id: userId, deletedAt: null },
      data: { deletionRequestedAt: now, deletionScheduledAt: scheduledAt },
    });
    if (updated.count === 0) {
      return { blocked: false as const, deleted: true as const };
    }

    await tx.session.deleteMany({ where: { userId } });
    await tx.authTransaction.deleteMany({ where: { userId } });
    await tx.magicToken.deleteMany({ where: { userId } });
    await tx.welcomeReference.deleteMany({ where: { userId } });
    await tx.adminRecoveryCode.deleteMany({ where: { userId, usedAt: null } });
    return { blocked: false as const, deleted: false as const, wasAdmin };
  });
  if (outcome.blocked) return { blocked: true as const, events: outcome.events };
  if (outcome.deleted) return { success: false as const };
  if (outcome.wasAdmin) alertAdminRole("revoke");

  return { success: true as const, scheduledAt };
}

export type ScheduledDeletionResult =
  | { status: "deleted" }
  | { status: "skipped"; reason: "not_due" }
  | { status: "skipped"; reason: "upcoming_events"; upcoming: number };

export async function cancelUserDeletion(userId: string): Promise<boolean> {
  return db.$transaction(async (tx) => {
    await lockAccount(tx, userId);
    const updated = await tx.user.updateMany({
      where: { id: userId, deletedAt: null },
      data: { deletionRequestedAt: null, deletionScheduledAt: null },
    });
    return updated.count > 0;
  });
}

async function executeUserDeletion(
  userId: string,
  scheduledAsOf?: Date
): Promise<ScheduledDeletionResult> {
  // Delete the user's guest RSVPs (their poll votes and potluck claims cascade with
  // them, #982), and the votes and claims made signed in without an RSVP: each
  // carries the user's name (#969). Then standalone questionnaire submissions.
  const outcome = await db.$transaction(async (tx) => {
    await lockAccount(tx, userId);
    const account = await tx.user.findUnique({
      where: { id: userId },
      select: { role: true, deletedAt: true, deletionScheduledAt: true, avatarUrl: true },
    });
    if (scheduledAsOf) {
      // Recheck deletion eligibility under the account lock so a concurrent cancel
      // or new upcoming published event aborts safely (#1032).
      if (
        !account ||
        account.deletedAt !== null ||
        account.deletionScheduledAt === null ||
        account.deletionScheduledAt > scheduledAsOf
      ) {
        return { status: "skipped", reason: "not_due" } as const;
      }
      const upcoming = await tx.event.count({
        where: { hostId: userId, status: "PUBLISHED", startAt: { gt: scheduledAsOf } },
      });
      if (upcoming > 0) {
        return { status: "skipped", reason: "upcoming_events", upcoming } as const;
      }
    }
    const wasAdmin =
      account?.role === "ADMIN" && !account.deletedAt && !account.deletionScheduledAt;

    // Create the reassignment target before destructive cleanup, without seeding.
    await tx.user.upsert({
      where: { id: "system" },
      create: { id: "system", role: "ADMIN", name: "System", email: null, phone: null },
      update: {},
    });
    await tx.rSVP.deleteMany({ where: { userId } });
    await tx.pollVote.deleteMany({ where: { userId } });
    await tx.potluckClaim.deleteMany({ where: { userId } });
    await tx.questionnaireSubmission.deleteMany({ where: { userId } });

    // Remove co-host slots on other events
    await tx.eventCoHost.deleteMany({ where: { userId } });

    // Clean up auth tokens and sessions
    await tx.authTransaction.deleteMany({ where: { userId } });
    await tx.magicToken.deleteMany({ where: { userId } });
    await tx.session.deleteMany({ where: { userId } });
    await tx.welcomeReference.deleteMany({ where: { userId } });
    await tx.authFailure.deleteMany({ where: { key: digest("account", userId) } });
    await tx.signInMethod.deleteMany({ where: { userId } });
    // Keep the record of used codes for its 90 days. Otherwise whoever used a stolen
    // code could clear the warning in Admin → Overview by deleting its owner.
    await tx.adminRecoveryCode.deleteMany({ where: { userId, usedAt: null } });

    // Reassign hosted events to the SYSTEM tombstone user
    await tx.event.updateMany({ where: { hostId: userId }, data: { hostId: "system" } });

    // User rows are tombstoned, so notification-owned PII needs explicit deletion.

    await removePush(tx, userId);
    await tx.notificationChallenge.deleteMany({ where: { userId } });
    await tx.notificationBinding.updateMany({
      where: { connection: { userId } },
      data: { revokedAt: new Date() },
    });
    await tx.notificationConnection.deleteMany({ where: { userId } });
    await tx.notificationSettings.deleteMany({ where: { userId } });

    // Anonymize PII
    await tx.user.update({
      where: { id: userId },
      data: {
        email: null,
        phone: null,
        whatsappNumber: null,
        name: "Deleted User",
        deletedAt: new Date(),
        activatedAt: null,
        passkeyOfferedAt: null,
        preferredLocale: null,
        avatarUrl: null,
        role: "GUEST",
        deletionRequestedAt: null,
        deletionScheduledAt: null,
      },
    });
    return { status: "deleted" as const, wasAdmin, avatarUrl: account?.avatarUrl ?? null };
  });
  if (outcome.status !== "deleted") return outcome;
  if (outcome.wasAdmin) alertAdminRole("revoke");
  await releaseUpload(outcome.avatarUrl);
  await releaseAccountUploads(userId);
  return { status: "deleted" };
}

export async function performImmediateUserDeletion(userId: string): Promise<void> {
  await executeUserDeletion(userId);
}

export async function performScheduledUserDeletion(
  userId: string,
  now: Date = new Date()
): Promise<ScheduledDeletionResult> {
  return executeUserDeletion(userId, now);
}
