import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "./db";
import type { AttemptOutcome } from "./notifications/types";

// #991 / #994: PostgreSQL-backed delivery diagnostics with closed Zod allowlists.
const LIMIT = 200;
const RETENTION_HOURS = 24;

export const deliveryChannelSchema = z.enum(["email", "telegram", "signal", "sms", "apprise"]);
export const deliveryProviderSchema = z.enum([
  "smtp",
  "cloudflare",
  "cloudflare_api",
  "apprise",
  "twilio",
]);
const deliveryCategorySchema = z.enum([
  "account",
  "verification",
  "invitation",
  "event",
  "admin_test",
  "system_alerts",
  "endpoint_test",
  "host_test",
]);
const deliveryOutcomeSchema = z.enum(["accepted", "failed", "uncertain", "partial", "skipped"]);
const deliveryReasonSchema = z.enum([
  "rejected",
  "provider_failed",
  "malformed_ack",
  "throttled",
  "unconfirmed",
  "authentication",
  "connection",
  "tls",
  "timeout",
  "country_code",
]);

const entrySchema = z.object({
  id: z.uuid(),
  at: z.number().int().nonnegative(),
  elapsedMs: z.number().int().nonnegative(),
  channel: deliveryChannelSchema.default("email"),
  provider: deliveryProviderSchema,
  category: deliveryCategorySchema,
  outcome: deliveryOutcomeSchema,
  reason: deliveryReasonSchema.optional(),
});

export type DeliveryDiagnosticChannel = z.infer<typeof deliveryChannelSchema>;
type DeliveryDiagnosticProvider = z.infer<typeof deliveryProviderSchema>;
export type DeliveryDiagnosticCategory = z.infer<typeof deliveryCategorySchema>;
type DeliveryDiagnosticReason = z.infer<typeof deliveryReasonSchema>;

export type DeliveryDiagnostic = z.infer<typeof entrySchema>;
export type DeliveryDiagnosticHistory =
  { available: true; entries: DeliveryDiagnostic[] } | { available: false };
export type EmailDiagnostic = Omit<DeliveryDiagnostic, "channel">;
export type EmailDiagnosticCategory = DeliveryDiagnosticCategory;
export type EmailDiagnosticReason = DeliveryDiagnosticReason;
export type EmailDiagnosticHistory =
  { available: true; entries: EmailDiagnostic[] } | { available: false };

function recordDiagnosticFireAndForget(raw: DeliveryDiagnostic): void {
  const parsed = entrySchema.safeParse(raw);
  if (!parsed.success) return;
  const entry = parsed.data;

  // Bounded transaction timeouts release the pooled connection quickly if the
  // database is slow or locked; failures never alter a delivery outcome.
  void (async () => {
    await db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL statement_timeout = '750ms'`;
        await tx.$executeRaw`SET LOCAL lock_timeout = '250ms'`;
        await tx.deliveryDiagnostic.create({
          data: {
            id: entry.id,
            at: new Date(entry.at),
            elapsedMs: entry.elapsedMs,
            channel: entry.channel,
            provider: entry.provider,
            category: entry.category,
            outcome: entry.outcome,
            reason: entry.reason ?? null,
          },
        });
      },
      { maxWait: 250, timeout: 1000 }
    );
  })().catch(() => {
    // Diagnostics are optional and must never change the delivery outcome.
  });
}

export function startDeliveryDiagnostic(
  channel: DeliveryDiagnosticChannel,
  category: DeliveryDiagnosticCategory,
  provider: DeliveryDiagnosticProvider
) {
  const started = performance.now();
  return (results: readonly AttemptOutcome[], reason?: DeliveryDiagnosticReason) => {
    const statuses = new Set(
      results.map(({ status }) => status).filter((status) => status !== "skipped")
    );
    const [first] = statuses;
    if (!first) return;
    const outcome = statuses.size > 1 ? "partial" : first;
    recordDiagnosticFireAndForget({
      id: randomUUID(),
      at: Date.now(),
      elapsedMs: Math.max(0, Math.round(performance.now() - started)),
      channel,
      provider,
      category,
      outcome,
      reason: statuses.has("uncertain")
        ? (reason ?? "unconfirmed")
        : statuses.has("failed")
          ? (reason ?? "rejected")
          : undefined,
    });
  };
}

/** Texts that were never attempted because a number has no country code: one row per batch. */
export function recordMissingCountryCode(category: DeliveryDiagnosticCategory) {
  recordDiagnosticFireAndForget({
    id: randomUUID(),
    at: Date.now(),
    elapsedMs: 0,
    channel: "sms",
    provider: "apprise",
    category,
    outcome: "skipped",
    reason: "country_code",
  });
}

export function startEmailDiagnostic(
  category: EmailDiagnosticCategory,
  provider: DeliveryDiagnosticProvider
) {
  return startDeliveryDiagnostic("email", category, provider);
}

interface RawDiagnosticRow {
  id: string;
  at: Date;
  elapsedMs: number;
  channel: string;
  provider: string;
  category: string;
  outcome: string;
  reason: string | null;
}

export async function recentDeliveryDiagnostics(
  channel?: DeliveryDiagnosticChannel,
  client: Pick<typeof db, "$queryRaw"> = db
): Promise<{ available: true; entries: DeliveryDiagnostic[] } | { available: false }> {
  try {
    // @prisma/adapter-pg rewrites TIMESTAMPTZ offsets to +00:00, so project
    // `at` to UTC in SQL (`AT TIME ZONE 'UTC'`) for non-UTC session zones.
    const rows = channel
      ? await client.$queryRaw<RawDiagnosticRow[]>`
          SELECT id, (at AT TIME ZONE 'UTC') AS at, "elapsedMs", channel, provider, category, outcome, reason
          FROM "DeliveryDiagnostic"
          WHERE at > CURRENT_TIMESTAMP - INTERVAL '24 hours'
            AND channel = ${channel}
          ORDER BY at DESC, id DESC
          LIMIT ${LIMIT}
        `
      : await client.$queryRaw<RawDiagnosticRow[]>`
          SELECT id, (at AT TIME ZONE 'UTC') AS at, "elapsedMs", channel, provider, category, outcome, reason
          FROM "DeliveryDiagnostic"
          WHERE at > CURRENT_TIMESTAMP - INTERVAL '24 hours'
          ORDER BY at DESC, id DESC
          LIMIT ${LIMIT}
        `;
    const entries = rows.flatMap((row) => {
      const parsed = entrySchema.safeParse({
        id: row.id,
        at: row.at instanceof Date ? row.at.getTime() : new Date(row.at).getTime(),
        elapsedMs: row.elapsedMs,
        channel: row.channel,
        provider: row.provider,
        category: row.category,
        outcome: row.outcome,
        reason: row.reason ?? undefined,
      });
      return parsed.success ? [parsed.data] : [];
    });
    return { available: true, entries };
  } catch {
    return { available: false };
  }
}

export async function recentEmailDiagnostics(): Promise<EmailDiagnosticHistory> {
  const history = await recentDeliveryDiagnostics("email");
  if (!history.available) return history;
  return {
    available: true,
    entries: history.entries.map((entry) => {
      const { channel: _channel, ...emailEntry } = entry;
      void _channel;
      return emailEntry;
    }),
  };
}

/**
 * Deletes rows older than 24 hours and anything beyond the newest 200 rows.
 */
export async function pruneDeliveryDiagnostics(): Promise<number> {
  const deleted = await db.$executeRaw`
    DELETE FROM "DeliveryDiagnostic"
    WHERE at <= CURRENT_TIMESTAMP - (${RETENTION_HOURS} * INTERVAL '1 hour')
       OR id NOT IN (
         SELECT id
         FROM "DeliveryDiagnostic"
         ORDER BY at DESC, id DESC
         LIMIT ${LIMIT}
       )
  `;
  return Number(deleted);
}
