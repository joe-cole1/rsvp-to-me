"use client";

import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { ResolvedTheme } from "@/lib/theme";
import {
  ArrivedPill,
  CheckedInTime,
  CountryCodePill,
  GuestCard,
  GuestNameRow,
  StatusPill,
} from "./GuestCard";
import type { InvitedGuest } from "./types";

/** Host view: someone invited who has not replied, with the contact the invitation went to. */
export function InvitedRow({
  guest,
  t,
  timezone,
  highlighted,
  removing,
  actions,
}: {
  guest: InvitedGuest;
  t: ResolvedTheme;
  timezone: string;
  highlighted: boolean;
  removing: boolean;
  actions: ReactNode;
}) {
  const translate = useTranslations("Ui.Event.GuestListFilter");
  const locale = useLocale();

  return (
    <GuestCard
      t={t}
      badge="✉"
      badgeStyle={{ color: t.textMuted, fontSize: "16px", fontWeight: undefined }}
      highlighted={highlighted}
      removing={removing}
      actions={actions}
    >
      <GuestNameRow name={guest.guestName}>
        <StatusPill t={t} style={{ color: t.textMuted, whiteSpace: "nowrap", flexShrink: 0 }}>
          {translate("noReply")}
        </StatusPill>
        {guest.channel === "SMS" && <CountryCodePill t={t} phone={guest.sentTo} />}
        {guest.checkIn && <ArrivedPill t={t} />}
      </GuestNameRow>
      <div
        style={{
          fontSize: "14px",
          marginTop: "2px",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          color: t.textMuted,
        }}
      >
        {guest.sentTo}
      </div>
      <div style={{ color: t.textMuted, fontSize: "12px", marginTop: "2px" }}>
        {translate("invitedVia")}{" "}
        {guest.channel === "EMAIL" ? translate("email") : translate("sms")} ·{" "}
        {new Date(guest.sentAt).toLocaleDateString(locale, { month: "short", day: "numeric" })}
        {guest.checkIn && <CheckedInTime checkIn={guest.checkIn} timezone={timezone} />}
      </div>
    </GuestCard>
  );
}

/** Guest view of the same person: the name only, never how they were reached. */
export function InvitedNameRow({ name, t }: { name: string; t: ResolvedTheme }) {
  const translate = useTranslations("Ui.Event.GuestListFilter");
  return (
    <GuestCard
      t={t}
      badge={<span aria-hidden="true">{name[0]?.toUpperCase() || "?"}</span>}
      badgeStyle={{ color: t.textSecondary }}
    >
      <GuestNameRow name={name}>
        <StatusPill t={t} style={{ color: t.textSecondary }}>
          {translate("noReply")}
        </StatusPill>
      </GuestNameRow>
    </GuestCard>
  );
}
