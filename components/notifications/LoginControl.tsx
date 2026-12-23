"use client";
import { useState, useEffect, lazy, Suspense } from "react";
import { useTranslations } from "next-intl";
import { changeMethod, contactMethods } from "@/app/actions/login-methods";
import type { LoginService } from "@/lib/notifications/channels";
import { DestinationInput } from "./DestinationVerifier";
import { isVerifiableChannel } from "@/lib/notifications/channels";
import { Button } from "@/components/ui/Button";
import { Check, Field, Input } from "@/components/ui/Field";
import { APP_SHELL_THEME as T } from "@/lib/theme";
import { InlineAlert } from "@/components/ui/Feedback";
type View = NonNullable<Awaited<ReturnType<typeof contactMethods>>>;
const IdentityCheck = lazy(() => import("@/components/auth/IdentityCheck"));
export function useMethods(revision?: unknown) {
  const [view, set] = useState<View | null>(null);
  useEffect(() => {
    let live = true;
    void contactMethods()
      .then((v) => {
        if (live) set(v);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [revision]);
  return view;
}
export function LoginControl({
  view,
  service,
  contact,
  invite,
  address,
  endpoint,
}: {
  view?: View | null;
  service: LoginService;
  contact?: string;
  invite?: string;
  address?: string;
  endpoint?: string;
}) {
  const loaded = useMethodsForInvite(invite);
  const model = view ?? loaded;
  const t = useTranslations("Ui.Login"),
    auth = useTranslations("Ui.Auth"),
    common = useTranslations("Ui.Common");
  const [edit, setEdit] = useState<"add" | "remove" | null>(null);
  const [value, setValue] = useState("");
  const [notify, setNotify] = useState(false);
  const [step, setStep] = useState<Awaited<ReturnType<typeof changeMethod>>>();
  const [code, setCode] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!model) return null;
  const current = model.methods.find((m) => m.service === service);
  const matched = contact
    ? model.matches.includes(contact)
    : endpoint
      ? current?.connectionId === endpoint
      : !!current?.verified;
  const allowed = model.enabled.includes(service);
  const needsValue = !contact && !endpoint && !invite && edit !== "remove";
  const prompt = invite
    ? t("invite", { address: address ?? "" })
    : matched
      ? t("change")
      : t("use");
  async function submit(remove = false) {
    setBusy(true);
    setInvalid(false);
    try {
      const result = await changeMethod(
        step?.flow
          ? { flow: step.flow, code }
          : {
              service,
              value: endpoint ?? value,
              contact,
              invite,
              notify,
              remove,
            }
      );
      if (result.state === "done") {
        window.location.reload();
        return;
      }
      setCode("");
      if (result.state === "error" && step?.flow) setInvalid(true);
      else setStep(result);
    } catch {
      setStep({ state: "error" });
    } finally {
      setBusy(false);
    }
  }
  if (!edit)
    return (
      <>
        {matched && !contact && <strong>{auth("signIn")}</strong>}
        {allowed && (!matched || (!contact && !endpoint)) && (
          <Button
            theme={T}
            variant="link"
            type="button"
            onClick={() => {
              setEdit("add");
              if (invite || contact || endpoint) void submit();
            }}
          >
            {prompt}
          </Button>
        )}
        {matched && !contact && !invite && (
          <Button theme={T} variant="link" type="button" onClick={() => setEdit("remove")}>
            {t("remove")}
          </Button>
        )}
      </>
    );
  if (step?.state === "identity")
    return (
      <Suspense fallback={<p>{common("loading")}</p>}>
        <IdentityCheck
          excludeService={edit === "remove" ? service : undefined}
          onSuccess={() => void submit(edit === "remove")}
          onCancel={() => {
            setStep(undefined);
            setEdit(null);
          }}
        />
      </Suspense>
    );
  return (
    <form
      style={{ display: "grid", gap: 12, width: "100%" }}
      onSubmit={(e) => {
        e.preventDefault();
        void submit(edit === "remove");
      }}
    >
      <p>{t("security")}</p>
      {step?.flow ? (
        <Field theme={T} label={step.state === "check" ? t("recent") : auth("signInCode")}>
          <Input
            theme={T}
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
        needsValue && (
          <>
            {isVerifiableChannel(service) && (
              <DestinationInput
                theme={T}
                channel={service}
                telegramBotUsername={model.bot}
                destination={value}
                setDestination={setValue}
              />
            )}
            <label>
              <Check theme={T} checked={notify} onChange={(e) => setNotify(e.target.checked)} />
              {t("also")}
            </label>
          </>
        )
      )}
      {invalid && <InlineAlert theme={T}>{t("unavailable")}</InlineAlert>}
      {step?.state === "country" && (
        <InlineAlert theme={T}>{common("phoneCountryCode")}</InlineAlert>
      )}
      {(step?.state === "error" || step?.state === "last") && (
        <InlineAlert theme={T}>{t(step.state === "last" ? "last" : "unavailable")}</InlineAlert>
      )}
      <Button theme={T} type="submit" disabled={busy}>
        {step?.flow ? t("verify") : edit === "remove" ? t("remove") : t("send")}
      </Button>
      <Button
        theme={T}
        type="button"
        variant="link"
        disabled={busy}
        onClick={() => {
          setInvalid(false);
          setEdit(null);
          setStep(undefined);
          setCode("");
        }}
      >
        {common("cancel")}
      </Button>
    </form>
  );
}
function useMethodsForInvite(invite?: string) {
  const [view, set] = useState<View | null>(null);
  useEffect(() => {
    if (invite) void contactMethods().then(set);
  }, [invite]);
  return view;
}
