import "server-only";
import { db } from "@/lib/db";
import { resolveLocale } from "@/i18n/config";
import { getInstallationLocale } from "@/i18n/installation";
import { getTranslator } from "@/i18n/server";
import type { AppriseDetail } from "@/lib/apprise/transport";
import type { AttemptOutcome } from "./types";
import { logger } from "@/lib/logger";

export const FAILURE_NOTICE_THRESHOLD = 5;
type Endpoint = { id: string; generation: number; userId: string };

export async function verifiedOwnerEmail(userId: string) {
  const proof = await db.accountLoginIdentity.findFirst({
    where: {
      channel: "email",
      revokedAt: null,
      method: {
        userId,
        service: "email",
        revokedAt: null,
        verifiedAt: { not: null },
        user: { deletedAt: null, deletionScheduledAt: null },
      },
    },
    select: {
      destination: true,
      method: { select: { user: { select: { email: true, preferredLocale: true } } } },
    },
  });
  const owner = proof?.method.user;
  return owner?.email && owner.email === proof?.destination
    ? { email: owner.email, preferredLocale: owner.preferredLocale }
    : null;
}

export async function recordHealth(
  endpoint: Endpoint,
  outcome: AttemptOutcome,
  detail?: AppriseDetail
) {
  const accepted = outcome.status === "accepted";
  if (!accepted && !(outcome.status === "uncertain" && detail === "provider_failed")) return;
  // UPDATE RETURNING makes the threshold transition a single claim, including
  // across application replicas. Never retry an uncertain email submission.
  const [row] = await db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL statement_timeout = '1000ms'`;
      return tx.notificationConnection.updateManyAndReturn({
        where: {
          id: endpoint.id,
          userId: endpoint.userId,
          generation: endpoint.generation,
          channel: "apprise",
          status: "ACTIVE",
          revokedAt: null,
          verifiedAt: { not: null },
        },
        data: accepted
          ? { lastSuccessAt: new Date(), consecutiveFailures: 0 }
          : { lastFailureAt: new Date(), consecutiveFailures: { increment: 1 } },
        select: { consecutiveFailures: true },
      });
    },
    { timeout: 2000, maxWait: 1000 }
  );
  if (row?.consecutiveFailures !== FAILURE_NOTICE_THRESHOLD) return;
  const owner = await verifiedOwnerEmail(endpoint.userId);
  if (!owner) return;
  const t = await getTranslator(
    resolveLocale(owner.preferredLocale, await getInstallationLocale())
  );
  const text = t("Notifications.healthBody", { count: FAILURE_NOTICE_THRESHOLD });
  const { sendRenderedEmail } = await import("@/lib/email");
  await sendRenderedEmail(
    {
      to: owner.email,
      subject: t("Notifications.healthSubject"),
      text,
      html: "<p>" + text + "</p>",
    },
    "account"
  );
}
export function trackHealth(endpoint: Endpoint, outcome: AttemptOutcome, detail?: AppriseDetail) {
  void recordHealth(endpoint, outcome, detail).catch(() =>
    logger.warn("notifications.health_update_failed")
  );
}
