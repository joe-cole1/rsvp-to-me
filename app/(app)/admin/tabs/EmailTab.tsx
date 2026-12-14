"use client";
import { useTranslations } from "next-intl";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { APP_SHELL, APP_SHELL_THEME as T } from "@/lib/theme";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { Button } from "@/components/ui/Button";
import { Field, Input, SecretInput, Select } from "@/components/ui/Field";
import { InlineAlert } from "@/components/ui/Feedback";
import { Toggle } from "@/components/ui/Toggle";
import { EmailTemplatesSection } from "./EmailTemplatesSection";
import { EmailDiagnostics, SmtpHandshake } from "./EmailDiagnostics";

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

export function EmailTab({
  config,
  handleToggleEmailEnabled,
  handleSaveEmailConfig,
  emailProvider,
  setEmailProvider,
  emailFrom,
  setEmailFrom,
  smtpHost,
  setSmtpHost,
  smtpPort,
  setSmtpPort,
  smtpSecure,
  setSmtpSecure,
  smtpUser,
  setSmtpUser,
  smtpPass,
  setSmtpPass,
  cfAccountId,
  setCfAccountId,
  cfApiToken,
  setCfApiToken,
  isPending,
  isTestingEmail,
  handleTestEmailConfig,
}: {
  config: Record<string, string>;
  handleToggleEmailEnabled: () => void;
  handleSaveEmailConfig: (e: React.FormEvent) => void;
  emailProvider: string;
  setEmailProvider: React.Dispatch<React.SetStateAction<string>>;
  emailFrom: string;
  setEmailFrom: React.Dispatch<React.SetStateAction<string>>;
  smtpHost: string;
  setSmtpHost: React.Dispatch<React.SetStateAction<string>>;
  smtpPort: string;
  setSmtpPort: React.Dispatch<React.SetStateAction<string>>;
  smtpSecure: boolean;
  setSmtpSecure: React.Dispatch<React.SetStateAction<boolean>>;
  smtpUser: string;
  setSmtpUser: React.Dispatch<React.SetStateAction<string>>;
  smtpPass: string;
  setSmtpPass: React.Dispatch<React.SetStateAction<string>>;
  cfAccountId: string;
  setCfAccountId: React.Dispatch<React.SetStateAction<string>>;
  cfApiToken: string;
  setCfApiToken: React.Dispatch<React.SetStateAction<string>>;
  isPending: boolean;
  isTestingEmail: boolean;
  handleTestEmailConfig: () => Promise<void>;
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
            onChange={handleToggleEmailEnabled}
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

          <form
            onSubmit={handleSaveEmailConfig}
            style={{ display: "flex", flexDirection: "column" }}
          >
            <Field theme={T} label={tr("emailProvider")}>
              <Select
                theme={T}
                value={emailProvider}
                onChange={(e) => setEmailProvider(e.target.value)}
              >
                {!emailProvider && (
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
                value={emailFrom}
                onChange={(e) => setEmailFrom(e.target.value)}
              />
            </Field>

            {emailProvider === "smtp" && (
              <div style={{ display: "flex", flexDirection: "column" }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 120px", gap: "16px" }}>
                  <Field theme={T} label={tr("smtpHost")}>
                    <Input
                      theme={T}
                      type="text"
                      required
                      placeholder={tr("eGSmtpGmailCom")}
                      value={smtpHost}
                      onChange={(e) => setSmtpHost(e.target.value)}
                    />
                  </Field>
                  <Field theme={T} label={tr("smtpPort")}>
                    <Input
                      theme={T}
                      type="text"
                      required
                      placeholder="587"
                      value={smtpPort}
                      onChange={(e) => setSmtpPort(e.target.value)}
                    />
                  </Field>
                </div>

                <Toggle
                  theme={T}
                  label={tr("useSecureConnectionSslTls")}
                  description={tr("setTrueForPort465FalseFor587Starttls")}
                  value={smtpSecure}
                  onChange={setSmtpSecure}
                  style={{ marginBottom: "16px" }}
                />

                <Field theme={T} label={tr("smtpUsernameOptional")}>
                  <Input
                    theme={T}
                    type="text"
                    placeholder={tr("eGUserGmailCom")}
                    value={smtpUser}
                    onChange={(e) => setSmtpUser(e.target.value)}
                  />
                </Field>

                <Field theme={T} label={tr("smtpPasswordOptional")}>
                  <Input
                    theme={T}
                    type="password"
                    placeholder={tr("password")}
                    value={smtpPass}
                    onChange={(e) => setSmtpPass(e.target.value)}
                  />
                </Field>
              </div>
            )}

            {emailProvider === "cloudflare_api" && (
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
                    value={cfAccountId}
                    onChange={(e) => setCfAccountId(e.target.value)}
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
                    value={cfApiToken}
                    onChange={(e) => setCfApiToken(e.target.value)}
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
                disabled={isPending || isTestingEmail}
                onClick={handleTestEmailConfig}
              >
                {isTestingEmail ? tr("testing") : tr("EmailDiagnostics.sendTestEmail")}
              </Button>

              <Button
                theme={T}
                variant="primary"
                type="submit"
                disabled={isPending || isTestingEmail}
              >
                {tr("saveSettings")}
              </Button>
            </div>
          </form>
          {emailProvider === "smtp" && (
            <div style={{ marginTop: "16px" }}>
              <SmtpHandshake disabled={isPending || isTestingEmail} />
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
