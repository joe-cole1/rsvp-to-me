import type { AttemptOutcome } from "./notifications/types";
import { safeErrorFields } from "./logger";
/** Safe to surface through legacy action error handling: never contains provider data. */
export class EmailDeliveryError extends Error {
  constructor(public readonly outcome: AttemptOutcome) {
    super(
      outcome.status === "uncertain"
        ? "Email delivery could not be confirmed. Retrying may send a duplicate."
        : "Email could not be sent. Check the email provider configuration."
    );
    this.name = "EmailDeliveryError";
  }
}

export class ProviderHttpError extends Error {
  constructor(public readonly status: number) {
    super("Provider request failed");
  }
}

export function deliveryErrorFields(error: unknown) {
  const fields = safeErrorFields(error);
  try {
    if (error instanceof ProviderHttpError) return { ...fields, httpStatus: error.status };
    if (error instanceof EmailDeliveryError) {
      const { status, reason } = error.outcome;
      return {
        ...fields,
        outcome: status === "uncertain" ? ("uncertain" as const) : ("failed" as const),
        reason:
          reason === "unavailable" || reason === "rejected" || reason === "unconfirmed"
            ? reason
            : undefined,
      };
    }
  } catch {
    /* Hostile properties are not diagnostics. */
  }
  return fields;
}
