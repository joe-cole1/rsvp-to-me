"use client";
import { useTranslations } from "next-intl";

import type { LoginService } from "@/lib/notifications/channels";
import { useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { sendMagicLinkAction } from "@/app/actions/auth";
import SignInCodeForm from "../SignInCodeForm";
import { AppShell } from "@/components/ui/AppShell";
import { APP_SHELL, APP_SHELL_THEME as T } from "@/lib/theme";
import { AppCard } from "@/components/ui/AppPrimitives";
import { Button, buttonProps } from "@/components/ui/Button";
import {
  DeliveryIdentifier,
  deliveryAction,
  useDeliveryIdentifier,
} from "@/components/auth/DeliveryIdentifier";
import { ProviderButtons, type SignInOptions } from "@/components/auth/ProviderButtons";
import { PasskeyButton } from "@/components/auth/PasskeyButton";
import { InlineAlert } from "@/components/ui/Feedback";
import { useCaptcha } from "@/components/ui/CaptchaProvider";

function TokenError() {
  const tr = useTranslations("Ui.Auth");

  const options = useTranslations("Ui.SignInOptions");
  const searchParams = useSearchParams();
  if (searchParams.get("error") === "oidc")
    return <InlineAlert theme={T}>{options("providerError")}</InlineAlert>;
  if (searchParams.get("error") === "account-delete-failed")
    return (
      <InlineAlert theme={T} style={{ marginBottom: "20px" }}>
        {tr("accountDeletionFailed")}
      </InlineAlert>
    );
  if (searchParams.get("error") !== "invalid-token") return null;
  return (
    <InlineAlert theme={T} style={{ marginBottom: "20px" }}>
      {tr("thatLinkHasExpiredOrAlreadyBeenUsedRequest")}
    </InlineAlert>
  );
}

export default function SignInForm({
  openRegistration,
  enabled = ["email", "sms"],
  initial = "",
  options,
  redirect,
}: {
  openRegistration: boolean;
  enabled?: LoginService[];
  initial?: string;
  options?: SignInOptions;
  redirect?: string;
}) {
  const tr = useTranslations("Ui.Auth");

  const l = useTranslations("Ui.Login");
  const t = useTranslations("Ui.SignInOptions");
  const model = useDeliveryIdentifier(enabled, { initial });
  const { source, identifier } = model;
  const [flow, setFlow] = useState<string>();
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
      result = await runWithCaptcha("signin", (token) =>
        sendMagicLinkAction(identifier, redirect, token, { source, target: source })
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
          <p style={{ color: T.textSecondary, fontSize: "15px" }}>{tr("signIn")}</p>
        </div>

        <AppCard
          style={{ borderRadius: APP_SHELL.authCardRadius, padding: "clamp(16px, 5vw, 32px)" }}
        >
          <Suspense>
            <TokenError />
          </Suspense>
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
              <p style={{ color: T.textSecondary, fontSize: "14px", lineHeight: 1.6 }}>
                {l("sent")}
              </p>
              <SignInCodeForm
                identifier={identifier}
                redirect={redirect}
                flow={flow}
                source={source}
                enabled={enabled}
              />
              <Button
                theme={T}
                variant="link"
                type="button"
                style={{ marginTop: "16px" }}
                onClick={() => {
                  setSubmitted(false);
                  setError(null);
                }}
              >
                {tr("useDifferentIdentifier")}
              </Button>
            </div>
          ) : (
            <>
              {!source && !options?.passkeys && !options?.providers.length && (
                <InlineAlert theme={T}>{t("signInUnavailable")}</InlineAlert>
              )}
              {source && (
                <form onSubmit={handleSubmit}>
                  <DeliveryIdentifier
                    model={model}
                    disabled={loading}
                    passkeys={options?.passkeys}
                  />
                  {error && <InlineAlert theme={T}>{error}</InlineAlert>}
                  <Button theme={T} variant="primary" type="submit" disabled={loading} fullWidth>
                    {loading ? tr("sending") : t(deliveryAction(source))}
                  </Button>
                </form>
              )}
              {options?.passkeys && (
                <div style={{ marginTop: source ? 12 : 0 }}>
                  <PasskeyButton purpose="login" autoFill={!!source} redirect={redirect} />
                </div>
              )}
              <ProviderButtons
                showDivider={!!source || !!options?.passkeys}
                providers={options?.providers ?? []}
                disabled={loading}
                purpose="login"
                redirect={redirect}
              />
              <div style={{ textAlign: "center", marginTop: 20 }}>
                <a href="/auth/register" {...buttonProps(T, { variant: "link" })}>
                  {openRegistration ? tr("noAccount") : tr("newHost")} {tr("createOne")}
                </a>
              </div>
            </>
          )}
          <div style={{ textAlign: "center", marginTop: 12 }}>
            <a href="/auth/recover" {...buttonProps(T, { variant: "link" })}>
              {t("recovery")}
            </a>
          </div>
        </AppCard>
      </div>
    </AppShell>
  );
}
