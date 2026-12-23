"use client";
import { useTranslations } from "next-intl";

import { APP_SHELL_THEME as T } from "@/lib/theme";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { Toggle } from "@/components/ui/Toggle";
import type { SetAdminFeedback, SetSystemConfig, SystemConfig } from "./types";
import type { useAdminAction } from "./useAdminAction";
import type { useDeliveryChange } from "./useDeliveryChange";

export function SmsTab({
  config,
  setConfig,
  saveDelivery,
  action: [, run],
  setFeedback,
}: {
  config: SystemConfig;
  setConfig: SetSystemConfig;
  saveDelivery: ReturnType<typeof useDeliveryChange>;
  action: ReturnType<typeof useAdminAction>;
  setFeedback: SetAdminFeedback;
}) {
  const tr = useTranslations("Ui.Admin");

  const handleToggleSmsEnabled = () => {
    const enabled = config.sms_enabled !== "true";
    run(async () => {
      if (
        !(await saveDelivery(
          { type: "enabled", service: "sms", enabled },
          (message) => setFeedback({ type: "error", message }),
          enabled ? undefined : { title: tr("smsNotifications"), confirmLabel: tr("turnOffSms") }
        ))
      )
        return;
      setConfig((prev) => ({ ...prev, sms_enabled: String(enabled) }));
      setFeedback({
        type: "success",
        message: tr("smsNotificationsValue0Message", {
          value0: enabled ? tr("enabled") : tr("disabled"),
        }),
      });
    }, tr("failedToUpdateConfiguration"));
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
      {/* Guest SMS Channel Toggle */}
      <div
        style={{
          ...appCardStyle,
          padding: "24px",
        }}
      >
        <Toggle
          theme={T}
          label={tr("smsNotifications")}
          description={tr("whenOnGuestsReceiveSmsConfirmationsBlastsRemindersAnd")}
          value={config.sms_enabled === "true"}
          onChange={handleToggleSmsEnabled}
          style={{ marginBottom: 0 }}
        />
      </div>
    </div>
  );
}
