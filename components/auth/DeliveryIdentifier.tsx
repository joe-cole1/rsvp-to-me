"use client";

import { useState } from "react";
import { Mail, MessageCircleDashed, MessageSquareText, Send } from "lucide-react";
import { useTranslations } from "next-intl";
import { Field, IconSelect, Input } from "@/components/ui/Field";
import { LOGIN_SERVICES, type LoginService } from "@/lib/notifications/channels";
import { APP_SHELL_THEME as T } from "@/lib/theme";

const methods = {
  email: { icon: Mail, action: "sendEmail" },
  sms: { icon: MessageSquareText, action: "sendSms" },
  signal: { icon: MessageCircleDashed, action: "sendSignal" },
  telegram: { icon: Send, action: "sendTelegram" },
} as const;
type Method = keyof typeof methods;

function phone(method: Method) {
  return method === "sms" || method === "signal";
}

export function useDeliveryIdentifier(enabled: LoginService[], signIn?: { initial: string }) {
  const choices = enabled.filter(
    (key): key is Method => LOGIN_SERVICES[key].selfStarting && Object.hasOwn(methods, key)
  );
  const [selected, select] = useState<Method>();
  const [identifier, setIdentifier] = useState(signIn?.initial ?? "");
  // Keep phone paste/autofill available until the user chooses a specific service.
  const looksLikePhone = /^\+?[\d\s\-().]{7,}$/.test(identifier.trim());
  const automatic = !!signIn && !selected && choices.includes("email") && choices.some(phone);
  const source =
    selected ?? (automatic && looksLikePhone ? choices.find(phone) : undefined) ?? choices[0];
  function change(method: Method) {
    if (method !== source && !(phone(source) && phone(method))) setIdentifier("");
    select(method);
  }
  return { choices, source, identifier, setIdentifier, change, automatic, signIn: !!signIn };
}

export function DeliveryIdentifier({
  model,
  disabled,
  passkeys = false,
}: {
  model: ReturnType<typeof useDeliveryIdentifier>;
  disabled: boolean;
  passkeys?: boolean;
}) {
  const t = useTranslations("Ui.Login");
  const auth = useTranslations("Ui.Auth");
  const options = useTranslations("Ui.SignInOptions");
  const { choices, source, automatic, identifier, setIdentifier, change, signIn } = model;
  if (!source) return null;
  const Icon = methods[source].icon;
  const label = automatic
    ? auth("emailOrPhoneNumber")
    : phone(source)
      ? options("phoneNumber")
      : source === "telegram"
        ? t("chat")
        : t("email");
  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 8 }}>
      {choices.length > 1 && (
        <Field theme={T} label={options("method")} style={{ flex: "0 0 76px" }}>
          <IconSelect
            theme={T}
            icon={<Icon size={20} />}
            disabled={disabled}
            value={source}
            onChange={(e) => change(e.target.value as Method)}
          >
            {choices.map((key) => (
              <option key={key} value={key}>
                {key === "sms" ? options("sms") : t(key)}
              </option>
            ))}
          </IconSelect>
        </Field>
      )}
      <Field theme={T} label={label} style={{ flex: 1, minWidth: 0 }}>
        <Input
          theme={T}
          type={automatic ? "text" : source === "email" ? "email" : phone(source) ? "tel" : "text"}
          name="identifier"
          inputMode={source === "telegram" ? "numeric" : undefined}
          autoComplete={
            passkeys
              ? "username webauthn"
              : signIn
                ? "username"
                : source === "email"
                  ? "email"
                  : phone(source)
                    ? "tel"
                    : "off"
          }
          autoCapitalize="none"
          spellCheck={false}
          required
          disabled={disabled}
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
          placeholder={
            automatic
              ? auth("youExampleComOr15550000000")
              : source === "email"
                ? auth("youExampleCom")
                : undefined
          }
          style={{ minHeight: 44 }}
        />
      </Field>
    </div>
  );
}

export function deliveryAction(source: Method) {
  return methods[source].action;
}
