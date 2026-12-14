"use client";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import type { ManagementData, ManagementScope } from "@/lib/notifications/manage";
import { providerFields, providerNames, type ProviderKey } from "@/lib/apprise/personal-providers";
import { getRecipientTier } from "@/lib/notifications/channels";
import { updatePush } from "@/app/actions/notifications";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { Button } from "@/components/ui/Button";
import { Field, Input, Select, Check, SecretInput } from "@/components/ui/Field";
import { Toggle } from "@/components/ui/Toggle";
import { InlineAlert } from "@/components/ui/Feedback";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import type { ResolvedTheme } from "@/lib/theme";
export function PersonalPush({
  data,
  scope,
  theme,
  onSaved,
}: {
  data: Omit<NonNullable<ManagementData["push"]>, "endpoints"> & {
    endpoints: (Omit<NonNullable<ManagementData["push"]>["endpoints"][number], "tier"> & {
      tier?: NonNullable<ManagementData["push"]>["endpoints"][number]["tier"];
    })[];
  };
  scope: ManagementScope;
  theme: ResolvedTheme;
  onSaved: (next: ManagementData) => void;
}) {
  const login = useTranslations("Ui.Login");
  const t = useTranslations("Ui.Notifications"),
    common = useTranslations("Ui.Common"),
    a = useTranslations("Ui.Admin");
  const { confirm, dialog } = useConfirm(theme);
  const { runWithCaptcha } = useCaptcha();
  const [pending, start] = useTransition();
  const [status, setStatus] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [provider, setProvider] = useState<ProviderKey>(data.allowed[0]);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [label, setLabel] = useState("");
  const [codes, setCodes] = useState<Record<string, string>>({});
  const profile = scope.kind === "profile";
  function run(op: { action: string; [k: string]: unknown }) {
    setStatus(null);
    start(async () => {
      try {
        const result =
          op.action === "begin"
            ? await runWithCaptcha("profile_edit", (token) => updatePush(scope, op, token))
            : await updatePush(scope, op);
        if (!result.success) {
          setStatus(result.error);
          return;
        }
        setCodes({});
        setAdding(false);
        setLabel("");
        setFields({});
        onSaved(result.data);
      } catch {
        setStatus(t("errors.saveFailed"));
      }
    });
  }
  const selected = data.endpoints
    .filter((e) => e.selected && !e.paused && data.allowed.includes(e.provider))
    .map((e) => e.id);
  const select = (ids: string[], mode = "CUSTOM") =>
    run({ action: "select", mode, ids, revision: data.revision });
  return (
    <div style={{ display: "grid", gap: 14, color: theme.textSecondary, overflowWrap: "anywhere" }}>
      {dialog}
      <p>{t("pushHelp")}</p>
      {!profile && (
        <Toggle
          theme={theme}
          label={t("useProfile")}
          value={data.mode === "INHERIT"}
          disabled={pending}
          onChange={(on) => select(on ? [] : selected, on ? "INHERIT" : "CUSTOM")}
        />
      )}
      {data.endpoints.map((e) => (
        <div key={e.id} style={{ display: "grid", gap: 8 }}>
          <label>
            {!e.pending && (
              <Check
                theme={theme}
                checked={e.selected}
                disabled={
                  pending ||
                  e.paused ||
                  !data.allowed.includes(e.provider) ||
                  (!profile && data.mode === "INHERIT")
                }
                onChange={(ev) =>
                  select(
                    ev.target.checked ? [...selected, e.id] : selected.filter((id) => id !== e.id)
                  )
                }
              />
            )}{" "}
            {e.label} · {providerNames[e.provider]} ·{" "}
            {t(
              (e.tier ?? getRecipientTier(e.provider)) === "private"
                ? "pushTierPrivate"
                : "pushTierShared"
            )}{" "}
            {e.paused && t("contactPaused")}
          </label>
          {e.pending && !e.paused && (
            <>
              <Field theme={theme} label={t("pushCode")}>
                <Input
                  theme={theme}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={8}
                  value={codes[e.id] || ""}
                  onChange={(ev) => setCodes({ ...codes, [e.id]: ev.target.value })}
                />
              </Field>
              <Button
                type="button"
                theme={theme}
                disabled={pending || codes[e.id]?.length !== 8}
                onClick={() => run({ action: "verify", id: e.id, code: codes[e.id] })}
              >
                {t("verify")}
              </Button>
            </>
          )}
          {profile && e.signIn && <p>{login("unlinkFirst")}</p>}
          {profile && !e.signIn && (
            <div>
              <Button
                theme={theme}
                type="button"
                variant="secondary"
                disabled={pending}
                onClick={async () => {
                  if (
                    await confirm({
                      title: t("pushRemove"),
                      message: t("pushRemoveHint"),
                      confirmLabel: common("remove"),
                    })
                  )
                    run({ action: "remove", id: e.id });
                }}
              >
                {common("remove")}
              </Button>
            </div>
          )}
        </div>
      ))}
      {profile &&
        data.allowed.length > 0 &&
        (!adding ? (
          <Button
            type="button"
            variant="secondary"
            theme={theme}
            onClick={() => {
              setProvider(data.allowed[0]);
              setAdding(true);
            }}
          >
            {t("addContact")}
          </Button>
        ) : (
          <>
            <Field
              theme={theme}
              label={t("pushService")}
              hint={t(
                getRecipientTier(provider) === "private"
                  ? "pushTierPrivateHint"
                  : "pushTierSharedHint"
              )}
            >
              <Select
                theme={theme}
                value={provider}
                onChange={(ev) => {
                  setProvider(ev.target.value as ProviderKey);
                  setFields({});
                }}
              >
                {data.allowed.map((p) => (
                  <option key={p} value={p}>
                    {providerNames[p]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field theme={theme} label={t("pushLabel")}>
              <Input
                theme={theme}
                value={label}
                maxLength={40}
                onChange={(ev) => setLabel(ev.target.value)}
              />
            </Field>
            {providerFields[provider].map((field) => (
              <Field key={field} theme={theme} label={t(field)}>
                <SecretInput
                  theme={theme}
                  showLabel={a("showToken")}
                  hideLabel={a("hideToken")}
                  autoComplete="off"
                  value={fields[field] ?? ""}
                  onChange={(ev) => setFields({ ...fields, [field]: ev.target.value })}
                />
              </Field>
            ))}
            <Button
              theme={theme}
              type="button"
              disabled={pending || !label.trim()}
              onClick={() => run({ action: "begin", provider, fields, label })}
            >
              {t("pushSend")}
            </Button>
            <Button
              theme={theme}
              variant="secondary"
              type="button"
              disabled={pending}
              onClick={() => {
                setAdding(false);
                setFields({});
              }}
            >
              {common("cancel")}
            </Button>
          </>
        ))}
      {status && (
        <InlineAlert theme={theme} tone="error">
          {status}
        </InlineAlert>
      )}
    </div>
  );
}
