import type { Instrumentation } from "next";

// #342: server errors from pages, actions, routes and Proxy, tagged with the
// request ID Proxy or the API wrapper assigned.
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  const { logRequestError } = await import("./lib/request-logging");
  logRequestError(err, request, context);
};

export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NODE_ENV !== "test" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    const { logger, safeErrorFields } = await import("./lib/logger");
    // Creates recovery storage as the app user and honors ADMIN_RECOVERY.
    try {
      (await import("./lib/recovery/operator")).startRecovery();
    } catch {
      // startRecovery itself never throws; keep a failed import from stopping the scheduler.
      logger.warn("admin.recovery.unavailable", { reason: "startup" });
    }
    logger.info("scheduler.starting");
    try {
      const { startInProcessCron, stopInProcessCron } = await import("./lib/cron-scheduler");
      await startInProcessCron();

      const shutdown = () => {
        try {
          stopInProcessCron();
        } catch (err) {
          logger.error("scheduler.stop_failed", safeErrorFields(err));
        }
        // Next.js owns termination and drains in-flight requests before exiting.
      };

      process.once("SIGTERM", shutdown);
      process.once("SIGINT", shutdown);
    } catch (err) {
      logger.error("scheduler.start_failed", safeErrorFields(err));
    }
  }
}
