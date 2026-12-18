"use client";

import { useTranslations } from "next-intl";

import { useState, useTransition, useEffect } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { InlineAlert, Toast } from "@/components/ui/Feedback";
import { chromeTheme } from "@/lib/theme";
import type { LibraryIconSummary } from "@/lib/effect-catalog-shared";
import { saveEventSettings } from "@/app/actions/event";
import type {
  DbThemePreset,
  EventInput,
  RunSave,
  SessionUser,
  SettingsSection,
  TriggerSaveSettings,
} from "./settings-page/types";
import { initialSettings, type SettingsForm } from "./settings-page/settings-form";
import { useSettingsSection } from "./settings-page/useSettingsSection";
import { buildStyles } from "./settings-page/styles";
import { EventAtmosphere } from "./EventAtmosphere";
import { SettingsMenu } from "./settings-page/SettingsMenu";
import { ThemePanel, useThemeEditor } from "./settings-page/ThemePanel";
import { HostsPanel, useHostsEditor } from "./settings-page/HostsPanel";
import { RsvpOptionsPanel } from "./settings-page/RsvpOptionsPanel";
import { QuestionnairePanel, useQuestionnaireEditor } from "./settings-page/QuestionnairePanel";
import { DisplayOptionsPanel } from "./settings-page/DisplayOptionsPanel";
import { DangerZonePanel } from "./settings-page/DangerZonePanel";
import { ReminderSchedule } from "@/components/notifications/ReminderSchedule";
import type { SaveReport } from "@/components/notifications/NotificationPreferences";
import { PollsPanel, usePollsEditor } from "./settings-page/PollsPanel";
import { PotluckPanel, usePotluckEditor } from "./settings-page/PotluckPanel";
import { EmailsPanel } from "./settings-page/EmailsPanel";
import { LanguagePanel, useEventLanguage } from "./settings-page/LanguagePanel";
import { DEFAULT_LOCALE, type Locale } from "@/i18n/config";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { eventPagePath } from "@/lib/admin-moderation";

const SECTION_TITLES: Record<SettingsSection, string> = {
  theme: "theme",
  hosts: "hosts",
  rsvp: "rsvpOptions",
  questionnaire: "questionnaire",
  polls: "polls",
  potluck: "potluck",
  privacy: "displayOptions",
  reminders: "autoReminders",
  emails: "emails",
  language: "language",
};

export type { SessionUser } from "./settings-page/types";

export function SettingsPage({
  event,
  isOwner,
  adminModerating = false,
  themePresets = [],
  sessionUser = null,
  channelConfig = { email: true, sms: true },
  initialLibraryIcons = [],
  siteLocale = DEFAULT_LOCALE,
}: {
  event: EventInput;
  isOwner: boolean;
  /** An ADMIN who doesn't host the event; the back link returns to its host view. */
  adminModerating?: boolean;
  themePresets?: DbThemePreset[];
  sessionUser?: SessionUser | null;
  channelConfig?: { email: boolean; sms: boolean };
  /** Server-resolved summaries of the stored custom effect's icons (#825) */
  initialLibraryIcons?: LibraryIconSummary[];
  /** The installation default, which an event without its own language follows (#962). */
  siteLocale?: Locale;
}) {
  const translate = useTranslations("Ui.Event.SettingsPage");
  const common = useTranslations("Ui.Common");

  const [isPending, startTransition] = useTransition();
  const { runWithCaptcha } = useCaptcha();
  const [saveStatus, setSaveStatus] = useState<"IDLE" | "SAVING" | "SAVED" | "ERROR">("IDLE");
  const [err, setErr] = useState<string | null>(null);
  const { activeSection, openSection, closeSection } = useSettingsSection();

  // Clear saved status after delay
  useEffect(() => {
    if (saveStatus === "SAVED" || saveStatus === "ERROR") {
      const timer = setTimeout(() => setSaveStatus("IDLE"), 2500);
      return () => clearTimeout(timer);
    }
  }, [saveStatus]);

  // Notification editors save each switch immediately; reuse the page's save indicator.
  const reportNotificationStatus: SaveReport = (state, message) => {
    setSaveStatus(state);
    setErr(state === "ERROR" ? (message ?? translate("failedSaveSettings")) : null);
  };

  const runSave: RunSave = (operation) => {
    setSaveStatus("SAVING");
    startTransition(async () => {
      const saved = await operation().catch(() => false);
      if (saved !== null) setSaveStatus(saved ? "SAVED" : "ERROR");
    });
  };

  /**
   * Save a settings patch. `onSaved` runs once the server accepts it; with
   * `onFailed`, the caller restores and reports its own field instead of the
   * page-level error.
   */
  const triggerSaveSettings: TriggerSaveSettings = (overrides, outcome = {}) => {
    const fail = outcome.onFailed ?? setErr;
    setErr(null);
    runSave(async () => {
      try {
        // #853: send only this patch; another tab may have newer values for the rest.
        const res = await runWithCaptcha("event_settings", (token) =>
          saveEventSettings(event.id, overrides, token)
        );
        if (res && !res.success) {
          fail(res.error ?? translate("failedSaveSettings"));
          return false;
        }
        outcome.onSaved?.();
        return true;
      } catch {
        fail(translate("failedSaveSettings"));
        return false;
      }
    });
  };

  // Only the open section's panel is mounted. Whatever must survive switching sections
  // (saved edits, saves in flight, unsaved drafts) is held here, in the panels' hooks.
  const [settings, setSettings] = useState(() => initialSettings(event));
  const { rsvpEnabled } = settings;
  const form: SettingsForm = {
    settings,
    patchSettings: (patch) => setSettings((prev) => ({ ...prev, ...patch })),
    triggerSaveSettings,
  };
  const themeEditor = useThemeEditor(event, initialLibraryIcons, runSave, setErr);
  const hostsEditor = useHostsEditor(event, runSave);
  const questionnaireEditor = useQuestionnaireEditor(event, runSave);
  const pollsEditor = usePollsEditor(event, runSave);
  const potluckEditor = usePotluckEditor(event, runSave);
  const language = useEventLanguage(event.uiLocale ?? null, triggerSaveSettings);

  const t = themeEditor.resolved;
  const S = buildStyles(t);
  // The settings bar is app chrome: the dark shell with the event's accent.
  const ct = chromeTheme(t);
  const visibleSection =
    !rsvpEnabled &&
    (activeSection === "reminders" || activeSection === "emails" || activeSection === "potluck")
      ? null
      : activeSection;

  return (
    <div style={S.page}>
      <EventAtmosphere theme={t} effect={themeEditor.activeEffect} />

      {/* ── Global nav ── */}

      {/* ── Settings sub-nav ── */}
      <div style={S.header}>
        <Button
          theme={ct}
          variant="icon"
          aria-label={common("back")}
          onClick={() => {
            if (visibleSection) {
              closeSection();
            } else {
              window.location.href = eventPagePath(event.slug, adminModerating);
            }
          }}
        >
          <ArrowLeft size={20} aria-hidden="true" />
        </Button>
        <h1
          style={{
            fontSize: "17px",
            fontWeight: 700,
            color: ct.textPrimary,
            flex: 1,
            marginLeft: "12px",
          }}
        >
          {visibleSection ? (
            <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              <Button theme={ct} variant="link" type="button" onClick={closeSection}>
                {translate("settings")}
              </Button>
              <span style={{ opacity: 0.4 }}>/</span>
              <span>{translate(SECTION_TITLES[visibleSection])}</span>
            </div>
          ) : (
            translate("eventSettings")
          )}
        </h1>
        {saveStatus === "SAVING" && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              fontSize: "12px",
              color: ct.textMuted,
            }}
          >
            <span
              style={{
                display: "inline-block",
                width: "12px",
                height: "12px",
                borderRadius: "50%",
                border: `2px solid ${ct.accent}`,
                borderTopColor: "transparent",
                animation: "spin 0.6s linear infinite",
                boxSizing: "border-box",
              }}
            />
            {translate("saving")}
          </div>
        )}
      </div>

      {/* Floating toast notification for settings save status */}
      <Toast
        theme={t}
        toast={
          saveStatus === "SAVED"
            ? { tone: "success", message: translate("changesSaved") }
            : saveStatus === "ERROR"
              ? { tone: "error", message: translate("errorSavingChanges") }
              : null
        }
      />

      <div style={S.container}>
        {visibleSection === null && (
          <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            <SettingsMenu
              isOwner={isOwner}
              openSection={openSection}
              t={t}
              emailEnabled={channelConfig.email}
              rsvpEnabled={rsvpEnabled}
            />
            {isOwner && <DangerZonePanel eventId={event.id} t={t} />}
          </div>
        )}

        {/* ── Theme ── */}
        {visibleSection === "theme" && (
          <ThemePanel event={event} themePresets={themePresets} editor={themeEditor} t={t} />
        )}

        {/* ── Hosts ── */}
        {visibleSection === "hosts" && (
          <HostsPanel
            event={event}
            editor={hostsEditor}
            form={form}
            isPending={isPending}
            t={t}
            isOwner={isOwner}
            sessionUser={sessionUser}
          />
        )}

        {/* ── RSVP Options ── */}
        {visibleSection === "rsvp" && (
          <RsvpOptionsPanel
            eventId={event.id}
            form={form}
            existingRsvpCount={event.existingRsvpCount}
            dormantRsvpCount={event.dormantRsvpCount}
            onNotificationStatus={reportNotificationStatus}
            adminModerating={adminModerating}
            t={t}
          />
        )}

        {/* ── Questionnaire ── */}
        {visibleSection === "questionnaire" && (
          <QuestionnairePanel
            rsvpEnabled={rsvpEnabled}
            eventSlug={event.slug}
            responses={event.questionnaireResponses ?? []}
            editor={questionnaireEditor}
            isPending={isPending}
            t={t}
          />
        )}

        {/* ── Display Options ── */}
        {visibleSection === "privacy" && (
          <DisplayOptionsPanel
            eventId={event.id}
            slug={event.slug}
            slugRandomCode={event.slugRandomCode}
            form={form}
            isPending={isPending}
            t={t}
          />
        )}

        {/* ── Auto-Reminders ── */}
        {visibleSection === "reminders" && (
          <ReminderSchedule eventId={event.id} theme={t} onStatus={reportNotificationStatus} />
        )}

        {/* ── Emails ── */}
        {visibleSection === "emails" && <EmailsPanel eventId={event.id} t={t} />}

        {/* ── Language ── */}
        {visibleSection === "language" && (
          <LanguagePanel {...language} siteLocale={siteLocale} isPending={isPending} t={t} />
        )}

        {/* ── Polls Sub-page ── */}
        {visibleSection === "polls" && (
          <PollsPanel rsvpEnabled={rsvpEnabled} editor={pollsEditor} isPending={isPending} t={t} />
        )}

        {/* ── Potluck Sub-page ── */}
        {visibleSection === "potluck" && (
          <PotluckPanel editor={potluckEditor} isPending={isPending} t={t} />
        )}

        {err && (
          <InlineAlert theme={t} style={{ marginTop: "16px" }}>
            {err}
          </InlineAlert>
        )}
      </div>
    </div>
  );
}
