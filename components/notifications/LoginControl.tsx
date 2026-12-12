"use client";
import { useState, useEffect } from "react";
import { useTranslations } from "next-intl";
import { changeMethod, contactMethods } from "@/app/actions/login-methods";
import { LOGIN_SERVICES, type LoginService } from "@/lib/notifications/channels";
import { DestinationInput } from "./DestinationVerifier";
import { isRegisteredChannel } from "@/lib/notifications/channels";
import { Button } from "@/components/ui/Button";
import { Field, Input, Select } from "@/components/ui/Field";
import { APP_SHELL_THEME as T } from "@/lib/theme";
import { InlineAlert } from "@/components/ui/Feedback";
type View = NonNullable<Awaited<ReturnType<typeof contactMethods>>>;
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
export function RecoveryHint({ view }: { view: View }) {
  const t = useTranslations("Ui.Login");
  const close = useTranslations("Ui.Common");
  const [hidden, setHidden] = useState(false);
  const methods = view.methods.filter((m) => m.verified && LOGIN_SERVICES[m.service].selfStarting);
  if (hidden || methods.length !== 1) return null;
  return (
    <p>
      {["signal", "telegram"].includes(methods[0].service) ? (
        <strong>{t("backup")}</strong>
      ) : (
        t("backup")
      )}{" "}
      <Button theme={T} variant="link" type="button" onClick={() => setHidden(true)}>
        {close("close")}
      </Button>
    </p>
  );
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
  const [check, setCheck] = useState("");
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
  const methods = model.methods.filter(
    (m) =>
      m.verified &&
      model.enabled.includes(m.service) &&
      !(edit === "remove" && service === m.service)
  );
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
              check: check || undefined,
            }
      );
      if (result.state === "done") {
        window.location.reload();
        return;
      }
      if (result.state === "identity") setCheck(methods[0]?.service ?? "");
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
      ) : step?.state === "identity" ? (
        methods.length ? (
          <Field theme={T} label={t("recent")}>
            <Select
              theme={T}
              value={check || methods[0].service}
              onChange={(e) => setCheck(e.target.value)}
            >
              {methods.map((m) => (
                <option key={m.service} value={m.service}>
                  {t(m.service)}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <InlineAlert theme={T}>{t("last")}</InlineAlert>
        )
      ) : (
        needsValue && (
          <>
            {isRegisteredChannel(service) && (
              <DestinationInput
                theme={T}
                channel={service}
                telegramBotUsername={model.bot}
                destination={value}
                setDestination={setValue}
              />
            )}
            <label>
              <input
                type="checkbox"
                checked={notify}
                onChange={(e) => setNotify(e.target.checked)}
              />
              {t("also")}
            </label>
          </>
        )
      )}
      {invalid && <InlineAlert theme={T}>{t("unavailable")}</InlineAlert>}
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
          setCheck("");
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
