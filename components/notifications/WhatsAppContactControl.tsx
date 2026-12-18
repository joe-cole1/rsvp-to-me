"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Minus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { StatusChip } from "@/components/ui/Feedback";
import { Field, Input } from "@/components/ui/Field";
import type { ResolvedTheme } from "@/lib/theme";
import type { ManagementData, ManagementScope } from "@/lib/notifications/manage";
import { updateWhatsAppContact } from "@/app/actions/notifications";
import { Address, ContactGroup, ContactItem } from "./ContactRows";
import type { Management } from "./NotificationPreferences";

/** The WhatsApp number on file: opt in, change it, or stop using it. */
export function WhatsAppContactControl({
  whatsapp,
  theme,
  scope,
  run,
  showHint = true,
}: {
  whatsapp: NonNullable<ManagementData["whatsapp"]>;
  theme: ResolvedTheme;
  scope: ManagementScope;
  run: Management["run"];
  showHint?: boolean;
}) {
  const t = useTranslations("Ui.Notifications");
  const common = useTranslations("Ui.Common");
  const { runWithCaptcha } = useCaptcha();
  const [editing, setEditing] = useState(false);
  const [phone, setPhone] = useState("");
  return (
    <ContactGroup theme={theme} label={t("whatsapp")}>
      <ContactItem
        theme={theme}
        below={
          whatsapp.canEdit && editing ? (
            <div style={{ display: "grid", gap: "12px" }}>
              <Field theme={theme} label={t("newWhatsapp")} hint={t("whatsappOptInHint")}>
                <Input
                  theme={theme}
                  type="tel"
                  autoComplete="tel"
                  placeholder="+15551234567"
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                />
              </Field>
              <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                <Button
                  theme={theme}
                  variant="primary"
                  type="button"
                  disabled={!phone.trim()}
                  onClick={() =>
                    run(
                      "contacts",
                      () =>
                        runWithCaptcha("profile_edit", (token) =>
                          updateWhatsAppContact(scope, { action: "save", phone }, token)
                        ).then((res) => {
                          if (res.success) {
                            setEditing(false);
                            setPhone("");
                          }
                          return res;
                        }),
                      null,
                      t("whatsappSaved")
                    )
                  }
                >
                  {common("save")}
                </Button>
                <Button
                  theme={theme}
                  variant="secondary"
                  type="button"
                  onClick={() => {
                    setEditing(false);
                    setPhone("");
                  }}
                >
                  {t("cancel")}
                </Button>
              </div>
            </div>
          ) : undefined
        }
      >
        <Address theme={theme}>
          {whatsapp.number ?? (
            <span style={{ fontSize: "13px", color: theme.textSecondary }}>{t("noneYet")}</span>
          )}
        </Address>
        {whatsapp.optedIn && (
          <StatusChip theme={theme} tone="neutral">
            {t("contactOptedIn")}
          </StatusChip>
        )}
        {whatsapp.canEdit && !editing && (
          <Button theme={theme} variant="link" type="button" onClick={() => setEditing(true)}>
            {t(whatsapp.optedIn ? "changeContact" : "addContact")}
          </Button>
        )}
        {whatsapp.canEdit && whatsapp.optedIn && (
          <Button
            theme={theme}
            variant="icon"
            type="button"
            aria-label={t("removeAddress", { destination: whatsapp.number ?? t("whatsapp") })}
            onClick={() =>
              run(
                "contacts",
                () => updateWhatsAppContact(scope, { action: "remove" }),
                null,
                t("whatsappRemoved")
              )
            }
          >
            <Minus size={16} aria-hidden />
          </Button>
        )}
      </ContactItem>
      {whatsapp.canEdit && whatsapp.profileNumber && !editing && (
        <li style={{ padding: "8px 0" }}>
          <Button
            theme={theme}
            variant="secondary"
            type="button"
            onClick={() =>
              run(
                "contacts",
                () =>
                  runWithCaptcha("profile_edit", (token) =>
                    updateWhatsAppContact(scope, { action: "useProfile" }, token)
                  ),
                null,
                t("whatsappSaved")
              )
            }
          >
            {t("useForEvent", { destination: whatsapp.profileNumber })}
          </Button>
        </li>
      )}
      {showHint && (
        <li style={{ paddingTop: "6px" }}>
          <span style={{ fontSize: "13px", color: theme.textSecondary }}>
            {t("whatsappOptInHint")}
          </span>
        </li>
      )}
    </ContactGroup>
  );
}
