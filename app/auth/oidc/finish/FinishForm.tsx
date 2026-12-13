"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { cancelOidc, finishOidc } from "@/app/actions/oidc";
import { AppShell } from "@/components/ui/AppShell";
import { AppCard } from "@/components/ui/AppPrimitives";
import { Button, buttonProps } from "@/components/ui/Button";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { Field, Input } from "@/components/ui/Field";
import { InlineAlert } from "@/components/ui/Feedback";
import { APP_SHELL, APP_SHELL_THEME as theme } from "@/lib/theme";

export default function FinishForm({
  action,
  provider,
  replaceMethodId,
  promote = false,
  receipt,
  initialName,
  open,
}: {
  action: "link" | "signin" | "register" | "wrong";
  provider: string;
  replaceMethodId?: string;
  promote?: boolean;
  receipt: string;
  initialName: string;
  open: boolean;
}) {
  const t = useTranslations("Ui.Oidc");
  const auth = useTranslations("Ui.Auth");
  const security = useTranslations("Ui.SecurityMethods");
  const { runWithCaptcha } = useCaptcha();
  const [name, setName] = useState(initialName);
  const [inviteCode, setCode] = useState("");
  const [failed, setFailed] = useState<"cancelError" | "signupError" | "linkError" | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(cancel: boolean) {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const response = cancel
        ? await cancelOidc(receipt)
        : action === "link"
          ? promote
            ? await runWithCaptcha("register", (token) =>
                finishOidc(receipt, { name, inviteCode }, token, replaceMethodId)
              )
            : await finishOidc(receipt, undefined, undefined, replaceMethodId)
          : await runWithCaptcha("register", (token) =>
              finishOidc(receipt, { name, inviteCode }, token)
            );
      if ("url" in response) {
        window.location.assign(response.url);
        return;
      }
    } catch {
      // Never display untrusted provider or transport error details.
    }
    setBusy(false);
    setFailed(
      cancel ? "cancelError" : action === "register" || promote ? "signupError" : "linkError"
    );
  }
  return (
    <AppShell center>
      <div style={{ width: "100%", maxWidth: 400 }}>
        <div style={{ textAlign: "center", marginBottom: 24 }}>
          <h1
            style={{
              fontSize: 28,
              fontWeight: 800,
              overflowWrap: "anywhere",
              color: APP_SHELL.textPrimary,
            }}
          >
            {t("title", { provider })}
          </h1>
        </div>
        <AppCard
          style={{
            borderRadius: APP_SHELL.authCardRadius,
            padding: "clamp(16px, 5vw, 32px)",
            display: "grid",
            gap: 16,
            color: theme.textPrimary,
            overflowWrap: "anywhere",
          }}
        >
          {action === "signin" || action === "wrong" ? (
            <p>{t(action === "wrong" ? "wrong" : "existing")}</p>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void submit(false);
              }}
              style={{ display: "grid", gap: 16 }}
            >
              {action === "link" &&
                (replaceMethodId ? (
                  <>
                    <p>{security("replace", { provider })}</p>
                    <p>{security("replaceHint")}</p>
                  </>
                ) : (
                  <p>{t("confirm", { provider })}</p>
                ))}
              {(action === "register" || (action === "link" && promote)) && (
                <>
                  <Field theme={theme} label={auth("yourName")}>
                    <Input
                      theme={theme}
                      required
                      autoComplete="name"
                      maxLength={100}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </Field>
                  {!open && (
                    <Field theme={theme} label={auth("inviteCode")}>
                      <Input
                        theme={theme}
                        required
                        maxLength={100}
                        value={inviteCode}
                        onChange={(e) => setCode(e.target.value)}
                      />
                    </Field>
                  )}
                </>
              )}
              <Button theme={theme} type="submit" variant="primary" fullWidth disabled={busy}>
                {action === "link"
                  ? t(replaceMethodId ? "replace" : "link")
                  : auth("createAccount")}
              </Button>
            </form>
          )}
          {failed && <InlineAlert theme={theme}>{t(failed)}</InlineAlert>}
          {action !== "link" && (
            <a
              href="/auth/sign-in?redirect=%2Fauth%2Foidc%2Ffinish"
              {...buttonProps(theme, {
                variant: action === "register" ? "link" : "primary",
                fullWidth: true,
              })}
            >
              {t("signIn")}
            </a>
          )}
          <Button
            theme={theme}
            type="button"
            variant="link"
            fullWidth
            onClick={() => void submit(true)}
            disabled={busy}
          >
            {t("cancel")}
          </Button>
        </AppCard>
      </div>
    </AppShell>
  );
}
