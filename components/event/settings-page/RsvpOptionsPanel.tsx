"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";

import { deleteDormantRsvps } from "@/app/actions/event";
import type { ResolvedTheme } from "@/lib/theme";
import { Button } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/Feedback";
import type { SettingsForm } from "./settings-form";
import { Section } from "./ui";
import { SettingSaveError, SettingToggle, useSettingSave } from "./useSettingSave";
import { Field, Input, Label, Select } from "@/components/ui/Field";
import { Toggle } from "@/components/ui/Toggle";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import {
  NotificationPreferences,
  type SaveReport,
} from "@/components/notifications/NotificationPreferences";

export function RsvpOptionsPanel({
  eventId,
  form,
  existingRsvpCount = 0,
  dormantRsvpCount = 0,
  onNotificationStatus,
  adminModerating = false,
  t,
}: {
  eventId: string;
  form: SettingsForm;
  existingRsvpCount?: number;
  /** The event's RSVPs; while Collect RSVPs is off, the host may erase them. */
  dormantRsvpCount?: number;
  onNotificationStatus: SaveReport;
  /** An ADMIN who doesn't host the event: no organizer alerts of their own. */
  adminModerating?: boolean;
  t: ResolvedTheme;
}) {
  const { settings, patchSettings } = form;
  const { rsvpEnabled, plusOneAllowed, plusOneMax, hostAlertsEnabled } = settings;
  const { capacity, rsvpDeadline, allowEditAfterDeadline } = settings;
  const translate = useTranslations("Ui.Event.RsvpOptionsPanel");
  const notifications = useTranslations("Ui.Notifications");
  const { confirm, dialog } = useConfirm(t);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletedCount, setDeletedCount] = useState<number | null>(null);
  const saver = useSettingSave(form);
  const { save, change, edit, failureFor } = saver;
  // Typed fields show the draft while editing; a failed save restores these.
  const opened = useRef({ capacity, rsvpDeadline });
  const saveCapacity = () => {
    const raw = capacity;
    save(
      "capacity",
      { capacity: raw.trim() ? Number(raw) : null },
      {
        apply: () => patchSettings({ capacity: raw }),
        revert: () => patchSettings({ capacity: opened.current.capacity }),
      }
    );
  };
  const saveDeadline = () => {
    const raw = rsvpDeadline;
    save(
      "rsvpDeadline",
      { rsvpDeadline: raw || null },
      {
        apply: () => patchSettings({ rsvpDeadline: raw }),
        revert: () => patchSettings({ rsvpDeadline: opened.current.rsvpDeadline }),
      }
    );
  };

  // #954: erase the RSVPs an info-only event no longer shows, behind a confirm.
  const handleDeleteDormant = async () => {
    const ok = await confirm({
      title: translate("deleteDormantRsvpsTitle", { count: dormantRsvpCount }),
      message: translate("deleteDormantRsvpsMessage"),
      confirmLabel: translate("deleteDormantRsvpsConfirm"),
    });
    if (!ok) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await deleteDormantRsvps(eventId);
      if (res.success) setDeletedCount(res.count);
      else setDeleteError(res.error);
    } catch {
      setDeleteError(translate("deleteDormantRsvpsFailed"));
    } finally {
      setDeleting(false);
    }
  };
  const group = {
    borderTop: `1px solid ${t.cardBorder}`,
    margin: "16px -20px 16px -20px",
    padding: "16px 20px 0 20px",
  };
  const hint = {
    fontSize: "13px",
    lineHeight: "19px",
    color: t.textSecondary,
    margin: "0 0 12px",
  };

  return (
    <Section title={translate("rsvpOptions")} t={t}>
      {dialog}
      <Toggle
        label={translate("collectRsvps")}
        description={translate("collectRsvpsDescription")}
        value={rsvpEnabled}
        onChange={async (val) => {
          if (!val && existingRsvpCount > 0) {
            const ok = await confirm({
              title: translate("disableRsvpsTitle"),
              message: translate("disableRsvpsMessage"),
              confirmLabel: translate("disableRsvpsConfirm"),
              tone: "primary",
            });
            if (!ok) return;
          }
          change("rsvpEnabled", { rsvpEnabled: val });
        }}
        theme={t}
      />
      <SettingSaveError message={failureFor("rsvpEnabled")} t={t} />

      {!rsvpEnabled ? (
        <>
          <p style={hint}>
            {existingRsvpCount > 0
              ? translate("infoOnlyPreservedNotice")
              : translate("infoOnlyActiveHint")}
          </p>
          {dormantRsvpCount > 0 && deletedCount === null && (
            <Button
              theme={t}
              variant="destructive"
              type="button"
              disabled={deleting}
              onClick={handleDeleteDormant}
              style={{ marginBottom: "12px" }}
            >
              {deleting
                ? translate("deletingDormantRsvps")
                : translate("deleteDormantRsvps", { count: dormantRsvpCount })}
            </Button>
          )}
          {deleteError && (
            <InlineAlert theme={t} style={{ marginBottom: "12px" }}>
              {deleteError}
            </InlineAlert>
          )}
          {deletedCount !== null && (
            <InlineAlert theme={t} tone="success" style={{ marginBottom: "12px" }}>
              {translate("dormantRsvpsDeleted", { count: deletedCount })}
            </InlineAlert>
          )}
        </>
      ) : (
        <>
          <Field theme={t} label={translate("maxPlusOnesPerGuest")}>
            <Select
              theme={t}
              value={plusOneAllowed ? plusOneMax : 0}
              onChange={(e) => {
                const val = parseInt(e.target.value, 10);
                change("plusOnes", { plusOneAllowed: val > 0, plusOneMax: val });
              }}
            >
              <option value={0}>{translate("no1s")}</option>
              {Array.from({ length: 9 }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  {translate("up")} {i + 1}
                </option>
              ))}
            </Select>
          </Field>
          <SettingSaveError message={failureFor("plusOnes")} t={t} />

          {plusOneAllowed && (
            <SettingToggle
              name="plusOneNamesRequired"
              label={translate("requirePlusOneNames")}
              saver={saver}
              t={t}
            />
          )}

          <div style={group}>
            <Label theme={t} style={{ marginBottom: "12px" }}>
              {translate("rsvpApprovalOptions")}
            </Label>
            <SettingToggle
              name="approvalRequired"
              label={translate("requireHostApprovalEachRsvp")}
              saver={saver}
              t={t}
            />
            <SettingToggle
              name="maybeEnabled"
              label={translate("guestsCanRsvpMaybe")}
              saver={saver}
              t={t}
            />
          </div>
          <div style={group}>
            <Label theme={t} style={{ marginBottom: "12px" }}>
              {translate("notificationSettings")}
            </Label>
            <p style={hint}>{translate("newRsvpAlertsGoCoHosts")}</p>
            {/* The event decides whether alerts exist; each organizer chooses how to get them. */}
            <SettingToggle
              name="hostAlertsEnabled"
              label={notifications("enableHostAlerts")}
              saver={saver}
              t={t}
            />
            {/* The viewer's own alert channels, so only for the event's organizers: a
            moderating admin has none to choose. */}
            {!adminModerating && (
              <>
                <Label theme={t}>{notifications("organizerTitle")}</Label>
                {hostAlertsEnabled ? (
                  <NotificationPreferences
                    scope={{ kind: "organizer", eventId }}
                    theme={t}
                    embedded
                    onStatus={onNotificationStatus}
                  />
                ) : (
                  <p style={hint}>{notifications("organizerOff")}</p>
                )}
              </>
            )}
          </div>
          <SettingToggle
            name="showTimestamps"
            label={translate("showRsvpTimestamps")}
            saver={saver}
            t={t}
          />

          <Field
            theme={t}
            label={translate("capacityLimitOptional")}
            error={failureFor("capacity")}
            style={{ marginTop: "16px" }}
          >
            <Input
              theme={t}
              type="number"
              placeholder={translate("noLimit")}
              value={capacity}
              onChange={(e) => {
                edit("capacity");
                patchSettings({ capacity: e.target.value });
              }}
              onBlur={saveCapacity}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
          </Field>
          <Field
            theme={t}
            label={translate("rsvpDeadlineOptional")}
            error={failureFor("rsvpDeadline")}
          >
            <Input
              theme={t}
              type="datetime-local"
              value={rsvpDeadline}
              onChange={(e) => {
                edit("rsvpDeadline");
                patchSettings({ rsvpDeadline: e.target.value });
              }}
              onBlur={saveDeadline}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
          </Field>
          {rsvpDeadline && (
            <Toggle
              label={translate("allowEditingRsvpsAfterDeadline")}
              value={allowEditAfterDeadline}
              onChange={(val) => change("allowEditAfterDeadline", { allowEditAfterDeadline: val })}
              theme={t}
            />
          )}
          <SettingSaveError message={failureFor("allowEditAfterDeadline")} t={t} />
        </>
      )}
    </Section>
  );
}
