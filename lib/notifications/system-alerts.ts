import "server-only";
import { db } from "@/lib/db";
import { getFreshSystemConfigMap } from "@/lib/config";
import { resolveLocale, type Locale } from "@/i18n/config";
import { getInstallationLocale } from "@/i18n/installation";
import { getTranslator } from "@/i18n/server";
import { acquireCronLock } from "@/lib/cron-lock";
import { rateLimit } from "@/lib/rateLimit";
import { resolveAppriseConfig } from "@/lib/apprise/config";
import { getAppriseCapabilities } from "@/lib/apprise/capabilities";
import { sendAppriseNotificationWithSignal, type AppriseDetail } from "@/lib/apprise/client";
import { sendSystemEmail } from "@/lib/email";
import { startDeliveryDiagnostic } from "@/lib/delivery-diagnostics";
import { logSafe } from "@/lib/logger";
import {
  assertSharedPayloadSafe,
  getRecipientTier,
  projectAppriseTierPayload,
  projectPayloadFields,
} from "./channels";
import { defaultSettings, resolvePreference } from "./preferences";
import { verifiedOwnerEmail, trackHealth } from "./endpoint-health";
import { permits, decodeEndpoint } from "./push";
import { mentionSafe } from "./personal-apprise-body";
import { createTransportContext, unconfirmed } from "./transport";
import type { AttemptOutcome, TransportContext } from "./types";

// Accounts have no time zone setting, so alerts show a labelled UTC time.
function alertTime(at: Date, locale: Locale) {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "long",
    timeZone: "UTC",
  }).format(at);
}
const tabs = {
  backup: "backups",
  grant: "users",
  revoke: "users",
  degraded: "notifications",
} as const;
export type AlertKind = keyof typeof tabs;
const admins = { role: "ADMIN", deletedAt: null, deletionScheduledAt: null } as const;
async function routes(userId: string) {
  const [user, settings] = await Promise.all([
    db.user.findFirst({ where: { ...admins, id: userId }, select: { id: true } }),
    db.notificationSettings.findUnique({
      where: { id: "profile:" + userId },
      include: { categories: true },
    }),
  ]);
  return user && userId !== "system"
    ? resolvePreference("system_alerts", settings ?? defaultSettings()).channels
    : [];
}
const active = {
  status: "ACTIVE",
  channel: "apprise",
  verifiedAt: { not: null },
  revokedAt: null,
  selected: true,
} as const;
async function notifyAdmin(
  user: { id: string; preferredLocale: string | null },
  kind: AlertKind,
  at: Date,
  context: TransportContext
) {
  const userId = user.id;
  const channels = await routes(userId);
  const locale = resolveLocale(user.preferredLocale, await getInstallationLocale());
  const t = await getTranslator(locale);
  const title = t("Ui.Notifications.system_alerts");
  const data = {
    alert_kind: kind,
    occurred_at: alertTime(at, locale),
    summary: t(`Notifications.alert_${kind}`),
    admin_link: new URL(
      "/admin?tab=" + tabs[kind],
      process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"
    ).href,
  };
  const text = (p: Partial<typeof data>) =>
    [p.summary, p.occurred_at, p.admin_link].filter(Boolean).join("\n");
  async function email() {
    if (!channels.includes("email")) return;
    const owner = await verifiedOwnerEmail(userId);
    if (!owner) return;
    const body = text(projectPayloadFields("email", "system_alerts", data));
    const authorize = async () =>
      (await routes(userId)).includes("email") &&
      (await verifiedOwnerEmail(userId))?.email === owner?.email &&
      (await getFreshSystemConfigMap()).email_enabled !== "false";
    if (!(await authorize())) return;
    const html = body
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll("\n", "<br>");
    await sendSystemEmail(
      { to: owner.email, subject: title, text: body, html },
      { authorize, independent: kind === "degraded" }
    );
  }
  async function personal() {
    if (kind === "degraded" || !channels.includes("apprise")) return;
    const rows = await db.notificationConnection.findMany({
      where: { ...active, userId },
      select: { id: true, userId: true, generation: true },
    });
    await Promise.all(
      rows.map(async (endpoint) => {
        const finish = startDeliveryDiagnostic("apprise", "system_alerts", "apprise");
        let detail: AppriseDetail | undefined;
        const outcome = await context.run<AttemptOutcome>(async (signal) => {
          const [map, row, allowed] = await Promise.all([
            getFreshSystemConfigMap(),
            db.notificationConnection.findFirst({
              where: { ...endpoint, ...active, user: admins },
            }),
            routes(userId),
          ]);
          const api = await resolveAppriseConfig(map);
          const skip = { status: "skipped", reason: "unavailable" } as const;
          if (
            !row ||
            !allowed.includes("apprise") ||
            api.status !== "configured" ||
            !permits(map, "ADMIN", row.providerKey, row.endpointKind)
          )
            return skip;
          const urls = decodeEndpoint(row, api.url, map, "ADMIN");
          if (!urls || signal.aborted) return skip;
          const tier = getRecipientTier(row.providerKey);
          const body = mentionSafe(
            row.providerKey,
            text(projectAppriseTierPayload(tier, "system_alerts", data, false))
          );
          if (
            tier === "shared" &&
            !assertSharedPayloadSafe(title + "\n" + body, { isPublicTitle: false }).ok
          )
            return skip;
          return sendAppriseNotificationWithSignal(
            api,
            { urls, title, body, type: kind === "backup" ? "failure" : "info", format: "text" },
            signal,
            (value) => {
              detail = value;
            }
          );
        }, unconfirmed);
        finish([outcome], detail);
        trackHealth(endpoint, outcome, detail);
      })
    );
  }
  await Promise.all([
    email().catch(logSafe("systemAlerts")),
    personal().catch(logSafe("systemAlerts")),
  ]);
}
export async function dispatchSystemAlert(kind: AlertKind) {
  if (!(await rateLimit("system-alert:" + kind, 1, 3600)).success) return;
  const at = new Date();
  const users = await db.user.findMany({
    where: { ...admins, id: { not: "system" } },
    select: { id: true, preferredLocale: true },
  });
  const context = createTransportContext();
  for (const user of users)
    await notifyAdmin(user, kind, at, context).catch(logSafe("systemAlerts"));
}
export async function probeSystemAlerts() {
  // Keep the lease until expiry so replicas sample the same five-minute interval only once.
  if (!(await acquireCronLock("apprise_health_sample", 240))) return;
  const api = await resolveAppriseConfig(await getFreshSystemConfigMap());
  const key = "apprise-health-failures";
  if (api.status === "unconfigured" || (await getAppriseCapabilities(api, true)).ok) {
    await db.rateLimit.deleteMany({ where: { key } });
    return;
  }
  if (!(await rateLimit(key, 1, 3900)).success) await dispatchSystemAlert("degraded");
}
