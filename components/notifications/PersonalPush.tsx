"use client";
import { Plus, Minus } from "lucide-react";
import { parseDestination } from "@/lib/apprise/paste-parse";
import { registry } from "@/lib/apprise/personal-providers";
import { useState, useTransition } from "react";
import { useNow, useFormatter, useTranslations } from "next-intl";
import type { ManagementData, ManagementScope } from "@/lib/notifications/manage";
import { providerFields, providerNames, type ProviderKey } from "@/lib/apprise/personal-providers";
import { getRecipientTier } from "@/lib/notifications/channels";
import { updatePush } from "@/app/actions/notifications";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { Button, buttonProps } from "@/components/ui/Button";
import { Field, Hint, Input, Select, Check, SecretInput } from "@/components/ui/Field";
import { Toggle } from "@/components/ui/Toggle";
import { InlineAlert, StatusChip } from "@/components/ui/Feedback";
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
  const format = useFormatter();
  const now = useNow({ updateInterval: 60000 });
  const login = useTranslations("Ui.Login");
  const t = useTranslations("Ui.Notifications"),
    common = useTranslations("Ui.Common"),
    a = useTranslations("Ui.Admin");
  const { confirm, dialog } = useConfirm(theme);
  const { runWithCaptcha } = useCaptcha();
  const [pending, start] = useTransition();
  const [status, setStatus] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [pasteError, setPasteError] = useState(false);
  const name = (key: ProviderKey) => (key === "telegram" ? t("ownBot") : providerNames[key]);
  const [adding, setAdding] = useState(false);
  const [provider, setProvider] = useState<ProviderKey>(data.allowed[0]);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [label, setLabel] = useState("");
  const [codes, setCodes] = useState<Record<string, string>>({});
  const profile = scope.kind === "profile";
  function run(op: { action: string; [k: string]: unknown }) {
    setStatus(null);
    setAccepted(false);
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
        if (op.action === "test") setAccepted(true);
        if (op.action === "verify") setCodes({});
        if (op.action === "begin") {
          setAdding(false);
          setLabel("");
          setFields({});
        }
        onSaved(result.data);
      } catch {
        setStatus(t("errors.saveFailed"));
      }
    });
  }
  // Paused destinations stay in the selection so that they resume when the pause ends.
  const selected = data.endpoints.filter((e) => e.selected && !e.pending).map((e) => e.id);
  const usableSelected = data.endpoints
    .filter((e) => e.selected && !e.pending && !e.paused && data.allowed.includes(e.provider))
    .map((e) => e.id);
  const select = (ids: string[], mode = "CUSTOM") =>
    run({ action: "select", mode, ids, revision: data.revision });
  return (
    <div style={{ display: "grid", gap: 14, color: theme.textSecondary, overflowWrap: "anywhere" }}>
      {dialog}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <span>{t("pushHelp")}</span>
        {profile && !adding && data.allowed.length > 0 && (
          <Button
            type="button"
            variant="add"
            theme={theme}
            onClick={() => {
              setProvider(data.allowed[0]);
              setPasteError(false);
              setAdding(true);
            }}
          >
            <Plus size={16} aria-hidden />
            {t("addContact")}
          </Button>
        )}
      </div>
      {accepted && (
        <InlineAlert theme={theme} tone="success">
          {t("testAccepted")}
        </InlineAlert>
      )}
      {!profile && (
        <Toggle
          theme={theme}
          label={t("useProfile")}
          value={data.mode === "INHERIT"}
          disabled={pending}
          onChange={(on) => select(on ? [] : usableSelected, on ? "INHERIT" : "CUSTOM")}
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
                  (!e.selected && (e.paused || !data.allowed.includes(e.provider))) ||
                  (!profile && data.mode === "INHERIT")
                }
                onChange={(ev) =>
                  select(
                    ev.target.checked ? [...selected, e.id] : selected.filter((id) => id !== e.id)
                  )
                }
              />
            )}{" "}
            {e.label} · {name(e.provider)}{" "}
            <StatusChip theme={theme}>
              {t(
                (e.tier ?? getRecipientTier(e.provider)) === "private"
                  ? "pushTierPrivate"
                  : "pushTierShared"
              )}{" "}
            </StatusChip>
            {e.pending && <StatusChip theme={theme}>{t("pushPending")}</StatusChip>}
            {e.paused && <StatusChip theme={theme}>{t("contactPaused")}</StatusChip>}
          </label>
          {e.health && (
            <Hint theme={theme}>
              {e.health.consecutiveFailures && e.health.lastFailureAt
                ? t("lastFailure", {
                    time: format.relativeTime(new Date(e.health.lastFailureAt), now),
                    count: e.health.consecutiveFailures,
                  })
                : e.health.lastSuccessAt
                  ? t("lastAccepted", {
                      time: format.relativeTime(new Date(e.health.lastSuccessAt), now),
                    })
                  : null}
            </Hint>
          )}
          {e.paused && e.pauseReason && <Hint theme={theme}>{t(`paused_${e.pauseReason}`)}</Hint>}
          {profile && !e.pending && !e.paused && (
            <Button
              theme={theme}
              variant="secondary"
              type="button"
              disabled={pending}
              onClick={() => run({ action: "test", id: e.id })}
            >
              {t("gatewayTest")}
            </Button>
          )}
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
                variant="icon"
                aria-label={t("removeAddress", { destination: e.label || name(e.provider) })}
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
                <Minus size={16} aria-hidden />
              </Button>
            </div>
          )}
        </div>
      ))}
      {profile && adding && data.allowed.includes(provider) && (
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
                setPasteError(false);
                setFields({});
              }}
            >
              {data.allowed.map((p) => (
                <option key={p} value={p}>
                  {name(p)}
                </option>
              ))}
            </Select>
          </Field>
          <p>
            {registry[provider].patterns.url && data.origins?.length ? (
              <span style={{ overflowWrap: "anywhere" }}>
                {t("origins")} · {data.origins.join(", ")}
                <br />
              </span>
            ) : null}
            {t(registry[provider].hintKey)}{" "}
            <a
              {...buttonProps(theme, { variant: "link" })}
              href={registry[provider].helpUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("setupLink")}
            </a>
          </p>
          <Field theme={theme} label={t("pasteLink")}>
            <Input
              theme={theme}
              autoComplete="off"
              value=""
              onChange={(ev) => {
                const parsed = parseDestination(provider, ev.target.value);
                setPasteError(!parsed);
                if (parsed) setFields(parsed);
              }}
            />
          </Field>
          {pasteError && (
            <InlineAlert theme={theme} tone="error">
              {t("pasteInvalid")}
            </InlineAlert>
          )}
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
                onChange={(ev) => {
                  setPasteError(false);
                  setFields({ ...fields, [field]: ev.target.value });
                }}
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
      )}
      {status && (
        <InlineAlert theme={theme} tone="error">
          {status}
        </InlineAlert>
      )}
    </div>
  );
}
