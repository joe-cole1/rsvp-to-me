"use client";

import { useState, useEffect } from "react";
import NextImage from "@/components/ui/UploadedImage";
import type { ResolvedTheme } from "@/lib/theme";
import type { EffectConfig } from "@/lib/effects";
import { HostBar } from "./HostBar";
import { EventAtmosphere } from "./EventAtmosphere";
import { maskContactName } from "@/lib/public-name";
import { useOrganizerName } from "./event-page/organizer-name";
import type { EventData, GuestRsvp, RenderAvatar, SessionUser } from "./event-page/types";
import { buildStyles } from "./event-page/styles";
import { ActivityFeed } from "./event-page/ActivityFeed";
import { EventHero } from "./event-page/EventHero";
import { GuestInviteFriendCard } from "./event-page/GuestInviteFriendCard";
import { GuestListSection } from "./event-page/GuestListSection";
import { GuestSharingCard } from "./event-page/GuestSharingCard";
import { InfoSectionsBlock } from "./event-page/InfoSectionsBlock";
import { PendingApprovalsCard } from "./event-page/PendingApprovals";
import { PollsSection } from "./event-page/PollsSection";
import { PotluckSection } from "./event-page/PotluckSection";
import {
  QuestionnaireSection,
  type ViewerQuestionnaireSubmission,
} from "./event-page/QuestionnaireSection";
import { RsvpSection } from "./event-page/RsvpSection";

/**
 * The public event page. It owns the optimistic `event` copy and the visitor name that
 * several sections share; each section owns its own drafts, dialogs and server calls.
 */
export function EventPage({
  event: initial,
  isHost,
  theme: t,
  effect = null,
  coverUploadEnabled = false,
  guestRsvp = null,
  sessionUser = null,
  channelConfig = { email: true, sms: true },
  telegramEnabled = false,
  initialVoterName = "",
  initialQuestionnaireSubmission = null,
  hasPassword = false,
}: {
  event: EventData;
  isHost: boolean;
  theme: ResolvedTheme;
  effect?: EffectConfig | null;
  coverUploadEnabled?: boolean;
  guestRsvp?: GuestRsvp | null;
  sessionUser?: SessionUser | null;
  channelConfig?: { email: boolean; sms: boolean };
  telegramEnabled?: boolean;
  initialVoterName?: string;
  initialQuestionnaireSubmission?: ViewerQuestionnaireSubmission | null;
  hasPassword?: boolean;
}) {
  const [event, setEvent] = useState(initial);
  const [prevInitial, setPrevInitial] = useState(initial);
  if (initial !== prevInitial) {
    setPrevInitial(initial);
    setEvent(initial);
  }

  const [voterNameDraft, setVoterNameDraft] = useState(
    initialVoterName || maskContactName(sessionUser?.name, "")
  );
  const organizerName = useOrganizerName(event);

  useEffect(() => {
    const handleScrollToHash = () => {
      const hash = window.location.hash;
      if (!hash) return;
      const id = hash.substring(1);
      const element = document.getElementById(id);
      if (element) {
        element.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    };

    const timer = setTimeout(handleScrollToHash, 250);

    window.addEventListener("hashchange", handleScrollToHash);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("hashchange", handleScrollToHash);
    };
  }, [event]);

  const getAvatarUrl = (name: string, rsvpId?: string | null) => {
    // Check host
    const isHostName = name === organizerName || name === event.host.name;
    if (isHostName && event.host.avatarUrl) {
      return event.host.avatarUrl;
    }
    // "Guest" stands for everyone whose stored name was a contact, so it matches nobody.
    return event.rsvps.find((r) =>
      rsvpId ? r.id === rsvpId : r.guestName === name && name !== "Guest"
    )?.user?.avatarUrl;
  };

  const renderAvatar: RenderAvatar = (name, rsvpId, customStyle) => {
    const url = getAvatarUrl(name, rsvpId);
    return (
      <div
        style={{
          width: "28px",
          height: "28px",
          borderRadius: "50%",
          background: t.avatarGradient,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "12px",
          fontWeight: 700,
          color: t.accentFg,
          flexShrink: 0,
          minWidth: "28px",
          ...customStyle,
          ...(url ? { position: "relative", overflow: "hidden" } : {}),
        }}
      >
        {url ? (
          <NextImage src={url} alt={name} fill sizes="48px" style={{ objectFit: "cover" }} />
        ) : (
          name[0]?.toUpperCase() || "?"
        )}
      </div>
    );
  };

  const rsvpEnabled = event.rsvpEnabled !== false;
  const rsvpStatus = guestRsvp?.status ?? null;
  const rsvpDone = guestRsvp?.responded ?? false;
  const now = new Date();
  const eventStarted = new Date(event.startAt) <= now;
  const deadlinePassed = event.rsvpDeadline ? new Date(event.rsvpDeadline) < now : false;
  const rsvpOpen =
    !eventStarted &&
    (!deadlinePassed || (Boolean(guestRsvp?.editToken) && event.allowEditAfterDeadline));

  const S = buildStyles(t);

  return (
    <div style={S.page}>
      <EventAtmosphere theme={t} effect={effect} />

      <div style={S.container}>
        <EventHero
          event={event}
          setEvent={setEvent}
          renderAvatar={renderAvatar}
          t={t}
          isHost={isHost}
          coverUploadEnabled={coverUploadEnabled}
        />

        <InfoSectionsBlock event={event} setEvent={setEvent} t={t} isHost={isHost} />

        {rsvpEnabled && (
          <>
            <RsvpSection
              event={event}
              t={t}
              isHost={isHost}
              guestEditToken={guestRsvp?.editToken ?? null}
              rsvpStatus={rsvpStatus}
              rsvpDone={rsvpDone}
              rsvpApproved={guestRsvp?.approved ?? true}
            />

            <PendingApprovalsCard
              event={event}
              setEvent={setEvent}
              renderAvatar={renderAvatar}
              t={t}
              isHost={isHost}
            />
          </>
        )}

        <GuestSharingCard event={event} t={t} isHost={isHost} />

        {/* ── Guest Invite Friend Block (for private events when guestsCanInvite is enabled) ── */}
        {rsvpEnabled &&
          !isHost &&
          event.visibility === "PRIVATE" &&
          event.guestsCanInvite &&
          rsvpDone &&
          (rsvpStatus === "GOING" || rsvpStatus === "MAYBE") && (
            <GuestInviteFriendCard
              eventId={event.id}
              guestToken={guestRsvp?.editToken ?? ""}
              theme={t}
            />
          )}

        {!rsvpEnabled && (
          <QuestionnaireSection
            event={event}
            t={t}
            isHost={isHost}
            initialSubmission={initialQuestionnaireSubmission}
            hasSessionName={Boolean(sessionUser?.name?.trim())}
            voterNameDraft={voterNameDraft}
            setVoterNameDraft={setVoterNameDraft}
          />
        )}

        <PollsSection
          event={event}
          setEvent={setEvent}
          t={t}
          isHost={isHost}
          guestRsvp={guestRsvp}
          sessionName={sessionUser?.name}
          voterNameDraft={voterNameDraft}
          setVoterNameDraft={setVoterNameDraft}
          rsvpOpen={rsvpOpen}
        />

        {rsvpEnabled && (
          <>
            <PotluckSection
              event={event}
              setEvent={setEvent}
              t={t}
              isHost={isHost}
              guestRsvp={guestRsvp}
              rsvpOpen={rsvpOpen}
            />

            <GuestListSection event={event} renderAvatar={renderAvatar} t={t} isHost={isHost} />
          </>
        )}

        <ActivityFeed
          event={event}
          setEvent={setEvent}
          renderAvatar={renderAvatar}
          t={t}
          isHost={isHost}
          guestRsvp={guestRsvp}
          sessionUser={sessionUser}
          voterNameDraft={voterNameDraft}
          setVoterNameDraft={setVoterNameDraft}
        />

        <p
          style={{
            textAlign: "center",
            marginTop: "32px",
            fontSize: "12px",
            color: t.textMuted,
            opacity: 0.5,
          }}
        >
          rsvp to me
        </p>
      </div>

      {isHost && (
        <HostBar
          eventId={event.id}
          eventSlug={event.slug}
          theme={t}
          visibility={event.visibility}
          channelConfig={channelConfig}
          telegramEnabled={telegramEnabled}
          rsvpEnabled={rsvpEnabled}
          hasPassword={hasPassword}
        />
      )}
    </div>
  );
}
