// #346: the account export holds the account's own data and nothing that
// belongs to other people or works as a credential.

import { beforeEach, describe, expect, it } from "vitest";
import { db, truncateAll } from "../helpers/db";
import { buildAccountExport } from "@/lib/account-export";

const FUTURE = new Date("2099-06-01T18:00:00Z");

beforeEach(async () => {
  await truncateAll();
});

async function fixture() {
  const user = await db.user.create({
    data: { email: "owner@example.com", phone: "+15550001111", name: "Account Owner" },
  });
  const otherHost = await db.user.create({ data: { email: "host@example.com", role: "HOST" } });

  const party = await db.event.create({
    data: {
      title: "Garden party",
      slug: "garden-party",
      hostId: otherHost.id,
      startAt: FUTURE,
      status: "PUBLISHED",
      passwordHash: "party-password-hash",
    },
  });
  const field = await db.rSVPField.create({
    data: { eventId: party.id, label: "Dietary needs", fieldType: "TEXT" },
  });
  const rsvp = await db.rSVP.create({
    data: {
      eventId: party.id,
      userId: user.id,
      guestName: "Account Owner",
      guestEmail: "owner@example.com",
      status: "GOING",
      plusOneCount: 1,
      note: "Bringing lemonade",
      answers: { create: { rsvpFieldId: field.id, value: "Vegetarian" } },
      plusOneGuests: { create: { name: "Plus Guest" } },
    },
  });
  await db.checkIn.create({ data: { eventId: party.id, rsvpId: rsvp.id } });
  const otherRsvp = await db.rSVP.create({
    data: {
      eventId: party.id,
      guestName: "Other Guest",
      guestEmail: "other-guest@example.com",
      status: "MAYBE",
      answers: { create: { rsvpFieldId: field.id, value: "Peanut allergy" } },
    },
  });
  await db.comment.create({
    data: { eventId: party.id, rsvpId: rsvp.id, guestName: "Account Owner", body: "See you!" },
  });
  await db.comment.create({
    data: { eventId: party.id, rsvpId: otherRsvp.id, guestName: "Other Guest", body: "Maybe" },
  });
  const poll = await db.poll.create({
    data: {
      eventId: party.id,
      question: "Which day?",
      options: { create: [{ text: "Saturday" }, { text: "Sunday" }] },
    },
    include: { options: true },
  });
  await db.pollVote.create({
    data: {
      pollId: poll.id,
      pollOptionId: poll.options[0].id,
      rsvpId: rsvp.id,
      voterName: "Account Owner",
    },
  });
  await db.pollVote.create({
    data: {
      pollId: poll.id,
      pollOptionId: poll.options[1].id,
      rsvpId: otherRsvp.id,
      voterName: "Other Guest",
    },
  });
  const item = await db.potluckItem.create({ data: { eventId: party.id, label: "Salad" } });
  await db.potluckClaim.create({
    data: { potluckItemId: item.id, userId: user.id, guestName: "Account Owner" },
  });
  await db.questionnaireSubmission.create({
    data: {
      eventId: party.id,
      userId: user.id,
      respondentName: "Account Owner",
      answers: { create: { rsvpFieldId: field.id, value: "Questionnaire answer" } },
    },
  });

  const coHosted = await db.event.create({
    data: { title: "Book club", slug: "book-club", hostId: otherHost.id, startAt: FUTURE },
  });
  await db.eventCoHost.create({
    data: { eventId: coHosted.id, userId: user.id, displayName: "Co-host Owner" },
  });

  const hosted = await db.event.create({
    data: {
      title: "My birthday",
      slug: "my-birthday",
      hostId: user.id,
      startAt: FUTURE,
      locationName: "Community hall",
      passwordHash: "hosted-password-hash",
    },
  });
  await db.rSVP.create({
    data: {
      eventId: hosted.id,
      guestName: "Birthday Guest",
      guestEmail: "birthday-guest@example.com",
      status: "GOING",
    },
  });

  // Per-RSVP choices are owned through the RSVP (userId and eventId null; the
  // migration's NotificationSettings_scope_check), as lib/notifications/manage.ts
  // stores them.
  await db.notificationSettings.create({
    data: {
      id: "rsvp-settings-owner",
      rsvpId: rsvp.id,
      channels: ["sms"],
      categories: { create: { category: "reminder", channels: ["sms"] } },
    },
  });
  await db.notificationBinding.create({
    data: {
      rsvpId: rsvp.id,
      channel: "sms",
      destination: "+15550001111",
      verifiedAt: new Date(),
    },
  });
  await db.notificationSettings.create({
    data: {
      id: "rsvp-settings-other",
      rsvpId: otherRsvp.id,
      channels: ["email"],
    },
  });
  await db.notificationBinding.create({
    data: {
      rsvpId: otherRsvp.id,
      channel: "email",
      destination: "other-guest-alerts@example.com",
      verifiedAt: new Date(),
    },
  });
  await db.notificationConnection.create({
    data: {
      userId: user.id,
      channel: "email",
      destination: "owner@example.com",
      verifiedAt: new Date(),
    },
  });
  await db.notificationChallenge.create({
    data: {
      userId: user.id,
      channel: "sms",
      destination: "+15550001111",
      secretHash: "challenge-secret-hash",
      expiresAt: FUTURE,
    },
  });
  await db.session.create({
    data: { userId: user.id, token: "session-secret-token", expiresAt: FUTURE },
  });
  await db.magicToken.create({
    data: { userId: user.id, token: "magic-secret-token", expiresAt: FUTURE },
  });
  await db.upload.create({
    data: { filename: "avatar-owner.webp", ownerId: user.id, bytes: 2048 },
  });

  return { user, rsvp };
}

describe("buildAccountExport with PostgreSQL", () => {
  it("returns null for an unknown account", async () => {
    expect(await buildAccountExport("missing")).toBeNull();
  });

  it("includes the account's own records", async () => {
    const { user } = await fixture();
    const data = (await buildAccountExport(user.id))!;

    expect(data).toMatchObject({
      format: "rsvp-to-me.account-export",
      version: 2,
      signInMethods: expect.arrayContaining([
        expect.objectContaining({ service: "email", verifiedAt: null }),
      ]),
      account: { id: user.id, email: "owner@example.com", phone: "+15550001111" },
    });
    expect(data.rsvps).toEqual([
      expect.objectContaining({
        event: expect.objectContaining({ slug: "garden-party" }),
        status: "GOING",
        note: "Bringing lemonade",
        plusOneNames: ["Plus Guest"],
        answers: [{ question: "Dietary needs", value: "Vegetarian" }],
        checkedInAt: expect.any(Date),
      }),
    ]);
    expect(data.comments.map((c) => c.body)).toEqual(["See you!"]);
    expect(data.pollVotes).toEqual([expect.objectContaining({ choice: "Saturday" })]);
    expect(data.potluckClaims).toEqual([expect.objectContaining({ item: "Salad" })]);
    expect(data.questionnaireSubmissions[0].answers).toEqual([
      { question: "Dietary needs", value: "Questionnaire answer" },
    ]);
    expect(data.coHostedEvents).toEqual([
      expect.objectContaining({ displayName: "Co-host Owner" }),
    ]);
    expect(data.hostedEvents).toEqual([
      expect.objectContaining({
        slug: "my-birthday",
        locationName: "Community hall",
        responseCount: 1,
      }),
    ]);
    expect(data.notifications.connections).toEqual([
      expect.objectContaining({ channel: "email", destination: "owner@example.com" }),
    ]);
    // Review of #960: per-RSVP choices were left out because they have no userId.
    expect(data.notifications.settings).toEqual([
      expect.objectContaining({
        scope: { rsvpFor: { title: "Garden party", slug: "garden-party" } },
        channels: ["sms"],
        categories: [{ category: "reminder", channels: ["sms"] }],
      }),
    ]);
    expect(data.rsvps[0].notificationContacts).toEqual([
      expect.objectContaining({ channel: "sms", destination: "+15550001111" }),
    ]);
    expect(data.uploads).toEqual([expect.objectContaining({ filename: "avatar-owner.webp" })]);
  });

  it("leaves out other people's data, credentials and internal IDs", async () => {
    const { user, rsvp } = await fixture();
    const json = JSON.stringify(await buildAccountExport(user.id));

    for (const secret of [
      rsvp.editToken,
      rsvp.id,
      "party-password-hash",
      "hosted-password-hash",
      "challenge-secret-hash",
      "session-secret-token",
      "magic-secret-token",
      "other-guest@example.com",
      "other-guest-alerts@example.com",
      "Peanut allergy",
      "Other Guest",
      "Sunday",
      "birthday-guest@example.com",
      "Birthday Guest",
    ]) {
      expect(json, secret).not.toContain(secret);
    }
    expect(json).not.toMatch(/editToken|passwordHash|secretHash|voterTokenHash/);
  });
});
