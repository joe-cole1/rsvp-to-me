"use client";
import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import {
  changeSignInSettings,
  loadSignInSettings,
  testSignInProvider,
} from "@/app/actions/signin-settings";
import { APP_SHELL_THEME as theme } from "@/lib/theme";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { Button } from "@/components/ui/Button";
import { Check, Field, Input, SecretInput } from "@/components/ui/Field";
import { Toggle } from "@/components/ui/Toggle";
import { InlineAlert } from "@/components/ui/Feedback";
import { useConfirm } from "@/components/ui/ConfirmDialog";

type View = Awaited<ReturnType<typeof loadSignInSettings>>;
type Provider = View["providers"][number];
const panel = { ...appCardStyle, padding: 24, display: "grid", gap: 16, minWidth: 0 };

function useSave(saved: (view: View) => void) {
  const t = useTranslations("Ui.ProviderSettings");
  const login = useTranslations("Ui.Login");
  const common = useTranslations("Ui.Common");
  const { confirm, dialog } = useConfirm(theme);
  const [busy, start] = useTransition();
  const [notice, setNotice] = useState<{ ok: boolean; text: string }>();
  function run(data: object, version: string, test = false) {
    setNotice(undefined);
    start(async () => {
      try {
        if (test) {
          const ok = await testSignInProvider(data);
          setNotice({ ok, text: ok ? t("testSuccess") : t("testFailed") });
          return;
        }
        let result = await changeSignInSettings(data, version);
        if (result.state === "preview") {
          const message = login("impact", { count: result.blocked });
          if (result.blocked) return setNotice({ ok: false, text: message });
          if (
            !(await confirm({
              title: t("confirm"),
              message,
              confirmLabel: common("save"),
              tone: "primary",
            }))
          )
            return;
          result = await changeSignInSettings(data, version, result.token);
        }
        if (result.state === "saved") {
          saved(result.settings);
          setNotice({ ok: true, text: t("saved") });
        } else {
          setNotice({ ok: false, text: result.state === "invalid" ? t("invalid") : t("stale") });
        }
      } catch {
        setNotice({ ok: false, text: t("invalid") });
      }
    });
  }
  return {
    run,
    busy,
    clear: () => setNotice(undefined),
    feedback: (
      <>
        {dialog}
        {notice && (
          <InlineAlert theme={theme} tone={notice.ok ? "success" : "error"}>
            {notice.text}
          </InlineAlert>
        )}
      </>
    ),
  };
}

function providerDraft({ id, enabled, clientId, label, issuer, scopes }: Provider) {
  return { id, enabled, clientId, label, issuer, scopes, secret: "" };
}

function ProviderForm({
  provider,
  saved,
}: {
  provider: Provider;
  saved: (provider: Provider) => void;
}) {
  const t = useTranslations("Ui.ProviderSettings");
  const a = useTranslations("Ui.Admin");
  const common = useTranslations("Ui.Common");
  const { id, version, callback, secretSet } = provider;
  const heading = id === "custom" ? t("custom") : provider.label;
  const [draft, setDraft] = useState(() => providerDraft(provider));
  const { run, busy, feedback, clear } = useSave((view) => {
    const latest = view.providers.find((p) => p.id === id)!;
    setDraft(providerDraft(latest));
    saved(latest);
  });
  function update(change: Partial<typeof draft>) {
    clear();
    setDraft((d) => ({ ...d, ...change }));
  }
  const keep =
    secretSet && provider.issuer === draft.issuer && provider.clientId === draft.clientId;
  return (
    <form
      aria-label={heading}
      style={panel}
      onSubmit={(e) => {
        e.preventDefault();
        run(draft, version);
      }}
    >
      <h3 style={{ margin: 0 }}>{heading}</h3>
      {id === "telegram" && <p style={{ margin: 0 }}>{t("telegram")}</p>}
      {provider.enabled && !provider.available && (
        <InlineAlert theme={theme}>{t("invalid")}</InlineAlert>
      )}
      <Field theme={theme} label={t("callback")}>
        <Input theme={theme} readOnly value={callback} onFocus={(e) => e.currentTarget.select()} />
      </Field>
      {id === "custom" && (
        <>
          <Field theme={theme} label={t("label")}>
            <Input
              theme={theme}
              value={draft.label}
              maxLength={48}
              required={draft.enabled}
              disabled={busy}
              onChange={(e) => update({ label: e.target.value })}
            />
          </Field>
          <Field theme={theme} label={t("issuer")}>
            <Input
              theme={theme}
              type="url"
              value={draft.issuer}
              required={draft.enabled}
              disabled={busy}
              onChange={(e) => update({ issuer: e.target.value, secret: "" })}
            />
          </Field>
          <Field theme={theme} label={t("scopes")}>
            <Input
              theme={theme}
              value={draft.scopes}
              required={draft.enabled}
              disabled={busy}
              onChange={(e) => update({ scopes: e.target.value })}
            />
          </Field>
        </>
      )}
      <Field theme={theme} label={t("client")}>
        <Input
          theme={theme}
          autoComplete="off"
          value={draft.clientId}
          required={draft.enabled}
          disabled={busy}
          onChange={(e) => update({ clientId: e.target.value, secret: "" })}
        />
      </Field>
      <Field theme={theme} label={t("secret")} hint={keep ? t("keep") : undefined}>
        <SecretInput
          theme={theme}
          value={draft.secret}
          required={draft.enabled && !keep}
          disabled={busy}
          autoComplete="new-password"
          showLabel={a("showToken")}
          hideLabel={a("hideToken")}
          placeholder={keep ? "••••••••" : ""}
          onChange={(e) => update({ secret: e.target.value })}
        />
      </Field>
      <label style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 44 }}>
        <Check
          theme={theme}
          checked={draft.enabled}
          disabled={busy}
          onChange={(e) => update({ enabled: e.target.checked })}
        />
        {t("enable")}
      </label>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <Button theme={theme} type="submit" variant="primary" disabled={busy}>
          {common("save")}
        </Button>
        <Button
          theme={theme}
          type="button"
          disabled={busy}
          onClick={() => run(draft, version, true)}
        >
          {t("test")}
        </Button>
      </div>
      {feedback}
    </form>
  );
}

export function SignInSettingsTab() {
  const t = useTranslations("Ui.ProviderSettings");
  const [view, setView] = useState<View | null>();
  // A save must never adopt a newer version for another form whose draft
  // still describes the original settings.
  const { run, busy, feedback } = useSave((latest) => {
    setView((current) => current && { ...latest, providers: current.providers });
  });
  useEffect(() => {
    let live = true;
    void loadSignInSettings().then(
      (data) => {
        if (live) setView(data);
      },
      () => {
        if (live) setView(null);
      }
    );
    return () => {
      live = false;
    };
  }, []);
  if (view === undefined) return <p role="status">{t("loading")}</p>;
  if (!view) return <InlineAlert theme={theme}>{t("invalid")}</InlineAlert>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={panel}>
        <Toggle
          theme={theme}
          label={t("passkeys")}
          description={view.rpID ? t("domain", { domain: view.rpID }) : t("origin")}
          value={view.passkeys}
          disabled={busy || !view.rpID}
          onChange={(enabled) => run({ id: "passkey", enabled }, view.version)}
        />
        {feedback}
      </div>
      {view.providers.map((provider) => (
        <ProviderForm
          key={provider.id}
          provider={provider}
          saved={(updated) => {
            setView(
              (current) =>
                current && {
                  ...current,
                  providers: current.providers.map((p) => (p.id === provider.id ? updated : p)),
                }
            );
          }}
        />
      ))}
      <InlineAlert theme={theme} tone="info">
        {t("apple")}
      </InlineAlert>
    </div>
  );
}
