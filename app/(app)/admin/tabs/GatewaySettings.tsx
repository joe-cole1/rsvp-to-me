"use client";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { LoginToggle } from "./LoginToggle";
import { configureGateway, impact } from "@/app/actions/gateways";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { Button } from "@/components/ui/Button";
import { Field, Input, SecretInput, Select } from "@/components/ui/Field";
import { InlineAlert } from "@/components/ui/Feedback";
import { Toggle } from "@/components/ui/Toggle";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { APP_SHELL_THEME as theme } from "@/lib/theme";
import { providerNames, providers, isCustom } from "@/lib/apprise/personal-providers";
import type { Gateway } from "@/lib/apprise/gateways";
const examples = {
  sms: "twilio://SID:TOKEN@+15551234567 · msgbird://KEY/+15551234567",
  email: "mailtos://USER:PASS@smtp.example.org:587?mode=starttls",
  signal: "signals://signal.example.org/+15551234567",
  whatsapp: "whatsapp://TOKEN@PHONE_ID",
};
export function GatewaySettings({
  config,
  changed,
}: {
  config: Record<string, string>;
  changed: (patch: Record<string, string>) => void;
}) {
  const login = useTranslations("Ui.Login");
  const [channel, setChannel] = useState<Gateway>("email");
  const [url, setUrl] = useState("");
  const [to, setTo] = useState("");
  const [pending, start] = useTransition();
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const { confirm, dialog } = useConfirm(theme);
  const t = useTranslations("Ui.Notifications"),
    a = useTranslations("Ui.Admin"),
    common = useTranslations("Ui.Common");
  function run(op: object, patch?: Record<string, string>) {
    setStatus(null);
    start(async () => {
      const ok = await configureGateway(op).catch(() => false);
      if (ok && patch) {
        changed(patch);
        if ("url" in op) setUrl("");
      }
      setStatus({
        ok,
        message: ok ? t(patch ? "pushSaved" : "testAccepted") : t("errors.saveFailed"),
      });
    });
  }
  const key = "apprise_" + channel + "_url";
  const card = {
    ...appCardStyle,
    padding: 24,
    display: "grid",
    gap: 16,
    gridTemplateColumns: "minmax(0,1fr)",
  };
  return (
    <div style={card}>
      {dialog}
      <h3>{t("gateway")}</h3>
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
          <option value="whatsapp">WhatsApp · {t("testOnly")}</option>
        </Select>
      </Field>
      {channel === "signal" && <LoginToggle service="signal" config={config} changed={changed} />}
      {channel === "sms" && (
        <Field theme={theme} label={t("smsProvider")}>
          <Select
            theme={theme}
            disabled={pending}
            value={config.sms_provider || "twilio"}
            onChange={(e) =>
              run({ type: "sms", value: e.target.value }, { sms_provider: e.target.value })
            }
          >
            <option value="twilio">Twilio</option>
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
          disabled={pending || (!url && !config[key])}
          onClick={async () => {
            if (
              config[key] &&
              !(await confirm({
                title: t("gateway") + " · " + channel + "?",
                message: login("impact", { count: await impact(channel, "gateway") }),
                confirmLabel: url ? common("save") : common("remove"),
              }))
            )
              return;
            run({ type: "save", channel, url }, { [key]: url ? "••••••••" : "" });
          }}
        >
          {!url && config[key] ? common("remove") : common("save")}
        </Button>
      </div>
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
            onClick={() => run({ type: "test", channel, to })}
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
      <h3>{t("pushProviders")}</h3>
      <LoginToggle service="personal" config={config} changed={changed} />
      {providers.map((p) => (
        <Toggle
          key={p}
          theme={theme}
          label={providerNames[p]}
          description={isCustom(p) ? t("pushAdmin") : undefined}
          disabled={pending}
          value={config["push_" + p] === "true"}
          onChange={async (enabled) => {
            if (
              !enabled &&
              !(await confirm({
                title: providerNames[p],
                message: login("impact", {
                  count: await impact(p === "telegram" ? "personal_telegram" : p),
                }),
                confirmLabel: common("remove"),
              }))
            )
              return;
            run({ type: "allow", provider: p, enabled }, { ["push_" + p]: String(enabled) });
          }}
        />
      ))}
    </div>
  );
}
