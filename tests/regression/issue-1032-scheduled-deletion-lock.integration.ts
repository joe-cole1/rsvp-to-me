// Issue #1032 — Three concurrency defects in scheduled account deletion:
//   1. `processExpiredDeletions()` selected due accounts up front and called
//      `performImmediateUserDeletion()` without rechecking `deletionScheduledAt`
//      or upcoming published events under `lockAccount()`.
//   2. `saveEventDates()` took only the event schedule lock (and `createEvent()`
//      took no account lock), so a co-host could move a past published event into
//      the future between deletion's count and cleanup.
//   3. `cancelUserDeletion()` cleared the schedule unconditionally without
//      `deletedAt: null` and returned void, so admin/profile restore could report
//      success after deletion had already committed.
//
// Fix: lock the host account before `schedule:<eventId>` in `saveEventDates()`,
// lock the creator account in `createEvent()`, check upcoming events under
// `lockAccount()` in `scheduleUserDeletion()` and `performScheduledUserDeletion()`,
// and condition `cancelUserDeletion()` on `deletedAt: null` returning a boolean
// propagated by `cancelAccountDeletion()` and `cancelMyAccountDeletion()`.

import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "@/tests/integration/helpers/db";
import { lockAccount } from "@/lib/login-methods";

const h = vi.hoisted(() => ({
  session: null as null | {
    userId: string;
    sessionId?: string;
    role: "GUEST" | "HOST" | "ADMIN";
    email?: string;
  },
  releaseUpload: vi.fn().mockResolvedValue(undefined),
  releaseAccountUploads: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: async () => h.session }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/uploads", () => ({
  releaseUpload: h.releaseUpload,
  releaseAccountUploads: h.releaseAccountUploads,
}));
vi.mock("@/lib/notifications/role-alert", () => ({
  alertAdminRole: vi.fn(),
}));

import {
  cancelUserDeletion,
  performImmediateUserDeletion,
  performScheduledUserDeletion,
  scheduleUserDeletion,
} from "@/lib/account-deletion";
import {
  cancelAccountDeletion,
  deleteUserAccount,
  updateUserRole,
} from "@/app/actions/admin/users";
import { cancelMyAccountDeletion } from "@/app/actions/profile";
import { removeCoHost } from "@/app/actions/event/cohosts";
import { deleteEvent, saveEventDates } from "@/app/actions/event/settings";

async function seedScheduledUser(id: string, scheduledAt: Date) {
  const user = await db.user.create({
    data: {
      id,
      name: "Alice Host",
      email: `${id}@example.test`,
      role: "HOST",
      avatarUrl: `/api/uploads/${id}.png`,
      deletionRequestedAt: new Date(scheduledAt.getTime() - 30 * 86_400_000),
      deletionScheduledAt: scheduledAt,
    },
  });
  await db.session.create({
    data: {
      id: `sess-${id}`,
      userId: id,
      token: `tok-${id}`,
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  return user;
}

async function waitForAdvisoryLock(lockKey: string, granted = true, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await db.$queryRaw<{ found: number }[]>`
      SELECT 1 AS found
      FROM pg_locks
      WHERE locktype = 'advisory'
        AND objsubid = 1
        AND granted = ${granted}
        AND ((classid::bigint << 32) | (objid::bigint & 4294967295::bigint)) = hashtextextended(${lockKey}, 0)
      LIMIT 1
    `;
    if (rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out waiting for advisory lock ${lockKey} (granted=${granted})`);
}

describe("#1032: scheduled account deletion rechecks eligibility under account lock", () => {
  beforeEach(async () => {
    await truncateAll();
    vi.clearAllMocks();
    h.session = null;
  });

  it("skips a batch-selected account when cancelUserDeletion() clears deletionScheduledAt first", async () => {
    const now = new Date("2026-12-20T12:00:00Z");
    const dueAt = new Date("2026-12-19T12:00:00Z");
    await seedScheduledUser("user-cancel", dueAt);

    expect(await cancelUserDeletion("user-cancel")).toBe(true);
    const result = await performScheduledUserDeletion("user-cancel", now);

    expect(result).toEqual({ status: "skipped", reason: "not_due" });
    const after = await db.user.findUniqueOrThrow({ where: { id: "user-cancel" } });
    expect(after.deletedAt).toBeNull();
    expect(after.deletionScheduledAt).toBeNull();
    expect(after.email).toBe("user-cancel@example.test");
    expect(after.name).toBe("Alice Host");
    expect(await db.session.count({ where: { userId: "user-cancel" } })).toBe(1);
    expect(h.releaseUpload).not.toHaveBeenCalled();
    expect(h.releaseAccountUploads).not.toHaveBeenCalled();
  });

  it("serializes a concurrent cancel transaction against performScheduledUserDeletion() (cancel wins)", async () => {
    const now = new Date("2026-12-20T12:00:00Z");
    await seedScheduledUser("user-race", new Date("2026-12-19T12:00:00Z"));

    let releaseLock!: () => void;
    let lockHeld!: () => void;
    const heldPromise = new Promise<void>((resolve) => {
      lockHeld = resolve;
    });
    const waitToCommit = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });

    const cancelTx = db.$transaction(async (tx) => {
      await lockAccount(tx, "user-race");
      lockHeld();
      await waitToCommit;
      const updated = await tx.user.updateMany({
        where: { id: "user-race", deletedAt: null },
        data: { deletionRequestedAt: null, deletionScheduledAt: null },
      });
      return updated.count > 0;
    });

    await heldPromise;
    const deletionPromise = performScheduledUserDeletion("user-race", now);
    await new Promise((resolve) => setTimeout(resolve, 100));
    releaseLock();

    const [cancelled, deletionResult] = await Promise.all([cancelTx, deletionPromise]);
    expect(cancelled).toBe(true);
    expect(deletionResult).toEqual({ status: "skipped", reason: "not_due" });

    const after = await db.user.findUniqueOrThrow({ where: { id: "user-race" } });
    expect(after.deletedAt).toBeNull();
    expect(after.email).toBe("user-race@example.test");
    expect(h.releaseUpload).not.toHaveBeenCalled();
  });

  it("returns false from cancel/restore callers when deletion commits first (deletion wins)", async () => {
    const now = new Date("2026-12-20T12:00:00Z");
    await seedScheduledUser("user-del-wins", new Date("2026-12-19T12:00:00Z"));
    await db.user.create({
      data: { id: "admin-1", name: "Admin", email: "admin@example.test", role: "ADMIN" },
    });

    let releaseDeletion!: () => void;
    let deletionLocked!: () => void;
    const lockedPromise = new Promise<void>((resolve) => {
      deletionLocked = resolve;
    });
    const proceedDeletion = new Promise<void>((resolve) => {
      releaseDeletion = resolve;
    });

    const deleteTx = db.$transaction(async (tx) => {
      await lockAccount(tx, "user-del-wins");
      deletionLocked();
      await proceedDeletion;
      await tx.user.update({
        where: { id: "user-del-wins" },
        data: {
          email: null,
          name: "Deleted User",
          deletedAt: now,
          deletionRequestedAt: null,
          deletionScheduledAt: null,
        },
      });
    });

    await lockedPromise;
    const restorePromise = cancelUserDeletion("user-del-wins");
    await new Promise((resolve) => setTimeout(resolve, 100));
    releaseDeletion();

    const [, restoreOutcome] = await Promise.all([deleteTx, restorePromise]);
    expect(restoreOutcome).toBe(false);

    // Both admin and profile actions propagate the false outcome instead of reporting restored.
    h.session = { userId: "admin-1", role: "ADMIN", email: "admin@example.test" };
    expect(await cancelAccountDeletion("user-del-wins")).toEqual({ success: false });

    h.session = { userId: "user-del-wins", role: "GUEST" };
    expect(await cancelMyAccountDeletion()).toEqual({ success: false });

    const after = await db.user.findUniqueOrThrow({ where: { id: "user-del-wins" } });
    expect(after.deletedAt).not.toBeNull();
    expect(after.email).toBeNull();
  });

  it("serializes co-host saveEventDates() with performScheduledUserDeletion() via deterministic barrier", async () => {
    const now = new Date("2026-12-20T12:00:00Z");
    await seedScheduledUser("user-resched", new Date("2026-12-19T12:00:00Z"));
    const cohost = await db.user.create({
      data: { id: "cohost-1", name: "Cohost", email: "cohost@example.test", role: "HOST" },
    });
    const cohostSession = await db.session.create({
      data: {
        id: "sess-cohost-1",
        userId: cohost.id,
        token: "tok-cohost-1",
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const evt = await db.event.create({
      data: {
        slug: "past-to-future",
        title: "Rescheduled Event",
        status: "PUBLISHED",
        visibility: "PUBLIC",
        hostId: "user-resched",
        startAt: new Date("2026-12-01T18:00:00Z"),
        timezone: "UTC",
        coHosts: { create: { userId: cohost.id } },
      },
    });

    let releaseBarrier!: () => void;
    let barrierHeld!: () => void;
    const heldPromise = new Promise<void>((resolve) => {
      barrierHeld = resolve;
    });
    const waitToRelease = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });

    // Hold only the event schedule lock so saveEventDates acquires lockAccount(host)
    // and pauses deterministically before updating startAt.
    const barrierTx = db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`schedule:${evt.id}`}, 0))`;
      barrierHeld();
      await waitToRelease;
    });

    await heldPromise;
    h.session = {
      userId: cohost.id,
      sessionId: cohostSession.id,
      role: "HOST",
      email: cohost.email!,
    };
    const reschedulePromise = saveEventDates(evt.id, "2099-06-15T18:00", null);

    // Wait until saveEventDates deterministically holds profile:user-resched.
    await waitForAdvisoryLock("profile:user-resched");

    // Now start deletion; it must block behind saveEventDates on lockAccount(user-resched).
    const deletionPromise = performScheduledUserDeletion("user-resched", now);
    await new Promise((resolve) => setTimeout(resolve, 100));

    releaseBarrier();
    const [, , deletionResult] = await Promise.all([barrierTx, reschedulePromise, deletionPromise]);

    expect(deletionResult).toEqual({ status: "skipped", reason: "upcoming_events", upcoming: 1 });
    const after = await db.user.findUniqueOrThrow({ where: { id: "user-resched" } });
    expect(after.deletedAt).toBeNull();
    expect(after.email).toBe("user-resched@example.test");
    expect(
      (await db.event.findUniqueOrThrow({ where: { id: evt.id } })).startAt.getUTCFullYear()
    ).toBe(2099);
    expect(h.releaseUpload).not.toHaveBeenCalled();
    expect(h.releaseAccountUploads).not.toHaveBeenCalled();
  });

  it("rejects saveEventDates() when deletion wins and reassigns the event while contender waits", async () => {
    const now = new Date("2026-12-20T12:00:00Z");
    await seedScheduledUser("user-del-first", new Date("2026-12-19T12:00:00Z"));
    const originalStart = new Date("2026-12-01T18:00:00Z");
    const evt = await db.event.create({
      data: {
        slug: "deletion-wins-event",
        title: "Deletion Wins Event",
        status: "PUBLISHED",
        visibility: "PUBLIC",
        hostId: "user-del-first",
        startAt: originalStart,
        timezone: "UTC",
      },
    });

    let releaseSessionLock!: () => void;
    let sessionLocked!: () => void;
    const lockedPromise = new Promise<void>((resolve) => {
      sessionLocked = resolve;
    });
    const waitToRelease = new Promise<void>((resolve) => {
      releaseSessionLock = resolve;
    });

    // Hold the user's Session row lock so performScheduledUserDeletion acquires
    // lockAccount(user-del-first) and pauses before deleting/reassigning.
    const barrierTx = db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "Session" WHERE id = 'sess-user-del-first' FOR UPDATE`;
      sessionLocked();
      await waitToRelease;
    });

    await lockedPromise;
    const deletionPromise = performScheduledUserDeletion("user-del-first", now);
    await waitForAdvisoryLock("profile:user-del-first", true);

    // Owner passes pre-lock assertHostOrCohost, then deterministically blocks on lockAccount.
    h.session = {
      userId: "user-del-first",
      sessionId: "sess-user-del-first",
      role: "HOST",
      email: "user-del-first@example.test",
    };
    const editPromise = saveEventDates(evt.id, "2099-06-15T18:00", null).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error })
    );
    await waitForAdvisoryLock("profile:user-del-first", false);

    releaseSessionLock();
    const [, deletionResult, editOutcome] = await Promise.all([
      barrierTx,
      deletionPromise,
      editPromise,
    ]);

    expect(deletionResult).toEqual({ status: "deleted" });
    expect(editOutcome.ok).toBe(false);
    if (!editOutcome.ok) {
      expect(editOutcome.error).toBeInstanceOf(Error);
      expect((editOutcome.error as Error).message).toBe("Unauthorized");
    }

    const updatedEvent = await db.event.findUniqueOrThrow({ where: { id: evt.id } });
    expect(updatedEvent.hostId).toBe("system");
    expect(updatedEvent.startAt.toISOString()).toBe(originalStart.toISOString());
    const deletedUser = await db.user.findUniqueOrThrow({ where: { id: "user-del-first" } });
    expect(deletedUser.deletedAt).not.toBeNull();
  });

  it("rejects saveEventDates() when co-host removal commits first while contender waits", async () => {
    const owner = await db.user.create({
      data: { id: "owner-ch", name: "Owner", email: "owner-ch@example.test", role: "HOST" },
    });
    const ownerSession = await db.session.create({
      data: {
        id: "sess-owner-ch",
        userId: owner.id,
        token: "tok-owner-ch",
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const cohost = await db.user.create({
      data: { id: "cohost-rm", name: "Cohost", email: "cohost-rm@example.test", role: "HOST" },
    });
    const cohostSession = await db.session.create({
      data: {
        id: "sess-cohost-rm",
        userId: cohost.id,
        token: "tok-cohost-rm",
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const originalStart = new Date("2026-12-01T18:00:00Z");
    const evt = await db.event.create({
      data: {
        slug: "cohost-revoked-event",
        title: "Cohost Revoked Event",
        status: "PUBLISHED",
        visibility: "PUBLIC",
        hostId: owner.id,
        startAt: originalStart,
        timezone: "UTC",
      },
    });
    const membership = await db.eventCoHost.create({
      data: { eventId: evt.id, userId: cohost.id },
    });
    const notif = await db.notificationSettings.create({
      data: {
        id: `event:${evt.id}:user:${cohost.id}`,
        eventId: evt.id,
        userId: cohost.id,
        channels: ["email"],
        blockedChannels: [],
      },
    });

    let releaseNotifLock!: () => void;
    let notifLocked!: () => void;
    const lockedPromise = new Promise<void>((resolve) => {
      notifLocked = resolve;
    });
    const waitToRelease = new Promise<void>((resolve) => {
      releaseNotifLock = resolve;
    });

    const barrierTx = db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "NotificationSettings" WHERE id = ${notif.id} FOR UPDATE`;
      notifLocked();
      await waitToRelease;
    });

    await lockedPromise;
    h.session = {
      userId: owner.id,
      sessionId: ownerSession.id,
      role: "HOST",
      email: owner.email!,
    };
    const removePromise = removeCoHost(membership.id);
    await waitForAdvisoryLock(`profile:${cohost.id}`, true);

    // Co-host passes pre-lock assertHostOrCohost, then waits on profile:<cohostId>.
    h.session = {
      userId: cohost.id,
      sessionId: cohostSession.id,
      role: "HOST",
      email: cohost.email!,
    };
    const editPromise = saveEventDates(evt.id, "2099-06-15T18:00", null).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error })
    );
    await waitForAdvisoryLock(`profile:${cohost.id}`, false);

    releaseNotifLock();
    const [, , editOutcome] = await Promise.all([barrierTx, removePromise, editPromise]);

    expect(editOutcome.ok).toBe(false);
    if (!editOutcome.ok) {
      expect(editOutcome.error).toBeInstanceOf(Error);
      expect((editOutcome.error as Error).message).toBe("Forbidden");
    }
    expect(await db.eventCoHost.findUnique({ where: { id: membership.id } })).toBeNull();
    expect(
      (await db.event.findUniqueOrThrow({ where: { id: evt.id } })).startAt.toISOString()
    ).toBe(originalStart.toISOString());
  });

  it("rejects saveEventDates() when scheduleUserDeletion() revokes the session first while contender waits", async () => {
    const owner = await db.user.create({
      data: { id: "owner-sched-del", name: "Owner", email: "owner-sd@example.test", role: "HOST" },
    });
    const ownerSession = await db.session.create({
      data: {
        id: "sess-owner-sd",
        userId: owner.id,
        token: "tok-owner-sd",
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const originalStart = new Date("2026-12-01T18:00:00Z");
    const evt = await db.event.create({
      data: {
        slug: "session-revoked-event",
        title: "Session Revoked Event",
        status: "PUBLISHED",
        visibility: "PUBLIC",
        hostId: owner.id,
        startAt: originalStart,
        timezone: "UTC",
      },
    });

    let releaseSessionLock!: () => void;
    let sessionLocked!: () => void;
    const lockedPromise = new Promise<void>((resolve) => {
      sessionLocked = resolve;
    });
    const waitToRelease = new Promise<void>((resolve) => {
      releaseSessionLock = resolve;
    });

    const barrierTx = db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "Session" WHERE id = ${ownerSession.id} FOR UPDATE`;
      sessionLocked();
      await waitToRelease;
    });

    await lockedPromise;
    const schedulePromise = scheduleUserDeletion(owner.id);
    await waitForAdvisoryLock(`profile:${owner.id}`, true);

    // Owner passes pre-lock session/authority checks, then waits on profile:<ownerId>.
    h.session = {
      userId: owner.id,
      sessionId: ownerSession.id,
      role: "HOST",
      email: owner.email!,
    };
    const editPromise = saveEventDates(evt.id, "2099-06-15T18:00", null).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error })
    );
    await waitForAdvisoryLock(`profile:${owner.id}`, false);

    releaseSessionLock();
    const [, schedResult, editOutcome] = await Promise.all([
      barrierTx,
      schedulePromise,
      editPromise,
    ]);

    expect(schedResult).toMatchObject({ success: true });
    expect(editOutcome.ok).toBe(false);
    if (!editOutcome.ok) {
      expect(editOutcome.error).toBeInstanceOf(Error);
      expect((editOutcome.error as Error).message).toBe("Unauthorized");
    }

    // Account is still soft-scheduled (not deleted) and owns the event, while its session is gone.
    const afterUser = await db.user.findUniqueOrThrow({ where: { id: owner.id } });
    expect(afterUser.deletedAt).toBeNull();
    expect(afterUser.deletionScheduledAt).not.toBeNull();
    expect(await db.session.count({ where: { userId: owner.id } })).toBe(0);
    const afterEvent = await db.event.findUniqueOrThrow({ where: { id: evt.id } });
    expect(afterEvent.hostId).toBe(owner.id);
    expect(afterEvent.startAt.toISOString()).toBe(originalStart.toISOString());
  });

  it("rejects saveEventDates() when admin demotion commits first while contender waits", async () => {
    const owner = await db.user.create({
      data: { id: "owner-adm", name: "Owner", email: "owner-adm@example.test", role: "HOST" },
    });
    const superAdmin = await db.user.create({
      data: { id: "admin-super", name: "Super", email: "super@example.test", role: "ADMIN" },
    });
    const modAdmin = await db.user.create({
      data: { id: "admin-mod", name: "Mod", email: "mod@example.test", role: "ADMIN" },
    });
    const modSession = await db.session.create({
      data: {
        id: "sess-admin-mod",
        userId: modAdmin.id,
        token: "tok-admin-mod",
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const recovery = await db.adminRecoveryCode.create({
      data: {
        userId: modAdmin.id,
        setId: "set-unused-code",
        hash: "hash-unused-code",
        installation: "inst-test",
      },
    });
    const originalStart = new Date("2026-12-01T18:00:00Z");
    const evt = await db.event.create({
      data: {
        slug: "admin-demoted-event",
        title: "Admin Demoted Event",
        status: "PUBLISHED",
        visibility: "PUBLIC",
        hostId: owner.id,
        startAt: originalStart,
        timezone: "UTC",
      },
    });

    let releaseCodeLock!: () => void;
    let codeLocked!: () => void;
    const lockedPromise = new Promise<void>((resolve) => {
      codeLocked = resolve;
    });
    const waitToRelease = new Promise<void>((resolve) => {
      releaseCodeLock = resolve;
    });

    const barrierTx = db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "AdminRecoveryCode" WHERE id = ${recovery.id} FOR UPDATE`;
      codeLocked();
      await waitToRelease;
    });

    await lockedPromise;
    h.session = { userId: superAdmin.id, role: "ADMIN", email: superAdmin.email! };
    const demotePromise = updateUserRole(modAdmin.id, "HOST");
    await waitForAdvisoryLock(`profile:${modAdmin.id}`, true);

    // Moderating admin passes pre-lock assertHostOrCohost, then waits on profile:<modAdminId>.
    h.session = {
      userId: modAdmin.id,
      sessionId: modSession.id,
      role: "ADMIN",
      email: modAdmin.email!,
    };
    const editPromise = saveEventDates(evt.id, "2099-06-15T18:00", null).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error })
    );
    await waitForAdvisoryLock(`profile:${modAdmin.id}`, false);

    releaseCodeLock();
    const [, , editOutcome] = await Promise.all([barrierTx, demotePromise, editPromise]);

    expect(editOutcome.ok).toBe(false);
    if (!editOutcome.ok) {
      expect(editOutcome.error).toBeInstanceOf(Error);
      expect((editOutcome.error as Error).message).toBe("Forbidden");
    }
    expect((await db.user.findUniqueOrThrow({ where: { id: modAdmin.id } })).role).toBe("HOST");
    expect(
      (await db.event.findUniqueOrThrow({ where: { id: evt.id } })).startAt.toISOString()
    ).toBe(originalStart.toISOString());
  });

  it("returns false from scheduleUserDeletion() and deleteUserAccount() when final deletion commits first while contender waits", async () => {
    const now = new Date("2026-12-20T12:00:00Z");
    await seedScheduledUser("user-final-first", new Date("2026-12-19T12:00:00Z"));
    await db.user.create({
      data: { id: "admin-final", name: "Admin", email: "admin-final@example.test", role: "ADMIN" },
    });

    let releaseSessionLock!: () => void;
    let sessionLocked!: () => void;
    const lockedPromise = new Promise<void>((resolve) => {
      sessionLocked = resolve;
    });
    const waitToRelease = new Promise<void>((resolve) => {
      releaseSessionLock = resolve;
    });

    const barrierTx = db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "Session" WHERE id = 'sess-user-final-first' FOR UPDATE`;
      sessionLocked();
      await waitToRelease;
    });

    await lockedPromise;
    const deletionPromise = performScheduledUserDeletion("user-final-first", now);
    await waitForAdvisoryLock("profile:user-final-first", true);

    const schedulePromise = scheduleUserDeletion("user-final-first");
    await waitForAdvisoryLock("profile:user-final-first", false);

    releaseSessionLock();
    const [, deletionResult, scheduleResult] = await Promise.all([
      barrierTx,
      deletionPromise,
      schedulePromise,
    ]);

    expect(deletionResult).toEqual({ status: "deleted" });
    expect(scheduleResult).toEqual({ success: false });

    h.session = { userId: "admin-final", role: "ADMIN", email: "admin-final@example.test" };
    expect(await deleteUserAccount("user-final-first")).toEqual({ success: false });

    const after = await db.user.findUniqueOrThrow({ where: { id: "user-final-first" } });
    expect(after.deletedAt).not.toBeNull();
    expect(after.deletionScheduledAt).toBeNull();
    expect(after.deletionRequestedAt).toBeNull();
  });

  it("rejects removeCoHost() when admin demotion commits first while contender waits", async () => {
    const owner = await db.user.create({
      data: { id: "owner-rm-adm", name: "Owner", email: "owner-ra@example.test", role: "HOST" },
    });
    const cohost = await db.user.create({
      data: { id: "cohost-ra", name: "Cohost", email: "cohost-ra@example.test", role: "HOST" },
    });
    const superAdmin = await db.user.create({
      data: { id: "admin-super-ra", name: "Super", email: "super-ra@example.test", role: "ADMIN" },
    });
    const modAdmin = await db.user.create({
      data: { id: "admin-mod-ra", name: "Mod", email: "mod-ra@example.test", role: "ADMIN" },
    });
    const modSession = await db.session.create({
      data: {
        id: "sess-admin-mod-ra",
        userId: modAdmin.id,
        token: "tok-admin-mod-ra",
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const recovery = await db.adminRecoveryCode.create({
      data: {
        userId: modAdmin.id,
        setId: "set-unused-ra",
        hash: "hash-unused-ra",
        installation: "inst-test",
      },
    });
    const evt = await db.event.create({
      data: {
        slug: "rm-cohost-demoted",
        title: "Remove Cohost Demoted",
        status: "PUBLISHED",
        visibility: "PUBLIC",
        hostId: owner.id,
        startAt: new Date("2026-12-01T18:00:00Z"),
        timezone: "UTC",
      },
    });
    const membership = await db.eventCoHost.create({
      data: { eventId: evt.id, userId: cohost.id },
    });
    const notif = await db.notificationSettings.create({
      data: {
        id: `event:${evt.id}:user:${cohost.id}`,
        eventId: evt.id,
        userId: cohost.id,
        channels: ["email"],
        blockedChannels: [],
      },
    });

    let releaseCodeLock!: () => void;
    let codeLocked!: () => void;
    const lockedPromise = new Promise<void>((resolve) => {
      codeLocked = resolve;
    });
    const waitToRelease = new Promise<void>((resolve) => {
      releaseCodeLock = resolve;
    });

    const barrierTx = db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "AdminRecoveryCode" WHERE id = ${recovery.id} FOR UPDATE`;
      codeLocked();
      await waitToRelease;
    });

    await lockedPromise;
    h.session = { userId: superAdmin.id, role: "ADMIN", email: superAdmin.email! };
    const demotePromise = updateUserRole(modAdmin.id, "HOST");
    await waitForAdvisoryLock(`profile:${modAdmin.id}`, true);

    // Moderating admin passes pre-lock assertHost, then waits on profile:<modAdminId>.
    h.session = {
      userId: modAdmin.id,
      sessionId: modSession.id,
      role: "ADMIN",
      email: modAdmin.email!,
    };
    const removePromise = removeCoHost(membership.id).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error })
    );
    await waitForAdvisoryLock(`profile:${modAdmin.id}`, false);

    releaseCodeLock();
    const [, , removeOutcome] = await Promise.all([barrierTx, demotePromise, removePromise]);

    expect(removeOutcome.ok).toBe(false);
    if (!removeOutcome.ok) {
      expect(removeOutcome.error).toBeInstanceOf(Error);
      expect((removeOutcome.error as Error).message).toBe("Forbidden");
    }
    expect((await db.user.findUniqueOrThrow({ where: { id: modAdmin.id } })).role).toBe("HOST");
    expect(await db.eventCoHost.findUnique({ where: { id: membership.id } })).not.toBeNull();
    expect(await db.notificationSettings.findUnique({ where: { id: notif.id } })).not.toBeNull();
  });

  it("completes concurrent removeCoHost() and deleteEvent() without deadlocking or P2025", async () => {
    const owner = await db.user.create({
      data: { id: "owner-dl", name: "Owner", email: "owner-dl@example.test", role: "HOST" },
    });
    const ownerSession = await db.session.create({
      data: {
        id: "sess-owner-dl",
        userId: owner.id,
        token: "tok-owner-dl",
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const cohost = await db.user.create({
      data: { id: "cohost-dl", name: "Cohost", email: "cohost-dl@example.test", role: "HOST" },
    });
    const evt = await db.event.create({
      data: {
        slug: "concurrent-delete-cohost",
        title: "Concurrent Delete",
        status: "PUBLISHED",
        visibility: "PUBLIC",
        hostId: owner.id,
        startAt: new Date("2026-12-01T18:00:00Z"),
        timezone: "UTC",
      },
    });
    const membership = await db.eventCoHost.create({
      data: { eventId: evt.id, userId: cohost.id },
    });
    const notif = await db.notificationSettings.create({
      data: {
        id: `event:${evt.id}:user:${cohost.id}`,
        eventId: evt.id,
        userId: cohost.id,
        channels: ["email"],
        blockedChannels: [],
      },
    });

    let releaseNotifLock!: () => void;
    let notifLocked!: () => void;
    let released = false;
    const lockedPromise = new Promise<void>((resolve) => {
      notifLocked = resolve;
    });
    const waitToRelease = new Promise<void>((resolve) => {
      releaseNotifLock = resolve;
    });
    const releaseOnce = () => {
      if (!released) {
        released = true;
        releaseNotifLock();
      }
    };

    const barrierTx = db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "NotificationSettings" WHERE id = ${notif.id} FOR UPDATE`;
      notifLocked();
      await waitToRelease;
    });

    await lockedPromise;
    let deletePromise: Promise<{ success: boolean }> | undefined;
    let removePromise: Promise<void> | undefined;
    try {
      h.session = {
        userId: owner.id,
        sessionId: ownerSession.id,
        role: "HOST",
        email: owner.email!,
      };
      // Start deleteEvent() first and confirm it is queued on the locked NotificationSettings row
      // before starting removeCoHost(), so the old opposite delete order would reliably deadlock.
      deletePromise = deleteEvent(evt.id);
      const deleteQueuedDeadline = Date.now() + 5_000;
      let deleteQueued = false;
      while (Date.now() < deleteQueuedDeadline) {
        const [{ count }] = await db.$queryRaw<{ count: bigint }[]>`
          SELECT COUNT(*) AS count
          FROM pg_locks
          WHERE locktype = 'transactionid' AND granted = false
        `;
        if (Number(count) >= 1) {
          deleteQueued = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      expect(deleteQueued).toBe(true);

      removePromise = removeCoHost(membership.id);
      await waitForAdvisoryLock(`profile:${cohost.id}`, true);
      const bothDeadline = Date.now() + 5_000;
      let bothWaiting = false;
      while (Date.now() < bothDeadline) {
        const [{ count }] = await db.$queryRaw<{ count: bigint }[]>`
          SELECT COUNT(*) AS count
          FROM pg_locks
          WHERE locktype IN ('transactionid', 'tuple') AND granted = false
        `;
        if (Number(count) >= 2) {
          bothWaiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      expect(bothWaiting).toBe(true);
    } finally {
      releaseOnce();
      await Promise.allSettled([
        barrierTx,
        ...(deletePromise ? [deletePromise] : []),
        ...(removePromise ? [removePromise] : []),
      ]);
    }
    await Promise.all([barrierTx, deletePromise, removePromise]);

    expect((await db.event.findUniqueOrThrow({ where: { id: evt.id } })).status).toBe("DELETED");
    expect(await db.eventCoHost.findUnique({ where: { id: membership.id } })).toBeNull();
    expect(await db.notificationSettings.findUnique({ where: { id: notif.id } })).toBeNull();
  });

  it("skips a scheduled deletion when an upcoming published event exists at lock time", async () => {
    const now = new Date("2026-12-20T12:00:00Z");
    await seedScheduledUser("user-event", new Date("2026-12-19T12:00:00Z"));
    await db.event.create({
      data: {
        slug: "upcoming-party",
        title: "Upcoming Party",
        status: "PUBLISHED",
        visibility: "PUBLIC",
        hostId: "user-event",
        startAt: new Date("2026-12-25T18:00:00Z"),
        timezone: "UTC",
      },
    });

    const result = await performScheduledUserDeletion("user-event", now);
    expect(result).toEqual({ status: "skipped", reason: "upcoming_events", upcoming: 1 });

    const after = await db.user.findUniqueOrThrow({ where: { id: "user-event" } });
    expect(after.deletedAt).toBeNull();
    expect(after.email).toBe("user-event@example.test");
    expect(h.releaseUpload).not.toHaveBeenCalled();
    expect(h.releaseAccountUploads).not.toHaveBeenCalled();
  });

  it("deletes a genuinely due account with no upcoming published events", async () => {
    const now = new Date("2026-12-20T12:00:00Z");
    await seedScheduledUser("user-due", new Date("2026-12-19T12:00:00Z"));
    const pastEvent = await db.event.create({
      data: {
        slug: "past-party",
        title: "Past Party",
        status: "PUBLISHED",
        visibility: "PUBLIC",
        hostId: "user-due",
        startAt: new Date("2026-12-01T18:00:00Z"),
        timezone: "UTC",
      },
    });

    const result = await performScheduledUserDeletion("user-due", now);
    expect(result).toEqual({ status: "deleted" });

    const after = await db.user.findUniqueOrThrow({ where: { id: "user-due" } });
    expect(after.deletedAt).not.toBeNull();
    expect(after.email).toBeNull();
    expect(after.name).toBe("Deleted User");
    expect(after.deletionScheduledAt).toBeNull();
    expect(await db.session.count({ where: { userId: "user-due" } })).toBe(0);
    expect((await db.event.findUniqueOrThrow({ where: { id: pastEvent.id } })).hostId).toBe(
      "system"
    );
    expect(h.releaseUpload).toHaveBeenCalledWith("/api/uploads/user-due.png");
    expect(h.releaseAccountUploads).toHaveBeenCalledWith("user-due");
  });

  it("keeps direct performImmediateUserDeletion() working without a scheduled timestamp", async () => {
    await db.user.create({
      data: {
        id: "user-immediate",
        name: "Immediate Delete",
        email: "immediate@example.test",
        role: "GUEST",
      },
    });

    await performImmediateUserDeletion("user-immediate");
    const after = await db.user.findUniqueOrThrow({ where: { id: "user-immediate" } });
    expect(after.deletedAt).not.toBeNull();
    expect(after.email).toBeNull();
    expect(after.name).toBe("Deleted User");
  });
});
