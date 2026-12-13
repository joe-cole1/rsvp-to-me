"use client";

import { useState, useRef, useEffect } from "react";
import { useTranslations } from "next-intl";
import { sendMagicLinkAction, verifySignInCodeAction } from "@/app/actions/auth";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { Button } from "@/components/ui/Button";
import { LOGIN_SERVICES, type LoginService } from "@/lib/notifications/channels";
import { Field, Input, Select } from "@/components/ui/Field";
import { InlineAlert } from "@/components/ui/Feedback";
import { safeRedirectPath } from "@/lib/safe-redirect";
import { APP_SHELL_THEME as T } from "@/lib/theme";

export default function SignInCodeForm({
  identifier,
  flow,
  source,
  enabled = [],
  redirect,
}: {
  identifier: string;
  flow?: string;
  source?: LoginService;
  enabled?: LoginService[];
  redirect?: string;
}) {
  const tr = useTranslations("Ui.Auth");
  const common = useTranslations("Ui.Common");
  const t = useTranslations("Ui.SignInOptions");
  const l = useTranslations("Ui.Login");
  const errors = useTranslations("Ui.Errors.Auth");
  const { runWithCaptcha } = useCaptcha();
  const [flowId, setFlowId] = useState(flow);
  const [target, setTarget] = useState(source);
  const [alternate, setAlternate] = useState<LoginService>();
  const choices = enabled.filter((service) => service !== target);
  const input = useRef<HTMLInputElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  const serviceName = (service: LoginService) => (service === "sms" ? t("sms") : l(service));
  useEffect(() => {
    if (alternate) select.current?.focus();
    else input.current?.focus();
  }, [alternate, flowId]);
  const [code, setCode] = useState("");
  const [pending, setPending] = useState<"verify" | "resend" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resent, setResent] = useState(false);

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (pending || code.length !== 6) return;
    setPending("verify");
    setError(null);
    setResent(false);
    try {
      const result = await verifySignInCodeAction(identifier, code, flowId);
      if (result.success) {
        window.location.assign(safeRedirectPath(redirect));
      } else {
        setError(result.error);
      }
    } catch {
      setError(errors("invalidCode"));
    } finally {
      setPending(null);
    }
  }

  async function resend(nextTarget = target) {
    if (pending) return;
    setPending("resend");
    setError(null);
    setResent(false);
    try {
      const result = await runWithCaptcha("signin", (token) =>
        sendMagicLinkAction(identifier, redirect, token, {
          source,
          target: nextTarget,
          previous: flowId,
        })
      );
      if (result.success) {
        setCode("");
        setFlowId(result.flowId);
        setTarget(nextTarget);
        setAlternate(undefined);
        setResent(true);
      } else {
        setError(
          result.error === "auth_failed"
            ? tr("somethingWentWrong")
            : (result.error ?? tr("somethingWentWrong"))
        );
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : tr("securityCheckFailed"));
    } finally {
      setPending(null);
    }
  }

  if (alternate) {
    return (
      <form
        key="delivery"
        onSubmit={(event) => {
          event.preventDefault();
          void resend(alternate);
        }}
        style={{ marginTop: 24, textAlign: "left" }}
      >
        <Field theme={T} label={l("sendBy")} hint={t("useExisting")}>
          <Select
            ref={select}
            theme={T}
            value={alternate}
            disabled={!!pending}
            onChange={(event) => setAlternate(event.target.value as LoginService)}
          >
            {choices.map((key) => (
              <option value={key} key={key}>
                {serviceName(key)}
              </option>
            ))}
          </Select>
        </Field>
        {error && <InlineAlert theme={T}>{error}</InlineAlert>}
        <Button theme={T} variant="primary" type="submit" fullWidth disabled={!!pending}>
          {pending ? tr("sending") : t("sendVia", { method: serviceName(alternate) })}
        </Button>
        <Button
          theme={T}
          variant="link"
          type="button"
          style={{ marginTop: 12 }}
          disabled={!!pending}
          onClick={() => {
            setAlternate(undefined);
            setError(null);
          }}
        >
          {common("cancel")}
        </Button>
      </form>
    );
  }
  return (
    <form key="code" onSubmit={verify} style={{ marginTop: "24px", textAlign: "left" }}>
      <Field
        theme={T}
        label={tr("signInCode")}
        hint={
          target && LOGIN_SERVICES[target].loginCredential === "code"
            ? t("codeOnlyExpiry")
            : tr("codeExpiry")
        }
      >
        <Input
          ref={input}
          theme={T}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          required
          value={code}
          disabled={pending !== null}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
        />
      </Field>
      {error && <InlineAlert theme={T}>{error}</InlineAlert>}
      {resent && (
        <InlineAlert theme={T} tone="success">
          {t("resendNotice")}
        </InlineAlert>
      )}
      <Button
        theme={T}
        variant="primary"
        type="submit"
        fullWidth
        disabled={pending !== null || code.length !== 6}
      >
        {pending === "verify" ? tr("signingIn") : tr("signIn")}
      </Button>
      <div style={{ marginTop: "16px", textAlign: "center" }}>
        <Button
          theme={T}
          variant="link"
          type="button"
          disabled={pending !== null}
          onClick={() => void resend()}
        >
          {pending === "resend" ? tr("sending") : tr("resend")}
        </Button>
        {choices.length > 0 && (
          <div style={{ marginTop: 8 }}>
            <Button
              theme={T}
              type="button"
              variant="link"
              disabled={!!pending}
              onClick={() => {
                setError(null);
                setResent(false);
                setAlternate(choices[0]);
              }}
            >
              {t("sendAnother")}
            </Button>
          </div>
        )}
      </div>
    </form>
  );
}
