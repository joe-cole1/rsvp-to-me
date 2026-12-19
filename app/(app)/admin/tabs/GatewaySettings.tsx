"use client";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { LoginToggle } from "./LoginToggle";
import { testGateway } from "@/app/actions/gateways";
import { useDeliveryChange, type DeliveryConfirmation } from "./useDeliveryChange";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { Button } from "@/components/ui/Button";
import { Field, Hint, Input, SecretInput, Select } from "@/components/ui/Field";
import { InlineAlert } from "@/components/ui/Feedback";
import { Toggle } from "@/components/ui/Toggle";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { APP_SHELL_THEME as theme } from "@/lib/theme";
import {
  registry,
  providerNames,
  providers,
  isCustom,
  WHATSAPP_TEMPLATE_LANGUAGES,
} from "@/lib/apprise/personal-providers";
import { approvedOrigins, invalidOrigin } from "@/lib/apprise/provider-registry.cjs";
import type { Gateway } from "@/lib/apprise/gateways";
const examples = {
  sms: "twilio://SID:TOKEN@+15551234567 · msgbird://KEY/+15551234567 · vonage://KEY:SECRET@+15551234567 · telnyx://KEY@+15551234567",
  email: "mailtos://USER:PASS@smtp.example.org:587?mode=starttls",
  signal: "signals://signal.example.org/+15551234567",
  whatsapp: "whatsapp://TOKEN@PHONE_ID",
};
const TEMPLATE_FIELDS = [
  "invitation",
  "confirmation",
  "approval",
  "updates",
  "reminders",
  "host_alerts",
  "test",
] as const;
export function GatewaySettings({
  config,
  changed,
  personal = false,
}: {
  personal?: boolean;
  config: Record<string, string>;
  changed: (patch: Record<string, string>) => void;
}) {
  const [origins, setOrigins] = useState(config.apprise_trusted_origins ?? "");
  const [badOrigin, setBadOrigin] = useState<string | null>(null);
  const [channel, setChannel] = useState<Gateway>("email");
  const [url, setUrl] = useState("");
  const [to, setTo] = useState("");
  const [langMode, setLangMode] = useState<"recipient" | "fixed">(
    config.whatsapp_template_lang_mode === "fixed" ? "fixed" : "recipient"
  );
  const [fixedLang, setFixedLang] = useState(config.whatsapp_template_lang || "en_US");
  const [templates, setTemplates] = useState<Record<string, string>>(() => ({
    whatsapp_template_invitation: config.whatsapp_template_invitation || "",
    whatsapp_template_confirmation: config.whatsapp_template_confirmation || "",
    whatsapp_template_approval: config.whatsapp_template_approval || "",
    whatsapp_template_updates: config.whatsapp_template_updates || "",
    whatsapp_template_reminders: config.whatsapp_template_reminders || "",
    whatsapp_template_host_alerts: config.whatsapp_template_host_alerts || "",
    whatsapp_template_test: config.whatsapp_template_test || "",
  }));
  const [pending, start] = useTransition();
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const { confirm, dialog } = useConfirm(theme);
  const t = useTranslations("Ui.Notifications"),
    a = useTranslations("Ui.Admin"),
    common = useTranslations("Ui.Common");
  const saveDelivery = useDeliveryChange(confirm);
  function run(op: object, patch: Record<string, string>, confirmation?: DeliveryConfirmation) {
    setStatus(null);
    start(async () => {
      const result = await saveDelivery(
        op,
        (message) => setStatus({ ok: false, message }),
        confirmation
      );
      if (!result) return;
      changed({ ...patch, sms_provider: result.smsProvider });
      if ("url" in op) setUrl("");
      setStatus({ ok: true, message: t("pushSaved") });
    });
  }
  function test() {
    setStatus(null);
    start(async () => {
      const ok = await testGateway({ channel, to }).catch(() => false);
      setStatus({ ok, message: ok ? t("testAccepted") : t("gatewayFailure") });
    });
  }
  function saveTemplates() {
    const values = {
      whatsapp_template_lang_mode: langMode,
      whatsapp_template_lang: fixedLang,
      whatsapp_template_invitation: templates.whatsapp_template_invitation ?? "",
      whatsapp_template_confirmation: templates.whatsapp_template_confirmation ?? "",
      whatsapp_template_approval: templates.whatsapp_template_approval ?? "",
      whatsapp_template_updates: templates.whatsapp_template_updates ?? "",
      whatsapp_template_reminders: templates.whatsapp_template_reminders ?? "",
      whatsapp_template_host_alerts: templates.whatsapp_template_host_alerts ?? "",
      whatsapp_template_test: templates.whatsapp_template_test ?? "",
    };
    run({ type: "whatsapp_templates", values }, values);
  }
  const key = "apprise_" + channel + "_url";
  const card = {
    ...appCardStyle,
    padding: 24,
    display: "grid",
    gap: 16,
    gridTemplateColumns: "minmax(0,1fr)",
  };
  const unavailable = (scheme: string) =>
    config["apprise_support_" + scheme] === "unavailable_on_server";
  const support = (scheme: string) =>
    t(
      unavailable(scheme)
        ? "unavailable_on_server"
        : config["apprise_support_" + scheme] === "operational"
          ? "operational"
          : "unknown"
    );
  const heading = { margin: 0, fontWeight: 700, fontSize: 18, color: theme.textPrimary };
  if (personal)
    return (
      <div style={card}>
        {dialog} <h3 style={heading}>{t("pushProviders")}</h3>
        <LoginToggle service="personal" config={config} changed={changed} />
        <Field
          theme={theme}
          label={t("origins")}
          hint={t("originHint")}
          error={badOrigin && t("originInvalid", { origin: badOrigin })}
        >
          <Input
            theme={theme}
            value={origins}
            onChange={(e) => {
              setOrigins(e.target.value);
              setBadOrigin(null);
            }}
            placeholder="https://notify.example.org"
          />
        </Field>
        <Button
          type="button"
          theme={theme}
          disabled={pending || origins === (config.apprise_trusted_origins ?? "")}
          onClick={() => {
            const invalid = invalidOrigin(origins);
            setBadOrigin(invalid);
            if (invalid) return;
            const value = approvedOrigins(origins)?.join(" ") ?? origins;
            setOrigins(value);
            run(
              { type: "origins", value },
              { apprise_trusted_origins: value },
              { title: t("originQuestion"), message: t("originHint"), confirmLabel: common("save") }
            );
          }}
        >
          {common("save")}
        </Button>
        {providers.map((p) => (
          <Toggle
            key={p}
            theme={theme}
            label={providerNames[p]}
            description={[
              t(registry[p].tier === "private" ? "pushTierPrivateHint" : "pushTierSharedHint"),
              isCustom(p)
                ? t(
                    (p === "ntfys" || p === "barks") && !config.apprise_trusted_origins
                      ? "pushAdmin"
                      : "origins"
                  )
                : null,
              support(registry[p].schemas[0]),
            ]
              .filter(Boolean)
              .join(" · ")}
            disabled={
              pending || (config["push_" + p] !== "true" && unavailable(registry[p].schemas[0]))
            }
            value={config["push_" + p] === "true"}
            onChange={(enabled) =>
              run(
                { type: "allow", provider: p, enabled },
                { ["push_" + p]: String(enabled) },
                enabled
                  ? undefined
                  : {
                      title: t("stopProvider", { provider: providerNames[p] }),
                      message: t("pauseProvider"),
                      confirmLabel: common("remove"),
                    }
              )
            }
          />
        ))}
        {status && (
          <InlineAlert theme={theme} tone={status.ok ? "success" : "error"}>
            {status.message}
          </InlineAlert>
        )}
      </div>
    );
  const schemes = {
    email: ["mailtos"],
    sms: ["twilio", "msgbird", "vonage", "telnyx"],
    signal: ["signal", "signals"],
    whatsapp: ["whatsapp"],
  }[channel];
  return (
    <div style={card}>
      {dialog}
      <h3 style={heading}>{t("gateway")}</h3>
      <p style={{ color: theme.textSecondary }}>{t("gatewayHint")}</p>
      <Field theme={theme} label={t("pushService")}>
        <Select
          disabled={pending}
          theme={theme}
          value={channel}
          onChange={(e) => {
            setChannel(e.target.value as Gateway);
            setUrl("");
            setTo("");
            setStatus(null);
          }}
        >
          <option value="email">{t("email")}</option>
          <option value="sms">SMS</option>
          <option value="signal">Signal</option>
          <option value="whatsapp">{t("whatsapp")}</option>
        </Select>
      </Field>
      <Hint theme={theme}>{schemes.map((s) => s + " · " + support(s)).join(" / ")}</Hint>
      {channel === "signal" && <LoginToggle service="signal" config={config} changed={changed} />}
      {channel === "whatsapp" && (
        <>
          <Toggle
            theme={theme}
            label={t("whatsappEnabledLabel")}
            description={t("whatsappEnabledHint")}
            disabled={pending || (config.whatsapp_enabled === "false" && unavailable("whatsapp"))}
            value={config.whatsapp_enabled !== "false"}
            onChange={(enabled) =>
              run(
                { type: "enabled", service: "whatsapp", enabled },
                { whatsapp_enabled: String(enabled) }
              )
            }
          />
          <InlineAlert theme={theme} tone="info">
            {t("whatsappPolicyNotice")}
          </InlineAlert>
        </>
      )}
      {channel === "sms" && (
        <Field theme={theme} label={t("smsProvider")}>
          <Select
            theme={theme}
            disabled={pending}
            value={config.sms_provider === "apprise" ? "apprise" : ""}
            onChange={(e) => {
              if (!e.target.value) return;
              run({ type: "sms", value: e.target.value }, { sms_provider: e.target.value });
            }}
          >
            {config.sms_provider !== "apprise" && (
              <option value="" disabled>
                {t("selectSmsProvider")}
              </option>
            )}
            <option value="apprise">Apprise</option>
          </Select>
        </Field>
      )}
      <Field
        theme={theme}
        label={t("gatewayUrl")}
        hint={<span style={{ overflowWrap: "anywhere" }}>{examples[channel]}</span>}
      >
        <SecretInput
          theme={theme}
          showLabel={a("showToken")}
          hideLabel={a("hideToken")}
          autoComplete="off"
          value={url}
          placeholder={config[key] ? "••••••••" : ""}
          onChange={(e) => setUrl(e.target.value)}
        />
      </Field>
      <div>
        <Button
          type="button"
          theme={theme}
          disabled={
            pending ||
            (!!url.trim() && unavailable(url.trim().split(":")[0])) ||
            (!url.trim() && !config[key])
          }
          onClick={() =>
            run(
              { type: "save", channel, url },
              { [key]: url.trim() ? "••••••••" : "" },
              config[key]
                ? {
                    title: t("gatewayChange", { channel: channel === "sms" ? "SMS" : t(channel) }),
                    confirmLabel: url.trim() ? common("save") : common("remove"),
                  }
                : undefined
            )
          }
        >
          {!url.trim() && config[key] ? common("remove") : common("save")}
        </Button>
      </div>
      {channel === "whatsapp" && (
        <>
          <h4 style={{ ...heading, fontSize: 16 }}>{t("whatsappTemplatesTitle")}</h4>
          <p style={{ color: theme.textSecondary, margin: 0 }}>{t("whatsappTemplatesHint")}</p>
          <Field theme={theme} label={t("whatsappLangMode")}>
            <Select
              theme={theme}
              disabled={pending}
              value={langMode}
              onChange={(e) => setLangMode(e.target.value === "fixed" ? "fixed" : "recipient")}
            >
              <option value="recipient">{t("whatsappLangModeRecipient")}</option>
              <option value="fixed">{t("whatsappLangModeFixed")}</option>
            </Select>
          </Field>
          {langMode === "fixed" && (
            <Field theme={theme} label={t("whatsappFixedLang")}>
              <Select
                theme={theme}
                disabled={pending}
                value={fixedLang}
                onChange={(e) => setFixedLang(e.target.value)}
              >
                {WHATSAPP_TEMPLATE_LANGUAGES.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {TEMPLATE_FIELDS.map((fieldKey) => {
            const cfgKey = `whatsapp_template_${fieldKey}`;
            return (
              <Field
                key={cfgKey}
                theme={theme}
                label={t(`whatsappTemplateLabels.${fieldKey}`)}
                hint={t(`whatsappTemplateSlots.${fieldKey}`)}
              >
                <Input
                  theme={theme}
                  disabled={pending}
                  autoComplete="off"
                  placeholder={fieldKey === "test" ? "hello_world" : ""}
                  value={templates[cfgKey] ?? ""}
                  onChange={(e) => setTemplates((prev) => ({ ...prev, [cfgKey]: e.target.value }))}
                />
              </Field>
            );
          })}
          <div>
            <Button type="button" theme={theme} disabled={pending} onClick={saveTemplates}>
              {t("whatsappSaveTemplates")}
            </Button>
          </div>
        </>
      )}
      {channel !== "email" && (
        <>
          <Field theme={theme} label={t("pushTarget")}>
            <Input
              type="tel"
              theme={theme}
              placeholder="+15551234567"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </Field>
          <Button
            type="button"
            theme={theme}
            variant="secondary"
            disabled={pending || !!url || !to}
            onClick={test}
          >
            {t("gatewayTest")}
          </Button>
        </>
      )}
      {status && (
        <InlineAlert theme={theme} tone={status.ok ? "success" : "error"}>
          {status.message}
        </InlineAlert>
      )}
    </div>
  );
}
