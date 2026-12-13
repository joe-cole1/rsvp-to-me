"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { checkSecurityCode, securityMethods } from "@/app/actions/security-methods";
import { startOidc } from "@/app/actions/oidc";
import { APP_SHELL_THEME as theme } from "@/lib/theme";
import { Button } from "@/components/ui/Button";
import { Field, Input, Select } from "@/components/ui/Field";
import { InlineAlert } from "@/components/ui/Feedback";
import { PasskeyButton } from "./PasskeyButton";

type Props = {
  invite?: string;
  excludeId?: string;
  excludeService?: string;
  onSuccess: () => void;
  onCancel: () => void;
};

export default function IdentityCheck({
  invite,
  excludeId,
  excludeService,
  onSuccess,
  onCancel,
}: Props) {
  const t = useTranslations("Ui.Login");
  const auth = useTranslations("Ui.Auth");
  const common = useTranslations("Ui.Common");
  const s = useTranslations("Ui.SignInOptions");
  const [methods, setMethods] =
    useState<NonNullable<Awaited<ReturnType<typeof securityMethods>>>["methods"]>();
  const [selected, setSelected] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [flow, setFlow] = useState("");
  const [code, setCode] = useState("");
  const current = methods?.find((m) => m.id === selected) ?? methods?.[0];

  useEffect(() => {
    let active = true;
    void securityMethods()
      .then((view) => {
        if (!active) return;
        if (!view) return setError(true);
        setMethods(
          view.methods.filter(
            (m) => m.available && m.id !== excludeId && m.delivery !== excludeService
          )
        );
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [excludeId, excludeService]);

  async function verify() {
    if (pending || !current) return;
    setPending(true);
    setError(false);
    try {
      if (current.provider) {
        const result = await startOidc({
          provider: current.provider,
          purpose: "check",
          methodId: current.id,
          redirect: invite ? `/auth/accept-cohost?token=${encodeURIComponent(invite)}` : "/profile",
        });
        if ("url" in result) {
          window.location.assign(result.url);
          return;
        }
        setError(true);
        setPending(false);
        return;
      }
      const result = await checkSecurityCode(flow ? { flow, code } : { methodId: current.id });
      if (result.state === "done") onSuccess();
      else if (result.state === "code") setFlow(result.flow);
      else setError(true);
      setPending(false);
    } catch {
      setError(true);
      setPending(false);
    }
  }

  return (
    <form
      aria-label={t("recent")}
      onSubmit={(e) => {
        e.preventDefault();
        if (!current?.passkey) void verify();
      }}
      style={{ display: "grid", gap: 12, width: "100%" }}
    >
      {!methods && !error && <p role="status">{common("loading")}</p>}
      {methods && !current && <InlineAlert theme={theme}>{t("last")}</InlineAlert>}
      {current &&
        (flow ? (
          <Field theme={theme} label={auth("signInCode")}>
            <Input
              theme={theme}
              required
              autoComplete="one-time-code"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </Field>
        ) : (
          <Field theme={theme} label={t("recent")}>
            <Select
              theme={theme}
              disabled={pending}
              value={current.id}
              onChange={(e) => {
                setError(false);
                setSelected(e.target.value);
              }}
            >
              {methods?.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.delivery ? t(m.delivery) : m.label}
                </option>
              ))}
            </Select>
          </Field>
        ))}
      {error && <InlineAlert theme={theme}>{t("unavailable")}</InlineAlert>}
      {current &&
        (current.passkey ? (
          <PasskeyButton methodId={current.id} purpose="check" onSuccess={onSuccess} />
        ) : (
          <Button type="submit" theme={theme} disabled={pending}>
            {flow
              ? t("verify")
              : current.provider
                ? s("continueWith", { provider: current.label })
                : t("send")}
          </Button>
        ))}
      <Button type="button" theme={theme} disabled={pending} variant="link" onClick={onCancel}>
        {common("cancel")}
      </Button>
    </form>
  );
}
