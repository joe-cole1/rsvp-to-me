import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AttemptOutcome } from "./notifications/types";

// A capped list, newest first: at most LIMIT rows, and the key expires TTL after the
// latest attempt. Reads also drop rows older than TTL.
const KEY = "email:{diagnostics:v2}";
const LIMIT = 200;
const TTL_SECONDS = 86_400;
const REDIS_DEADLINE_MS = 750;
const entrySchema = z.object({
  id: z.uuid(),
  at: z.number().int().nonnegative(),
  elapsedMs: z.number().int().nonnegative(),
  category: z.enum(["account", "verification", "invitation", "event", "admin_test", "host_test"]),
  provider: z.enum(["smtp", "cloudflare", "cloudflare_api"]),
  outcome: z.enum(["accepted", "failed", "uncertain", "partial"]),
  reason: z
    .enum(["rejected", "unconfirmed", "authentication", "connection", "tls", "timeout"])
    .optional(),
});
export type EmailDiagnostic = z.infer<typeof entrySchema>;
export type EmailDiagnosticCategory = EmailDiagnostic["category"];
export type EmailDiagnosticReason = NonNullable<EmailDiagnostic["reason"]>;
export type EmailDiagnosticHistory =
  { available: true; entries: EmailDiagnostic[] } | { available: false };

async function withRedis<T>(
  operation: (
    client: NonNullable<ReturnType<typeof import("./redis").getReadyRedisClient>>
  ) => Promise<T>
): Promise<T | null> {
  const { getReadyRedisClient } = await import("./redis");
  const signal = AbortSignal.timeout(REDIS_DEADLINE_MS);
  const client = getReadyRedisClient()?.withCommandOptions({ abortSignal: signal });
  if (!client) return null;
  // Also bound response time for commands already written to the socket.
  return Promise.race([
    operation(client),
    new Promise<null>((resolve) =>
      signal.addEventListener("abort", () => resolve(null), { once: true })
    ),
  ]);
}

export function startEmailDiagnostic(
  category: EmailDiagnosticCategory,
  provider: EmailDiagnostic["provider"]
) {
  const started = performance.now();
  return (results: readonly AttemptOutcome[], reason?: EmailDiagnosticReason) => {
    const statuses = new Set(
      results.map(({ status }) => status).filter((status) => status !== "skipped")
    );
    const [first] = statuses;
    if (!first) return;
    const outcome = statuses.size > 1 ? "partial" : first;
    const entry: EmailDiagnostic = {
      id: randomUUID(),
      at: Date.now(),
      elapsedMs: Math.round(performance.now() - started),
      category,
      provider,
      outcome,
      reason: statuses.has("uncertain")
        ? (reason ?? "unconfirmed")
        : statuses.has("failed")
          ? (reason ?? "rejected")
          : undefined,
    };
    void withRedis((client) =>
      client
        .multi()
        .lPush(KEY, JSON.stringify(entry))
        .lTrim(KEY, 0, LIMIT - 1)
        .pExpire(KEY, TTL_SECONDS * 1000)
        .exec()
    ).catch(() => {
      // Diagnostics are optional and must never change the delivery outcome.
    });
  };
}

export async function recentEmailDiagnostics(): Promise<EmailDiagnosticHistory> {
  try {
    const rows = await withRedis((client) => client.lRange(KEY, 0, LIMIT - 1));
    if (!rows) return { available: false };
    const now = Date.now();
    const cutoff = now - TTL_SECONDS * 1000;
    const entries = rows.flatMap((row) => {
      try {
        const entry = entrySchema.safeParse(JSON.parse(row));
        return entry.success && entry.data.at > cutoff && entry.data.at <= now ? [entry.data] : [];
      } catch {
        return [];
      }
    });
    return { available: true, entries };
  } catch {
    return { available: false };
  }
}
