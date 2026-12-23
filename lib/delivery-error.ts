import type { AttemptOutcome } from "./notifications/types";
import type { EmailDiagnosticReason } from "./delivery-diagnostics";
import { safeErrorFields } from "./logger";
/** Safe to surface through legacy action error handling: never contains provider data. */
export class EmailDeliveryError extends Error {
  constructor(
    public readonly outcome: AttemptOutcome,
    /** Which step failed, when the transport knows. A category, never provider text. */
    public readonly category?: EmailDiagnosticReason
  ) {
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

/** The loggable part of an unsuccessful outcome. */
export function outcomeFields(outcome: AttemptOutcome, category?: EmailDiagnosticReason) {
  const { status } = outcome;
  const reason = category ?? outcome.reason;
  return {
    outcome: status === "uncertain" ? ("uncertain" as const) : ("failed" as const),
    reason:
      reason === "unavailable" ||
      reason === "rejected" ||
      reason === "unconfirmed" ||
      reason === "authentication" ||
      reason === "connection" ||
      reason === "tls" ||
      reason === "timeout"
        ? reason
        : undefined,
  };
}

export function deliveryErrorFields(error: unknown) {
  const fields = safeErrorFields(error);
  try {
    if (error instanceof ProviderHttpError) return { ...fields, httpStatus: error.status };
    if (error instanceof EmailDeliveryError)
      return { ...fields, ...outcomeFields(error.outcome, error.category) };
  } catch {
    /* Hostile properties are not diagnostics. */
  }
  return fields;
}
