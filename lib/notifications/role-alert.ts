import "server-only";
import { logSafe } from "@/lib/logger";

// Loaded on demand: the alert module depends on account and delivery code that also calls this.
export function alertAdminRole(kind: "grant" | "revoke") {
  void import("./system-alerts")
    .then((m) => m.dispatchSystemAlert(kind))
    .catch(logSafe("systemAlerts"));
}
