"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { editSecurityMethod, type securityMethods } from "@/app/actions/security-methods";
import { startOidc } from "@/app/actions/oidc";
import { Section } from "@/components/event/settings-page/ui";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { InlineAlert, StatusChip } from "@/components/ui/Feedback";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Field";
import { APP_SHELL_THEME as theme } from "@/lib/theme";
import { PasskeyButton } from "./PasskeyButton";
import IdentityCheck from "./IdentityCheck";

export type SecurityView = NonNullable<Awaited<ReturnType<typeof securityMethods>>>;
type Method = SecurityView["methods"][number];

const row = { display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" } as const;
const hint = { fontSize: 13, lineHeight: "19px", color: theme.textSecondary } as const;

export function SecurityMethods({
  view,
  providerError,
}: {
  view: SecurityView;
  providerError: boolean;
}) {
  const t = useTranslations("Ui.SecurityMethods");
  const login = useTranslations("Ui.Login");
  const common = useTranslations("Ui.Common");
  const format = useFormatter();
  const { confirm, dialog } = useConfirm(theme);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"unavailable" | "last" | null>(
    providerError ? "unavailable" : null
  );
  const [editing, setEditing] = useState<string>();
  const [name, setName] = useState("");
  const [check, setCheck] = useState<{ excludeId?: string }>();
  const [hideBackup, setHideBackup] = useState(false);
  const managed = view.methods.filter((m) => !m.delivery);
  const current = view.methods.find((m) => m.current && m.delivery);
  const date = (value: Date) => format.dateTime(value, { dateStyle: "medium" });

  async function connect(provider: SecurityView["addProviders"][number]) {
    if (provider.requiresCheck) return setCheck({});
    if (
      provider.replaceMethodId &&
      !(await confirm({
        title: t("replace", { provider: provider.label }),
        message: t("replaceHint"),
        confirmLabel: t("connect", { provider: provider.label }),
      }))
    )
      return;
    setBusy(true);
    setError(null);
    try {
      const result = await startOidc({
        provider: provider.id,
        purpose: "enroll",
        redirect: "/profile",
        replaceMethodId: provider.replaceMethodId,
      });
      if ("url" in result) {
        window.location.assign(result.url);
        return;
      }
      setError("unavailable");
      setBusy(false);
    } catch {
      setError("unavailable");
      setBusy(false);
    }
  }

  async function change(method: Method, type: "remove" | "rename") {
    setError(null);
    if (type === "remove") {
      if (method.last) return setError("last");
      if (method.current) return setCheck({ excludeId: method.id });
      if (
        !(await confirm({
          title: t("confirm", { name: method.label }),
          message: t("sessions"),
          confirmLabel: method.passkey ? common("remove") : t("disconnect"),
        }))
      )
        return;
    }
    setBusy(true);
    try {
      const result = await editSecurityMethod(
        type === "rename" ? { type, methodId: method.id, name } : { type, methodId: method.id }
      );
      if (result.state === "identity") setCheck(type === "remove" ? { excludeId: method.id } : {});
      else if (result.state === "done" || result.state === "renamed") window.location.reload();
      else setError(result.state === "last" ? "last" : "unavailable");
    } catch {
      setError("unavailable");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="sign-in-methods" aria-label={t("title")} style={{ marginTop: 16 }}>
      <Section t={theme} title={t("title")}>
        {dialog}
        <div
          style={{
            display: "grid",
            gap: 16,
            color: theme.textPrimary,
            fontSize: 14,
            overflowWrap: "anywhere",
          }}
        >
          {current?.delivery && <p>{t("signedInWith", { name: login(current.delivery) })}</p>}
          {view.recoveryHint && !hideBackup && (
            <div style={row}>
              <p style={hint}>{login("backup")}</p>
              <Button
                type="button"
                variant="link"
                theme={theme}
                onClick={() => setHideBackup(true)}
              >
                {common("close")}
              </Button>
            </div>
          )}
          {managed.map((method) => (
            <div key={method.id} style={{ display: "grid", gap: 6 }}>
              <div style={row}>
                <strong>{method.label}</strong>
                {method.current && (
                  <StatusChip theme={theme} tone="success">
                    {t("current")}
                  </StatusChip>
                )}
                {!method.available && <StatusChip theme={theme}>{t("paused")}</StatusChip>}
              </div>
              <p style={hint}>
                {t("added", { date: date(method.createdAt) })}
                {method.lastUsedAt && <> · {t("used", { date: date(method.lastUsedAt) })}</>}
              </p>
              {method.last && <p style={hint}>{login("last")}</p>}
              {view.recent &&
                !check &&
                (editing === method.id ? (
                  <form
                    style={{ display: "grid", gap: 8 }}
                    onSubmit={(e) => {
                      e.preventDefault();
                      void change(method, "rename");
                    }}
                  >
                    <Field theme={theme} label={t("name")}>
                      <Input
                        theme={theme}
                        value={name}
                        maxLength={64}
                        required
                        onChange={(e) => setName(e.target.value)}
                      />
                    </Field>
                    <div style={row}>
                      <Button
                        type="submit"
                        theme={theme}
                        variant="primary"
                        disabled={busy || !name.trim()}
                      >
                        {common("save")}
                      </Button>
                      <Button
                        type="button"
                        theme={theme}
                        disabled={busy}
                        onClick={() => setEditing(undefined)}
                      >
                        {common("cancel")}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <div style={row}>
                    {method.passkey && (
                      <Button
                        type="button"
                        theme={theme}
                        variant="link"
                        disabled={busy}
                        aria-label={t("renameNamed", { name: method.label })}
                        onClick={() => {
                          setName(method.label);
                          setEditing(method.id);
                        }}
                      >
                        {t("rename")}
                      </Button>
                    )}
                    {!method.last && (
                      <Button
                        type="button"
                        theme={theme}
                        variant="destructive"
                        disabled={busy}
                        aria-label={t(method.passkey ? "removeNamed" : "disconnectNamed", {
                          name: method.label,
                        })}
                        onClick={() => void change(method, "remove")}
                      >
                        {method.passkey ? common("remove") : t("disconnect")}
                      </Button>
                    )}
                  </div>
                ))}
            </div>
          ))}
          {error && <InlineAlert theme={theme}>{login(error)}</InlineAlert>}
          {check ? (
            <>
              {check.excludeId && <p style={hint}>{t("survivor")}</p>}
              <IdentityCheck
                excludeId={check.excludeId}
                onSuccess={() => window.location.reload()}
                onCancel={() => setCheck(undefined)}
              />
            </>
          ) : (
            <>
              <p style={hint}>{t("sessions")}</p>
              {view.recent && (
                <div style={row}>
                  {view.passkeys && <PasskeyButton purpose="enroll" />}
                  {view.addProviders.map((provider) => (
                    <Button
                      key={provider.id}
                      type="button"
                      disabled={busy}
                      theme={theme}
                      onClick={() => void connect(provider)}
                    >
                      {t("connect", { provider: provider.label })}
                    </Button>
                  ))}
                </div>
              )}
              {!view.recent && <p style={hint}>{t("stale")}</p>}
              <Button
                theme={theme}
                type="button"
                variant="link"
                disabled={busy}
                onClick={() => {
                  setEditing(undefined);
                  setError(null);
                  setCheck({});
                }}
              >
                {login("recent")}
              </Button>
            </>
          )}
        </div>
      </Section>
    </section>
  );
}
