"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { Toggle } from "@/components/ui/Toggle";
import { InlineAlert } from "@/components/ui/Feedback";
import { APP_SHELL_THEME as theme } from "@/lib/theme";
import { useDeliveryChange } from "./useDeliveryChange";
export function LoginToggle({
  service,
  config,
  changed,
}: {
  service: "signal" | "personal" | "telegram";
  config: Record<string, string>;
  changed: (patch: Record<string, string>) => void;
}) {
  const t = useTranslations("Ui.Login");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { confirm, dialog } = useConfirm(theme);
  const saveDelivery = useDeliveryChange(confirm);
  const key = service + "_login";
  const label = t("allow") + " · " + t(service === "personal" ? "apps" : service);
  return (
    <>
      {dialog}
      <Toggle
        theme={theme}
        label={label}
        value={config[key] !== "false"}
        disabled={busy}
        onChange={async (enabled) => {
          setBusy(true);
          setError("");
          try {
            if (
              await saveDelivery(
                { type: "login", service, enabled },
                setError,
                enabled ? undefined : { title: label, confirmLabel: t("remove") }
              )
            )
              changed({ [key]: String(enabled) });
          } finally {
            setBusy(false);
          }
        }}
      />
      {error && <InlineAlert theme={theme}>{error}</InlineAlert>}
    </>
  );
}
