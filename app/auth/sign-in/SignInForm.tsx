"use client";
import { useTranslations } from "next-intl";

import type { LoginService } from "@/lib/notifications/channels";
import { useState, useEffect, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { sendMagicLinkAction } from "@/app/actions/auth";
import SignInCodeForm from "../SignInCodeForm";
import { AppShell } from "@/components/ui/AppShell";
import { APP_SHELL, APP_SHELL_THEME as T } from "@/lib/theme";
import { AppCard } from "@/components/ui/AppPrimitives";
import { Button } from "@/components/ui/Button";
import { Check, Field, Input, Select } from "@/components/ui/Field";
import { InlineAlert } from "@/components/ui/Feedback";
import { useCaptcha } from "@/components/ui/CaptchaProvider";

function looksLikePhone(s: string): boolean {
  return /^\+?[\d\s\-().]{7,}$/.test(s.trim()) && s.replace(/\D/g, "").length >= 7;
}

function RetryHint({ onRetry }: { onRetry: () => void }) {
  const l = useTranslations("Ui.Login");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 5000);
    return () => clearTimeout(timer);
  }, []);
  return ready ? (
    <Button theme={T} variant="link" type="button" onClick={onRetry}>
      {l("missing")}
    </Button>
  ) : null;
}

function TokenError() {
  const tr = useTranslations("Ui.Auth");

  const searchParams = useSearchParams();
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
  redirect,
}: {
  openRegistration: boolean;
  enabled?: LoginService[];
  initial?: string;
  redirect?: string;
}) {
  const tr = useTranslations("Ui.Auth");

  const l = useTranslations("Ui.Login");
  const [identifier, setIdentifier] = useState(initial);
  const [other, setOther] = useState(false);
  const [chat, setChat] = useState(false);
  const [phone, setPhone] = useState<LoginService>(
    enabled.includes("sms") || !enabled.includes("signal") ? "sms" : "signal"
  );
  const [route, setRoute] = useState<LoginService>("email");
  const [flow, setFlow] = useState<string>();
  const [submitted, setSubmitted] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const { runWithCaptcha } = useCaptcha();

  const isPhone = !chat && looksLikePhone(identifier);
  const source = chat ? "telegram" : isPhone ? phone : "email";
  const target = other ? route : source;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    setLoading(true);
    let result;
    try {
      result = await runWithCaptcha("signin", (token) =>
        sendMagicLinkAction(identifier, redirect, token, { source, target })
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
        <div style={{ textAlign: "center", marginBottom: "40px" }}>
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
          <p style={{ color: APP_SHELL.textSecondary, fontSize: "15px" }}>{tr("signIn")}</p>
        </div>

        <AppCard style={{ borderRadius: APP_SHELL.authCardRadius, padding: "32px" }}>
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
              <p style={{ color: APP_SHELL.textSecondary, fontSize: "14px", lineHeight: 1.6 }}>
                {l("sent")}
              </p>
              <SignInCodeForm
                identifier={identifier}
                redirect={redirect}
                flow={flow}
                source={source}
                target={target}
              />
              <RetryHint
                onRetry={() => {
                  setOther(true);
                  setSubmitted(false);
                }}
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
            <form onSubmit={handleSubmit}>
              <Field
                theme={T}
                label={chat ? l("chat") : tr("emailOrPhoneNumber")}
                style={{ marginBottom: "20px" }}
              >
                <Input
                  theme={T}
                  type="text"
                  autoComplete="username"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder={chat ? undefined : tr("youExampleComOr15550000000")}
                />
              </Field>

              {isPhone && enabled.includes("signal") && enabled.includes("sms") && (
                <fieldset>
                  <legend>{other ? l("source") : l("sendBy")}</legend>
                  {(["sms", "signal"] as const).map((key) => (
                    <label key={key}>
                      <Check
                        theme={T}
                        type="radio"
                        name="phone"
                        checked={phone === key}
                        onChange={() => setPhone(key)}
                      />
                      {l(key)}
                    </label>
                  ))}
                </fieldset>
              )}
              {isPhone && enabled.includes("signal") && !enabled.includes("sms") && (
                <p>
                  {l("sendBy")} · {l("signal")}
                </p>
              )}
              {other && (
                <>
                  <Field theme={T} label={l("sendBy")}>
                    <Select
                      theme={T}
                      value={route}
                      onChange={(e) => setRoute(e.target.value as LoginService)}
                    >
                      {enabled.map((key) => (
                        <option key={key} value={key}>
                          {l(key)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {enabled.includes("telegram") && (
                    <Button
                      theme={T}
                      variant="link"
                      type="button"
                      onClick={() => {
                        setIdentifier("");
                        setChat(!chat);
                        setRoute(chat ? "email" : "telegram");
                      }}
                    >
                      {chat ? tr("emailOrPhoneNumber") : l("chat")}
                    </Button>
                  )}
                </>
              )}
              {error && <InlineAlert theme={T}>{error}</InlineAlert>}

              <Button theme={T} variant="primary" type="submit" disabled={loading} fullWidth>
                {loading ? tr("sending") : l("send")}
              </Button>

              <div style={{ textAlign: "center", marginTop: "20px" }}>
                <a
                  href="/auth/register"
                  style={{ color: APP_SHELL.textMuted, fontSize: "13px", textDecoration: "none" }}
                >
                  {openRegistration ? tr("noAccount") : tr("newHost")}{" "}
                  <span style={{ color: T.accentText }}>{tr("createOne")}</span>
                </a>
              </div>
            </form>
          )}
          {!submitted && (
            <Button
              variant="link"
              theme={T}
              type="button"
              onClick={() => {
                setOther(!other);
                setChat(false);
                setError(null);
              }}
            >
              {other ? tr("useDifferentIdentifier") : l("other")}
            </Button>
          )}
        </AppCard>
      </div>
    </AppShell>
  );
}
