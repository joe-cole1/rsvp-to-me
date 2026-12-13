"use client";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { claimPasskeyOffer } from "@/app/actions/security-methods";
import { APP_SHELL_THEME as theme } from "@/lib/theme";
import { AppCard } from "@/components/ui/AppPrimitives";
import { Button } from "@/components/ui/Button";
import { PasskeyButton } from "./PasskeyButton";

export function PasskeyOffer() {
  const t = useTranslations("Ui.SecurityMethods");
  const [open, setOpen] = useState(false);
  const claim = useRef<Promise<boolean> | null>(null);
  useEffect(() => {
    if (!window.isSecureContext || !window.PublicKeyCredential) return;
    let active = true;
    // Reuse the same claim when React replays this effect.
    claim.current ??= claimPasskeyOffer();
    void claim.current
      .then((show) => {
        if (active && show) setOpen(true);
      })
      .catch(() => {
        // The optional invitation must never prevent using the destination page.
      });
    return () => {
      active = false;
    };
  }, []);
  if (!open) return null;
  return (
    <section aria-label={t("offer")} style={{ maxWidth: 600, margin: "0 auto", padding: 16 }}>
      <AppCard style={{ padding: 20, display: "grid", gap: 12 }}>
        <h2 style={{ color: theme.textPrimary, fontSize: 15, fontWeight: 700 }}>{t("offer")}</h2>
        <p style={{ color: theme.textSecondary, fontSize: 14 }}>{t("offerHint")}</p>
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <PasskeyButton purpose="enroll" />
          <Button type="button" theme={theme} variant="link" onClick={() => setOpen(false)}>
            {t("later")}
          </Button>
        </div>
      </AppCard>
    </section>
  );
}
