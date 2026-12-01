import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AttemptOutcome } from "./notifications/types";

const KEY = "email:{diagnostics:v1}";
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

// Give each payload its own deadline and evict excess rows across all app processes.
const STORE_ATTEMPT = `
  redis.call("SET", KEYS[2], ARGV[3], "PXAT", ARGV[4])
  redis.call("ZADD", KEYS[1], ARGV[1], ARGV[2])
  redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", ARGV[5])
  local extra = -tonumber(ARGV[6]) - 1
  local removed = redis.call("ZRANGE", KEYS[1], 0, extra)
  redis.call("ZREMRANGEBYRANK", KEYS[1], 0, extra)
  for _, id in ipairs(removed) do
    redis.call("DEL", KEYS[1] .. ":" .. id)
  end
  redis.call("PEXPIREAT", KEYS[1], ARGV[4], "NX")
  redis.call("PEXPIREAT", KEYS[1], ARGV[4], "GT")
  return 1
`;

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
    const at = Date.now();
    const entry: EmailDiagnostic = {
      id: randomUUID(),
      at,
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
      client.eval(STORE_ATTEMPT, {
        keys: [KEY, `${KEY}:${entry.id}`],
        arguments: [
          String(at),
          entry.id,
          JSON.stringify(entry),
          String(at + TTL_SECONDS * 1000),
          String(at - TTL_SECONDS * 1000),
          String(LIMIT),
        ],
      })
    ).catch(() => {
      // Diagnostics are optional and must never change the delivery outcome.
    });
  };
}

export async function recentEmailDiagnostics(): Promise<EmailDiagnosticHistory> {
  try {
    const rows = await withRedis(async (client) => {
      const ids = await client.zRange(KEY, 0, LIMIT - 1, { REV: true });
      return ids.length ? client.mGet(ids.map((id) => `${KEY}:${id}`)) : [];
    });
    if (!rows) return { available: false };
    const cutoff = Date.now() - TTL_SECONDS * 1000;
    const entries = rows.flatMap((row) => {
      try {
        const entry = row === null ? null : entrySchema.safeParse(JSON.parse(row));
        return entry?.success && entry.data.at > cutoff && entry.data.at <= Date.now()
          ? [entry.data]
          : [];
      } catch {
        return [];
      }
    });
    return { available: true, entries };
  } catch {
    return { available: false };
  }
}
