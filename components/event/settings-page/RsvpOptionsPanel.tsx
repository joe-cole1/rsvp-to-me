"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { deleteDormantRsvps } from "@/app/actions/event";
import type { ResolvedTheme } from "@/lib/theme";
import { Button } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/Feedback";
import type { SettingsOverrides } from "./types";
import { Section } from "./ui";
import { Field, Input, Label, Select } from "@/components/ui/Field";
import { Toggle } from "@/components/ui/Toggle";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import {
  NotificationPreferences,
  type SaveReport,
} from "@/components/notifications/NotificationPreferences";

export function RsvpOptionsPanel({
  rsvpEnabled = true,
  setRsvpEnabled,
  existingRsvpCount = 0,
  dormantRsvpCount = 0,
  plusOneAllowed,
  setPlusOneAllowed,
  plusOneMax,
  setPlusOneMax,
  plusOneNamesRequired,
  setPlusOneNamesRequired,
  approvalRequired,
  setApprovalRequired,
  maybeEnabled,
  setMaybeEnabled,
  showTimestamps,
  setShowTimestamps,
  capacity,
  setCapacity,
  rsvpDeadline,
  setRsvpDeadline,
  allowEditAfterDeadline,
  setAllowEditAfterDeadline,
  hostAlertEmail,
  setHostAlertEmail,
  hostAlertSms,
  setHostAlertSms,
  triggerSaveSettings,
  eventId,
  onNotificationStatus,
  adminModerating = false,
  t,
}: {
  rsvpEnabled?: boolean;
  setRsvpEnabled?: React.Dispatch<React.SetStateAction<boolean>>;
  existingRsvpCount?: number;
  /** The event's RSVPs; while Collect RSVPs is off, the host may erase them. */
  dormantRsvpCount?: number;
  plusOneAllowed: boolean;
  setPlusOneAllowed: React.Dispatch<React.SetStateAction<boolean>>;
  plusOneMax: number;
  setPlusOneMax: React.Dispatch<React.SetStateAction<number>>;
  plusOneNamesRequired: boolean;
  setPlusOneNamesRequired: React.Dispatch<React.SetStateAction<boolean>>;
  approvalRequired: boolean;
  setApprovalRequired: React.Dispatch<React.SetStateAction<boolean>>;
  maybeEnabled: boolean;
  setMaybeEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  showTimestamps: boolean;
  setShowTimestamps: React.Dispatch<React.SetStateAction<boolean>>;
  capacity: string;
  setCapacity: React.Dispatch<React.SetStateAction<string>>;
  rsvpDeadline: string;
  setRsvpDeadline: React.Dispatch<React.SetStateAction<string>>;
  allowEditAfterDeadline: boolean;
  setAllowEditAfterDeadline: React.Dispatch<React.SetStateAction<boolean>>;
  hostAlertEmail: boolean;
  setHostAlertEmail: React.Dispatch<React.SetStateAction<boolean>>;
  hostAlertSms: boolean;
  setHostAlertSms: React.Dispatch<React.SetStateAction<boolean>>;
  channelConfig: { email: boolean; sms: boolean };
  triggerSaveSettings: (overrides: SettingsOverrides) => void;
  eventId: string;
  onNotificationStatus: SaveReport;
  /** An ADMIN who doesn't host the event: no organizer alerts of their own. */
  adminModerating?: boolean;
  t: ResolvedTheme;
}) {
  const translate = useTranslations("Ui.Event.RsvpOptionsPanel");
  const notifications = useTranslations("Ui.Notifications");
  const { confirm, dialog } = useConfirm(t);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletedCount, setDeletedCount] = useState<number | null>(null);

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
      {setRsvpEnabled && (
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
            setRsvpEnabled(val);
            triggerSaveSettings({ rsvpEnabled: val });
          }}
          theme={t}
        />
      )}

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
                const allowed = val > 0;
                setPlusOneAllowed(allowed);
                setPlusOneMax(allowed ? val : 0);
                triggerSaveSettings({ plusOneAllowed: allowed, plusOneMax: allowed ? val : 0 });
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

          {plusOneAllowed && (
            <Toggle
              label={translate("requirePlusOneNames")}
              value={plusOneNamesRequired}
              onChange={(val) => {
                setPlusOneNamesRequired(val);
                triggerSaveSettings({ plusOneNamesRequired: val });
              }}
              theme={t}
            />
          )}

          <div style={group}>
            <Label theme={t} style={{ marginBottom: "12px" }}>
              {translate("rsvpApprovalOptions")}
            </Label>
            <Toggle
              label={translate("requireHostApprovalEachRsvp")}
              value={approvalRequired}
              onChange={(val) => {
                setApprovalRequired(val);
                triggerSaveSettings({ approvalRequired: val });
              }}
              theme={t}
            />
            <Toggle
              label={translate("guestsCanRsvpMaybe")}
              value={maybeEnabled}
              onChange={(val) => {
                setMaybeEnabled(val);
                triggerSaveSettings({ maybeEnabled: val });
              }}
              theme={t}
            />
          </div>
          <div style={group}>
            <Label theme={t} style={{ marginBottom: "12px" }}>
              {translate("notificationSettings")}
            </Label>
            <p style={hint}>{translate("newRsvpAlertsGoCoHosts")}</p>
            <Toggle
              label={notifications("enableHostAlerts")}
              value={hostAlertEmail || hostAlertSms}
              onChange={(val) => {
                // The event decides whether alerts exist; each organizer chooses how to get them.
                setHostAlertEmail(val);
                if (!val) setHostAlertSms(false);
                triggerSaveSettings(
                  val ? { hostAlertEmail: true } : { hostAlertEmail: false, hostAlertSms: false }
                );
              }}
              theme={t}
            />
            {/* The viewer's own alert channels, so only for the event's organizers: a
            moderating admin has none to choose. */}
            {!adminModerating && (
              <>
                <Label theme={t}>{notifications("organizerTitle")}</Label>
                {hostAlertEmail || hostAlertSms ? (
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
          <Toggle
            label={translate("showRsvpTimestamps")}
            value={showTimestamps}
            onChange={(val) => {
              setShowTimestamps(val);
              triggerSaveSettings({ showTimestamps: val });
            }}
            theme={t}
          />

          <Field theme={t} label={translate("capacityLimitOptional")} style={{ marginTop: "16px" }}>
            <Input
              theme={t}
              type="number"
              placeholder={translate("noLimit")}
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
              onBlur={() => {
                const val = capacity.trim() ? Number(capacity) : null;
                triggerSaveSettings({ capacity: val });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  const val = capacity.trim() ? Number(capacity) : null;
                  triggerSaveSettings({ capacity: val });
                  e.currentTarget.blur();
                }
              }}
            />
          </Field>
          <Field theme={t} label={translate("rsvpDeadlineOptional")}>
            <Input
              theme={t}
              type="datetime-local"
              value={rsvpDeadline}
              onChange={(e) => setRsvpDeadline(e.target.value)}
              onBlur={() => {
                triggerSaveSettings({ rsvpDeadline: rsvpDeadline || null });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  triggerSaveSettings({ rsvpDeadline: rsvpDeadline || null });
                  e.currentTarget.blur();
                }
              }}
            />
          </Field>
          {rsvpDeadline && (
            <Toggle
              label={translate("allowEditingRsvpsAfterDeadline")}
              value={allowEditAfterDeadline}
              onChange={(val) => {
                setAllowEditAfterDeadline(val);
                triggerSaveSettings({ allowEditAfterDeadline: val });
              }}
              theme={t}
            />
          )}
        </>
      )}
    </Section>
  );
}
