"use client";

import { useTranslations } from "next-intl";

import type { ResolvedTheme } from "@/lib/theme";
import type { EventInput, TriggerSaveSettings } from "./types";
import { Section } from "./ui";
import { GuestRsvpDisplaySettings } from "./GuestRsvpDisplaySettings";
import type { GuestRsvpDisplayFields } from "@/lib/guestRsvpDisplay";
import { Button } from "@/components/ui/Button";
import { Check, Label, SecretInput } from "@/components/ui/Field";
import { InlineAlert, StatusChip } from "@/components/ui/Feedback";
import { Toggle } from "@/components/ui/Toggle";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { EventUrlSettings } from "./EventUrlSettings";
import { SettingSaveError, useSettingSave } from "./useSettingSave";

export function DisplayOptionsPanel({
  rsvpEnabled = true,
  eventId,
  slug,
  slugRandomCode,
  commentsEnabled,
  setCommentsEnabled,
  guestSharingEnabled,
  setGuestSharingEnabled,
  guestListVis,
  setGuestListVis,
  guestRsvpDisplay,
  setGuestRsvpDisplay,
  visibility,
  setVisibility,
  guestsCanInvite,
  setGuestsCanInvite,
  password,
  setPassword,
  passwordDirty,
  setPasswordDirty,
  hasPassword,
  isPending,
  triggerSaveSettings,
  t,
}: {
  rsvpEnabled?: boolean;
  eventId: string;
  slug: string;
  slugRandomCode?: string | null;
  commentsEnabled: boolean;
  setCommentsEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  guestSharingEnabled: boolean;
  setGuestSharingEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  guestListVis: EventInput["guestListVis"];
  setGuestListVis: React.Dispatch<React.SetStateAction<EventInput["guestListVis"]>>;
  guestRsvpDisplay: GuestRsvpDisplayFields;
  setGuestRsvpDisplay: React.Dispatch<React.SetStateAction<GuestRsvpDisplayFields>>;
  visibility: EventInput["visibility"];
  setVisibility: React.Dispatch<React.SetStateAction<EventInput["visibility"]>>;
  guestsCanInvite: boolean;
  setGuestsCanInvite: React.Dispatch<React.SetStateAction<boolean>>;
  password: string;
  setPassword: React.Dispatch<React.SetStateAction<string>>;
  passwordDirty: boolean;
  setPasswordDirty: React.Dispatch<React.SetStateAction<boolean>>;
  hasPassword: boolean;
  isPending: boolean;
  triggerSaveSettings: TriggerSaveSettings;
  t: ResolvedTheme;
}) {
  const translate = useTranslations("Ui.Event.DisplayOptionsPanel");
  const { confirm, dialog } = useConfirm(t);
  const { save, failureFor } = useSettingSave(triggerSaveSettings);
  const hint = { fontSize: "13px", lineHeight: "19px", color: t.textSecondary, marginTop: "6px" };

  return (
    <Section title={translate("displayOptions")} t={t}>
      {dialog}
      <EventUrlSettings
        eventId={eventId}
        initialSlug={slug}
        initialRandomCode={slugRandomCode}
        visibility={visibility}
        onVisibilitySaved={setVisibility}
        disabled={isPending}
        theme={t}
      />
      {rsvpEnabled && visibility === "PRIVATE" && (
        <Toggle
          label={translate("allowGuestsInviteFriends")}
          value={guestsCanInvite}
          onChange={(val) =>
            save(
              "guestsCanInvite",
              { guestsCanInvite: val },
              { apply: () => setGuestsCanInvite(val), revert: () => setGuestsCanInvite(!val) }
            )
          }
          theme={t}
        />
      )}
      {rsvpEnabled && visibility === "PRIVATE" && (
        <SettingSaveError message={failureFor("guestsCanInvite")} t={t} />
      )}
      {(visibility === "PRIVATE" || hasPassword) && (
        <div style={{ marginBottom: "24px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "8px" }}>
            <Label theme={t} htmlFor="event-password" style={{ marginBottom: 0 }}>
              {translate("eventPasswordOptional")}
            </Label>
            {!rsvpEnabled && visibility === "PRIVATE" && !hasPassword && (
              <InlineAlert theme={t} tone="warning" style={{ marginTop: "8px", marginBottom: 0 }}>
                {translate("privateInfoOnlyPasswordNotice")}
              </InlineAlert>
            )}

            {hasPassword && (
              <StatusChip theme={t} tone="success">
                {translate("set")}
              </StatusChip>
            )}
          </div>
          <SecretInput
            theme={t}
            id="event-password"
            showLabel={translate("showPassword")}
            hideLabel={translate("hidePassword")}
            placeholder={hasPassword ? "••••••••" : translate("leaveBlankNoPassword")}
            value={password}
            disabled={isPending}
            onChange={(e) => {
              setPassword(e.target.value);
              setPasswordDirty(true);
            }}
            onBlur={() => {
              // Only auto-save when there is no existing password (first-time set).
              // When overwriting/clearing an existing password, the host must confirm.
              if (passwordDirty && !hasPassword && password.trim() && !isPending) {
                triggerSaveSettings({ password: password.trim() });
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !hasPassword) {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
            autoComplete="off"
          />

          {hasPassword && passwordDirty && password.trim() && (
            <InlineAlert theme={t} tone="warning" style={{ marginTop: "8px", marginBottom: 0 }}>
              <div style={{ fontWeight: 600, marginBottom: "8px" }}>
                {translate("replaceCurrentPassword")}
              </div>
              <div style={{ display: "flex", gap: "6px" }}>
                <Button
                  theme={t}
                  variant="primary"
                  type="button"
                  disabled={isPending}
                  onClick={() => {
                    triggerSaveSettings({ password: password.trim() });
                  }}
                  style={{ flex: 1 }}
                >
                  {translate("saveNewPassword")}
                </Button>
                <Button
                  theme={t}
                  variant="secondary"
                  type="button"
                  disabled={isPending}
                  onClick={() => {
                    setPassword("");
                    setPasswordDirty(false);
                  }}
                  style={{ flex: 1 }}
                >
                  {translate("cancel")}
                </Button>
              </div>
            </InlineAlert>
          )}

          {!rsvpEnabled && visibility === "PRIVATE" && !hasPassword && (
            <InlineAlert theme={t} tone="warning" style={{ marginTop: "8px", marginBottom: 0 }}>
              {translate("privateInfoOnlyPasswordNotice")}
            </InlineAlert>
          )}

          {hasPassword && (
            <>
              <div style={hint}>{translate("passwordStaysOnVisibilityChange")}</div>
              <div style={hint}>{translate("changeOrRemovePassword")}</div>
              <Button
                theme={t}
                variant="secondary"
                type="button"
                disabled={isPending}
                style={{ marginTop: "10px" }}
                onClick={async () => {
                  if (
                    await confirm({
                      title: translate("removePasswordTitle"),
                      message: translate("removePasswordConsequence"),
                      confirmLabel: translate("removePassword"),
                    })
                  ) {
                    triggerSaveSettings({ password: null });
                  }
                }}
              >
                {translate("removePassword")}
              </Button>
            </>
          )}
        </div>
      )}

      <Toggle
        label={translate("allowGuestComments")}
        value={commentsEnabled}
        onChange={(val) =>
          save(
            "commentsEnabled",
            { commentsEnabled: val },
            { apply: () => setCommentsEnabled(val), revert: () => setCommentsEnabled(!val) }
          )
        }
        theme={t}
      />
      <SettingSaveError message={failureFor("commentsEnabled")} t={t} />

      <Toggle
        label={translate("allowGuestSharingCopyLinkQr")}
        value={guestSharingEnabled}
        onChange={(val) =>
          save(
            "guestSharingEnabled",
            { guestSharingEnabled: val },
            {
              apply: () => setGuestSharingEnabled(val),
              revert: () => setGuestSharingEnabled(!val),
            }
          )
        }
        theme={t}
      />
      <SettingSaveError message={failureFor("guestSharingEnabled")} t={t} />

      {rsvpEnabled && (
        <>
          <div style={{ marginBottom: "16px" }}>
            <h3 style={{ fontSize: "14px", fontWeight: 700, marginBottom: "10px" }}>
              {translate("guestListVisibility")}
            </h3>
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {(
                [
                  ["ALL", translate("everyoneCanSee")],
                  ["GUESTS_ONLY", translate("goingGuestsOnly")],
                  ["HOST_ONLY", translate("hostOnly")],
                ] as const
              ).map(([val, label]) => (
                <label
                  key={val}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "10px",
                    cursor: "pointer",
                  }}
                >
                  <Check
                    theme={t}
                    type="radio"
                    checked={guestListVis === val}
                    onChange={() => {
                      const previous = guestListVis;
                      save(
                        "guestListVis",
                        { guestListVis: val },
                        {
                          apply: () => setGuestListVis(val),
                          revert: () => setGuestListVis(previous),
                        }
                      );
                    }}
                  />
                  <span style={{ fontSize: "14px", color: t.textSecondary }}>{label}</span>
                </label>
              ))}
            </div>
            <SettingSaveError
              message={failureFor("guestListVis")}
              t={t}
              style={{ marginTop: "8px", marginBottom: 0 }}
            />
          </div>
          <GuestRsvpDisplaySettings
            value={guestRsvpDisplay}
            onChange={(update) => {
              const keys = Object.keys(update) as (keyof GuestRsvpDisplayFields)[];
              const previous = Object.fromEntries(keys.map((key) => [key, guestRsvpDisplay[key]]));
              save(`guestRsvpDisplay:${keys.join(",")}`, update, {
                apply: () => setGuestRsvpDisplay((current) => ({ ...current, ...update })),
                revert: () => setGuestRsvpDisplay((current) => ({ ...current, ...previous })),
              });
            }}
            guestListVis={guestListVis}
            t={t}
          />
          <SettingSaveError message={failureFor("guestRsvpDisplay")} t={t} />
        </>
      )}
    </Section>
  );
}
