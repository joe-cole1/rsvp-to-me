import "server-only";
import { cache } from "react";
import type { Comment } from "@/app/generated/prisma/client";
import { db } from "@/lib/db";
import { invitedGuestsForViewer, stripHostOnlyEventData } from "@/lib/guestList";

type EventPageData = NonNullable<Awaited<ReturnType<typeof getEventPageData>>>;

/**
 * The event and its content, shared by `generateMetadata` and the page.
 *
 * Keep this one read: the access gate must judge the same rows the page shows.
 * Reading the content again after the gate would let a visitor who was allowed a
 * moment ago receive content added after the event became private.
 */
export const getEventPageData = cache((slug: string) =>
  db.event.findUnique({
    where: { slug },
    include: {
      theme: true,
      host: { select: { id: true, name: true, email: true, avatarUrl: true } },
      infoSections: { orderBy: { order: "asc" } },
      rsvpFields: { orderBy: { order: "asc" } },
      coHosts: {
        select: {
          id: true,
          userId: true,
          displayName: true,
          user: { select: { name: true, email: true } },
        },
      },
      rsvps: {
        where: { approved: true, status: { not: "INVITED" } },
        select: {
          id: true,
          guestName: true,
          status: true,
          plusOneCount: true,
          note: true,
          createdAt: true,
          user: { select: { avatarUrl: true } },
        },
        orderBy: { createdAt: "asc" },
      },
      updates: { orderBy: { createdAt: "desc" } },
      potluckItems: {
        include: { claims: { orderBy: { createdAt: "asc" } } },
        orderBy: { createdAt: "asc" },
      },
      comments: {
        where: { parentId: null },
        include: { replies: { orderBy: { createdAt: "asc" } } },
        orderBy: { createdAt: "desc" },
        take: 50,
      },
      activityEvents: {
        // Comment bodies already come from Comment. Never serialize their
        // duplicate activity previews, which can outlive a moderated comment.
        where: { type: { not: "comment_new" } },
        // #980: the poll's current anonymity decides what guests see.
        include: { poll: { select: { hideVoters: true } } },
        orderBy: { createdAt: "desc" },
        take: 100,
      },
      polls: {
        orderBy: { createdAt: "asc" },
        include: {
          options: {
            orderBy: { createdAt: "asc" },
            include: {
              votes: {
                select: {
                  id: true,
                  voterName: true,
                  rsvpId: true,
                  userId: true,
                  voterTokenHash: true,
                  createdAt: true,
                },
              },
            },
          },
        },
      },
    },
  })
);

/** RSVPs awaiting the host's approval. Host-only: the rows carry guest emails. */
export async function getPendingRsvps(eventId: string) {
  const rows = await db.rSVP.findMany({
    where: { eventId, approved: false, status: { not: "INVITED" } },
    select: {
      id: true,
      guestName: true,
      contacts: { where: { channel: "email" }, select: { destination: true } },
      status: true,
      plusOneCount: true,
      createdAt: true,
    },
    orderBy: { createdAt: "asc" },
  });
  return rows.map(({ contacts, ...rsvp }) => ({
    ...rsvp,
    guestEmail: contacts[0]?.destination ?? null,
  }));
}

/**
 * The name an anonymous browser last used on this event, to prefill its next
 * vote, comment or questionnaire. The later activity wins a tie.
 */
export function latestVoterName(
  voterTokenHash: string | null,
  submission: { respondentName: string; updatedAt: Date } | null,
  { polls, comments }: Pick<EventPageData, "polls" | "comments">
): string {
  const used = submission ? [{ name: submission.respondentName, at: submission.updatedAt }] : [];
  if (voterTokenHash) {
    for (const vote of polls.flatMap((poll) => poll.options.flatMap((option) => option.votes))) {
      if (vote.voterTokenHash === voterTokenHash)
        used.push({ name: vote.voterName, at: vote.createdAt });
    }
    for (const comment of comments.flatMap((thread) => [thread, ...thread.replies])) {
      if (comment.voterTokenHash === voterTokenHash)
        used.push({ name: comment.guestName, at: comment.createdAt });
    }
  }
  return used.reduce((latest, entry) => (entry.at >= latest.at ? entry : latest), {
    name: "",
    at: new Date(0),
  }).name;
}

function publicCommentFields({
  id,
  eventId,
  guestName,
  rsvpId,
  body,
  parentId,
  createdAt,
}: Comment) {
  return { id, eventId, guestName, rsvpId, body, parentId, createdAt };
}

type EventPageViewer = {
  isHost: boolean;
  isLoggedInGuest: boolean;
  hasValidToken: boolean;
  userId: string | undefined;
  guestRsvpId: string | undefined;
  voterTokenHash: string | null;
};

/**
 * SEC-32: the event object is passed into a Client Component, so every field
 * is serialized into the RSC payload and readable by anyone who can load the
 * page — not just what the UI visibly renders. Strip host-only data (co-host/
 * host emails; the guest list when the visibility gate hides it) and server-
 * internal fields (passwordHash, voterTokenHash) before crossing the client boundary.
 * RSVPs and the potluck left on an info-only event stay dormant, so they are dropped too.
 */
export function buildEventPayload(
  { passwordHash, ...event }: EventPageData,
  guests: ReturnType<typeof invitedGuestsForViewer> & {
    pendingRsvps: Awaited<ReturnType<typeof getPendingRsvps>>;
  },
  { isHost, isLoggedInGuest, hasValidToken, userId, guestRsvpId, voterTokenHash }: EventPageViewer
) {
  const isOwnRsvp = (rsvpId: string | null) => !!guestRsvpId && rsvpId === guestRsvpId;
  const eventForClient = stripHostOnlyEventData(
    {
      ...event,
      ...guests,
      rsvps: event.rsvpEnabled ? event.rsvps : [],
      comments: event.comments.map((comment) => ({
        ...publicCommentFields(comment),
        replies: comment.replies.map(publicCommentFields),
      })),
      potluckItems: (event.rsvpEnabled ? event.potluckItems : []).map((item) => ({
        ...item,
        claims: item.claims.map(({ rsvpId, userId: claimantId, ...claim }) => ({
          ...claim,
          isMine: isHost ? claimantId === userId : isOwnRsvp(rsvpId),
        })),
      })),
      polls: event.polls.map((poll) => ({
        ...poll,
        options: poll.options.map((option) => ({
          ...option,
          votes: option.votes.map(
            ({ rsvpId, userId: voterId, voterTokenHash: tokenHash, ...vote }) => ({
              ...vote,
              isMine: isHost
                ? voterId === userId
                : isOwnRsvp(rsvpId) ||
                  (!!userId && voterId === userId) ||
                  (!!voterTokenHash && tokenHash === voterTokenHash),
            })
          ),
        })),
      })),
    },
    { isHost, isLoggedInGuest, hasValidToken }
  );
  return { eventForClient, hasPassword: Boolean(passwordHash) };
}
