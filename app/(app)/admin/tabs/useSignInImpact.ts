"use client";

import { useTranslations } from "next-intl";

/**
 * What a settings change means for people who sign in. Administrators losing
 * access stops it; for everyone else the count goes into the confirmation.
 */
export function useSignInImpact() {
  const login = useTranslations("Ui.Login");
  const t = useTranslations("Ui.Notifications");
  return ({ blocked, affected }: { blocked: number; affected: number }) => {
    const loss = affected ? login("impactOthers", { count: affected }) : null;
    return {
      refusal: blocked ? t("errors.administratorLockout") : null,
      loss,
      message: loss ?? login("impact", { count: 0 }),
      confirmation: loss && {
        title: login("impactTitle"),
        message: loss,
        confirmLabel: login("impactConfirm"),
      },
    };
  };
}
