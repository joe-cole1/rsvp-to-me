import { Button, buttonProps } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/InlineAlert";
import { Field, Input, Select } from "@/components/ui/Field";
import { APP_SHELL, APP_SHELL_THEME as t } from "../theme";
import type { Locale } from "@/i18n/config";
import { loadMessages } from "@/i18n/catalogs";
import type { View } from "./flow";
import { recoveryPath } from "./grant";
import { recoveryGuide } from "./operator";

const providers = { cloudflare_api: "Cloudflare Email API", smtp: "SMTP", apprise: "Apprise" };
export async function Wizard({
  state,
  locale,
  upgrade,
  status,
  provider,
}: {
  state: View;
  locale: Locale;
  upgrade: boolean;
  status?: string;
  provider?: string;
}) {
  const m = (await loadMessages(locale)).Ui.Recovery;
  const input = (
    label: string,
    name: string,
    type = "text",
    value?: string,
    options?: { required?: boolean; hint?: string }
  ) => (
    <Field label={label} hint={options?.hint} theme={t}>
      <Input
        theme={t}
        name={name}
        type={type}
        required={options?.required ?? true}
        defaultValue={value}
        spellCheck={false}
        autoComplete={type === "password" ? "new-password" : "off"}
      />
    </Field>
  );
  const alert = [
    "failed",
    "limited",
    "blocked",
    "expired",
    "storage",
    "incorrect",
    "stale",
    "cancelled",
  ].find((k) => k === status);
  // Translations place {code}; the literal setting and command are never translated.
  const withCode = (text: string, code: string) => {
    const [before, after = ""] = text.split("{code}");
    return (
      <>
        {before}
        <code
          dir="ltr"
          style={{ background: t.inputBg, color: t.inputText, padding: "2px 6px", borderRadius: 6 }}
        >
          {code}
        </code>
        {after}
      </>
    );
  };
  const chosen =
    state?.stage === "choose"
      ? provider === "keep" && state.available
        ? "keep"
        : provider &&
            Object.hasOwn(providers, provider) &&
            (provider !== "apprise" || state.apprise)
          ? provider
          : state.available
            ? "keep"
            : "cloudflare_api"
      : "";
  const done = !state && status === "done";
  return (
    <section
      lang={locale}
      style={{
        width: "100%",
        maxWidth: 520,
        margin: upgrade ? "5vh auto" : 0,
        padding: 24,
        boxSizing: "border-box",
        background: t.cardBg,
        border: "1px solid " + t.cardBorder,
        borderRadius: APP_SHELL.cardRadius,
        color: t.textPrimary,
        overflowWrap: "anywhere",
        lineHeight: 1.55,
      }}
    >
      <h1 style={{ fontSize: 24, marginTop: 0 }}>{m.title}</h1>
      {upgrade && !done && <p>{m.wait}</p>}
      {alert && (
        <InlineAlert theme={t} tone={alert === "cancelled" ? "info" : "error"}>
          {alert === "expired" && !upgrade ? m.expiredSaved : m[alert as keyof typeof m]}
        </InlineAlert>
      )}
      {done ? (
        <InlineAlert theme={t} tone="success">
          {upgrade ? m.resume : m.done}
        </InlineAlert>
      ) : (
        <form action={recoveryPath + "/submit"} method="post" style={{ display: "grid", gap: 16 }}>
          {!state ? (
            <>
              <div>{upgrade ? m.instructions : m.instructionsSaved}</div>
              <ul style={{ margin: 0, paddingInlineStart: 20, display: "grid", gap: 8 }}>
                <li>{withCode(m.viaSetting, "ADMIN_RECOVERY=true")}</li>
                <li>{withCode(m.viaShell, "admin-recover")}</li>
              </ul>
              <a href={recoveryGuide} rel="noreferrer" {...buttonProps(t, { variant: "link" })}>
                {m.guide}
              </a>
              {/* Saved codes need the current schema, so a paused upgrade never offers them.
                  They are typed from paper, so show what was entered. */}
              {upgrade ? input(m.operator, "operator", "password") : input(m.anyCode, "operator")}
              <Button theme={t} variant="primary" type="submit">
                {m.next}
              </Button>
            </>
          ) : state.stage === "choose" ? (
            <>
              <strong>{m.choose}</strong>
              {!state.available && (
                <span>{state.provider === "retired" ? m.retired : m.unavailable}</span>
              )}
              <nav aria-label={m.choose} style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {Object.entries({
                  ...(state.available ? { keep: m.keep + " (" + state.provider + ")" } : {}),
                  ...providers,
                })
                  .filter(([key]) => key !== "apprise" || state.apprise)
                  .map(([key, label]) => (
                    <a
                      key={key}
                      aria-current={key === chosen ? "page" : undefined}
                      href={recoveryPath + "?provider=" + key}
                      {...buttonProps(t, { variant: chosen === key ? "primary" : "secondary" })}
                    >
                      {label}
                    </a>
                  ))}
              </nav>
              {!state.apprise && (
                <p style={{ margin: 0, fontSize: 13, lineHeight: "19px", color: t.textSecondary }}>
                  {m.sidecar}
                </p>
              )}
              <Field theme={t} label={m.admin}>
                <Select
                  theme={t}
                  name="id"
                  required
                  defaultValue={state.admins.length === 1 ? state.admins[0].id : ""}
                >
                  <option value="" disabled>
                    —
                  </option>
                  {state.admins.map((a) => (
                    <option key={a.id} value={a.id}>
                      {[a.name, a.email, a.id.slice(-6)].filter(Boolean).join(" · ")}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field theme={t} label={m.address} hint={m.hint}>
                <Input theme={t} type="email" name="email" autoComplete="off" maxLength={100} />
              </Field>
              <Input
                theme={t}
                type="hidden"
                name="provider"
                value={chosen}
                readOnly
                style={{ display: "none" }}
              />
              {chosen !== "keep" && (
                <>
                  <strong>{m.site}</strong>
                  {input(m.sender, "from")}
                </>
              )}
              {chosen === "cloudflare_api" && (
                <>
                  {input(m.account, "account")}
                  {input(m.token, "token", "password")}
                </>
              )}
              {chosen === "smtp" && (
                <>
                  {input(m.host, "host")}
                  {input(m.port, "port", "number", "587")}
                  <Field theme={t} label="TLS">
                    <Select name="secure" theme={t}>
                      <option value="false">STARTTLS</option>
                      <option value="true">TLS</option>
                    </Select>
                  </Field>
                  {input(m.userOptional, "user", "text", undefined, { required: false })}
                  {input(m.passwordOptional, "pass", "password", undefined, {
                    required: false,
                    hint: m.smtpAuthHint,
                  })}
                </>
              )}
              {chosen === "apprise" && input(m.gateway, "gateway", "password")}
              <Button theme={t} variant="primary" type="submit">
                {m.send}
              </Button>
            </>
          ) : (
            <>
              <span>{m.review}</span>
              <strong>
                {state.proposal.previous || "—"} → {state.proposal.email}
              </strong>
              <span>
                {state.proposal.provider}{" "}
                {state.proposal.changes.email_from && " · " + state.proposal.changes.email_from}
              </span>
              {state.proposal.changes.email_provider && <strong>{m.site}</strong>}
              <Field theme={t} label={m.proof}>
                <Input
                  theme={t}
                  name="proof"
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  pattern="[0-9]{8}"
                  required
                />
              </Field>
              <Button theme={t} variant="primary" type="submit">
                {m.confirm}
              </Button>
              <Button theme={t} name="back" value="1" formNoValidate type="submit">
                {m.back}
              </Button>
            </>
          )}
          {state && (
            <Button theme={t} variant="link" name="cancel" value="1" formNoValidate type="submit">
              {m.cancel}
            </Button>
          )}
        </form>
      )}
      {!upgrade && (
        <a href="/auth/sign-in" {...buttonProps(t, { variant: "link" })}>
          {m.login}
        </a>
      )}
    </section>
  );
}
