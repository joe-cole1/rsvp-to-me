// Issue #1042 — Draft events also reached non-organizers outside the event page
// routes: `getDashboardInvites()` and `getDashboardActivity()` admitted `DRAFT`
// events through existing RSVP relationships, `inviteFriendAsGuest()` let a
// guest with an existing RSVP email/SMS draft details, `authorizeManagement()`
// exposed draft titles and allowed preference edits, `processReminders()`
// selected/claimed/delivered draft reminders, and `buildAccountExport()`
// included draft event metadata in non-organizer exports.
//
// Fix: exclude `DRAFT` (and `DELETED`) from guest dashboard queries,
// `claimable()`, and RSVP notification management; require `PUBLISHED` in
// `inviteFriendAsGuest()` and at every reminder gate (selection, claim, and
// pre-delivery `canSend`); and redact draft event metadata from non-organizer
// account exports while preserving the guest's own data and organizer access.

import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "@/tests/integration/helpers/db";

const h = vi.hoisted(() => ({
  session: null as null | { userId: string; role: "GUEST" | "HOST" | "ADMIN"; email?: string },
  sendInviteEmail: vi.fn(),
  sendInviteSms: vi.fn(),
  dispatch: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: async () => h.session }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/config", async (original) => ({
  ...(await original<typeof import("@/lib/config")>()),
  getChannelConfig: async () => ({ email: true, sms: true }),
}));
vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  sendEventInviteEmail: h.sendInviteEmail,
}));
vi.mock("@/lib/sms", async (original) => ({
  ...(await original<typeof import("@/lib/sms")>()),
  sendEventInviteSms: h.sendInviteSms,
}));
vi.mock("@/lib/notifications/dispatch", async (original) => ({
  ...(await original<typeof import("@/lib/notifications/dispatch")>()),
  dispatchNotification: h.dispatch,
}));

import {
  getDashboardActivity,
  getDashboardEvents,
  getDashboardInvites,
} from "@/app/actions/event/dashboard";
import { inviteFriendAsGuest, sendGuestInvitations } from "@/app/actions/event/invites";
import { addEventUpdate, sendBlast } from "@/app/actions/event/blasts";
import { approveRsvp, declineRsvp } from "@/app/actions/event/rsvp";
import { notifyEventUpdate } from "@/lib/notifications/event-update";
import { notifyRsvp } from "@/lib/notifications/service";
import { readManagement } from "@/lib/notifications/manage";
import { processReminders } from "@/lib/reminders";
import { buildAccountExport } from "@/lib/account-export";

describe("#1042: draft events stay hidden across dashboard, invites, notifications, reminders, and exports (PostgreSQL)", () => {
  beforeEach(async () => {
    await truncateAll();
    await db.cronLock.deleteMany();
    vi.clearAllMocks();
    h.session = null;
    h.dispatch.mockResolvedValue({
      deliveries: [],
      summary: { accepted: 1, skipped: 0, failed: 0, uncertain: 0 },
    });
  });

  async function seedDraftFixture() {
    const [host, cohost, guest] = await Promise.all([
      db.user.create({
        data: { id: "host-1", name: "Host", email: "host@example.test", role: "HOST" },
      }),
      db.user.create({
        data: { id: "cohost-1", name: "Cohost", email: "cohost@example.test", role: "HOST" },
      }),
      db.user.create({
        data: { id: "guest-1", name: "Guest", email: "guest@example.test", role: "GUEST" },
      }),
    ]);

    const draftStart = new Date(Date.now() + 12 * 3_600_000);
    const liveStart = new Date(Date.now() + 86_400_000 * 14);
    const draft = await db.event.create({
      data: {
        slug: "secret-draft",
        title: "Secret Draft Gala",
        status: "DRAFT",
        visibility: "PRIVATE",
        guestsCanInvite: true,
        rsvpEnabled: true,
        hostId: host.id,
        startAt: draftStart,
        timezone: "UTC",
        coHosts: { create: { userId: cohost.id } },
      },
    });
    const published = await db.event.create({
      data: {
        slug: "live-party",
        title: "Live Party",
        status: "PUBLISHED",
        visibility: "PRIVATE",
        guestsCanInvite: true,
        rsvpEnabled: true,
        hostId: host.id,
        startAt: liveStart,
        timezone: "UTC",
      },
    });

    const draftRsvp = await db.rSVP.create({
      data: {
        eventId: draft.id,
        userId: guest.id,
        guestName: "Guest",
        guestEmail: "guest@example.test",
        editToken: "draft-edit-tok",
        status: "GOING",
        responded: true,
        approved: true,
        note: "My draft note",
        contacts: { create: { channel: "email", destination: "guest@example.test" } },
      },
    });
    await db.rSVP.create({
      data: {
        eventId: published.id,
        userId: guest.id,
        guestName: "Guest",
        guestEmail: "guest@example.test",
        editToken: "live-edit-tok",
        status: "GOING",
        responded: true,
        approved: true,
        contacts: { create: { channel: "email", destination: "guest@example.test" } },
      },
    });

    return { host, cohost, guest, draft, published, draftRsvp };
  }

  it("hides drafts from guest dashboard invites, activity, guest invites, and RSVP notification management while keeping organizer access", async () => {
    const { host, cohost, guest, draft, published, draftRsvp } = await seedDraftFixture();

    await db.activityEvent.createMany({
      data: [
        { eventId: draft.id, type: "event_title", actorName: "Host", detail: "Draft title set" },
        { eventId: published.id, type: "event_title", actorName: "Host", detail: "Live title set" },
      ],
    });

    // Guest sees only the published event and activity, never the draft.
    h.session = { userId: guest.id, role: "GUEST", email: guest.email! };
    const invites = await getDashboardInvites();
    expect(invites.map((e) => e.id)).toEqual([published.id]);

    const guestActivity = await getDashboardActivity([draft.id, published.id]);
    expect(guestActivity.map((a) => a.eventId)).toEqual([published.id]);

    // Guest cannot send an invitation carrying draft event details.
    const inviteResult = await inviteFriendAsGuest(
      draft.id,
      draftRsvp.editToken,
      "friend@example.test"
    );
    expect(inviteResult).toEqual({ success: false, error: "Forbidden" });
    expect(await db.rSVP.count({ where: { eventId: draft.id } })).toBe(1);
    expect(await db.invitation.count({ where: { eventId: draft.id } })).toBe(0);
    expect(h.sendInviteEmail).not.toHaveBeenCalled();
    expect(h.sendInviteSms).not.toHaveBeenCalled();

    // Guest cannot read draft title or edit notification preferences via token or account RSVP.
    await expect(
      readManagement({ kind: "rsvp", slug: draft.slug, token: draftRsvp.editToken })
    ).rejects.toThrow("unauthorized");
    await expect(
      readManagement({ kind: "rsvp", slug: draft.slug, rsvpId: draftRsvp.id })
    ).rejects.toThrow("unauthorized");

    // Host and co-host still see the draft event, activity, and organizer notification settings.
    for (const organizer of [host, cohost]) {
      h.session = { userId: organizer.id, role: "HOST", email: organizer.email! };
      const hosted = await getDashboardEvents();
      expect(hosted.map((e) => e.id)).toContain(draft.id);
      const organizerActivity = await getDashboardActivity([draft.id]);
      expect(organizerActivity.map((a) => a.eventId)).toEqual([draft.id]);
      const orgNotif = await readManagement({ kind: "organizer", eventId: draft.id });
      expect(orgNotif.title).toBe("Secret Draft Gala");
    }

    // Organizer guest-facing delivery actions refuse drafts while update creation saves notifyGuests: false.
    h.session = { userId: host.id, role: "HOST", email: host.email! };
    await expect(
      sendGuestInvitations(draft.id, [{ contact: "newguest@example.test", name: "New" }])
    ).rejects.toThrow("Forbidden");
    expect(await sendBlast(draft.id, "Draft blast", ["ALL"])).toEqual({
      success: false,
      sent: 0,
      summary: { accepted: 0, skipped: 0, failed: 0, uncertain: 0 },
    });
    const updateRes = await addEventUpdate(draft.id, "Draft internal note", true);
    expect(updateRes.success).toBe(true);
    expect(updateRes.notifyGuests).toBe(false);
    expect(updateRes.notifications).toBeNull();
    const savedUpdate = await db.eventUpdate.findUniqueOrThrow({ where: { id: updateRes.id } });
    expect(savedUpdate.notifyGuests).toBe(false);
    expect(
      await notifyEventUpdate(draft.id, draft.slug, savedUpdate.id, "Draft internal note")
    ).toEqual({
      accepted: 0,
      skipped: 0,
      failed: 0,
      uncertain: 0,
    });

    // RSVP moderation on drafts still mutates the RSVP for organizers without notifying guests.
    const pendingApprove = await db.rSVP.create({
      data: {
        eventId: draft.id,
        guestName: "Pending Approve",
        guestEmail: "approve@example.test",
        editToken: "pending-approve-tok",
        status: "GOING",
        responded: true,
        approved: false,
        contacts: { create: { channel: "email", destination: "approve@example.test" } },
      },
    });
    const pendingDecline = await db.rSVP.create({
      data: {
        eventId: draft.id,
        guestName: "Pending Decline",
        guestEmail: "decline@example.test",
        editToken: "pending-decline-tok",
        status: "GOING",
        responded: true,
        approved: false,
        contacts: { create: { channel: "email", destination: "decline@example.test" } },
      },
    });
    expect(await approveRsvp(pendingApprove.id, "Welcome")).toEqual({ success: true });
    expect((await db.rSVP.findUniqueOrThrow({ where: { id: pendingApprove.id } })).approved).toBe(
      true
    );
    expect(await declineRsvp(pendingDecline.id, "Sorry")).toEqual({ success: true });
    expect(await db.rSVP.findUnique({ where: { id: pendingDecline.id } })).toBeNull();
    // Direct notifyRsvp() also suppresses delivery for DRAFT events.
    await notifyRsvp(draftRsvp.id, {
      kind: "confirmation",
      id: `confirm-${draftRsvp.id}`,
      options: {
        guestName: "Guest",
        eventTitle: draft.title,
        eventSlug: draft.slug,
        status: "GOING",
        editToken: draftRsvp.editToken,
        startAt: draft.startAt,
      },
    });

    expect(h.sendInviteEmail).not.toHaveBeenCalled();
    expect(h.sendInviteSms).not.toHaveBeenCalled();
    expect(h.dispatch).not.toHaveBeenCalled();

    // Positive control: the dispatch observer records real delivery for PUBLISHED events.
    const publishedRsvp = await db.rSVP.findFirstOrThrow({
      where: { eventId: published.id, userId: guest.id },
    });
    await notifyRsvp(publishedRsvp.id, {
      kind: "confirmation",
      id: `confirm-${publishedRsvp.id}`,
      options: {
        guestName: "Guest",
        eventTitle: published.title,
        eventSlug: published.slug,
        status: "GOING",
        editToken: publishedRsvp.editToken,
        startAt: published.startAt,
      },
    });
    expect(h.dispatch).toHaveBeenCalledTimes(1);
    expect(h.dispatch.mock.calls[0][0]).toMatchObject({
      kind: "confirmation",
      options: { eventSlug: published.slug },
    });
    expect(h.dispatch.mock.calls[0][1]).toHaveLength(1);
  });

  it("blocks scheduled reminders for DRAFT events at selection, claim, and pre-delivery canSend", async () => {
    const { draft, published } = await seedDraftFixture();

    const draftSchedule = await db.notificationSchedule.create({
      data: { eventId: draft.id, kind: "reminder", hoursBefore: 24, enabled: true },
    });
    await db.event.update({
      where: { id: published.id },
      data: { startAt: new Date(Date.now() + 12 * 3_600_000) },
    });
    const liveSchedule = await db.notificationSchedule.create({
      data: { eventId: published.id, kind: "reminder", hoursBefore: 24, enabled: true },
    });

    await processReminders();

    // Draft schedule must not be claimed or delivered.
    const draftAfter = await db.notificationSchedule.findUniqueOrThrow({
      where: { id: draftSchedule.id },
    });
    expect(draftAfter.consumedAt).toBeNull();
    const liveAfter = await db.notificationSchedule.findUniqueOrThrow({
      where: { id: liveSchedule.id },
    });
    expect(liveAfter.consumedAt).not.toBeNull();
    expect(h.dispatch).toHaveBeenCalledTimes(1);
    expect(h.dispatch.mock.calls[0][0].eventId).toBe(published.id);

    // Pre-delivery canSend also blocks delivery if a published event turns DRAFT mid-flight.
    const [recipient] = h.dispatch.mock.calls[0][1];
    await db.event.update({ where: { id: published.id }, data: { status: "DRAFT" } });
    await expect(recipient.canSend("email", "guest@example.test")).resolves.toBe(false);
  });

  it("redacts draft event metadata from non-organizer account exports while keeping guest records and organizer exports", async () => {
    const { host, cohost, guest, draft, published, draftRsvp } = await seedDraftFixture();

    const field = await db.rSVPField.create({
      data: { eventId: draft.id, label: "Allergies", fieldType: "TEXT" },
    });
    const draftSelect = await db.rSVPField.create({
      data: {
        eventId: draft.id,
        label: "Draft Menu",
        fieldType: "SELECT",
        options: JSON.stringify(["Draft Secret Entree", "Other Entree"]),
      },
    });
    const draftCheckbox = await db.rSVPField.create({
      data: {
        eventId: draft.id,
        label: "Draft Activities",
        fieldType: "CHECKBOX",
        options: JSON.stringify(["Secret Keynote", "VIP Reception"]),
      },
    });
    const publishedSelect = await db.rSVPField.create({
      data: {
        eventId: published.id,
        label: "Published Menu",
        fieldType: "SELECT",
        options: JSON.stringify(["Public Salad"]),
      },
    });
    const publishedRsvp = await db.rSVP.findFirstOrThrow({
      where: { eventId: published.id, userId: guest.id },
    });
    await db.rSVPAnswer.createMany({
      data: [
        { rsvpId: draftRsvp.id, rsvpFieldId: field.id, value: "No shellfish" },
        { rsvpId: draftRsvp.id, rsvpFieldId: draftSelect.id, value: "Draft Secret Entree" },
        {
          rsvpId: draftRsvp.id,
          rsvpFieldId: draftCheckbox.id,
          value: "Secret Keynote,VIP Reception",
        },
        { rsvpId: publishedRsvp.id, rsvpFieldId: publishedSelect.id, value: "Public Salad" },
      ],
    });
    await db.notificationSettings.create({
      data: {
        id: `rsvp:${draftRsvp.id}`,
        rsvpId: draftRsvp.id,
        channels: ["email"],
        blockedChannels: [],
      },
    });
    await db.questionnaireSubmission.create({
      data: {
        eventId: draft.id,
        userId: guest.id,
        respondentName: "Guest",
        answers: {
          create: [
            { rsvpFieldId: field.id, value: "No peanuts" },
            { rsvpFieldId: draftSelect.id, value: "Draft Secret Entree" },
            { rsvpFieldId: draftCheckbox.id, value: "Secret Keynote,VIP Reception" },
          ],
        },
      },
    });
    const poll = await db.poll.create({
      data: {
        eventId: draft.id,
        question: "Draft poll question?",
        options: { create: [{ text: "Option A" }] },
      },
      include: { options: true },
    });
    await db.pollVote.create({
      data: {
        pollId: poll.id,
        pollOptionId: poll.options[0].id,
        userId: guest.id,
        voterName: "Guest",
      },
    });
    const item = await db.potluckItem.create({
      data: { eventId: draft.id, label: "Lemonade" },
    });
    await db.potluckClaim.create({
      data: { potluckItemId: item.id, userId: guest.id, guestName: "Guest" },
    });
    await db.comment.create({
      data: {
        eventId: draft.id,
        rsvpId: draftRsvp.id,
        guestName: "Guest",
        body: "My own draft comment",
      },
    });

    const guestExport = await buildAccountExport(guest.id);
    expect(guestExport).not.toBeNull();
    const serialized = JSON.stringify(guestExport);
    expect(serialized).not.toContain(draft.title);
    expect(serialized).not.toContain(draft.slug);
    expect(serialized).not.toContain(draft.startAt.toISOString());
    // Draft-supplied labels, SELECT/CHECKBOX options, questions, and potluck item names are redacted.
    expect(serialized).not.toContain("Allergies");
    expect(serialized).not.toContain("Draft Menu");
    expect(serialized).not.toContain("Draft Secret Entree");
    expect(serialized).not.toContain("Draft Activities");
    expect(serialized).not.toContain("Secret Keynote");
    expect(serialized).not.toContain("VIP Reception");
    expect(serialized).not.toContain("Draft poll question?");
    expect(serialized).not.toContain("Option A");
    expect(serialized).not.toContain("Lemonade");
    // Published event metadata and SELECT answers stay intact.
    expect(serialized).toContain(published.title);
    expect(serialized).toContain(published.slug);
    const liveExportRsvp = guestExport!.rsvps.find((r) => r.event?.slug === published.slug);
    expect(liveExportRsvp?.answers).toEqual([
      { question: "Published Menu", value: "Public Salad" },
    ]);
    // Guest's own records remain intact with redacted event refs, labels, and option values.
    const draftExportRsvp = guestExport!.rsvps.find((r) => r.note === "My draft note");
    expect(draftExportRsvp).toMatchObject({
      event: null,
      answers: expect.arrayContaining([
        { question: null, value: "No shellfish" },
        { question: null, value: null },
      ]),
    });
    expect(draftExportRsvp!.answers).toHaveLength(3);
    expect(draftExportRsvp!.answers.filter((a) => a.value === null)).toHaveLength(2);
    expect(guestExport!.questionnaireSubmissions[0]).toMatchObject({
      event: null,
      answers: expect.arrayContaining([
        { question: null, value: "No peanuts" },
        { question: null, value: null },
      ]),
    });
    expect(guestExport!.questionnaireSubmissions[0].answers).toHaveLength(3);
    expect(
      guestExport!.questionnaireSubmissions[0].answers.filter((a) => a.value === null)
    ).toHaveLength(2);
    expect(guestExport!.pollVotes[0]).toMatchObject({
      event: null,
      question: null,
      choice: null,
      voterName: "Guest",
    });
    expect(guestExport!.potluckClaims[0]).toMatchObject({
      event: null,
      item: null,
      quantity: 1,
      guestName: "Guest",
    });
    expect(guestExport!.comments[0]).toMatchObject({
      event: null,
      body: "My own draft comment",
    });
    expect(guestExport!.notifications.settings[0]).toMatchObject({
      scope: { rsvpFor: null },
    });

    // Host and co-host exports still include their own draft event metadata.
    const hostExport = await buildAccountExport(host.id);
    expect(hostExport!.hostedEvents.map((e) => e.slug)).toContain(draft.slug);
    const cohostExport = await buildAccountExport(cohost.id);
    expect(cohostExport!.coHostedEvents.map((e) => e.event.slug)).toContain(draft.slug);
  });
});
