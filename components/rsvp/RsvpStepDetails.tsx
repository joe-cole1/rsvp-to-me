"use client";

import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { buttonProps } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/Feedback";
import { Field, Input, Label, Select, Textarea } from "@/components/ui/Field";
import type { ResolvedTheme } from "@/lib/theme";
import { RsvpBody, RsvpHeader } from "./RsvpLayout";
import { RSVP_RESPONSE_STATUSES, RsvpStatusChoice, type RsvpResponseStatus } from "./status";
import type { RsvpDetails, RsvpEvent } from "./types";

const groupStyle = { marginBottom: "20px" };

/** Step 1: the response, who is coming, and how to reach them. `children` are the form's errors. */
export function RsvpStepDetails({
  event,
  theme: t,
  eventHref,
  manageHref,
  isUpdate,
  askForContact,
  channelConfig,
  potluckBanner,
  verified,
  status,
  onStatusChange,
  details,
  onChange,
  fieldErrors,
  clearFieldError,
  children,
}: {
  event: RsvpEvent;
  theme: ResolvedTheme;
  eventHref: string;
  /** The guest's notification settings, once they have an RSVP. */
  manageHref: string | null;
  isUpdate: boolean;
  /** Only a new RSVP asks for contacts; an existing one keeps the contact on file. */
  askForContact: boolean;
  channelConfig: { email: boolean; sms: boolean; signal?: boolean };
  potluckBanner: boolean;
  verified: boolean;
  status: RsvpResponseStatus;
  onStatusChange: (status: RsvpResponseStatus) => void;
  details: RsvpDetails;
  onChange: (patch: Partial<RsvpDetails>) => void;
  fieldErrors: Record<string, string>;
  clearFieldError: (key: string) => void;
  children: ReactNode;
}) {
  const notificationText = useTranslations("Ui.Notifications");
  const translate = useTranslations("Ui.Rsvp.RsvpFlow");
  const locale = useLocale();
  const { plusOneNames } = details;
  const asksForGuests = event.plusOneAllowed && event.plusOneMax > 0 && status === "GOING";

  const dateStr = new Date(event.startAt).toLocaleDateString(locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: event.timezone,
  });

  return (
    <>
      <RsvpHeader>
        <p style={{ margin: 0, padding: "12px 0", fontSize: "14px" }}>
          <a href={eventHref} {...buttonProps(t, { variant: "link", onGround: true })}>
            {translate("back")}
          </a>
        </p>
        {manageHref && (
          <p>
            <a href={manageHref} {...buttonProps(t, { variant: "link", onGround: true })}>
              {notificationText("manageEvent")}
            </a>
          </p>
        )}
        <div style={{ marginBottom: "20px" }}>
          <div
            style={{
              fontSize: "12px",
              fontWeight: 700,
              textTransform: "none",
              letterSpacing: "0.02em",
              color: t.accentText,
              marginBottom: "4px",
            }}
          >
            {isUpdate ? translate("updateRsvp") : translate("rsvp")}
          </div>
          <h1 style={{ fontSize: "22px", fontWeight: 800, margin: "0 0 4px", lineHeight: 1.2 }}>
            {event.title}
          </h1>
          <p style={{ color: t.textSecondary, fontSize: "14px", margin: 0 }}>
            {dateStr}
            {event.locationName ? ` · ${event.locationName}` : ""}
          </p>
        </div>
      </RsvpHeader>

      <RsvpBody>
        {potluckBanner && (
          <div style={{ marginBottom: "16px" }}>
            <InlineAlert theme={t} tone="info" style={{ marginBottom: 0 }}>
              {translate("potluckGoingBanner")}
            </InlineAlert>
          </div>
        )}
        {verified && (
          <InlineAlert theme={t} tone="success">
            {translate("verifiedReview")}
          </InlineAlert>
        )}
        <div style={groupStyle}>
          <div style={{ display: "flex", gap: "10px" }}>
            {RSVP_RESPONSE_STATUSES.filter(
              (responseStatus) => responseStatus !== "MAYBE" || event.maybeEnabled
            ).map((responseStatus) => (
              <RsvpStatusChoice
                key={responseStatus}
                status={responseStatus}
                active={status === responseStatus}
                theme={t}
                onClick={() => onStatusChange(responseStatus)}
              />
            ))}
          </div>
        </div>

        <div style={groupStyle}>
          <Label theme={t}>{translate("rsvpAs")}</Label>
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            <Field
              theme={t}
              label={translate("nameRequired")}
              error={fieldErrors.name}
              style={{ marginBottom: 0 }}
            >
              <Input
                theme={t}
                name="name"
                autoComplete="name"
                required
                placeholder={translate("nameRequired")}
                maxLength={100}
                value={details.name}
                onChange={(e) => {
                  onChange({ name: e.target.value });
                  clearFieldError("name");
                }}
              />
            </Field>
            {askForContact && channelConfig.email && (
              <Field
                theme={t}
                label={translate("emailOptionalUpdates")}
                error={fieldErrors.email}
                style={{ marginBottom: 0 }}
              >
                <Input
                  theme={t}
                  type="email"
                  name="email"
                  autoComplete="email"
                  placeholder={translate("emailOptionalUpdates")}
                  value={details.email}
                  onChange={(e) => {
                    onChange({ email: e.target.value });
                    clearFieldError("email");
                  }}
                />
              </Field>
            )}
            {askForContact && channelConfig.signal && (
              <Field
                theme={t}
                label={notificationText("newSignal")}
                hint={notificationText("signalConsentHint")}
                error={fieldErrors.signal}
              >
                <Input
                  type="tel"
                  theme={t}
                  placeholder="+15551234567"
                  value={details.signal}
                  onChange={(e) => {
                    onChange({ signal: e.target.value });
                    clearFieldError("signal");
                  }}
                />
              </Field>
            )}
            {askForContact && channelConfig.sms && (
              <Field
                theme={t}
                label={translate("phoneOptionalSmsUpdates")}
                error={fieldErrors.phone}
                style={{ marginBottom: 0 }}
              >
                <Input
                  theme={t}
                  type="tel"
                  name="tel"
                  autoComplete="tel"
                  placeholder={translate("phoneOptionalSmsUpdates")}
                  value={details.phone}
                  onChange={(e) => {
                    onChange({ phone: e.target.value });
                    clearFieldError("phone");
                  }}
                />
              </Field>
            )}
          </div>
        </div>

        {asksForGuests && (
          <Field theme={t} label={translate("attendeeCount")} style={groupStyle}>
            <Select
              theme={t}
              value={plusOneNames.length + 1}
              onChange={(e) =>
                onChange({
                  plusOneNames: Array.from(
                    { length: parseInt(e.target.value, 10) - 1 },
                    (_, i) => plusOneNames[i] ?? ""
                  ),
                })
              }
            >
              {Array.from({ length: event.plusOneMax + 1 }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  {i + 1}{" "}
                  {i === 0
                    ? translate("justMe")
                    : translate("partyOption", { total: i + 1, count: i })}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {asksForGuests && plusOneNames.length > 0 && (
          <div style={groupStyle}>
            <Label theme={t}>
              {translate("plusOneNames")}{" "}
              <span style={{ fontWeight: 400 }}>
                {event.plusOneNamesRequired ? translate("required") : translate("optional")}
              </span>
            </Label>
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {plusOneNames.map((guestName, i) => {
                const label = translate("plusOnePlaceholder", {
                  number: i + 1,
                  required: event.plusOneNamesRequired ? "yes" : "no",
                });
                return (
                  <Field
                    key={i}
                    theme={t}
                    error={fieldErrors[`guest-${i}`]}
                    style={{ marginBottom: 0 }}
                    label={label}
                  >
                    <Input
                      theme={t}
                      required={event.plusOneNamesRequired}
                      placeholder={label}
                      value={guestName}
                      onChange={(e) => {
                        onChange({
                          plusOneNames: plusOneNames.map((n, j) => (j === i ? e.target.value : n)),
                        });
                        clearFieldError(`guest-${i}`);
                      }}
                    />
                  </Field>
                );
              })}
            </div>
            <p style={{ fontSize: "13px", color: t.textSecondary, margin: "8px 0 0" }}>
              {translate("notePlusOneNamesPublic")}
            </p>
          </div>
        )}

        <Field theme={t} label={translate("messageOptionalPublic")} style={groupStyle}>
          <Textarea
            theme={t}
            style={{ resize: "none" }}
            rows={3}
            placeholder={translate("leaveNote")}
            value={details.note}
            onChange={(e) => onChange({ note: e.target.value })}
          />
        </Field>
        {children}
      </RsvpBody>
    </>
  );
}
