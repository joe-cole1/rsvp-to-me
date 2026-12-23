"use client";

import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import {
  clearLegacyNotificationConfigAction,
  testLegacyReplacementAction,
} from "@/app/actions/legacy-cleanup";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { Button } from "@/components/ui/Button";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useSignInImpact } from "./useSignInImpact";
import { InlineAlert, StatusChip } from "@/components/ui/Feedback";
import { Field, Input } from "@/components/ui/Field";
import type {
  LegacyChannel,
  SafeLegacyChannelStatus,
  SafeLegacyNotificationStatus,
} from "@/lib/legacy-notification-config";
import { APP_SHELL, APP_SHELL_THEME as T } from "@/lib/theme";

function providerDisplayName(provider: string): string {
  switch (provider) {
    case "smtp":
      return "SMTP";
    case "cloudflare_api":
      return "Cloudflare REST API";
    case "apprise":
      return "Apprise";
    default:
      return provider;
  }
}

export function LegacyTransportMigration({
  legacyStatus,
  onStatusChange,
  onRefreshStatus,
  onClearSuccess,
  defaultEmailRecipient = "",
}: {
  legacyStatus: SafeLegacyNotificationStatus;
  onStatusChange: (next: SafeLegacyNotificationStatus) => void;
  onRefreshStatus?: () => void | Promise<void>;
  onClearSuccess?: (message: string | null) => void;
  defaultEmailRecipient?: string;
}) {
  const tr = useTranslations("Ui.Admin.LegacyCleanup");
  const { confirm, dialog } = useConfirm(T);
  const impactOf = useSignInImpact();
  const [recipients, setRecipients] = useState<Record<LegacyChannel, string>>({
    email: defaultEmailRecipient,
    sms: "",
  });
  const [channelFeedback, setChannelFeedback] = useState<
    Partial<Record<LegacyChannel, { tone: "success" | "error"; message: string }>>
  >({});
  const [activeChannel, setActiveChannel] = useState<LegacyChannel | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [isPending, startTransition] = useTransition();

  const emailExpiry = legacyStatus.email.unlock?.expiresAt ?? null;
  const smsExpiry = legacyStatus.sms.unlock?.expiresAt ?? null;

  useEffect(() => {
    const now = Math.max(Date.now(), nowMs);
    const delays = [emailExpiry, smsExpiry]
      .filter((value): value is string => typeof value === "string")
      .map((value) => Date.parse(value) - now)
      .filter((delay) => Number.isFinite(delay));
    if (!delays.length) return;
    const futureDelays = delays.filter((delay) => delay > 0);
    if (!futureDelays.length) return;
    const soonest = Math.min(...futureDelays);
    const timer = setTimeout(() => {
      setNowMs(Date.now());
      void Promise.resolve(onRefreshStatus?.()).catch(() => undefined);
    }, soonest + 50);
    return () => clearTimeout(timer);
  }, [emailExpiry, smsExpiry, nowMs, onRefreshStatus]);

  if (!legacyStatus.hasAnyNotice) {
    return null;
  }

  const formatRetainedItem = (item: string): string => {
    if (item.startsWith("provider:")) {
      const [, prov, src] = item.split(":");
      const sourceLabel = tr(`sources.${src as "database" | "environment" | "default" | "none"}`);
      return `${providerDisplayName(prov)} (${sourceLabel})`;
    }
    return tr(
      `retainedNames.${item as "email_from" | "smtp" | "cloudflare_api" | "apprise_email" | "apprise_sms" | "apprise_api" | "legacy_env"}`
    );
  };

  const handleTest = (channel: LegacyChannel) => {
    onClearSuccess?.(null);
    const recipient = recipients[channel].trim();
    if (!recipient) {
      setChannelFeedback((prev) => ({
        ...prev,
        [channel]: { tone: "error", message: tr("invalidRecipient") },
      }));
      return;
    }
    setChannelFeedback((prev) => ({ ...prev, [channel]: undefined }));
    setActiveChannel(channel);
    startTransition(async () => {
      try {
        const res = await testLegacyReplacementAction({ channel, recipient });
        if (!res.ok) {
          setChannelFeedback((prev) => ({
            ...prev,
            [channel]: { tone: "error", message: res.error },
          }));
          return;
        }
        setNowMs(Date.now());
        onStatusChange(res.status);
        setChannelFeedback((prev) => ({
          ...prev,
          [channel]: {
            tone: "success",
            message: tr("testSuccess", { provider: providerDisplayName(res.testedProvider) }),
          },
        }));
      } finally {
        setActiveChannel(null);
      }
    });
  };

  const handleClear = async (channelStatus: SafeLegacyChannelStatus) => {
    const unlock = channelStatus.unlock;
    if (!unlock) return;
    const channelLabel = channelStatus.channel === "email" ? tr("emailHeading") : tr("smsHeading");
    const approved = await confirm({
      title: tr("confirmTitle", { channel: channelLabel }),
      message: tr("confirmMessage", {
        keys: unlock.keysToRemove.join(", "),
        provider: providerDisplayName(unlock.testedProvider),
      }),
      confirmLabel: tr("confirmAction"),
      tone: "destructive",
    });
    if (!approved) return;

    onClearSuccess?.(null);
    setChannelFeedback((prev) => ({ ...prev, [channelStatus.channel]: undefined }));
    setActiveChannel(channelStatus.channel);
    startTransition(async () => {
      try {
        const request = {
          channel: channelStatus.channel,
          confirmationToken: unlock.confirmationToken,
        };
        let res = await clearLegacyNotificationConfigAction(request);
        if (!res.ok && res.affected) {
          const { affected } = res;
          const question = impactOf({ blocked: 0, affected }).confirmation;
          if (!question || !(await confirm({ ...question, tone: "destructive" }))) return;
          res = await clearLegacyNotificationConfigAction({ ...request, affected });
        }
        if (!res.ok) {
          setChannelFeedback((prev) => ({
            ...prev,
            [channelStatus.channel]: { tone: "error", message: res.error },
          }));
          setNowMs(Date.now());
          void onRefreshStatus?.();
          return;
        }
        const successMessage = tr("clearSuccess", { keys: res.removedKeys.join(", ") });
        onClearSuccess?.(successMessage);
        setNowMs(Date.now());
        onStatusChange(res.status);
        setChannelFeedback((prev) => ({
          ...prev,
          [channelStatus.channel]: {
            tone: "success",
            message: successMessage,
          },
        }));
      } finally {
        setActiveChannel(null);
      }
    });
  };

  const channels = [legacyStatus.email, legacyStatus.sms].filter((ch) => ch.state !== "clean");

  return (
    <section
      aria-labelledby="legacy-transport-migration-heading"
      style={{
        ...appCardStyle,
        padding: "24px",
        display: "flex",
        flexDirection: "column",
        gap: "20px",
      }}
    >
      {dialog}
      <div>
        <h3
          id="legacy-transport-migration-heading"
          style={{
            fontSize: "18px",
            fontWeight: 700,
            color: APP_SHELL.textPrimary,
            margin: 0,
          }}
        >
          {tr("sectionTitle")}
        </h3>
        <p style={{ color: APP_SHELL.textSecondary, fontSize: "13px", margin: "6px 0 0" }}>
          {tr("sectionDescription")}
        </p>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
        {channels.map((ch) => {
          const isEmail = ch.channel === "email";
          const heading = isEmail ? tr("emailHeading") : tr("smsHeading");
          const activeUnlock =
            ch.unlock && Date.parse(ch.unlock.expiresAt) > nowMs ? ch.unlock : null;
          const displayUiState =
            ch.uiState === "tested_ready" && !activeUnlock ? "replacement_ready" : ch.uiState;
          const chipTone = displayUiState === "tested_ready" ? "success" : "neutral";
          const sourceLabel = tr(`sources.${ch.providerSource}`);
          const feedback = channelFeedback[ch.channel];
          const busy = isPending && activeChannel === ch.channel;

          return (
            <div
              key={ch.channel}
              style={{
                borderTop: `1px solid ${APP_SHELL.navBorder}`,
                paddingTop: "18px",
                display: "flex",
                flexDirection: "column",
                gap: "12px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "10px",
                }}
              >
                <h4
                  style={{
                    fontSize: "15px",
                    fontWeight: 700,
                    color: APP_SHELL.textPrimary,
                    margin: 0,
                  }}
                >
                  {heading}
                </h4>
                <StatusChip theme={T} tone={chipTone}>
                  {tr(`states.${displayUiState}`)}
                </StatusChip>
              </div>

              <p style={{ color: APP_SHELL.textSecondary, fontSize: "13px", margin: 0 }}>
                {tr(`descriptions.${displayUiState}`, {
                  provider: providerDisplayName(ch.effectiveProvider),
                  source: sourceLabel,
                })}
              </p>

              {ch.hasLegacyDb && (
                <div style={{ fontSize: "13px", color: APP_SHELL.textSecondary }}>
                  <strong style={{ color: APP_SHELL.textPrimary }}>{tr("dbKeysLabel")}:</strong>{" "}
                  <code>{ch.legacyDbKeys.join(", ")}</code>
                </div>
              )}

              {ch.survivingSummary.length > 0 && ch.hasLegacyDb && (
                <div style={{ fontSize: "13px", color: APP_SHELL.textSecondary }}>
                  <strong style={{ color: APP_SHELL.textPrimary }}>{tr("retainedLabel")}:</strong>{" "}
                  {ch.survivingSummary.map(formatRetainedItem).join(" · ")}
                </div>
              )}

              {ch.hasLegacyEnv && (
                <InlineAlert theme={T} tone="info" style={{ marginBottom: 0 }}>
                  {tr("envVarsLabel")} <code>{ch.legacyEnvVars.join(", ")}</code>
                </InlineAlert>
              )}

              {feedback && (
                <InlineAlert theme={T} tone={feedback.tone} style={{ marginBottom: 0 }}>
                  {feedback.message}
                </InlineAlert>
              )}

              {ch.hasLegacyDb && ch.replacementReady && (
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "10px",
                    alignItems: "flex-end",
                  }}
                >
                  <Field
                    theme={T}
                    label={isEmail ? tr("recipientEmailLabel") : tr("recipientPhoneLabel")}
                    style={{ flex: "1 1 220px", marginBottom: 0 }}
                  >
                    <Input
                      theme={T}
                      type={isEmail ? "email" : "tel"}
                      placeholder={
                        isEmail ? tr("recipientEmailPlaceholder") : tr("recipientPhonePlaceholder")
                      }
                      value={recipients[ch.channel]}
                      onChange={(e) =>
                        setRecipients((prev) => ({ ...prev, [ch.channel]: e.target.value }))
                      }
                      disabled={busy}
                    />
                  </Field>
                  <Button
                    theme={T}
                    variant="secondary"
                    type="button"
                    disabled={busy}
                    onClick={() => handleTest(ch.channel)}
                  >
                    {busy ? tr("testingAction") : tr("sendTestAction")}
                  </Button>
                  {activeUnlock && (
                    <Button
                      theme={T}
                      variant="destructive"
                      type="button"
                      disabled={busy}
                      onClick={() => handleClear({ ...ch, unlock: activeUnlock })}
                    >
                      {busy ? tr("clearingAction") : tr("clearAction")}
                    </Button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
