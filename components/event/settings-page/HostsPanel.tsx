"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";

import { X } from "lucide-react";
import type { ResolvedTheme } from "@/lib/theme";
import {
  addCoHost,
  cancelCoHostInvitation,
  removeCoHost,
  updateCoHostDisplayName,
} from "@/app/actions/event";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import type { CoHostEntry, EventInput, RunSave, SaveOutcome, SessionUser } from "./types";
import type { SettingsForm } from "./settings-form";
import { buildStyles } from "./styles";
import { Section } from "./ui";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Field";
import { InlineAlert } from "@/components/ui/Feedback";
import { useSettingSave } from "./useSettingSave";

/**
 * Co-hosts, invitations and the invitation being typed. The page calls this, not the
 * panel: the panel unmounts when the host opens another section, and these must not.
 */
export function useHostsEditor(event: EventInput, runSave: RunSave) {
  const translate = useTranslations("Ui.Event.SettingsPage");
  const { runWithCaptcha } = useCaptcha();
  const [coHosts, setCoHosts] = useState<CoHostEntry[]>(event.coHosts);
  const [pendingInvitations, setPendingInvitations] = useState<{ id: string; email: string }[]>(
    event.coHostInvitations || []
  );
  const [cohostEmail, setCohostEmail] = useState("");
  const [cohostError, setCohostError] = useState<string | null>(null);

  const handleAddCohost = () => {
    setCohostError(null);
    runSave(async () => {
      try {
        const result = await runWithCaptcha("cohost_manage", (token) =>
          addCoHost(event.id, cohostEmail.trim(), token)
        );
        if (!result.success) {
          setCohostError(result.error ?? translate("errorAddingCoHost"));
          return false;
        }
        setPendingInvitations((prev) => [
          ...prev,
          { id: result.invitationId!, email: result.email! },
        ]);
        setCohostEmail("");
        return true;
      } catch {
        setCohostError(translate("unexpectedErrorOccurred"));
        return false;
      }
    });
  };

  const handleCancelInvitation = (invitationId: string) =>
    runSave(async () => {
      await cancelCoHostInvitation(invitationId);
      setPendingInvitations((prev) => prev.filter((i) => i.id !== invitationId));
      return true;
    });

  const handleRemoveCohost = (cohostRecordId: string) =>
    runSave(async () => {
      await removeCoHost(cohostRecordId);
      setCoHosts((prev) => prev.filter((c) => c.id !== cohostRecordId));
      return true;
    });

  const handleUpdateCohostDisplayName = (
    cohostRecordId: string,
    displayName: string | null,
    outcome: SaveOutcome
  ) =>
    runSave(async () => {
      try {
        await runWithCaptcha("cohost_manage", (token) =>
          updateCoHostDisplayName(cohostRecordId, displayName, token)
        );
        setCoHosts((prev) =>
          prev.map((c) => (c.id === cohostRecordId ? { ...c, displayName } : c))
        );
        outcome.onSaved?.();
        return true;
      } catch {
        outcome.onFailed?.(translate("failedSaveSettings"));
        return false;
      }
    });

  return {
    coHosts,
    pendingInvitations,
    cohostEmail,
    setCohostEmail,
    cohostError,
    handleAddCohost,
    handleCancelInvitation,
    handleRemoveCohost,
    handleUpdateCohostDisplayName,
  };
}

export function HostsPanel({
  event,
  editor,
  form,
  isPending,
  t,
  isOwner,
  sessionUser,
}: {
  event: EventInput;
  editor: ReturnType<typeof useHostsEditor>;
  form: SettingsForm;
  isPending: boolean;
  t: ResolvedTheme;
  isOwner: boolean;
  sessionUser: SessionUser | null;
}) {
  const { coHosts, pendingInvitations, cohostEmail, setCohostEmail, cohostError } = editor;
  const { hostDisplayName } = form.settings;
  const { av } = buildStyles(t);
  const translate = useTranslations("Ui.Event.HostsPanel");
  const names = useTranslations("Ui.Dashboard");
  // Organizers see each other's contacts, but an account can have a phone number only.
  const hostName = event.host.name || event.host.email || names("hostFallback");
  const cohostName = ({ user }: CoHostEntry) => user.name || user.email || names("cohostFallback");
  const { save, edit, failureFor } = useSettingSave(form);
  // Display names save when the field is left (#964), not on every keystroke; a
  // failed save restores the saved name. Co-host names are drafts until saved.
  const openedHostName = useRef(hostDisplayName);
  const hostNameDirty = useRef(false);
  const [cohostDrafts, setCohostDrafts] = useState<Record<string, string>>({});
  const setCohostDraft = (id: string, value: string | undefined) =>
    setCohostDrafts((drafts) => {
      const next = { ...drafts };
      if (value === undefined) delete next[id];
      else next[id] = value;
      return next;
    });
  const saveHostName = () => {
    if (!hostNameDirty.current) return;
    hostNameDirty.current = false;
    const value = hostDisplayName;
    save(
      "hostDisplayName",
      { hostDisplayName: value || null },
      {
        apply: () => form.patchSettings({ hostDisplayName: value }),
        revert: () => form.patchSettings({ hostDisplayName: openedHostName.current }),
      }
    );
  };
  const saveCohostName = (id: string) => {
    const value = cohostDrafts[id];
    if (value === undefined) return;
    save(
      `cohost:${id}`,
      (outcome) => editor.handleUpdateCohostDisplayName(id, value || null, outcome),
      { apply: () => setCohostDraft(id, value), revert: () => setCohostDraft(id, undefined) }
    );
  };

  return (
    <Section title={translate("hosts")} t={t}>
      <div style={{ marginBottom: "20px" }}>
        {/* Main Host Section */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "8px",
            padding: "12px 0",
            borderBottom: `1px solid ${t.cardBorder}`,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <div style={av}>{(event.hostDisplayName || hostName)[0].toUpperCase()}</div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: "14px", fontWeight: 600, color: t.textPrimary }}>
                {isOwner
                  ? translate("you", {
                      name: event.hostDisplayName ? `(${event.hostDisplayName})` : "",
                    })
                  : hostName}
              </div>
              <div style={{ fontSize: "12px", color: t.textMuted }}>
                {isOwner
                  ? translate("host")
                  : translate("hostContact", { email: event.host.email })}
              </div>
            </div>
          </div>
          {isOwner && (
            <Field
              theme={t}
              label={translate("displayNameOverride")}
              error={failureFor("hostDisplayName")}
              style={{ marginBottom: 0 }}
            >
              <Input
                theme={t}
                placeholder={translate("overrideDisplayNameEvent")}
                value={hostDisplayName}
                onChange={(e) => {
                  hostNameDirty.current = true;
                  edit("hostDisplayName");
                  form.patchSettings({ hostDisplayName: e.target.value });
                }}
                onBlur={saveHostName}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
              />
            </Field>
          )}
        </div>

        {/* Co-hosts Section */}
        {coHosts.map((ch) => (
          <div
            key={ch.id}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              padding: "12px 0",
              borderBottom: `1px solid ${t.cardBorder}`,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <div style={av}>{(ch.displayName || cohostName(ch))[0].toUpperCase()}</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: "14px", fontWeight: 600, color: t.textPrimary }}>
                  {ch.user.id === sessionUser?.id
                    ? translate("you", { name: ch.displayName ? `(${ch.displayName})` : "" })
                    : cohostName(ch)}
                </div>
                <div style={{ fontSize: "12px", color: t.textMuted }}>
                  {ch.user.email} {translate("coHost")}
                </div>
              </div>
              {(isOwner || ch.user.id === sessionUser?.id) && (
                <Button
                  theme={t}
                  variant="icon"
                  onClick={() => editor.handleRemoveCohost(ch.id)}
                  aria-label={
                    ch.user.id === sessionUser?.id
                      ? translate("removeYourself")
                      : translate("removeCoHost")
                  }
                  title={
                    ch.user.id === sessionUser?.id
                      ? translate("removeYourself")
                      : translate("removeCoHost")
                  }
                >
                  <X size={16} aria-hidden="true" />
                </Button>
              )}
            </div>
            {(isOwner || ch.user.id === sessionUser?.id) && (
              <Field
                theme={t}
                label={
                  ch.user.id === sessionUser?.id
                    ? translate("displayNameOverride2")
                    : translate("coHostDisplayNameOverride")
                }
                error={failureFor(`cohost:${ch.id}`)}
                style={{ marginBottom: 0 }}
              >
                <Input
                  theme={t}
                  placeholder={
                    ch.user.id === sessionUser?.id
                      ? translate("overrideDisplayName")
                      : translate("overrideDisplayNameCoHost")
                  }
                  value={cohostDrafts[ch.id] ?? ch.displayName ?? ""}
                  onChange={(e) => {
                    edit(`cohost:${ch.id}`);
                    setCohostDraft(ch.id, e.target.value);
                  }}
                  onBlur={() => saveCohostName(ch.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.currentTarget.blur();
                    }
                  }}
                />
              </Field>
            )}
          </div>
        ))}

        {/* Pending Invitations Section */}
        {isOwner && pendingInvitations.length > 0 && (
          <div style={{ marginTop: "16px" }}>
            <h4
              style={{
                fontSize: "12px",
                fontWeight: 700,
                letterSpacing: "0.02em",
                color: t.textSecondary,
                marginBottom: "8px",
              }}
            >
              {translate("pendingCoHostInvitations")}
            </h4>
            {pendingInvitations.map((invite) => (
              <div
                key={invite.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "8px 0",
                  borderBottom: `1px solid ${t.cardBorder}`,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  <div
                    style={{
                      ...av,
                      backgroundColor: "rgba(255, 255, 255, 0.05)",
                      color: t.textMuted,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    ✉️
                  </div>
                  <div>
                    <div style={{ fontSize: "14px", fontWeight: 600, color: t.textPrimary }}>
                      {invite.email}
                    </div>
                    <div style={{ fontSize: "12px", color: t.textMuted }}>
                      {translate("invitedPendingAcceptance")}
                    </div>
                  </div>
                </div>
                <Button
                  theme={t}
                  variant="icon"
                  onClick={() => editor.handleCancelInvitation(invite.id)}
                  aria-label={translate("cancelInvitation")}
                  title={translate("cancelInvitation")}
                >
                  <X size={16} aria-hidden="true" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
      {isOwner && (
        <div style={{ display: "flex", gap: "8px", marginTop: "16px" }}>
          <Input
            theme={t}
            type="email"
            aria-label={translate("addCoHost")}
            value={cohostEmail}
            onChange={(e) => setCohostEmail(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") editor.handleAddCohost();
            }}
            placeholder={translate("cohostEmailCom")}
            style={{ flex: 1, width: "auto" }}
          />
          <Button
            theme={t}
            variant="secondary"
            onClick={editor.handleAddCohost}
            disabled={isPending || !cohostEmail.trim()}
            style={{ whiteSpace: "nowrap" }}
          >
            {translate("addCoHost")}
          </Button>
        </div>
      )}
      {isOwner && cohostError && (
        <InlineAlert theme={t} style={{ marginTop: "8px", marginBottom: 0 }}>
          {cohostError}
        </InlineAlert>
      )}
    </Section>
  );
}
