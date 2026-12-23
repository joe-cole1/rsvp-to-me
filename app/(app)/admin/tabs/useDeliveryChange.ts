"use client";

import { useTranslations } from "next-intl";
import { configureGateway, previewDelivery } from "@/app/actions/gateways";
import type { useConfirm } from "@/components/ui/ConfirmDialog";

export type DeliveryConfirmation = { title: string; confirmLabel: string; message?: string };

// Preview and submit the identical operation. A stale revision is never
// retried automatically, even when an earlier preview showed zero impact.
export function useDeliveryChange(confirm: ReturnType<typeof useConfirm>["confirm"]) {
  const login = useTranslations("Ui.Login");
  const t = useTranslations("Ui.Notifications");
  return async (
    operation: object,
    fail: (message: string) => void,
    confirmation?: DeliveryConfirmation
  ) => {
    try {
      const preview = await previewDelivery(operation);
      if (preview.error) return fail(t(`errors.${preview.error}`));
      const message = login("impact", { count: preview.blocked });
      if (preview.blocked) return fail(message);
      if (
        confirmation &&
        !(await confirm({ ...confirmation, message: confirmation.message ?? message }))
      )
        return;
      const saved = await configureGateway(operation, preview.revision);
      if (saved.ok) return preview;
      return fail(t(`errors.${saved.error}`));
    } catch {
      // Never expose provider or network errors in the admin UI.
    }
    fail(t("errors.saveFailed"));
  };
}
