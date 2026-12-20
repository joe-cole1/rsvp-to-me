"use client";
import { useTranslations } from "next-intl";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { testEmailConfigAction, updateSystemConfig } from "@/app/actions/admin";
import { APP_SHELL, APP_SHELL_THEME as T } from "@/lib/theme";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { Button } from "@/components/ui/Button";
import { Field, Input, SecretInput, Select } from "@/components/ui/Field";
import { InlineAlert } from "@/components/ui/Feedback";
import { Toggle } from "@/components/ui/Toggle";
import { EmailTemplatesSection } from "./EmailTemplatesSection";
import { EmailDiagnostics, SmtpHandshake } from "./EmailDiagnostics";
import type { SetAdminFeedback, SetSystemConfig, SystemConfig } from "./types";
import type { useAdminAction } from "./useAdminAction";
import type { useDeliveryChange } from "./useDeliveryChange";

function CollapsibleSection({
  title,
  subtitle,
  defaultOpen = false,
  children,
}: {
  title: string;
  subtitle: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="rsvp-control"
        style={
          {
            "--rsvp-focus": T.accent,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            ...appCardStyle,
            padding: "16px 24px",
            cursor: "pointer",
            textAlign: "left",
            width: "100%",
          } as React.CSSProperties
        }
      >
        <div>
          <div style={{ fontWeight: 700, fontSize: "16px", color: APP_SHELL.textPrimary }}>
            {title}
          </div>
          <div style={{ fontSize: "12px", color: APP_SHELL.textSecondary, marginTop: "2px" }}>
            {subtitle}
          </div>
        </div>
        <ChevronDown
          size={18}
          color={APP_SHELL.textSecondary}
          style={{
            flexShrink: 0,
            transform: open ? "rotate(180deg)" : "none",
            transition: "transform 0.2s",
          }}
        />
      </button>
      {open && children}
    </div>
  );
}

const MASKED_SECRET = "••••••••";

/**
 * The email delivery form. AdminClient owns it rather than the tab: the Notifications tab
 * unmounts when another tab opens, and an unsaved form must survive that.
 */
export function useEmailSettings({
  config,
  setConfig,
  saveDelivery,
  refreshLegacyStatus,
  setFeedback,
  action: [isPending, run],
  testRecipient,
}: {
  config: SystemConfig;
  setConfig: SetSystemConfig;
  saveDelivery: ReturnType<typeof useDeliveryChange>;
  refreshLegacyStatus: () => Promise<void>;
  setFeedback: SetAdminFeedback;
  /** Shared with the SMS switch: delivery changes run one at a time. */
  action: ReturnType<typeof useAdminAction>;
  testRecipient: string | null | undefined;
}) {
  const tr = useTranslations("Ui.Admin");
  const [draft, setDraft] = useState({
    provider: config.email_provider || "",
    from: config.email_from || "",
    smtpHost: config.smtp_host || "",
    smtpPort: config.smtp_port || "587",
    smtpSecure: config.smtp_secure === "true",
    smtpAuthEnabled:
      config.smtp_auth_mode === "none"
        ? false
        : Boolean(
            config.smtp_user ||
            config.smtp_pass ||
            config.smtp_auth_mode === "credentials" ||
            !config.smtp_host
          ),
    smtpUser: config.smtp_user || "",
    smtpPass: config.smtp_pass || "",
    cfAccountId: config.cloudflare_account_id || "",
    cfApiToken: config.cloudflare_api_token || "",
  });
  const change = (patch: Partial<typeof draft>) => setDraft((prev) => ({ ...prev, ...patch }));
  const [isTesting, setIsTesting] = useState(false);

  const test = async () => {
    setFeedback(null);
    setIsTesting(true);
    try {
      const res = await testEmailConfigAction({
        ...draft,
        smtpAuthMode: draft.smtpAuthEnabled ? "credentials" : "none",
        smtpUser: draft.smtpAuthEnabled ? draft.smtpUser : "",
        smtpPass: draft.smtpAuthEnabled ? draft.smtpPass : "",
      });
      if (res.success) {
        setFeedback({
          type: "success",
          message: tr("testEmailSentSuccessfullyToValue0PleaseCheckYourMessage", {
            value0: testRecipient ?? tr("yourEmail"),
          }),
        });
      } else {
        setFeedback({
          type: "error",
          message: tr("testConnectionFailedValue0Message", {
            value0: res.error || tr("unknownError"),
          }),
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : tr("failedToTestConnection");
      setFeedback({ type: "error", message });
    } finally {
      setIsTesting(false);
    }
  };

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    run(async () => {
      if (!draft.provider) {
        setFeedback({ type: "error", message: tr("emailProviderRequired") });
        return;
      }
      const isSmtp = draft.provider === "smtp";
      const isCloudflare = draft.provider === "cloudflare_api";
      const values = {
        email_provider: draft.provider,
        email_from: draft.from.trim(),
        smtp_host: isSmtp ? draft.smtpHost.trim() : "",
        smtp_port: isSmtp ? draft.smtpPort.trim() : "587",
        smtp_secure: isSmtp && draft.smtpSecure ? "true" : "false",
        ...(isSmtp
          ? {
              smtp_auth_mode: (draft.smtpAuthEnabled ? "credentials" : "none") as
                "none" | "credentials",
              smtp_user: draft.smtpAuthEnabled ? draft.smtpUser.trim() : "",
              smtp_pass: draft.smtpAuthEnabled ? draft.smtpPass : "",
            }
          : {
              smtp_user: "",
              smtp_pass: "",
            }),
        cloudflare_account_id: isCloudflare ? draft.cfAccountId.trim() : "",
        cloudflare_api_token: isCloudflare ? draft.cfApiToken.trim() : "",
      };
      if (
        !(await saveDelivery({ type: "email", values }, (message) =>
          setFeedback({ type: "error", message })
        ))
      )
        return;
      if (isSmtp) {
        const nextPass = values.smtp_pass ? MASKED_SECRET : "";
        change({ smtpUser: values.smtp_user, smtpPass: nextPass });
        setConfig((prev) => ({
          ...prev,
          email_provider: values.email_provider,
          email_from: values.email_from,
          smtp_host: values.smtp_host,
          smtp_port: values.smtp_port,
          smtp_secure: values.smtp_secure,
          smtp_auth_mode: draft.smtpAuthEnabled
            ? prev.smtp_auth_mode === "none" ||
              (Boolean(values.smtp_pass) && values.smtp_pass !== MASKED_SECRET)
              ? "credentials"
              : prev.smtp_auth_mode
            : "none",
          smtp_user: values.smtp_user,
          smtp_pass: nextPass,
        }));
      } else {
        const nextToken = values.cloudflare_api_token ? MASKED_SECRET : "";
        if (isCloudflare) {
          change({ cfApiToken: nextToken });
        }
        setConfig((prev) => ({
          ...prev,
          email_provider: values.email_provider,
          email_from: values.email_from,
          ...(isCloudflare
            ? {
                cloudflare_account_id: values.cloudflare_account_id,
                cloudflare_api_token: nextToken,
              }
            : {}),
        }));
      }
      await refreshLegacyStatus();
      setFeedback({
        type: "success",
        message: tr("emailDeliveryConfigurationSavedSuccessfully"),
      });
    }, tr("failedToSaveConfiguration"));
  };

  const toggleEnabled = () => {
    const enabled = config.email_enabled === "false";
    const show = (value: boolean) =>
      setConfig((prev) => ({ ...prev, email_enabled: String(value) }));
    show(enabled);
    run(async () => {
      try {
        await updateSystemConfig("email_enabled", String(enabled));
      } catch (err) {
        show(!enabled);
        throw err;
      }
      setFeedback({
        type: "success",
        message: tr("guestEmailNotificationsValue0Message", {
          value0: enabled ? tr("enabled") : tr("disabled"),
        }),
      });
    }, tr("failedToUpdateConfiguration"));
  };

  return { draft, change, isPending, isTesting, test, save, toggleEnabled };
}

export function EmailTab({
  config,
  email: { draft, change, isPending, isTesting, test, save, toggleEnabled },
}: {
  config: SystemConfig;
  email: ReturnType<typeof useEmailSettings>;
}) {
  const tr = useTranslations("Ui.Admin");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
      <CollapsibleSection title={tr("emailSetup")} subtitle={tr("EmailTab.setupSubtitle")}>
        {/* Guest Email Channel Toggle */}
        <div
          style={{
            ...appCardStyle,
            padding: "24px",
          }}
        >
          <Toggle
            theme={T}
            label={tr("guestEmailNotifications")}
            description={tr("whenOffNoEmailsAreSentToGuestsRsvp")}
            value={config.email_enabled !== "false"}
            onChange={toggleEnabled}
            style={{ marginBottom: 0 }}
          />
        </div>

        {/* Section 2: Server Configuration & Email Delivery */}
        <div
          style={{
            ...appCardStyle,
            padding: "24px",
            display: "flex",
            flexDirection: "column",
            gap: "24px",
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
              {tr("serverConfigurationEmailDelivery")}
            </h3>
            <p style={{ color: APP_SHELL.textSecondary, fontSize: "13px", marginTop: "4px" }}>
              {tr("chooseYourEmailProviderAndConfigureSettingsDatabaseConfig")}
            </p>
          </div>

          <div style={{ height: "1px", backgroundColor: APP_SHELL.navBorder }} />

          <form onSubmit={save} style={{ display: "flex", flexDirection: "column" }}>
            <Field theme={T} label={tr("emailProvider")}>
              <Select
                theme={T}
                value={draft.provider}
                onChange={(e) => change({ provider: e.target.value })}
              >
                {!draft.provider && (
                  <option value="" disabled>
                    {tr("selectEmailProvider")}
                  </option>
                )}
                <option value="console">{tr("consoleFallbackLocalDevLogging")}</option>
                <option value="apprise">Apprise</option>
                <option value="smtp">{tr("smtpServer")}</option>
                <option value="cloudflare_api">{tr("cloudflareEmailRestApi")}</option>
              </Select>
            </Field>

            <Field theme={T} label={tr("fromAddress")}>
              <Input
                theme={T}
                type="text"
                required
                placeholder={tr("eGRsvpToMeNoreplyYourdomainCom")}
                value={draft.from}
                onChange={(e) => change({ from: e.target.value })}
              />
            </Field>

            {draft.provider === "smtp" && (
              <div style={{ display: "flex", flexDirection: "column" }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 120px", gap: "16px" }}>
                  <Field theme={T} label={tr("smtpHost")}>
                    <Input
                      theme={T}
                      type="text"
                      required
                      placeholder={tr("eGSmtpGmailCom")}
                      value={draft.smtpHost}
                      onChange={(e) => change({ smtpHost: e.target.value })}
                    />
                  </Field>
                  <Field theme={T} label={tr("smtpPort")}>
                    <Input
                      theme={T}
                      type="text"
                      required
                      placeholder="587"
                      value={draft.smtpPort}
                      onChange={(e) => change({ smtpPort: e.target.value })}
                    />
                  </Field>
                </div>

                <Toggle
                  theme={T}
                  label={tr("useSecureConnectionSslTls")}
                  description={tr("setTrueForPort465FalseFor587Starttls")}
                  value={draft.smtpSecure}
                  onChange={(smtpSecure) => change({ smtpSecure })}
                  style={{ marginBottom: "16px" }}
                />

                <Toggle
                  theme={T}
                  label={tr("smtpAuthentication")}
                  description={tr("smtpAuthenticationDescription")}
                  value={draft.smtpAuthEnabled}
                  onChange={(smtpAuthEnabled) =>
                    change(
                      smtpAuthEnabled
                        ? { smtpAuthEnabled: true }
                        : { smtpAuthEnabled: false, smtpUser: "", smtpPass: "" }
                    )
                  }
                  style={{ marginBottom: "16px" }}
                />

                {draft.smtpAuthEnabled && (
                  <>
                    <Field theme={T} label={tr("smtpUsername")}>
                      <Input
                        theme={T}
                        type="text"
                        required
                        placeholder={tr("eGUserGmailCom")}
                        value={draft.smtpUser}
                        onChange={(e) => change({ smtpUser: e.target.value })}
                      />
                    </Field>

                    <Field theme={T} label={tr("smtpPassword")}>
                      <Input
                        theme={T}
                        type="password"
                        required
                        placeholder={tr("password")}
                        value={draft.smtpPass}
                        onChange={(e) => change({ smtpPass: e.target.value })}
                      />
                    </Field>
                  </>
                )}
              </div>
            )}

            {draft.provider === "cloudflare_api" && (
              <div style={{ display: "flex", flexDirection: "column" }}>
                <InlineAlert theme={T} tone="warning">
                  {tr.rich("oneWayOutboundOnlyDirectApiSendingDoesMessage", {
                    part0: (chunks) => <strong>{chunks}</strong>,
                  })}
                </InlineAlert>

                <Field
                  theme={T}
                  label={tr("cloudflareAccountId")}
                  hint={tr.rich("yourUnique32CharacterCloudflareAccountIdYouMessage", {
                    part0: (chunks) => <strong>{chunks}</strong>,
                  })}
                >
                  <Input
                    theme={T}
                    type="text"
                    required
                    placeholder={tr("eG1a2b3c4d5e6f")}
                    value={draft.cfAccountId}
                    onChange={(e) => change({ cfAccountId: e.target.value })}
                  />
                </Field>

                <Field
                  theme={T}
                  label={tr("cloudflareApiToken")}
                  hint={tr.rich("anApiTokenWithAccountGtEmailSendingMessage", {
                    part0: (chunks) => <strong>{chunks}</strong>,
                  })}
                >
                  <SecretInput
                    theme={T}
                    showLabel={tr("showToken")}
                    hideLabel={tr("hideToken")}
                    required
                    placeholder={tr("cloudflareApiToken")}
                    value={draft.cfApiToken}
                    onChange={(e) => change({ cfApiToken: e.target.value })}
                  />
                </Field>

                <div
                  style={{
                    marginTop: "12px",
                    padding: "16px",
                    backgroundColor: "rgba(255,255,255,0.03)",
                    borderRadius: "8px",
                    border: "1px solid rgba(255,255,255,0.1)",
                  }}
                >
                  <h4
                    style={{
                      fontSize: "14px",
                      fontWeight: 700,
                      color: APP_SHELL.textPrimary,
                      margin: "0 0 10px 0",
                    }}
                  >
                    {tr("quickDashboardSetupNoCliRequired")}
                  </h4>
                  <ol
                    style={{
                      fontSize: "12px",
                      color: APP_SHELL.textSecondary,
                      paddingLeft: "16px",
                      margin: "0",
                      lineHeight: "1.6",
                    }}
                  >
                    <li style={{ marginBottom: "6px" }}>
                      {tr.rich("logInToDashCloudflareComMessage", {
                        part0: (chunks) => (
                          <a
                            href="https://dash.cloudflare.com"
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ color: T.accentText, textDecoration: "underline" }}
                          >
                            {chunks}
                          </a>
                        ),
                      })}
                    </li>
                    <li style={{ marginBottom: "6px" }}>
                      {tr.rich("inTheLeftSidebarClickOnYourDomainMessage", {
                        part0: (chunks) => <strong>{chunks}</strong>,
                        part1: (chunks) => <strong>{chunks}</strong>,
                      })}
                    </li>
                    <li style={{ marginBottom: "6px" }}>
                      {tr.rich("navigateToTheEmailSendingTabOnTheMessage", {
                        part0: (chunks) => <strong>{chunks}</strong>,
                        part1: (chunks) => <strong>{chunks}</strong>,
                        part2: (chunks) => <strong>{chunks}</strong>,
                        part3: (chunks) => <strong>{chunks}</strong>,
                      })}
                    </li>
                    <li style={{ marginBottom: "6px" }}>
                      {tr.rich("goToMyProfileGtApiTokensTopMessage", {
                        part0: (chunks) => <strong>{chunks}</strong>,
                      })}
                    </li>
                    <li style={{ marginBottom: "6px" }}>
                      {tr.rich("clickCreateTokenScrollToTheBottomAndMessage", {
                        part0: (chunks) => <strong>{chunks}</strong>,
                        part1: (chunks) => <strong>{chunks}</strong>,
                      })}
                    </li>
                    <li style={{ marginBottom: "6px" }}>
                      {tr.rich("giveYourTokenANameEGRsvpMessage", {
                        part0: (chunks) => <code>{chunks}</code>,
                      })}
                    </li>
                    <li style={{ marginBottom: "6px" }}>
                      {tr("under")} <strong>{tr("permissions2")}</strong>
                      {tr("select")}
                      <ul style={{ paddingLeft: "16px", marginTop: "4px" }}>
                        <li style={{ marginBottom: "4px" }}>
                          {tr.rich("accountEmailSendingEditMessage", {
                            part0: (chunks) => <strong>{chunks}</strong>,
                            part1: (chunks) => <strong>{chunks}</strong>,
                            part2: (chunks) => <strong>{chunks}</strong>,
                          })}
                        </li>
                      </ul>
                    </li>
                    <li style={{ marginBottom: "6px" }}>
                      {tr.rich("underAccountResourcesChooseIncludeAndSelectYourMessage", {
                        part0: (chunks) => <strong>{chunks}</strong>,
                        part1: (chunks) => <strong>{chunks}</strong>,
                        part2: (chunks) => <strong>{chunks}</strong>,
                        part3: (chunks) => <strong>{chunks}</strong>,
                        part4: (chunks) => <strong>{chunks}</strong>,
                      })}
                    </li>
                    <li style={{ marginBottom: "6px" }}>
                      {tr.rich("clickContinueToSummaryThenClickCreateTokenMessage", {
                        part0: (chunks) => <strong>{chunks}</strong>,
                        part1: (chunks) => <strong>{chunks}</strong>,
                      })}
                    </li>
                  </ol>
                </div>
              </div>
            )}

            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "flex-end",
                gap: "12px",
                marginTop: "10px",
              }}
            >
              <Button
                theme={T}
                variant="secondary"
                type="button"
                disabled={isPending || isTesting}
                onClick={test}
              >
                {isTesting ? tr("testing") : tr("EmailDiagnostics.sendTestEmail")}
              </Button>

              <Button theme={T} variant="primary" type="submit" disabled={isPending || isTesting}>
                {tr("saveSettings")}
              </Button>
            </div>
          </form>
          {draft.provider === "smtp" && (
            <div style={{ marginTop: "16px" }}>
              <SmtpHandshake disabled={isPending || isTesting} />
            </div>
          )}
        </div>
      </CollapsibleSection>

      <CollapsibleSection
        title={tr("EmailDiagnostics.title")}
        subtitle={tr("EmailDiagnostics.subtitle")}
      >
        <EmailDiagnostics />
      </CollapsibleSection>

      <CollapsibleSection title={tr("emailTemplates")} subtitle={tr("EmailTab.templatesSubtitle")}>
        <div
          style={{
            ...appCardStyle,
            padding: "24px",
          }}
        >
          <EmailTemplatesSection />
        </div>
      </CollapsibleSection>
    </div>
  );
}
