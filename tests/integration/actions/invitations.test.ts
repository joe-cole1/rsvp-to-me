// #749: concurrent reviewed-new invitations must create one event RSVP and send
// only the first reviewed batch. Exercise PostgreSQL transaction advisory locks.
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../helpers/db";
const mocks = vi.hoisted(() => ({ session: vi.fn(), email: vi.fn(), sms: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: mocks.session }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/clientIp", () => ({
  isTrustedIpConfigured: () => true,
  getClientIp: vi.fn().mockResolvedValue("127.0.0.1"),
}));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock("@/lib/config", () => ({
  getChannelConfig: vi.fn().mockResolvedValue({ email: true, sms: true }),
}));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/email", () => ({ sendEventInviteEmail: mocks.email }));
vi.mock("@/lib/sms", () => ({ sendEventInviteSms: mocks.sms }));

import {
  inviteFriendAsGuest,
  previewGuestInvitations,
  sendGuestInvitations,
} from "@/app/actions/event/invites";

beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
  mocks.email.mockResolvedValue(undefined);
  mocks.sms.mockResolvedValue(undefined);
});

async function fixture() {
  const host = await db.user.create({
    data: { email: "host749@example.com", role: "HOST", name: "Host" },
  });
  const guest = await db.user.create({
    data: { email: "guest749@example.com", name: "Account name" },
  });
  const event = await db.event.create({
    data: {
      title: "Invitation Race",
      slug: "invitation-race",
      hostId: host.id,
      startAt: new Date("2099-01-01"),
      timezone: "UTC",
      locationType: "TBD",
      status: "PUBLISHED",
      visibility: "PRIVATE",
      guestsCanInvite: true,
    },
  });
  mocks.session.mockResolvedValue({ userId: host.id, email: host.email, role: "HOST" });
  return { host, guest, event };
}

describe("#749 invitations — PostgreSQL serialization", () => {
  it("allows one of two concurrent new reviews for the same existing account and event", async () => {
    const { guest, event } = await fixture();
    const recipient = { contact: guest.email!, name: "Event name" };
    const preview = (await previewGuestInvitations(event.id, [recipient])).recipients[0];
    expect(preview.disposition).toBe("new");
    const reviewed = {
      ...recipient,
      expectedDisposition: "new" as const,
      expectedGuestName: preview.guestName,
    };
    const results = await Promise.all([
      sendGuestInvitations(event.id, [reviewed]),
      sendGuestInvitations(event.id, [reviewed]),
    ]);
    expect(results.map((r) => r.results[0].status).sort()).toEqual(["failed", "sent"]);
    expect(results.find((r) => !r.success)?.results[0].error).toContain("changed");
    expect(await db.rSVP.count({ where: { eventId: event.id, userId: guest.id } })).toBe(1);
    expect(await db.invitation.count({ where: { eventId: event.id, sentTo: guest.email! } })).toBe(
      1
    );
    expect(mocks.email).toHaveBeenCalledTimes(1);
    expect((await db.user.findUniqueOrThrow({ where: { id: guest.id } })).name).toBe(
      "Account name"
    );
  });

  it("shares the same lock across reviewed host and guest invitations", async () => {
    const { guest, event } = await fixture();
    const inviter = await db.rSVP.create({
      data: {
        eventId: event.id,
        guestName: "Inviter",
        status: "GOING",
        responded: true,
        approved: true,
      },
    });
    const [host, friend] = await Promise.all([
      sendGuestInvitations(event.id, [
        {
          contact: guest.email!,
          name: "Host supplied",
          expectedDisposition: "new",
          expectedGuestName: "Host supplied",
        },
      ]),
      inviteFriendAsGuest(event.id, inviter.editToken, guest.email!, null, "Friend supplied"),
    ]);
    expect(friend.success).toBe(true);
    const rows = await db.rSVP.findMany({ where: { eventId: event.id, userId: guest.id } });
    expect(rows).toHaveLength(1);
    expect(await db.invitation.count({ where: { eventId: event.id, sentTo: guest.email! } })).toBe(
      1
    );
    // Whichever request takes the lock first creates the RSVP. A reviewed host send that
    // loses the race must ask for another review instead of sending under its stale name.
    const hostSent = host.results[0].status === "sent";
    expect(rows[0].guestName).toBe(hostSent ? "Host supplied" : "Friend supplied");
    expect(host.results[0].error ?? "").toMatch(hostSent ? /^$/ : /changed/);
    expect(mocks.email).toHaveBeenCalledTimes(hostSent ? 2 : 1);
    expect(mocks.email.mock.calls.map((call) => call[1].rsvpBaseUrl)).toEqual(
      mocks.email.mock.calls.map(() => expect.stringContaining(rows[0].editToken))
    );
  });
});

describe("#962 invitation language", () => {
  async function invite(eventId: string, contact: string) {
    const recipient = { contact, name: "Guest" };
    const preview = (await previewGuestInvitations(eventId, [recipient])).recipients[0];
    return sendGuestInvitations(eventId, [
      {
        ...recipient,
        expectedDisposition: preview.disposition,
        expectedGuestName: preview.guestName,
      },
    ]);
  }

  it("invites a recipient without a saved language in the site default", async () => {
    const { event } = await fixture();
    await db.systemConfig.create({ data: { key: "default_locale", value: "es-ES" } });
    expect((await invite(event.id, "new962@example.com")).success).toBe(true);
    expect(mocks.email).toHaveBeenCalledWith(
      "new962@example.com",
      expect.objectContaining({ locale: "es-ES" })
    );
    // The default is not copied into the new account, so it follows later changes.
    expect(
      (await db.user.findUniqueOrThrow({ where: { email: "new962@example.com" } })).preferredLocale
    ).toBeNull();
  });

  it("keeps a recipient's saved language ahead of the site default", async () => {
    const { guest, event } = await fixture();
    await db.user.update({ where: { id: guest.id }, data: { preferredLocale: "nl-NL" } });
    await db.systemConfig.create({ data: { key: "default_locale", value: "es-ES" } });
    expect((await invite(event.id, guest.email!)).success).toBe(true);
    expect(mocks.email).toHaveBeenCalledWith(
      guest.email,
      expect.objectContaining({ locale: "nl-NL" })
    );
  });

  it("uses the event's language before the site default", async () => {
    const { guest, event } = await fixture();
    await db.systemConfig.create({ data: { key: "default_locale", value: "es-ES" } });
    await db.event.update({ where: { id: event.id }, data: { uiLocale: "de-DE" } });
    expect((await invite(event.id, "event962@example.com")).success).toBe(true);
    expect(mocks.email).toHaveBeenCalledWith(
      "event962@example.com",
      expect.objectContaining({ locale: "de-DE" })
    );
    await db.user.update({ where: { id: guest.id }, data: { preferredLocale: "nl-NL" } });
    expect((await invite(event.id, guest.email!)).success).toBe(true);
    expect(mocks.email).toHaveBeenLastCalledWith(
      guest.email,
      expect.objectContaining({ locale: "nl-NL" })
    );
  });
});
