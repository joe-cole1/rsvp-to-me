"use client";

import { useState, type CSSProperties } from "react";
import { useTranslations } from "next-intl";
import { Check } from "lucide-react";
import { Button, buttonProps } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import type { EffectConfig } from "@/lib/effects";
import type { ResolvedTheme } from "@/lib/theme";
import { RsvpCenteredPage } from "./RsvpLayout";
import { RSVP_STATUS_EMOJIS, type RsvpResponseStatus } from "./status";
import type { ExistingRsvp, RsvpEvent } from "./types";

export function RsvpDoneScreen({
  event,
  theme: t,
  effect,
  status,
  isUpdate,
  editToken,
  contactOnFile,
  organizerOverride,
  returnPath,
  returnSection,
}: {
  event: RsvpEvent;
  theme: ResolvedTheme;
  effect: EffectConfig | null;
  status: RsvpResponseStatus;
  isUpdate: boolean;
  editToken: string;
  contactOnFile: boolean;
  organizerOverride: boolean;
  returnPath?: string;
  returnSection?: "potluck" | "polls";
}) {
  const notificationText = useTranslations("Ui.Notifications");
  const translate = useTranslations("Ui.Rsvp.RsvpFlow");
  const [linkCopied, setLinkCopied] = useState(false);

  const copy = {
    GOING: { heading: translate("re"), body: translate("seeThere") },
    MAYBE: { heading: translate("noted"), body: translate("hopeCanMake") },
    NO: { heading: translate("got"), body: translate("sorryCanTMake") },
  }[status];
  const eventHref = `/e/${event.slug}${editToken ? `?token=${editToken}` : ""}`;
  const nextSteps = [
    ...(status !== "NO" && event.polls?.length && returnSection !== "polls"
      ? [{ href: `${eventHref}#polls`, label: translate("votePolls") }]
      : []),
    ...(status === "GOING" && event.potluckItems?.length && returnSection !== "potluck"
      ? [{ href: `${eventHref}#potluck`, label: translate("bringSomethingPotluck") }]
      : []),
  ];
  const boxStyle: CSSProperties = {
    background: t.inputBg,
    border: `1px solid ${t.cardBorder}`,
    borderRadius: "12px",
    padding: "16px",
    marginBottom: "24px",
    textAlign: "left",
  };
  const boxTitleStyle: CSSProperties = {
    fontSize: "12px",
    fontWeight: 700,
    textTransform: "none",
    color: t.accentText,
  };

  return (
    <RsvpCenteredPage
      theme={t}
      effect={effect}
      panelStyle={{ maxWidth: "400px", textAlign: "center" }}
    >
      <div style={{ fontSize: "52px", marginBottom: "16px" }}>{RSVP_STATUS_EMOJIS[status]}</div>
      <h2 style={{ fontSize: "22px", fontWeight: 800, marginBottom: "8px" }}>
        {isUpdate ? translate("rsvpUpdated") : copy.heading}
      </h2>
      <p style={{ color: t.textSecondary, fontSize: "15px", marginBottom: "28px" }}>{copy.body}</p>
      {editToken && !organizerOverride && (
        <p style={{ fontSize: 14, marginBottom: 24 }}>
          <a
            href={`/e/${event.slug}/notifications?token=${editToken}`}
            {...buttonProps(t, { variant: "link", onGround: true })}
          >
            {notificationText("manageEvent")}
          </a>
          <br />
          <a
            href={`/e/${event.slug}/rsvp?token=${editToken}`}
            {...buttonProps(t, { variant: "link", onGround: true })}
          >
            {notificationText("saveEditLink")}
          </a>
        </p>
      )}
      {/* An answer added to an invitation: its private link goes only to the invited contact. */}
      {!editToken && contactOnFile && !organizerOverride && (
        <p
          style={{
            fontSize: "13px",
            color: t.textSecondary,
            margin: "0 0 24px",
            lineHeight: 1.5,
          }}
        >
          {translate("editLinkOnFile")}
        </p>
      )}
      {!contactOnFile && editToken && (
        <div style={boxStyle}>
          <div style={{ ...boxTitleStyle, marginBottom: "8px" }}>
            {translate(organizerOverride ? "guestEditLink" : "saveEditLink")}
          </div>
          <p
            style={{
              fontSize: "13px",
              color: t.textSecondary,
              margin: "0 0 12px",
              lineHeight: 1.5,
            }}
          >
            {translate(organizerOverride ? "guestHasNoContact" : "sinceDidnTAddEmailOr")}
          </p>
          <div style={{ display: "flex", gap: "8px" }}>
            <Input
              theme={t}
              aria-label={translate(organizerOverride ? "guestEditLink" : "saveEditLink")}
              style={{ flex: 1, width: "auto", fontSize: "13px" }}
              readOnly
              value={`${typeof window !== "undefined" ? window.location.origin : ""}${eventHref}`}
            />
            <Button
              theme={t}
              variant="secondary"
              onClick={() => {
                if (typeof navigator !== "undefined") {
                  navigator.clipboard.writeText(`${window.location.origin}${eventHref}`);
                  setLinkCopied(true);
                  setTimeout(() => setLinkCopied(false), 2000);
                }
              }}
              style={{ whiteSpace: "nowrap" }}
            >
              {linkCopied ? <Check size={14} aria-hidden="true" /> : null}
              {linkCopied ? translate("copied") : translate("copy")}
            </Button>
          </div>
        </div>
      )}
      {nextSteps.length > 0 && (
        <div style={boxStyle}>
          <div style={{ ...boxTitleStyle, marginBottom: "12px" }}>{translate("nextSteps")}</div>
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {nextSteps.map(({ href, label }) => {
              const props = buttonProps(t, { variant: "secondary", fullWidth: true });
              return (
                <a
                  key={href}
                  href={href}
                  {...props}
                  style={{ ...props.style, justifyContent: "space-between" }}
                >
                  <span>{label}</span>
                  <span aria-hidden="true">→</span>
                </a>
              );
            })}
          </div>
        </div>
      )}
      <a
        href={returnPath ?? `${eventHref}${returnSection ? `#${returnSection}` : ""}`}
        {...buttonProps(t, { variant: "primary", fullWidth: true })}
      >
        {returnPath
          ? translate("backGuestList")
          : returnSection === "potluck"
            ? translate("backPotluck")
            : returnSection === "polls"
              ? translate("backPolls")
              : translate("backEvent")}
      </a>
    </RsvpCenteredPage>
  );
}

/** Shown instead of the flow when the guest can no longer change their answer. */
export function RsvpClosedScreen({
  event,
  theme: t,
  effect,
  rsvp,
  reason,
}: {
  event: RsvpEvent;
  theme: ResolvedTheme;
  effect: EffectConfig | null;
  rsvp: ExistingRsvp;
  reason: string;
}) {
  const notificationText = useTranslations("Ui.Notifications");
  const translate = useTranslations("Ui.Rsvp.RsvpFlow");
  const statusLabel = useTranslations("Ui.Rsvp.status");
  const returnProps = buttonProps(t, { variant: "primary", fullWidth: true });

  return (
    <RsvpCenteredPage
      theme={t}
      effect={effect}
      panelStyle={{
        maxWidth: "440px",
        background: t.cardBg,
        border: `1px solid ${t.cardBorder}`,
        borderRadius: t.cardRadius,
        padding: "28px 24px",
      }}
    >
      <div style={{ fontSize: "36px", marginBottom: "12px" }}>🔒</div>
      <h1 style={{ fontSize: "22px", fontWeight: 800, marginBottom: "8px" }}>
        {translate("rsvpEditingClosed")}
      </h1>
      <p style={{ color: t.textSecondary, fontSize: "14px", lineHeight: 1.6 }}>{reason}</p>
      <div
        style={{
          marginTop: "20px",
          padding: "16px",
          background: t.inputBg,
          border: `1px solid ${t.inputBorder}`,
          borderRadius: "12px",
        }}
      >
        <div style={{ fontWeight: 700 }}>{rsvp.guestName}</div>
        <div style={{ color: t.textSecondary, marginTop: "4px", fontSize: "14px" }}>
          {translate("partySummary", {
            status: statusLabel(rsvp.status),
            count: 1 + rsvp.plusOneCount,
          })}
        </div>
        {rsvp.note && (
          <p style={{ color: t.textMuted, fontSize: "13px", margin: "10px 0 0" }}>{rsvp.note}</p>
        )}
      </div>
      <p>
        <a
          href={`/e/${event.slug}/notifications?token=${rsvp.editToken}`}
          {...buttonProps(t, { variant: "link", onGround: true })}
        >
          {notificationText("manageEvent")}
        </a>
      </p>
      <a
        href={`/e/${event.slug}?token=${rsvp.editToken}`}
        {...returnProps}
        style={{ ...returnProps.style, marginTop: "20px" }}
      >
        {translate("returnEvent")}
      </a>
    </RsvpCenteredPage>
  );
}
