"use client";
import { useTranslations } from "next-intl";

import type { LoginService } from "@/lib/notifications/channels";
import { useState } from "react";
import { registerHostAction } from "@/app/actions/auth";
import SignInCodeForm from "../SignInCodeForm";
import { AppShell } from "@/components/ui/AppShell";
import { APP_SHELL, APP_SHELL_THEME as T } from "@/lib/theme";
import { AppCard } from "@/components/ui/AppPrimitives";
import { Button, buttonProps } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Field";
import { DeliveryIdentifier, useDeliveryIdentifier } from "@/components/auth/DeliveryIdentifier";
import { ProviderButtons, type SignInOptions } from "@/components/auth/ProviderButtons";
import { InlineAlert } from "@/components/ui/Feedback";
import { useCaptcha } from "@/components/ui/CaptchaProvider";

export default function RegisterForm({
  openRegistration,
  options,
  enabled = ["email", "sms"],
}: {
  openRegistration: boolean;
  options?: SignInOptions;
  enabled?: LoginService[];
}) {
  const tr = useTranslations("Ui.Auth");
  const t = useTranslations("Ui.SignInOptions");

  const l = useTranslations("Ui.Login");
  const model = useDeliveryIdentifier(enabled);
  const { source, identifier } = model;
  const [flow, setFlow] = useState<string>();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const { runWithCaptcha } = useCaptcha();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    let result;
    try {
      result = await runWithCaptcha("register", (token) =>
        registerHostAction(identifier, name, openRegistration ? "" : code, token, source)
      );
    } catch (reason) {
      setLoading(false);
      setError(reason instanceof Error ? reason.message : tr("securityCheckFailed"));
      return;
    }
    setLoading(false);
    if (result.success) {
      setFlow(result.flowId);
      setSubmitted(true);
    } else {
      setError(result.error ?? tr("somethingWentWrong"));
    }
  };

  return (
    <AppShell center>
      <div style={{ width: "100%", maxWidth: "400px" }}>
        <div style={{ textAlign: "center", marginBottom: "24px" }}>
          <h1
            style={{
              color: APP_SHELL.textPrimary,
              fontSize: "28px",
              fontWeight: 800,
              marginBottom: "8px",
            }}
          >
            {tr("rsvp")}
          </h1>
          <p style={{ color: T.textSecondary, fontSize: "15px" }}>{tr("createAnAccount")}</p>
        </div>

        <AppCard
          style={{ borderRadius: APP_SHELL.authCardRadius, padding: "clamp(16px, 5vw, 32px)" }}
        >
          {submitted ? (
            <div style={{ textAlign: "center" }}>
              <h2
                style={{
                  color: APP_SHELL.textPrimary,
                  fontSize: "20px",
                  fontWeight: 700,
                  marginBottom: "8px",
                }}
              >
                {l("check")}
              </h2>
              <p
                style={{
                  color: T.textSecondary,
                  fontSize: "14px",
                  lineHeight: 1.6,
                  marginBottom: "24px",
                }}
              >
                {l("sent")}
              </p>
              <SignInCodeForm flow={flow} source={source} identifier={identifier} />
              <a href="/auth/sign-in" {...buttonProps(T, { variant: "link" })}>
                {tr("goToSignIn")}
              </a>
            </div>
          ) : (
            <>
              {!source && !options?.providers.length && (
                <InlineAlert theme={T}>{t("registerUnavailable")}</InlineAlert>
              )}
              {source && (
                <form onSubmit={handleSubmit}>
                  <Field theme={T} label={tr("yourName")}>
                    <Input
                      theme={T}
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={tr("janeSmith")}
                    />
                  </Field>
                  <DeliveryIdentifier model={model} disabled={loading} />
                  {!openRegistration && (
                    <Field theme={T} label={tr("inviteCode")}>
                      <Input
                        theme={T}
                        type="text"
                        required
                        value={code}
                        onChange={(e) => setCode(e.target.value)}
                        placeholder={tr("enterYourInviteCode")}
                      />
                    </Field>
                  )}

                  {error && <InlineAlert theme={T}>{error}</InlineAlert>}

                  <Button theme={T} variant="primary" type="submit" disabled={loading} fullWidth>
                    {loading ? tr("creatingAccount") : tr("createAccount")}
                  </Button>
                </form>
              )}
              <ProviderButtons
                showDivider={!!source}
                providers={options?.providers ?? []}
                disabled={loading}
                purpose="register"
              />
              <div style={{ textAlign: "center", marginTop: "20px" }}>
                {tr.rich("alreadyHaveAnAccountSignInMessage", {
                  part0: (chunks) => (
                    <a href="/auth/sign-in" {...buttonProps(T, { variant: "link" })}>
                      {chunks}
                    </a>
                  ),
                  part1: (chunks) => <span style={{ color: T.accentText }}>{chunks}</span>,
                })}
              </div>
            </>
          )}
        </AppCard>
      </div>
    </AppShell>
  );
}
