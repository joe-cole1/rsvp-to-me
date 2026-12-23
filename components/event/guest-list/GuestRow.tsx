"use client";

import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import Image from "@/components/ui/UploadedImage";
import { formatRsvpAnswerForDisplay } from "@/lib/rsvp-fields";
import type { ResolvedTheme } from "@/lib/theme";
import {
  ArrivedPill,
  CheckedInTime,
  CountryCodePill,
  GuestCard,
  GuestNameRow,
  StatusPill,
} from "./GuestCard";
import type { Rsvp } from "./types";

/** A guest who has an RSVP. Contact details, plus-one names and answers are for hosts only. */
export function GuestRow({
  rsvp: r,
  t,
  isHost,
  timezone,
  highlighted,
  removing,
  actions,
}: {
  rsvp: Rsvp;
  t: ResolvedTheme;
  isHost: boolean;
  timezone: string;
  highlighted: boolean;
  removing: boolean;
  actions?: ReactNode;
}) {
  const translate = useTranslations("Ui.Event.GuestListFilter");
  const locale = useLocale();
  const status = {
    GOING: { label: translate("going"), color: t.badgeText, badgeOpacity: 1 },
    MAYBE: { label: translate("maybe"), color: t.textSecondary, badgeOpacity: 0.7 },
    NO: { label: translate("canTMake"), color: t.textMuted, badgeOpacity: 0.4 },
    INVITED: { label: translate("invited"), color: t.textMuted, badgeOpacity: 1 },
  }[r.status];

  return (
    <GuestCard
      t={t}
      highlighted={highlighted}
      removing={removing}
      actions={actions}
      badge={
        r.user?.avatarUrl ? (
          <Image
            src={r.user.avatarUrl}
            alt={r.guestName}
            fill
            sizes="38px"
            style={{ objectFit: "cover" }}
          />
        ) : (
          r.guestName[0].toUpperCase()
        )
      }
      badgeStyle={{
        background: t.avatarGradient,
        border: undefined,
        color: t.accentFg,
        opacity: status.badgeOpacity,
        overflow: "hidden",
        position: "relative",
      }}
    >
      <GuestNameRow name={r.guestName}>
        {r.plusOneCount > 0 && (
          <span style={{ fontSize: "12px", color: t.textMuted }}>+{r.plusOneCount}</span>
        )}
        <StatusPill t={t} style={{ color: status.color }}>
          {status.label}
        </StatusPill>
        {r.checkIn && <ArrivedPill t={t} />}
      </GuestNameRow>
      {r.note && (
        <p style={{ color: t.textMuted, fontSize: "13px", margin: "4px 0 0", lineHeight: 1.5 }}>
          {r.note}
        </p>
      )}
      {isHost && (r.guestEmail || r.guestPhone) && (
        <div style={{ marginTop: "4px", display: "flex", gap: "12px", flexWrap: "wrap" }}>
          {r.guestEmail && (
            <span style={{ color: t.textMuted, fontSize: "12px" }}>{r.guestEmail}</span>
          )}
          {r.guestPhone && (
            <>
              <span style={{ color: t.textMuted, fontSize: "12px" }}>{r.guestPhone}</span>
              <CountryCodePill t={t} phone={r.guestPhone} />
            </>
          )}
        </div>
      )}
      {isHost && r.plusOneGuests.length > 0 && (
        <div style={{ marginTop: "6px", display: "flex", flexWrap: "wrap", gap: "4px" }}>
          {r.plusOneGuests.map((name) => (
            <span
              key={name}
              style={{
                fontSize: "11px",
                background: t.pillBg,
                border: `1px solid ${t.cardBorder}`,
                borderRadius: "99px",
                padding: "2px 8px",
                color: t.textSecondary,
              }}
            >
              {name}
            </span>
          ))}
        </div>
      )}
      {isHost && r.answers.length > 0 && (
        <div style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "4px" }}>
          {r.answers.map((a, index) => (
            <div key={`${a.label}-${index}`} style={{ fontSize: "12px" }}>
              <span style={{ color: t.textMuted }}>{a.label}: </span>
              <span style={{ color: t.textSecondary }}>
                {formatRsvpAnswerForDisplay(a.fieldType, a.value, {
                  acceptedLabel: translate("termsAgreed"),
                })}
              </span>
            </div>
          ))}
        </div>
      )}
      <div style={{ color: t.textMuted, fontSize: "11px", marginTop: "4px" }}>
        {new Date(r.createdAt).toLocaleDateString(locale, {
          timeZone: timezone,
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })}
        {r.checkIn && <CheckedInTime checkIn={r.checkIn} timezone={timezone} />}
      </div>
    </GuestCard>
  );
}
