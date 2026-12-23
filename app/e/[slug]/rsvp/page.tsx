import { getRequestTranslator } from "@/i18n/server";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/session-user";
import { resolveEventAccess } from "@/lib/eventAccess";
import { resolveEventTheme } from "@/lib/theme";
import { RsvpFlow } from "@/components/rsvp/RsvpFlow";
import { getChannelConfig } from "@/lib/config";
import { resolveEventEffect } from "@/lib/effect-catalog";
import { eventSubpageMetadata } from "../event-metadata";

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{
    organizerRsvp?: string | string[];
    token?: string | string[];
    status?: string | string[];
    return?: string | string[];
  }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const translate = await getRequestTranslator();
  return eventSubpageMetadata(slug, translate("Ui.Rsvp.RsvpFlow.rsvp"));
}

export default async function RsvpPage({ params, searchParams }: Props) {
  const translate = await getRequestTranslator();
  const { slug } = await params;
  const query = await searchParams;
  // A repeated parameter counts as missing.
  const [organizerRsvp, token, status, returnTo] = [
    query.organizerRsvp,
    query.token,
    query.status,
    query.return,
  ].map((value) => (typeof value === "string" ? value : undefined));

  const [sessionUser, channelConfig] = await Promise.all([getSessionUser(), getChannelConfig()]);

  const validStatuses = ["GOING", "MAYBE", "NO"] as const;
  const initialStatus = validStatuses.find((s) => s === status?.toUpperCase());
  const returnSection = returnTo === "potluck" || returnTo === "polls" ? returnTo : undefined;

  // One read, so the access gate judges the same rows the form shows.
  const event = await db.event.findUnique({
    where: { slug },
    include: {
      theme: true,
      coHosts: { select: { userId: true } },
      rsvpFields: { orderBy: { order: "asc" } },
      polls: { orderBy: { createdAt: "asc" }, select: { id: true, question: true } },
      potluckItems: { orderBy: { createdAt: "asc" }, select: { id: true, label: true } },
    },
  });

  if (!event || event.status === "CANCELLED" || event.status === "DELETED") notFound();

  // Enforce the draft/visibility/password gate before any redirect so a DRAFT
  // event returns 404 to non-organizers without revealing event flags (#1042).
  const { decision } = await resolveEventAccess(event, slug, { token, admin: !!organizerRsvp });
  if (decision === "not-found") notFound();

  if (event.rsvpEnabled === false) redirect(`/e/${slug}`);

  // Gate RSVPs after deadline
  const isOrganizer =
    !!sessionUser &&
    (sessionUser.role === "ADMIN" ||
      event.hostId === sessionUser.id ||
      event.coHosts.some((ch) => ch.userId === sessionUser.id));

  const deadline = event.rsvpDeadline ? new Date(event.rsvpDeadline) : null;
  const now = new Date();
  const deadlinePassed = deadline ? deadline < now : false;
  const eventStarted = event.startAt <= now;

  if (eventStarted && !isOrganizer && !token) redirect(`/e/${slug}`);

  if (deadlinePassed && !eventStarted && !isOrganizer) {
    const isEditAllowed = !!token && event.allowEditAfterDeadline;
    if (!isEditAllowed) {
      redirect(`/e/${slug}`);
    }
  }

  // Enforce the visibility/password gate before rendering the RSVP flow — a
  // valid token, host session, or unlock cookie is required for PRIVATE or
  // password-protected events. New guests reach public events normally.
  if (decision !== "granted") redirect(`/e/${slug}`);

  // Edit flow — token provided
  if (organizerRsvp && (!isOrganizer || token)) notFound();
  // New RSVP flow — status from URL
  const isEdit = !!(token || organizerRsvp);
  if (!isEdit && !initialStatus) redirect(`/e/${slug}`);

  const effect = await resolveEventEffect(event.theme);
  const theme = resolveEventTheme(event.theme);

  const rsvpEvent = {
    id: event.id,
    slug: event.slug,
    title: event.title,
    startAt: event.startAt,
    endAt: event.endAt,
    timezone: event.timezone,
    locationName: event.locationName,
    plusOneAllowed: event.plusOneAllowed,
    plusOneMax: event.plusOneMax,
    plusOneNamesRequired: event.plusOneNamesRequired,
    maybeEnabled: event.maybeEnabled,
    questionnaireEnabled: event.questionnaireEnabled,
    rsvpFields: event.rsvpFields,
    polls: event.polls,
    potluckItems: event.potluckItems,
  };

  if (isEdit) {
    const rsvp = await db.rSVP.findUnique({
      where: organizerRsvp ? { id: organizerRsvp, eventId: event.id } : { editToken: token },
      include: {
        plusOneGuests: { orderBy: { order: "asc" } },
        contacts: { select: { channel: true } },
        answers: true,
      },
    });
    if (!rsvp || rsvp.eventId !== event.id) notFound();

    return (
      <RsvpFlow
        event={rsvpEvent}
        theme={theme}
        effect={effect}
        existingRsvp={{
          id: rsvp.id,
          editToken: organizerRsvp ? "" : rsvp.editToken,
          guestName: rsvp.guestName,
          status: (rsvp.status === "INVITED" ? "GOING" : rsvp.status) as "GOING" | "MAYBE" | "NO",
          plusOneCount: rsvp.plusOneCount,
          note: rsvp.note,
          plusOneGuests: rsvp.plusOneGuests,
          answers: rsvp.answers.map((a) => ({ rsvpFieldId: a.rsvpFieldId, value: a.value })),
          // #754: pass only whether a contact exists, never the contact itself.
          hasContact: rsvp.contacts.length > 0,
          responded: rsvp.responded,
        }}
        initialStatus={initialStatus}
        returnPath={returnTo === "guests" ? `/e/${slug}/guests` : undefined}
        returnSection={returnSection}
        channelConfig={channelConfig}
        organizerOverride={isOrganizer}
        readOnlyReason={
          eventStarted && !isOrganizer ? translate("Ui.Rsvp.Route.editingClosed") : undefined
        }
      />
    );
  }

  return (
    <RsvpFlow
      event={rsvpEvent}
      theme={theme}
      effect={effect}
      initialStatus={initialStatus}
      returnSection={returnSection}
      channelConfig={channelConfig}
    />
  );
}
