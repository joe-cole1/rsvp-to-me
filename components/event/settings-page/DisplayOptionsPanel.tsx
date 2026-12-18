"use client";

import { useTranslations } from "next-intl";

import type { ResolvedTheme } from "@/lib/theme";
import type { SettingsForm } from "./settings-form";
import { Section } from "./ui";
import { GuestRsvpDisplaySettings } from "./GuestRsvpDisplaySettings";
import { Button } from "@/components/ui/Button";
import { Check, Label, SecretInput } from "@/components/ui/Field";
import { InlineAlert, StatusChip } from "@/components/ui/Feedback";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { EventUrlSettings } from "./EventUrlSettings";
import { SettingSaveError, SettingToggle, useSettingSave } from "./useSettingSave";

export function DisplayOptionsPanel({
  eventId,
  slug,
  slugRandomCode,
  form,
  isPending,
  t,
}: {
  eventId: string;
  slug: string;
  slugRandomCode?: string | null;
  form: SettingsForm;
  isPending: boolean;
  t: ResolvedTheme;
}) {
  const { settings, patchSettings, triggerSaveSettings } = form;
  const { rsvpEnabled, guestListVis, visibility, password, hasPassword } = settings;
  const translate = useTranslations("Ui.Event.DisplayOptionsPanel");
  const { confirm, dialog } = useConfirm(t);
  const saver = useSettingSave(form);
  const { change, failureFor } = saver;
  // Keep the confirmed password state until the server accepts the change.
  const savePassword = (next: string | null) =>
    triggerSaveSettings(
      { password: next },
      { onSaved: () => patchSettings({ hasPassword: Boolean(next), password: "" }) }
    );
  const hint = { fontSize: "13px", lineHeight: "19px", color: t.textSecondary, marginTop: "6px" };

  return (
    <Section title={translate("displayOptions")} t={t}>
      {dialog}
      <EventUrlSettings
        eventId={eventId}
        initialSlug={slug}
        initialRandomCode={slugRandomCode}
        visibility={visibility}
        onVisibilitySaved={(next) => patchSettings({ visibility: next })}
        disabled={isPending}
        theme={t}
      />
      {rsvpEnabled && visibility === "PRIVATE" && (
        <SettingToggle
          name="guestsCanInvite"
          label={translate("allowGuestsInviteFriends")}
          saver={saver}
          t={t}
        />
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
            onChange={(e) => patchSettings({ password: e.target.value })}
            onBlur={() => {
              // Only auto-save when there is no existing password (first-time set).
              // When overwriting/clearing an existing password, the host must confirm.
              if (!hasPassword && password.trim() && !isPending) {
                savePassword(password.trim());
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

          {hasPassword && password.trim() && (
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
                  onClick={() => savePassword(password.trim())}
                  style={{ flex: 1 }}
                >
                  {translate("saveNewPassword")}
                </Button>
                <Button
                  theme={t}
                  variant="secondary"
                  type="button"
                  disabled={isPending}
                  onClick={() => patchSettings({ password: "" })}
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
                    savePassword(null);
                  }
                }}
              >
                {translate("removePassword")}
              </Button>
            </>
          )}
        </div>
      )}

      <SettingToggle
        name="commentsEnabled"
        label={translate("allowGuestComments")}
        saver={saver}
        t={t}
      />
      <SettingToggle
        name="guestSharingEnabled"
        label={translate("allowGuestSharingCopyLinkQr")}
        saver={saver}
        t={t}
      />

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
                    onChange={() => change("guestListVis", { guestListVis: val })}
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
            value={settings}
            onChange={(update) =>
              change(`guestRsvpDisplay:${Object.keys(update).join(",")}`, update)
            }
            guestListVis={guestListVis}
            t={t}
          />
          <SettingSaveError message={failureFor("guestRsvpDisplay")} t={t} />
        </>
      )}
    </Section>
  );
}
