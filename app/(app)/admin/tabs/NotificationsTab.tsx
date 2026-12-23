"use client";

import { LoginToggle } from "./LoginToggle";
import { useDeliveryChange } from "./useDeliveryChange";
import { useSignInImpact } from "./useSignInImpact";
import { useEffect, useState, useTransition, type CSSProperties } from "react";
import { useFormatter, useTranslations } from "next-intl";
import {
  checkAppriseHealthAction,
  getDeliveryDiagnosticsAction,
  saveTelegramBotAction,
  previewTelegramBotAction,
  testTelegramConfigAction,
} from "@/app/actions/admin";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { Button, buttonProps } from "@/components/ui/Button";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { InlineAlert, StatusChip } from "@/components/ui/Feedback";
import { Field, Hint, Input, SecretInput } from "@/components/ui/Field";
import { Toggle } from "@/components/ui/Toggle";
import type { DeliveryDiagnosticHistory } from "@/lib/delivery-diagnostics";
import { APP_SHELL, APP_SHELL_THEME as T } from "@/lib/theme";

type HealthResult = Awaited<ReturnType<typeof checkAppriseHealthAction>>;

const DIAGNOSTIC_COLUMNS = ["time", "provider", "category", "outcome", "duration"] as const;

type BotErrorTranslationKey =
  | "botErrors.invalid_token"
  | "botErrors.auth_rejected"
  | "botErrors.unreachable"
  | "botErrors.save_failed";

function botErrorKey(code: string): BotErrorTranslationKey {
  if (code === "invalid_token" || code === "auth_rejected" || code === "unreachable") {
    return `botErrors.${code}`;
  }
  return "botErrors.save_failed";
}

export function NotificationsTab({
  config,
  onConfigChange,
  gatewayCards,
  personalCard,
}: {
  gatewayCards?: React.ReactNode;
  personalCard?: React.ReactNode;
  config: Record<string, string>;
  onConfigChange: (patch: Record<string, string>) => void;
}) {
  const support = useTranslations("Ui.Notifications");
  const login = useTranslations("Ui.Login");
  const impactOf = useSignInImpact();
  const tr = useTranslations("Ui.Admin");
  const t = useTranslations("Ui.Admin.Notifications");
  const td = useTranslations("Ui.Admin.EmailDiagnostics");
  const format = useFormatter();
  const { confirm, dialog: confirmDialog } = useConfirm(T);
  const saveDelivery = useDeliveryChange(confirm);

  // Telegram bot state (absent setting defaults to enabled, matching server behavior)
  const [telegramEnabled, setTelegramEnabled] = useState(config.telegram_enabled !== "false");
  const [toggleStatus, setToggleStatus] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);
  const [botId, setBotId] = useState(config.telegram_bot_id || "");
  const [botUsername, setBotUsername] = useState(config.telegram_bot_username || "");
  const [botToken, setBotToken] = useState(config.telegram_bot_token || "");
  const [botStatus, setBotStatus] = useState<{
    tone: "success" | "error" | "info";
    message: string;
  } | null>(null);
  const [savingBot, startSavingBot] = useTransition();
  const [togglingTelegram, startTogglingTelegram] = useTransition();

  // Inline test send state
  const [testChatId, setTestChatId] = useState("");
  const [testResult, setTestResult] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);
  const [testingTelegram, startTestingTelegram] = useTransition();

  // Delivery diagnostics
  const [diagnostics, setDiagnostics] = useState<DeliveryDiagnosticHistory | null>(null);
  const [diagRequest, setDiagRequest] = useState(0);

  useEffect(() => {
    let active = true;
    getDeliveryDiagnosticsAction()
      .then((data) => {
        if (active) setDiagnostics(data);
      })
      .catch(() => {
        if (active) setDiagnostics({ available: false });
      });
    return () => {
      active = false;
    };
  }, [diagRequest]);

  const handleToggleTelegram = (next: boolean) => {
    setToggleStatus(null);
    startTogglingTelegram(async () => {
      if (
        !(await saveDelivery(
          { type: "enabled", service: "telegram", enabled: next },
          (message) => setToggleStatus({ tone: "error", message }),
          next ? undefined : { title: t("telegramToggleLabel"), confirmLabel: login("remove") }
        ))
      )
        return;
      setTelegramEnabled(next);
      onConfigChange({ telegram_enabled: String(next) });
      setToggleStatus({
        tone: "success",
        message: t(next ? "telegramEnabledDone" : "telegramDisabledDone"),
      });
    });
  };

  const applySavedBotResult = (
    res: Extract<Awaited<ReturnType<typeof saveTelegramBotAction>>, { success: true }>
  ) => {
    if (res.status === "unchanged") return;

    const nextId = res.botId ?? "";
    const nextUsername = res.botUsername ?? "";
    setBotId(nextId);
    setBotUsername(nextUsername);
    setBotToken(nextId ? "••••••••" : "");
    onConfigChange({
      telegram_bot_token: nextId ? "••••••••" : "",
      telegram_bot_id: nextId,
      telegram_bot_username: nextUsername,
    });

    if (res.status === "replaced") {
      setBotStatus({
        tone: "success",
        message: t("botReplaced", {
          username: nextUsername,
          connections: res.revokedConnections,
          bindings: res.revokedBindings,
        }),
      });
    } else if (res.status === "rotated") {
      setBotStatus({
        tone: "success",
        message: t("botRotated", { username: nextUsername }),
      });
    } else {
      setBotStatus({
        tone: "success",
        message: t("botConfigured", { username: nextUsername }),
      });
    }
  };

  const confirmBotChange = async (token: string) => {
    try {
      const preview = await previewTelegramBotAction(token);
      const { refusal, message } = impactOf(preview);
      if (refusal) {
        setBotStatus({ tone: "error", message: refusal });
        return;
      }
      if (
        await confirm({
          title: token ? t("replaceBotTitle") : t("removeBotTitle"),
          message: (token ? t("replaceBotMessage") : t("removeBotMessage")) + " " + message,
          confirmLabel: token ? t("replaceBotConfirm") : t("removeBotConfirm"),
        })
      )
        return { revision: preview.revision };
    } catch {
      setBotStatus({ tone: "error", message: t("botErrors.save_failed") });
    }
  };
  const handleSaveBotToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setBotStatus(null);
    const trimmed = botToken.trim();
    if (trimmed === "••••••••") {
      return;
    }

    if (trimmed === "") {
      await handleRemoveBot();
      return;
    }

    const candidateBotId = trimmed.split(":")[0];
    const replacing = botId && candidateBotId && candidateBotId !== botId;
    const approval = replacing ? await confirmBotChange(trimmed) : undefined;
    if (replacing && !approval) return;
    startSavingBot(async () => {
      const res = await saveTelegramBotAction(trimmed, approval);
      if (!res.success) {
        if (res.errorCode === "replace_confirmation_required") {
          if (res.currentBotId) setBotId(res.currentBotId);
          if (res.currentBotUsername !== undefined) setBotUsername(res.currentBotUsername ?? "");
          const updated = await confirmBotChange(trimmed);
          if (!updated) return;
          const retry = await saveTelegramBotAction(trimmed, updated);
          if (!retry.success) {
            setBotStatus({ tone: "error", message: t(botErrorKey(retry.errorCode)) });
            return;
          }
          applySavedBotResult(retry);
          return;
        }
        setBotStatus({ tone: "error", message: t(botErrorKey(res.errorCode)) });
        return;
      }
      applySavedBotResult(res);
    });
  };

  const handleRemoveBot = async () => {
    if (!botId && !botToken) return;
    const approval = await confirmBotChange("");
    if (!approval) return;
    setBotStatus(null);
    startSavingBot(async () => {
      const res = await saveTelegramBotAction("", approval);
      if (!res.success) {
        setBotStatus({ tone: "error", message: t(botErrorKey(res.errorCode)) });
        return;
      }
      setBotId("");
      setBotUsername("");
      setBotToken("");
      onConfigChange({
        telegram_bot_token: "",
        telegram_bot_id: "",
        telegram_bot_username: "",
      });
      setBotStatus({ tone: "success", message: t("botRemoved") });
    });
  };

  const handleTestTelegram = () => {
    setTestResult(null);
    startTestingTelegram(async () => {
      try {
        const res = await testTelegramConfigAction(testChatId);
        if (res.success) {
          setTestResult({ tone: "success", message: t("testSent") });
          setDiagRequest((n) => n + 1);
        } else {
          setTestResult({
            tone: "error",
            message: t(`testErrors.${res.errorCode}`),
          });
        }
      } catch {
        setTestResult({ tone: "error", message: t("testErrors.send_failed") });
      }
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
      {confirmDialog}

      <AppriseServerCard config={config} onConfigChange={onConfigChange} />
      {gatewayCards}
      {/* Card 2: Telegram Bot & Test Send */}
      <div
        style={{
          ...appCardStyle,
          padding: "24px",
          display: "flex",
          flexDirection: "column",
          gap: "20px",
        }}
      >
        <LoginToggle service="telegram" config={config} changed={onConfigChange} />
        <Toggle
          theme={T}
          label={t("telegramToggleLabel")}
          description={
            config.apprise_support_tgram === "unavailable_on_server"
              ? support("unavailable_on_server")
              : t("telegramToggleHint")
          }
          value={telegramEnabled}
          disabled={
            togglingTelegram ||
            (!telegramEnabled && config.apprise_support_tgram === "unavailable_on_server")
          }
          onChange={handleToggleTelegram}
          style={{ marginBottom: 0 }}
        />
        {toggleStatus && (
          <InlineAlert theme={T} tone={toggleStatus.tone} style={{ marginBottom: 0 }}>
            {toggleStatus.message}
          </InlineAlert>
        )}

        <div style={{ height: "1px", backgroundColor: APP_SHELL.navBorder }} />

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            flexWrap: "wrap",
            gap: "12px",
          }}
        >
          <div>
            <h3
              style={{
                fontSize: "18px",
                fontWeight: 700,
                color: APP_SHELL.textPrimary,
                margin: 0,
              }}
            >
              {t("telegramBotTitle")}
            </h3>
            <p
              style={{
                color: APP_SHELL.textSecondary,
                fontSize: "13px",
                lineHeight: "19px",
                margin: "4px 0 0",
              }}
            >
              {t("telegramBotDescription")}
            </p>
          </div>
          <StatusChip theme={T} tone={botId ? "success" : "neutral"}>
            {botId ? t("botVerifiedChip") : t("botUnconfiguredChip")}
          </StatusChip>
        </div>

        {botId && botUsername && (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "16px",
              fontSize: "13px",
              color: APP_SHELL.textSecondary,
            }}
          >
            <span>
              {t("botUsernameLabel")}:{" "}
              <strong style={{ color: APP_SHELL.textPrimary }}>@{botUsername}</strong>
            </span>
            <span>
              {t("botIdLabel")}: <strong style={{ color: APP_SHELL.textPrimary }}>{botId}</strong>
            </span>
          </div>
        )}

        <form onSubmit={handleSaveBotToken} style={{ display: "flex", flexDirection: "column" }}>
          <Field theme={T} label={t("botTokenLabel")} hint={t("botTokenHint")}>
            <SecretInput
              theme={T}
              showLabel={tr("showToken")}
              hideLabel={tr("hideToken")}
              placeholder="123456789:AAH..."
              value={botToken}
              onChange={(e) => setBotToken(e.target.value)}
            />
          </Field>

          {botStatus && (
            <InlineAlert theme={T} tone={botStatus.tone}>
              {botStatus.message}
            </InlineAlert>
          )}

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "flex-end",
              gap: "12px",
              marginTop: "8px",
            }}
          >
            {(botId || botToken) && (
              <Button
                theme={T}
                variant="secondary"
                type="button"
                disabled={savingBot}
                onClick={handleRemoveBot}
              >
                {t("removeBot")}
              </Button>
            )}
            <Button theme={T} variant="primary" type="submit" disabled={savingBot}>
              {savingBot ? tr("saving") : t("saveBotToken")}
            </Button>
          </div>
        </form>

        <div style={{ height: "1px", backgroundColor: APP_SHELL.navBorder }} />

        {/* Inline test send */}
        <div>
          <h3
            style={{
              fontSize: "15px",
              fontWeight: 700,
              color: APP_SHELL.textPrimary,
              margin: "0 0 6px",
            }}
          >
            {t("testTitle")}
          </h3>
          <p
            style={{
              fontSize: "13px",
              lineHeight: "19px",
              color: APP_SHELL.textSecondary,
              margin: "0 0 12px",
            }}
          >
            {t("testDescription")}{" "}
            {botUsername && (
              <a
                href={`https://t.me/${encodeURIComponent(botUsername)}`}
                target="_blank"
                rel="noopener noreferrer"
                {...buttonProps(T, { variant: "link" })}
              >
                {t("openBotLink", { username: botUsername })}
              </a>
            )}
          </p>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "flex-end" }}>
            <Field
              theme={T}
              label={t("testChatIdLabel")}
              style={{ flex: "1 1 220px", marginBottom: 0 }}
            >
              <Input
                theme={T}
                type="text"
                inputMode="numeric"
                placeholder="123456789"
                value={testChatId}
                onChange={(e) => setTestChatId(e.target.value)}
              />
            </Field>
            <Button
              theme={T}
              variant="secondary"
              type="button"
              disabled={testingTelegram || !testChatId.trim()}
              onClick={handleTestTelegram}
              style={{ whiteSpace: "nowrap" }}
            >
              {testingTelegram ? tr("testing") : t("sendTest")}
            </Button>
          </div>

          {testResult && (
            <div style={{ marginTop: "12px" }}>
              <InlineAlert theme={T} tone={testResult.tone} style={{ marginBottom: 0 }}>
                {testResult.message}
              </InlineAlert>
            </div>
          )}
        </div>
      </div>

      {personalCard}
      {/* Card 3: Recent Delivery Diagnostics */}
      <div
        style={{
          ...appCardStyle,
          padding: "20px",
          display: "grid",
          gap: "12px",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "12px",
          }}
        >
          <h3 style={{ fontSize: "15px", fontWeight: 700, color: T.textPrimary, margin: 0 }}>
            {t("diagnosticsTitle")}
          </h3>
          <Button
            theme={T}
            variant="secondary"
            size="sm"
            type="button"
            disabled={diagnostics === null}
            onClick={() => {
              setDiagnostics(null);
              setDiagRequest((n) => n + 1);
            }}
          >
            {td("refresh")}
          </Button>
        </div>

        {diagnostics === null ? (
          <p role="status" style={{ color: T.textSecondary, margin: 0 }}>
            {td("loading")}
          </p>
        ) : !diagnostics.available ? (
          <InlineAlert theme={T} style={{ marginBottom: 0 }}>
            {td("unavailable")}
          </InlineAlert>
        ) : !diagnostics.entries.length ? (
          <p role="status" style={{ color: T.textSecondary, margin: 0 }}>
            {t("diagnosticsEmpty")}
          </p>
        ) : (
          <div className="rsvp-table-wrap">
            <table
              className="rsvp-table"
              aria-label={t("diagnosticsTitle")}
              style={
                {
                  "--rsvp-table-rule": APP_SHELL.navBorder,
                  "--rsvp-table-label": T.textSecondary,
                } as CSSProperties
              }
            >
              <thead>
                <tr>
                  {DIAGNOSTIC_COLUMNS.map((column) => (
                    <th
                      key={column}
                      scope="col"
                      className={column === "duration" ? "rsvp-table-end" : undefined}
                    >
                      {td(`columns.${column}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {diagnostics.entries.map((entry) => {
                  const date = new Date(entry.at);
                  return (
                    <tr key={entry.id}>
                      <td data-label={td("columns.time")}>
                        <time dateTime={date.toISOString()}>
                          {format.dateTime(date, { dateStyle: "short", timeStyle: "medium" })}
                        </time>
                      </td>
                      <td data-label={td("columns.provider")}>
                        {entry.channel} · {td(`providers.${entry.provider}`)}
                      </td>
                      <td data-label={td("columns.category")}>
                        {td(`categories.${entry.category}`)}
                      </td>
                      <td data-label={td("columns.outcome")}>
                        <div>
                          {td(`outcomes.${entry.outcome}`)}
                          {entry.reason && (
                            <div style={{ color: T.textSecondary, fontSize: "12px" }}>
                              {td(`reasons.${entry.reason}`)}
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="rsvp-table-end" data-label={td("columns.duration")}>
                        {format.number(entry.elapsedMs, { style: "unit", unit: "millisecond" })}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function AppriseServerCard({
  config,
  onConfigChange,
}: {
  config: Record<string, string>;
  onConfigChange: (patch: Record<string, string>) => void;
}) {
  const labels = useTranslations("Ui.Notifications");
  const t = useTranslations("Ui.Admin.Notifications");
  const tr = useTranslations("Ui.Admin");
  const { confirm, dialog } = useConfirm(T);
  const saveDelivery = useDeliveryChange(confirm);
  // Apprise server state
  const [savedUrl, setSavedUrl] = useState((config.apprise_api_url || "").trim());
  const [appriseUrl, setAppriseUrl] = useState(config.apprise_api_url || "");
  const [appriseAuth, setAppriseAuth] = useState(config.apprise_api_auth || "");
  const [urlChangedClearedAuth, setUrlChangedClearedAuth] = useState(false);
  const [appriseStatus, setAppriseStatus] = useState<{
    tone: "success" | "error" | "info";
    message: string;
  } | null>(null);
  const [health, setHealth] = useState<HealthResult | null>(null);
  const [savingApprise, startSavingApprise] = useTransition();
  const [checkingHealth, startCheckingHealth] = useTransition();

  const handleAppriseUrlChange = (nextUrl: string) => {
    setAppriseUrl(nextUrl);
    setHealth(null);
    setAppriseStatus(null);
    const normalizedNext = nextUrl.trim().replace(/\/+$/, "");
    const normalizedSaved = savedUrl.trim().replace(/\/+$/, "");
    if (normalizedNext !== normalizedSaved && appriseAuth === "••••••••") {
      setAppriseAuth("");
      setUrlChangedClearedAuth(true);
    } else if (normalizedNext === normalizedSaved) {
      if (urlChangedClearedAuth) setAppriseAuth("••••••••");
      setUrlChangedClearedAuth(false);
    }
  };

  const handleSaveApprise = (e: React.FormEvent) => {
    e.preventDefault();
    setAppriseStatus(null);
    setHealth(null);
    startSavingApprise(async () => {
      const preview = await saveDelivery(
        {
          type: "apprise",
          url: appriseUrl,
          // A blank URL can revert to the same server via the environment.
          // Only the server knows whether its bound credential still matches.
          auth: !appriseUrl.trim() && urlChangedClearedAuth ? "••••••••" : appriseAuth,
        },
        (message) => setAppriseStatus({ tone: "error", message }),
        savedUrl && savedUrl.replace(/\/+$/, "") !== appriseUrl.trim().replace(/\/+$/, "")
          ? { title: t("appriseTitle"), confirmLabel: t("saveServerSettings") }
          : undefined
      );
      if (!preview || !preview.server) return;
      const res = preview.server;
      setSavedUrl(res.url);
      setAppriseUrl(res.url);
      setAppriseAuth(res.hasAuth ? "••••••••" : "");
      setUrlChangedClearedAuth(false);
      onConfigChange({
        ...res.sources,
        apprise_api_url: res.url,
        apprise_api_auth: res.hasAuth ? "••••••••" : "",
      });
      handleCheckHealth();
      setAppriseStatus({
        tone: "success",
        message: res.credentialsCleared ? t("appriseSavedCredentialsCleared") : t("appriseSaved"),
      });
    });
  };

  const handleCheckHealth = () => {
    setHealth(null);
    startCheckingHealth(async () => {
      try {
        const result = await checkAppriseHealthAction();
        setHealth(result);
        if (result.ok && result.capabilities) onConfigChange(result.capabilities);
      } catch {
        setHealth({ ok: false, error: "unreachable" });
      }
    });
  };

  const appriseChip = (() => {
    if (health?.ok) return { tone: "success" as const, label: t("healthChipHealthy") };
    if (health && !health.ok) return { tone: "neutral" as const, label: t("healthChipIssue") };
    if (savedUrl) return { tone: "neutral" as const, label: t("healthChipConfigured") };
    return { tone: "neutral" as const, label: t("healthChipUnconfigured") };
  })();

  return (
    <>
      {dialog}{" "}
      <section
        style={{
          ...appCardStyle,
          padding: "24px",
          display: "flex",
          flexDirection: "column",
          gap: "20px",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            flexWrap: "wrap",
            gap: "12px",
          }}
        >
          <div>
            <h3
              style={{
                fontSize: "18px",
                fontWeight: 700,
                color: APP_SHELL.textPrimary,
                margin: 0,
              }}
            >
              {t("appriseTitle")}
            </h3>
            <p
              style={{
                color: APP_SHELL.textSecondary,
                fontSize: "13px",
                lineHeight: "19px",
                margin: "4px 0 0",
              }}
            >
              {t("appriseDescription")}
            </p>
          </div>
          <StatusChip theme={T} tone={appriseChip.tone}>
            {appriseChip.label}
          </StatusChip>
        </div>

        <Hint theme={T}>
          {[
            config.apprise_api_url_source === "database"
              ? labels("serverDb")
              : config.apprise_api_url_source === "environment"
                ? labels("serverEnv")
                : null,
            config.apprise_api_auth_source === "database"
              ? labels("authDb")
              : config.apprise_api_auth_source === "environment"
                ? labels("authEnv")
                : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Hint>
        <form onSubmit={handleSaveApprise} style={{ display: "flex", flexDirection: "column" }}>
          <Field theme={T} label={t("appriseUrlLabel")} hint={t("appriseUrlHint")}>
            <Input
              theme={T}
              type="url"
              placeholder="http://apprise:8000"
              value={appriseUrl}
              onChange={(e) => handleAppriseUrlChange(e.target.value)}
            />
          </Field>

          <Field theme={T} label={t("appriseAuthLabel")} hint={t("appriseAuthHint")}>
            <SecretInput
              theme={T}
              showLabel={tr("showToken")}
              hideLabel={tr("hideToken")}
              placeholder="username:password"
              value={appriseAuth}
              onChange={(e) => {
                setAppriseAuth(e.target.value);
                setUrlChangedClearedAuth(false);
              }}
            />
          </Field>

          {urlChangedClearedAuth && (
            <InlineAlert theme={T} tone="info">
              {t("appriseUrlChangeClearsAuth")}
            </InlineAlert>
          )}

          {appriseStatus && (
            <InlineAlert theme={T} tone={appriseStatus.tone}>
              {appriseStatus.message}
            </InlineAlert>
          )}

          {health && (
            <InlineAlert theme={T} tone={health.ok ? "success" : "error"}>
              {health.ok
                ? t("healthOk", {
                    version: health.version ?? "—",
                    schemas: health.schemaCount ?? 0,
                  })
                : t(`healthErrors.${health.error}`)}
            </InlineAlert>
          )}

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "flex-end",
              gap: "12px",
              marginTop: "8px",
            }}
          >
            <Button
              theme={T}
              variant="secondary"
              type="button"
              disabled={savingApprise || checkingHealth}
              onClick={handleCheckHealth}
            >
              {checkingHealth ? t("checkingHealth") : t("checkHealth")}
            </Button>
            <Button
              theme={T}
              variant="primary"
              type="submit"
              disabled={savingApprise || checkingHealth}
            >
              {savingApprise ? tr("saving") : t("saveServerSettings")}
            </Button>
          </div>
        </form>
      </section>
    </>
  );
}
