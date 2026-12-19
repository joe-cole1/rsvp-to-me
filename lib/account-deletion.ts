import { removePush } from "./notifications/push";
import { db } from "./db";
import { lockAccount, digest } from "./login-methods";
import { releaseUpload, releaseAccountUploads } from "./uploads";

export async function scheduleUserDeletion(userId: string) {
  const now = new Date();

  const upcomingEvents = await db.event.findMany({
    where: { hostId: userId, status: "PUBLISHED", startAt: { gt: now } },
    select: { id: true, title: true, slug: true },
  });

  if (upcomingEvents.length > 0) {
    return { blocked: true as const, events: upcomingEvents };
  }

  const scheduledAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  await db.$transaction(async (tx) => {
    await lockAccount(tx, userId);
    await tx.user.update({
      where: { id: userId },
      data: { deletionRequestedAt: now, deletionScheduledAt: scheduledAt },
    });

    await tx.session.deleteMany({ where: { userId } });
    await tx.authTransaction.deleteMany({ where: { userId } });
    await tx.magicToken.deleteMany({ where: { userId } });
    await tx.welcomeReference.deleteMany({ where: { userId } });
    await tx.adminRecoveryCode.deleteMany({ where: { userId, usedAt: null } });
  });

  return { success: true as const, scheduledAt };
}

export async function cancelUserDeletion(userId: string): Promise<void> {
  await db.user.update({
    where: { id: userId },
    data: { deletionRequestedAt: null, deletionScheduledAt: null },
  });
}

export async function performImmediateUserDeletion(userId: string): Promise<void> {
  // Create the reassignment target before destructive cleanup, without seeding.
  await db.user.upsert({
    where: { id: "system" },
    create: { id: "system", role: "ADMIN", name: "System", email: null, phone: null },
    update: {},
  });
  const user = await db.user.findUnique({ where: { id: userId }, select: { avatarUrl: true } });
  // Delete the user's guest RSVPs (their poll votes and potluck claims cascade with
  // them, #982), and the votes and claims made signed in without an RSVP: each
  // carries the user's name (#969). Then standalone questionnaire submissions.
  await db.$transaction(async (tx) => {
    await lockAccount(tx, userId);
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
  });
  await releaseUpload(user?.avatarUrl);
  await releaseAccountUploads(userId);
}
