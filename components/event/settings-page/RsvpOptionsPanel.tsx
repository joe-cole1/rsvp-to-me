"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";

import { deleteDormantRsvps } from "@/app/actions/event";
import type { ResolvedTheme } from "@/lib/theme";
import { Button } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/Feedback";
import type { TriggerSaveSettings } from "./types";
import { Section } from "./ui";
import { SettingSaveError, useSettingSave } from "./useSettingSave";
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
  triggerSaveSettings: TriggerSaveSettings;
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
  const { save, edit, failureFor } = useSettingSave(triggerSaveSettings);
  // Typed fields show the draft while editing; a failed save restores these.
  const opened = useRef({ capacity, rsvpDeadline });
  const saveCapacity = () => {
    const raw = capacity;
    save(
      "capacity",
      { capacity: raw.trim() ? Number(raw) : null },
      { apply: () => setCapacity(raw), revert: () => setCapacity(opened.current.capacity) }
    );
  };
  const saveDeadline = () => {
    const raw = rsvpDeadline;
    save(
      "rsvpDeadline",
      { rsvpDeadline: raw || null },
      {
        apply: () => setRsvpDeadline(raw),
        revert: () => setRsvpDeadline(opened.current.rsvpDeadline),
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
            save(
              "rsvpEnabled",
              { rsvpEnabled: val },
              { apply: () => setRsvpEnabled(val), revert: () => setRsvpEnabled(!val) }
            );
          }}
          theme={t}
        />
      )}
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
                const allowed = val > 0;
                const previous = { allowed: plusOneAllowed, max: plusOneMax };
                save(
                  "plusOnes",
                  { plusOneAllowed: allowed, plusOneMax: allowed ? val : 0 },
                  {
                    apply: () => {
                      setPlusOneAllowed(allowed);
                      setPlusOneMax(allowed ? val : 0);
                    },
                    revert: () => {
                      setPlusOneAllowed(previous.allowed);
                      setPlusOneMax(previous.max);
                    },
                  }
                );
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
            <>
              <Toggle
                label={translate("requirePlusOneNames")}
                value={plusOneNamesRequired}
                onChange={(val) =>
                  save(
                    "plusOneNamesRequired",
                    { plusOneNamesRequired: val },
                    {
                      apply: () => setPlusOneNamesRequired(val),
                      revert: () => setPlusOneNamesRequired(!val),
                    }
                  )
                }
                theme={t}
              />
              <SettingSaveError message={failureFor("plusOneNamesRequired")} t={t} />
            </>
          )}

          <div style={group}>
            <Label theme={t} style={{ marginBottom: "12px" }}>
              {translate("rsvpApprovalOptions")}
            </Label>
            <Toggle
              label={translate("requireHostApprovalEachRsvp")}
              value={approvalRequired}
              onChange={(val) =>
                save(
                  "approvalRequired",
                  { approvalRequired: val },
                  { apply: () => setApprovalRequired(val), revert: () => setApprovalRequired(!val) }
                )
              }
              theme={t}
            />
            <SettingSaveError message={failureFor("approvalRequired")} t={t} />
            <Toggle
              label={translate("guestsCanRsvpMaybe")}
              value={maybeEnabled}
              onChange={(val) =>
                save(
                  "maybeEnabled",
                  { maybeEnabled: val },
                  { apply: () => setMaybeEnabled(val), revert: () => setMaybeEnabled(!val) }
                )
              }
              theme={t}
            />
            <SettingSaveError message={failureFor("maybeEnabled")} t={t} />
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
                const previous = { email: hostAlertEmail, sms: hostAlertSms };
                save(
                  "hostAlerts",
                  val ? { hostAlertEmail: true } : { hostAlertEmail: false, hostAlertSms: false },
                  {
                    apply: () => {
                      setHostAlertEmail(val);
                      if (!val) setHostAlertSms(false);
                    },
                    revert: () => {
                      setHostAlertEmail(previous.email);
                      setHostAlertSms(previous.sms);
                    },
                  }
                );
              }}
              theme={t}
            />
            <SettingSaveError message={failureFor("hostAlerts")} t={t} />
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
            onChange={(val) =>
              save(
                "showTimestamps",
                { showTimestamps: val },
                { apply: () => setShowTimestamps(val), revert: () => setShowTimestamps(!val) }
              )
            }
            theme={t}
          />
          <SettingSaveError message={failureFor("showTimestamps")} t={t} />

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
                setCapacity(e.target.value);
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
                setRsvpDeadline(e.target.value);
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
              onChange={(val) =>
                save(
                  "allowEditAfterDeadline",
                  { allowEditAfterDeadline: val },
                  {
                    apply: () => setAllowEditAfterDeadline(val),
                    revert: () => setAllowEditAfterDeadline(!val),
                  }
                )
              }
              theme={t}
            />
          )}
          <SettingSaveError message={failureFor("allowEditAfterDeadline")} t={t} />
        </>
      )}
    </Section>
  );
}
