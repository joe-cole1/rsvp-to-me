"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { KeyRound } from "lucide-react";
import {
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  startAuthentication,
  startRegistration,
  WebAuthnAbortService,
} from "@simplewebauthn/browser";
import { startPasskeyAction, finishPasskeyAction } from "@/app/actions/passkeys";
import { Button } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/Feedback";
import { APP_SHELL_THEME as theme } from "@/lib/theme";
import { safeRedirectPath } from "@/lib/safe-redirect";

type Props = {
  purpose: "login" | "enroll" | "check";
  methodId?: string;
  autoFill?: boolean;
  redirect?: string;
  onSuccess?: () => void;
};

export function PasskeyButton({ purpose, methodId, autoFill, redirect, onSuccess }: Props) {
  const t = useTranslations("Ui.Passkey");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"failed" | "unsupported" | "recent">();
  const attempt = useRef<symbol | null>(null);

  useEffect(() => {
    if (!autoFill || purpose !== "login") return;
    const current = Symbol();
    attempt.current = current;
    async function suggest() {
      if (!(await browserSupportsWebAuthnAutofill()) || current !== attempt.current) return;
      const start = await startPasskeyAction({ purpose: "login" });
      if (start?.purpose !== "authenticate" || current !== attempt.current) return;
      const response = await startAuthentication({
        optionsJSON: start.options,
        useBrowserAutofill: true,
      });
      if (current !== attempt.current) return;
      setBusy(true);
      if (await finishPasskeyAction(start.flowId, response))
        window.location.assign(safeRedirectPath(redirect));
      else {
        setError("failed");
        setBusy(false);
      }
    }
    // Failure or cancellation of a passive prompt leaves manual sign-in available.
    void suggest().catch(() => {
      if (current === attempt.current) setBusy(false);
    });
    return () => {
      attempt.current = null;
      WebAuthnAbortService.cancelCeremony();
    };
  }, [autoFill, purpose, redirect]);

  async function run() {
    if (busy) return;
    if (!browserSupportsWebAuthn()) return setError("unsupported");
    const current = Symbol();
    attempt.current = current;
    WebAuthnAbortService.cancelCeremony();
    setBusy(true);
    setError(undefined);
    try {
      const start = await startPasskeyAction({ purpose, methodId });
      if (!start) return setError(purpose === "enroll" ? "recent" : "failed");
      if (current !== attempt.current) return;
      const response =
        start.purpose === "enroll"
          ? await startRegistration({ optionsJSON: start.options })
          : await startAuthentication({ optionsJSON: start.options });
      if (current !== attempt.current) return;
      if (!(await finishPasskeyAction(start.flowId, response))) return setError("failed");
      if (purpose === "login") window.location.assign(safeRedirectPath(redirect));
      else if (onSuccess) onSuccess();
      else window.location.reload();
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        theme={theme}
        fullWidth={purpose === "login"}
        disabled={busy}
        onClick={run}
      >
        <KeyRound size={18} aria-hidden="true" /> {t(purpose)}
      </Button>
      {error && <InlineAlert theme={theme}>{t(error)}</InlineAlert>}
    </>
  );
}
