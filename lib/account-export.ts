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
const ACCOUNT_EXPORT_FORMAT = "rsvp-to-me.account-export";
const ACCOUNT_EXPORT_VERSION = 2;

const EVENT_REF = {
  select: { id: true, status: true, title: true, slug: true, startAt: true },
} as const;
const NOTIF_EVENT_REF = {
  select: { id: true, status: true, title: true, slug: true },
} as const;
const FIELD_META = { select: { label: true, fieldType: true } } as const;
const OPTION_FIELD_TYPES = new Set(["SELECT", "CHECKBOX"]);
const exportAnswer = (
  answer: { value: string; rsvpField: { label: string; fieldType: string } },
  hiddenDraft: boolean
) => ({
  question: hiddenDraft ? null : answer.rsvpField.label,
  value: hiddenDraft && OPTION_FIELD_TYPES.has(answer.rsvpField.fieldType) ? null : answer.value,
});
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
      answers: { select: { value: true, rsvpField: FIELD_META } },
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
        event: NOTIF_EVENT_REF,
        rsvp: { select: { event: NOTIF_EVENT_REF } },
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
        answers: { select: { value: true, rsvpField: FIELD_META } },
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
        id: true,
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

  const organizerEventIds = new Set([
    ...hostedEvents.map((event) => event.id),
    ...coHostedEvents.map((coHost) => coHost.event.id),
  ]);
  // Draft events are visible only to organizers (#1042); redact metadata from
  // non-organizer exports while keeping the guest's own records intact.
  const isHiddenDraft = (event: { id: string; status: string }) =>
    event.status === "DRAFT" && !organizerEventIds.has(event.id);
  const exportEventRef = (event: {
    id: string;
    status: string;
    title: string;
    slug: string;
    startAt: Date;
  }) =>
    isHiddenDraft(event) ? null : { title: event.title, slug: event.slug, startAt: event.startAt };
  const exportNotifEventRef = (event: {
    id: string;
    status: string;
    title: string;
    slug: string;
  }) => (isHiddenDraft(event) ? null : { title: event.title, slug: event.slug });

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
        scope: rsvp
          ? { rsvpFor: exportNotifEventRef(rsvp.event) }
          : event
            ? { event: exportNotifEventRef(event) }
            : "account",
        ...settings,
        categories,
        contacts: bindings,
      })),
      connections: [
        ...notificationConnections,
        ...(await db.notificationConnection.findMany({
          where: { userId, channel: "apprise" },
          select: {
            providerKey: true,
            label: true,
            lastSuccessAt: true,
            lastFailureAt: true,
            consecutiveFailures: true,
          },
        })),
      ],
    },
    // Internal row IDs stay out; they were only needed to find linked rows.
    rsvps: rsvps.map((rsvp) => {
      const hiddenDraft = isHiddenDraft(rsvp.event);
      return {
        event: exportEventRef(rsvp.event),
        guestName: rsvp.guestName,
        guestEmail: rsvp.contacts.find((c) => c.channel === "email")?.destination ?? null,
        guestPhone: rsvp.contacts.find((c) => c.channel === "sms")?.destination ?? null,
        status: rsvp.status,
        plusOneCount: rsvp.plusOneCount,
        plusOneNames: rsvp.plusOneGuests.map((guest) => guest.name),
        approved: rsvp.approved,
        responded: rsvp.responded,
        note: rsvp.note,
        answers: rsvp.answers.map((answer) => exportAnswer(answer, hiddenDraft)),
        checkedInAt: rsvp.checkIn?.checkedInAt ?? null,
        contacts: rsvp.contacts,
        notificationContacts: rsvp.notificationBindings,
        createdAt: rsvp.createdAt,
        updatedAt: rsvp.updatedAt,
      };
    }),
    questionnaireSubmissions: questionnaireSubmissions.map(({ answers, event, ...submission }) => {
      const hiddenDraft = isHiddenDraft(event);
      return {
        ...submission,
        event: exportEventRef(event),
        answers: answers.map((answer) => exportAnswer(answer, hiddenDraft)),
      };
    }),
    pollVotes: pollVotes.map((vote) => {
      const hiddenDraft = isHiddenDraft(vote.poll.event);
      return {
        event: exportEventRef(vote.poll.event),
        question: hiddenDraft ? null : vote.poll.question,
        choice: hiddenDraft ? null : vote.option.text,
        voterName: vote.voterName,
        createdAt: vote.createdAt,
      };
    }),
    potluckClaims: potluckClaims.map((claim) => {
      const hiddenDraft = isHiddenDraft(claim.potluckItem.event);
      return {
        event: exportEventRef(claim.potluckItem.event),
        item: hiddenDraft ? null : claim.potluckItem.label,
        quantity: claim.quantity,
        guestName: claim.guestName,
        createdAt: claim.createdAt,
      };
    }),
    comments: comments.map(({ event, ...comment }) => ({
      ...comment,
      event: exportEventRef(event),
    })),
    coHostedEvents: coHostedEvents.map(({ displayName, event }) => ({
      displayName,
      event: { title: event.title, slug: event.slug, startAt: event.startAt },
    })),
    hostedEvents: hostedEvents.map(({ _count, ...event }) => {
      const { id: _id, ...publicEvent } = event;
      void _id;
      return { ...publicEvent, responseCount: _count.rsvps };
    }),
    uploads,
  };
}
