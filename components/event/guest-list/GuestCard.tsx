"use client";

import type { CSSProperties, ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button, buttonProps } from "@/components/ui/Button";
import { hasCountryCode } from "@/lib/phone";
import type { ResolvedTheme } from "@/lib/theme";
import type { CheckIn } from "./types";

/** One guest in the list: a round badge, the details, and the host's actions. */
export function GuestCard({
  t,
  badge,
  badgeStyle,
  highlighted = false,
  removing = false,
  actions,
  children,
}: {
  t: ResolvedTheme;
  badge: ReactNode;
  badgeStyle?: CSSProperties;
  highlighted?: boolean;
  removing?: boolean;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      style={{
        background: t.cardBg,
        border: highlighted ? `2px solid ${t.accent}` : `1px solid ${t.cardBorder}`,
        borderRadius: "14px",
        padding: "14px 18px",
        marginBottom: "8px",
        display: "flex",
        alignItems: "flex-start",
        gap: "14px",
        opacity: removing ? 0.5 : 1,
      }}
    >
      <div
        style={{
          width: "38px",
          height: "38px",
          borderRadius: "50%",
          background: t.pillBg,
          border: `1px solid ${t.cardBorder}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontWeight: 800,
          fontSize: "15px",
          flexShrink: 0,
          ...badgeStyle,
        }}
      >
        {badge}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
      {actions && (
        <div style={{ display: "flex", flexDirection: "column", gap: "6px", flexShrink: 0 }}>
          {actions}
        </div>
      )}
    </div>
  );
}

/** The name, then its status pills. */
export function GuestNameRow({ name, children }: { name?: string; children: ReactNode }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
      {name && <span style={{ fontWeight: 700, fontSize: "15px" }}>{name}</span>}
      {children}
    </div>
  );
}

export function StatusPill({
  t,
  style,
  children,
}: {
  t: ResolvedTheme;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <span
      style={{
        fontSize: "11px",
        fontWeight: 700,
        padding: "2px 8px",
        borderRadius: "99px",
        background: t.pillBg,
        ...style,
      }}
    >
      {children}
    </span>
  );
}

export function ArrivedPill({ t }: { t: ResolvedTheme }) {
  const translate = useTranslations("Ui.Event.GuestListFilter");
  return (
    <StatusPill t={t} style={{ background: t.accentBg, color: t.accentText }}>
      {translate("arrived2")}
    </StatusPill>
  );
}

/** Beside a number saved without a country code: texts to it are skipped. */
export function CountryCodePill({ t, phone }: { t: ResolvedTheme; phone: string }) {
  const translate = useTranslations("Ui.Event.GuestListFilter");
  if (hasCountryCode(phone)) return null;
  return (
    <StatusPill t={t} style={{ color: t.textSecondary, whiteSpace: "nowrap" }}>
      {translate("needsCountryCode")}
    </StatusPill>
  );
}

/** " · Checked in 8:00 PM", in the event's timezone. */
export function CheckedInTime({ checkIn, timezone }: { checkIn: CheckIn; timezone: string }) {
  const translate = useTranslations("Ui.Event.GuestListFilter");
  const locale = useLocale();
  return (
    <>
      {translate("checked")}
      {new Intl.DateTimeFormat(locale, {
        hour: "numeric",
        minute: "2-digit",
        timeZone: timezone,
      }).format(new Date(checkIn.checkedInAt))}
    </>
  );
}

/** Check in, or take it back in two clicks. The list allows one open confirmation at a time. */
export function CheckInButton({
  t,
  checkedIn,
  saving,
  confirming,
  onToggle,
}: {
  t: ResolvedTheme;
  checkedIn: boolean;
  saving: boolean;
  confirming: boolean;
  onToggle: () => void;
}) {
  const translate = useTranslations("Ui.Event.GuestListFilter");
  return (
    <Button
      theme={t}
      variant={checkedIn ? "secondary" : "primary"}
      size="sm"
      onClick={onToggle}
      disabled={saving}
    >
      {translate(
        saving ? "saving" : !checkedIn ? "check" : confirming ? "confirmUndo" : "undoCheck"
      )}
    </Button>
  );
}

/** Edit opens the organizer's RSVP form, so it needs a guest record. */
export function EditRemoveActions({
  t,
  slug,
  rsvpId,
  removing,
  onRemove,
}: {
  t: ResolvedTheme;
  slug: string;
  rsvpId?: string;
  removing: boolean;
  onRemove: () => void;
}) {
  const translate = useTranslations("Ui.Event.GuestListFilter");
  return (
    <>
      {rsvpId && (
        <a
          href={`/e/${slug}/rsvp?organizerRsvp=${rsvpId}&return=guests`}
          {...buttonProps(t, { variant: "secondary", size: "sm" })}
        >
          {translate("edit")}
        </a>
      )}
      <Button theme={t} variant="destructive" size="sm" onClick={onRemove} disabled={removing}>
        {translate("remove")}
      </Button>
    </>
  );
}
