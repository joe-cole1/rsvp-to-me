"use client";

import { useTranslations } from "next-intl";
import { configureGateway, previewDelivery } from "@/app/actions/gateways";
import type { useConfirm } from "@/components/ui/ConfirmDialog";
import { useSignInImpact } from "./useSignInImpact";

export type DeliveryConfirmation = { title: string; confirmLabel: string; message?: string };

// Preview and submit the identical operation. A stale revision is never
// retried automatically, even when an earlier preview showed zero impact.
export function useDeliveryChange(confirm: ReturnType<typeof useConfirm>["confirm"]) {
  const impactOf = useSignInImpact();
  const t = useTranslations("Ui.Notifications");
  return async (
    operation: object,
    fail: (message: string) => void,
    confirmation?: DeliveryConfirmation
  ) => {
    try {
      const preview = await previewDelivery(operation);
      if (preview.error) return fail(t(`errors.${preview.error}`));
      const impact = impactOf(preview);
      if (impact.refusal) return fail(impact.refusal);
      const question = confirmation
        ? {
            ...confirmation,
            message: confirmation.message
              ? [confirmation.message, impact.loss].filter(Boolean).join(" ")
              : impact.message,
          }
        : impact.confirmation;
      if (question && !(await confirm({ ...question }))) return;
      const saved = await configureGateway(operation, preview.revision);
      if (saved.ok) return preview;
      return fail(t(`errors.${saved.error}`));
    } catch {
      // Never expose provider or network errors in the admin UI.
    }
    fail(t("errors.saveFailed"));
  };
}
