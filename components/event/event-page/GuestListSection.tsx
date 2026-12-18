"use client";

import type { CSSProperties } from "react";
import { useTranslations } from "next-intl";

import { buttonProps } from "@/components/ui/Button";
import { Settings, Users } from "lucide-react";
import type { EventData, RenderAvatar } from "./types";
import type { ResolvedTheme } from "@/lib/theme";
import { EventCard } from "./EventCard";
import { GuestRsvpGroup } from "../GuestRsvpGroup";
import {
  isGuestRowShown,
  resolveGuestRsvpDisplay,
  showGuestResponseTotal,
} from "@/lib/guestRsvpDisplay";

function GuestPill({
  guest,
  t,
  renderAvatar,
  opacity,
}: {
  guest: {
    id?: string;
    guestName: string;
    plusOneCount?: number;
    note?: string | null;
  };
  t: ResolvedTheme;
  renderAvatar: RenderAvatar;
  opacity?: number;
}) {
  const { guestName, plusOneCount = 0, note } = guest;
  return (
    <div
      style={{
        display: "flex",
        alignItems: note ? "flex-start" : "center",
        gap: "8px",
        padding: "6px 12px",
        borderRadius: "14px",
        background: t.pillBg,
        border: `1px solid ${t.pillBorder}`,
        fontSize: "13px",
        opacity,
      }}
    >
      {renderAvatar(guestName, guest.id, {
        width: "20px",
        height: "20px",
        fontSize: "10px",
        minWidth: "20px",
        marginTop: note ? "2px" : 0,
      })}
      <div>
        <div>
          {guestName}
          {plusOneCount > 0 && ` +${plusOneCount}`}
        </div>
        {note && (
          <div style={{ fontSize: "11px", color: t.textMuted, marginTop: "2px" }}>{note}</div>
        )}
      </div>
    </div>
  );
}

const pillRowStyle: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "8px" };

export function GuestListSection({
  event,
  renderAvatar,
  t,
  isHost,
}: {
  event: EventData;
  renderAvatar: RenderAvatar;
  t: ResolvedTheme;
  isHost: boolean;
}) {
  const translate = useTranslations("Ui.Event.GuestListSection");
  const going = event.rsvps.filter((r) => r.status === "GOING");
  const maybe = event.rsvps.filter((r) => r.status === "MAYBE");
  const no = event.rsvps.filter((r) => r.status === "NO");

  const display = resolveGuestRsvpDisplay(event, isHost);
  const showTotal = showGuestResponseTotal(display);
  const invitedGuests = event.invitedGuests ?? [];
  const invitedCount = event.invitedCount ?? 0;
  const showInvited =
    isGuestRowShown(display.INVITED) && (invitedGuests.length > 0 || invitedCount > 0);
  const hasVisibleRsvps =
    showInvited ||
    event.rsvps.some((r) => (display[r.status] ? isGuestRowShown(display[r.status]) : true));
  return (
    <>
      {/* ── Guest List ── */}
      {(isHost || (event.guestListVis === "ALL" && hasVisibleRsvps)) && (
        <EventCard theme={t}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: "16px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <Users size={16} style={{ color: t.accent }} />
              <span style={{ fontWeight: 700 }}>
                {translate("guests")}
                {showTotal ? ` (${event.rsvps.length})` : ""}
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <a href={`/e/${event.slug}/guests`} {...buttonProps(t, { variant: "secondary" })}>
                {translate("viewAll")}
              </a>
              {isHost && (
                <a
                  href={`/e/${event.slug}/settings?section=rsvp`}
                  aria-label={translate("rsvpSettings")}
                  title={translate("rsvpSettings")}
                  {...buttonProps(t, { variant: "icon" })}
                >
                  <Settings size={13} />
                </a>
              )}
            </div>
          </div>
          {going.length > 0 && (
            <GuestRsvpGroup
              label={translate("going")}
              count={going.reduce((sum, r) => sum + 1 + r.plusOneCount, 0)}
              display={display.GOING}
              t={t}
            >
              <div style={pillRowStyle}>
                {going.map((r) => (
                  <GuestPill key={r.id} guest={r} t={t} renderAvatar={renderAvatar} />
                ))}
              </div>
            </GuestRsvpGroup>
          )}
          {maybe.length > 0 && (
            <GuestRsvpGroup
              label={translate("maybe")}
              count={maybe.length}
              display={display.MAYBE}
              t={t}
            >
              <div style={pillRowStyle}>
                {maybe.map(({ id, guestName, plusOneCount }) => (
                  <GuestPill
                    key={id}
                    guest={{ id, guestName, plusOneCount }}
                    t={t}
                    renderAvatar={renderAvatar}
                    opacity={0.75}
                  />
                ))}
              </div>
            </GuestRsvpGroup>
          )}
          {no.length > 0 && (
            <GuestRsvpGroup
              label={translate("canTMake")}
              count={no.length}
              display={display.NO}
              t={t}
            >
              <div style={pillRowStyle}>
                {no.map(({ id, guestName }) => (
                  <GuestPill
                    key={id}
                    guest={{ id, guestName }}
                    t={t}
                    renderAvatar={renderAvatar}
                    opacity={0.45}
                  />
                ))}
              </div>
            </GuestRsvpGroup>
          )}
          {showInvited && (
            <GuestRsvpGroup
              label={translate("invited")}
              count={invitedCount}
              display={display.INVITED}
              t={t}
            >
              <div style={pillRowStyle}>
                {invitedGuests.map(({ id, guestName }) => (
                  <GuestPill key={id} guest={{ guestName }} t={t} renderAvatar={renderAvatar} />
                ))}
              </div>
            </GuestRsvpGroup>
          )}
        </EventCard>
      )}
    </>
  );
}
