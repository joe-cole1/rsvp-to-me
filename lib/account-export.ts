import { db } from "./db";

/**
 * #346: everything stored about one account, as a JSON download for its owner.
 *
 * Included: the profile, notification choices and verified contacts, the
 * account's RSVPs (answers, plus-ones, check-in), questionnaire answers, poll
 * votes, potluck claims, comments posted through those RSVPs, co-host roles,
 * the content of events the account hosts, and its upload metadata.
 *
 * Left out on purpose: other people's data (guest lists of hosted events, other
 * guests' answers), credentials and secrets (sessions, magic links, RSVP edit
 * tokens, verification code hashes, event password hashes), and internal
 * bookkeeping. Comments written without an RSVP aren't linked to an account,
 * so they can't be included.
 */
export const ACCOUNT_EXPORT_FORMAT = "rsvp-to-me.account-export";
export const ACCOUNT_EXPORT_VERSION = 2;

const EVENT_REF = { select: { title: true, slug: true, startAt: true } } as const;
const FIELD_LABEL = { select: { label: true } } as const;
const BINDING = {
  select: { channel: true, destination: true, verifiedAt: true, revokedAt: true },
} as const;

export async function buildAccountExport(userId: string) {
  const account = await db.user.findUnique({
    where: { id: userId, deletedAt: null },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      whatsappNumber: true,
      avatarUrl: true,
      preferredLocale: true,
      role: true,
      emailNotifications: true,
      smsNotifications: true,
      notificationChannel: true,
      createdAt: true,
      deletionRequestedAt: true,
      deletionScheduledAt: true,
    },
  });
  if (!account) return null;

  const rsvps = await db.rSVP.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      guestName: true,

      status: true,
      plusOneCount: true,
      approved: true,
      responded: true,
      note: true,
      createdAt: true,
      updatedAt: true,
      event: EVENT_REF,
      answers: { select: { value: true, rsvpField: FIELD_LABEL } },
      plusOneGuests: { orderBy: { order: "asc" }, select: { name: true } },
      checkIn: { select: { checkedInAt: true } },
      notificationBindings: BINDING,
      contacts: { select: { channel: true, destination: true } },
    },
  });
  const rsvpIds = rsvps.map((rsvp) => rsvp.id);
  const mine = { OR: [{ userId }, { rsvpId: { in: rsvpIds } }] };

  const [
    notificationSettings,
    notificationConnections,
    questionnaireSubmissions,
    pollVotes,
    potluckClaims,
    comments,
    coHostedEvents,
    hostedEvents,
    uploads,
  ] = await Promise.all([
    // Per-RSVP choices are stored with userId null and owned through the RSVP.
    db.notificationSettings.findMany({
      where: mine,
      select: {
        channels: true,
        blockedChannels: true,
        event: { select: { title: true, slug: true } },
        rsvp: { select: { event: { select: { title: true, slug: true } } } },
        categories: { select: { category: true, channels: true } },
        bindings: BINDING,
      },
    }),
    db.notificationConnection.findMany({
      where: { userId, channel: { not: "apprise" } },
      select: { channel: true, destination: true, verifiedAt: true, revokedAt: true },
    }),
    db.questionnaireSubmission.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
      select: {
        respondentName: true,
        createdAt: true,
        updatedAt: true,
        event: EVENT_REF,
        answers: { select: { value: true, rsvpField: FIELD_LABEL } },
      },
    }),
    db.pollVote.findMany({
      where: mine,
      orderBy: { createdAt: "asc" },
      select: {
        voterName: true,
        createdAt: true,
        poll: { select: { question: true, event: EVENT_REF } },
        option: { select: { text: true } },
      },
    }),
    db.potluckClaim.findMany({
      where: mine,
      orderBy: { createdAt: "asc" },
      select: {
        guestName: true,
        quantity: true,
        createdAt: true,
        potluckItem: { select: { label: true, event: EVENT_REF } },
      },
    }),
    db.comment.findMany({
      where: { rsvpId: { in: rsvpIds } },
      orderBy: { createdAt: "asc" },
      select: { guestName: true, body: true, createdAt: true, event: EVENT_REF },
    }),
    db.eventCoHost.findMany({
      where: { userId },
      select: { displayName: true, event: EVENT_REF },
    }),
    db.event.findMany({
      where: { hostId: userId },
      orderBy: { startAt: "asc" },
      select: {
        title: true,
        slug: true,
        description: true,
        status: true,
        visibility: true,
        startAt: true,
        endAt: true,
        timezone: true,
        uiLocale: true,
        locationType: true,
        locationName: true,
        locationAddress: true,
        virtualUrl: true,
        capacity: true,
        rsvpDeadline: true,
        hostDisplayName: true,
        createdAt: true,
        updatedAt: true,
        _count: { select: { rsvps: true } },
      },
    }),
    db.upload.findMany({
      where: { ownerId: userId },
      orderBy: { createdAt: "asc" },
      select: { filename: true, bytes: true, createdAt: true },
    }),
  ]);

  return {
    format: ACCOUNT_EXPORT_FORMAT,
    version: ACCOUNT_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    account,
    signInMethods: await db.signInMethod.findMany({
      where: { userId },
      select: {
        kind: true,
        service: true,
        verifiedAt: true,
        revokedAt: true,
        createdAt: true,
        passkey: { select: { name: true, lastUsedAt: true } },
        federated: { select: { lastUsedAt: true } },
        delivery: { select: { destination: true } },
      },
    }),
    notifications: {
      settings: notificationSettings.map(({ event, rsvp, categories, bindings, ...settings }) => ({
        scope: rsvp ? { rsvpFor: rsvp.event } : event ? { event } : "account",
        ...settings,
        categories,
        contacts: bindings,
      })),
      connections: [
        ...notificationConnections,
        ...(await db.notificationConnection.findMany({
          where: { userId, channel: "apprise" },
          select: { providerKey: true, label: true },
        })),
      ],
    },
    // Internal row IDs stay out; they were only needed to find linked rows.
    rsvps: rsvps.map((rsvp) => ({
      event: rsvp.event,
      guestName: rsvp.guestName,
      guestEmail: rsvp.contacts.find((c) => c.channel === "email")?.destination ?? null,
      guestPhone: rsvp.contacts.find((c) => c.channel === "sms")?.destination ?? null,
      status: rsvp.status,
      plusOneCount: rsvp.plusOneCount,
      plusOneNames: rsvp.plusOneGuests.map((guest) => guest.name),
      approved: rsvp.approved,
      responded: rsvp.responded,
      note: rsvp.note,
      answers: rsvp.answers.map((answer) => ({
        question: answer.rsvpField.label,
        value: answer.value,
      })),
      checkedInAt: rsvp.checkIn?.checkedInAt ?? null,
      contacts: rsvp.contacts,
      notificationContacts: rsvp.notificationBindings,
      createdAt: rsvp.createdAt,
      updatedAt: rsvp.updatedAt,
    })),
    questionnaireSubmissions: questionnaireSubmissions.map(({ answers, ...submission }) => ({
      ...submission,
      answers: answers.map((answer) => ({ question: answer.rsvpField.label, value: answer.value })),
    })),
    pollVotes: pollVotes.map((vote) => ({
      event: vote.poll.event,
      question: vote.poll.question,
      choice: vote.option.text,
      voterName: vote.voterName,
      createdAt: vote.createdAt,
    })),
    potluckClaims: potluckClaims.map((claim) => ({
      event: claim.potluckItem.event,
      item: claim.potluckItem.label,
      quantity: claim.quantity,
      guestName: claim.guestName,
      createdAt: claim.createdAt,
    })),
    comments,
    coHostedEvents,
    hostedEvents: hostedEvents.map(({ _count, ...event }) => ({
      ...event,
      responseCount: _count.rsvps,
    })),
    uploads,
  };
}

export type AccountExport = NonNullable<Awaited<ReturnType<typeof buildAccountExport>>>;
