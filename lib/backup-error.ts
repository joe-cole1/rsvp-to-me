import { logger, safeErrorFields, type SafeErrorFields } from "./logger";

// Only the diagnostic projection crosses the manual/scheduled boundary.
// Never retain execFile's command, stdout, stderr or cause.
export class BackupError extends Error {
  readonly fields: SafeErrorFields;
  readonly exitCode?: number;
  readonly reason: "pg_dump" | "configuration" | "terminated";
  constructor(stage: "pg_dump" | "configuration", error: unknown) {
    super(
      stage === "configuration"
        ? "Invalid DATABASE_URL format for PostgreSQL backup."
        : "pg_dump failed"
    );
    this.fields = safeErrorFields(error);
    this.reason = stage;
    try {
      if (stage === "pg_dump" && error instanceof Error) {
        if ("killed" in error && error.killed === true) this.reason = "terminated";
        const code = "code" in error ? error.code : undefined;
        if (typeof code === "number" && Number.isInteger(code) && code >= 1 && code <= 255)
          this.exitCode = code;
      }
    } catch {
      /* Keep the original stage if optional subprocess properties cannot be read. */
    }
  }
}

function backupFields(error: unknown) {
  try {
    if (error instanceof BackupError) {
      const { fields, reason, exitCode } = error;
      return { ...fields, reason, exitCode };
    }
  } catch {
    /* A revoked proxy has no usable subprocess details. */
  }
  return { ...safeErrorFields(error), reason: "operation" as const };
}

export function logBackupFailure(phase: "manual" | "scheduled", error: unknown) {
  logger.error("backup.failed", { phase, ...backupFields(error) });
}
