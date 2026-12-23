import { getRequestLocale, getRequestTranslator } from "@/i18n/server";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { resolveEventAccess } from "@/lib/eventAccess";
import { APP_SHELL_THEME, resolveEventTheme } from "@/lib/theme";
import { resolveEventEffect } from "@/lib/effect-catalog";
import { EventPage } from "@/components/event/EventPage";
import { PasswordGate } from "@/components/event/PasswordGate";
import { buttonProps } from "@/components/ui/Button";
import { StatePage } from "@/components/ui/StatePage";
import { getChannelConfig } from "@/lib/config";
import { isTelegramOffered } from "@/lib/apprise/telegram";
import { invitedGuestsForViewer } from "@/lib/guestList";
import { maskContactName } from "@/lib/public-name";
import { isGuestRowShown, resolveGuestRsvpDisplay } from "@/lib/guestRsvpDisplay";
import { buildEventSocialMetadata } from "@/lib/event-social";
import { readPollVoterTokenHash } from "@/lib/poll-voter-token";
import {
  buildEventPayload,
  getEventPageData,
  getPendingRsvps,
  latestVoterName,
} from "./event-page-data";

export async function generateMetadata(props: PageProps<"/e/[slug]">): Promise<Metadata> {
  const { slug } = await props.params;
  const event = await getEventPageData(slug);
  const [locale, translate] = await Promise.all([getRequestLocale(), getRequestTranslator()]);
  return buildEventSocialMetadata(event, slug, {
    locale,
    translate: (key, values) => translate(`Ui.Event.Social.${key}`, values),
  });
}

export default async function EventRoute(props: PageProps<"/e/[slug]">) {
  const { slug } = await props.params;
  const translate = await getRequestTranslator();
  const searchParams = await props.searchParams;
  const isPreview = searchParams?.preview === "1";
  const token = typeof searchParams?.token === "string" ? searchParams.token : undefined;

  const event = await getEventPageData(slug);

  if (!event) notFound();

  if (event.status === "DELETED") {
    return (
      <StatePage
        title={translate("Ui.Event.Page.deletedTitle")}
        description={translate("Ui.Event.Page.deletedDescription")}
        actions={
          <Link href="/" {...buttonProps(APP_SHELL_THEME, { variant: "primary" })}>
            {translate("Ui.Errors.Common.home")}
          </Link>
        }
      />
    );
  }

  if (event.status === "CANCELLED") notFound();

  const { sessionUser, isHost, hasValidToken, isLoggedInGuest, loggedInUserRsvp, decision } =
    await resolveEventAccess(event, slug, {
      token,
      isPreview,
      admin: searchParams?.admin === "1",
    });

  if (decision === "not-found") notFound();

  if (decision === "password") {
    // Password is a valid access path — show the entry form.
    return <PasswordGate slug={slug} />;
  }

  if (decision === "private-blocked") {
    return (
      <StatePage
        title={translate("Ui.Event.Page.privateTitle")}
        description={translate("Ui.Event.Page.privateDescription")}
        actions={
          <Link
            href={`/auth/sign-in?redirect=/e/${slug}`}
            {...buttonProps(APP_SHELL_THEME, { variant: "primary" })}
          >
            {translate("Ui.Event.Page.signIn")}
          </Link>
        }
      />
    );
  }

  const { rsvpEnabled } = event;
  const invitedDisplay = resolveGuestRsvpDisplay(event, isHost).INVITED;
  const [
    viewerRsvp,
    pendingRsvps,
    invitedRows,
    effect,
    channelConfig,
    telegramEnabled,
    voterTokenHash,
  ] = await Promise.all([
    rsvpEnabled && token
      ? db.rSVP.findFirst({
          where: { editToken: token, eventId: event.id },
          select: {
            id: true,
            guestName: true,
            editToken: true,
            status: true,
            responded: true,
            approved: true,
            _count: { select: { answers: true } },
          },
        })
      : loggedInUserRsvp,
    rsvpEnabled && isHost ? getPendingRsvps(event.id) : [],
    // #811: Invited guests are queried only when the host shows that row, and
    // reach the client only as names and/or a count (see invitedGuestsForViewer).
    rsvpEnabled && isGuestRowShown(invitedDisplay)
      ? db.rSVP.findMany({
          where: { eventId: event.id, status: "INVITED" },
          select: { id: true, guestName: true },
          orderBy: { createdAt: "asc" },
        })
      : [],
    resolveEventEffect(event.theme),
    getChannelConfig(),
    isHost && isTelegramOffered(),
    readPollVoterTokenHash(),
  ]);

  const guestRsvp = viewerRsvp
    ? {
        id: viewerRsvp.id,
        guestName: viewerRsvp.guestName,
        editToken: viewerRsvp.editToken,
        status: viewerRsvp.status as "GOING" | "MAYBE" | "NO" | "INVITED",
        hasAnswers: viewerRsvp._count.answers > 0,
        responded: viewerRsvp.responded,
        approved: viewerRsvp.approved,
      }
    : null;

  const submissionKey = sessionUser
    ? { eventId_userId: { eventId: event.id, userId: sessionUser.id } }
    : voterTokenHash && { eventId_voterTokenHash: { eventId: event.id, voterTokenHash } };
  const submission =
    !rsvpEnabled && !isHost && event.rsvpFields.length > 0 && submissionKey
      ? await db.questionnaireSubmission.findUnique({
          where: submissionKey,
          include: { answers: { select: { rsvpFieldId: true, value: true } } },
        })
      : null;

  const initialVoterName =
    isHost || guestRsvp
      ? ""
      : // The name goes into a public vote or comment, so it is never a contact.
        maskContactName(sessionUser?.name, null) ||
        maskContactName(latestVoterName(voterTokenHash, submission, event), "");

  const { eventForClient, hasPassword } = buildEventPayload(
    event,
    { pendingRsvps, ...invitedGuestsForViewer(invitedDisplay, invitedRows) },
    {
      isHost,
      isLoggedInGuest,
      hasValidToken,
      userId: sessionUser?.id,
      guestRsvpId: guestRsvp?.id,
      voterTokenHash,
    }
  );

  return (
    <EventPage
      event={eventForClient as Parameters<typeof EventPage>[0]["event"]}
      isHost={isHost}
      theme={resolveEventTheme(event.theme)}
      effect={effect}
      coverUploadEnabled={true}
      guestRsvp={guestRsvp}
      sessionUser={sessionUser}
      channelConfig={channelConfig}
      telegramEnabled={telegramEnabled}
      initialVoterName={initialVoterName}
      initialQuestionnaireSubmission={
        submission && {
          respondentName: submission.respondentName,
          updatedAt: submission.updatedAt.toISOString(),
          answers: Object.fromEntries(submission.answers.map((a) => [a.rsvpFieldId, a.value])),
        }
      }
      hasPassword={hasPassword}
    />
  );
}
