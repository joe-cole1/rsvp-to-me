"use client";
import { useTranslations } from "next-intl";

import { APP_SHELL_THEME as T } from "@/lib/theme";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { Toggle } from "@/components/ui/Toggle";

export function SmsTab({
  config,
  handleToggleSmsEnabled,
}: {
  config: Record<string, string>;
  handleToggleSmsEnabled: () => void;
}) {
  const tr = useTranslations("Ui.Admin");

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
