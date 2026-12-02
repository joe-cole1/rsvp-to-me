import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { rateLimit } from "@/lib/rateLimit";
import { buildAccountExport } from "@/lib/account-export";
import { logger } from "@/lib/logger";
import { withRequestLogging } from "@/lib/request-logging";

// #346: a signed-in user downloads their own account data as JSON. Only the
// session's own account is ever read; nothing in the request selects a user.

const RATE_LIMIT = 5;
const RATE_WINDOW_SECONDS = 60 * 60;
const NO_STORE = { "Cache-Control": "private, no-store" };

function fail(status: number, error: string, retryAfter?: number) {
  return NextResponse.json(retryAfter != null ? { error, retryAfter } : { error }, {
    status,
    headers: retryAfter != null ? { ...NO_STORE, "Retry-After": String(retryAfter) } : NO_STORE,
  });
}

async function handleGet() {
  const session = await getSession();
  if (!session) return fail(401, "unauthorized");

  const limit = await rateLimit(
    `account-export:${session.userId}`,
    RATE_LIMIT,
    RATE_WINDOW_SECONDS
  );
  if (!limit.success) {
    const retryAfter = Math.max(1, Math.ceil((limit.reset.getTime() - Date.now()) / 1000));
    return fail(429, "rate_limited", retryAfter);
  }

  const data = await buildAccountExport(session.userId);
  if (!data) return fail(404, "not_found");

  logger.info("account.export", { userId: session.userId });

  const date = data.exportedAt.slice(0, 10);
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: {
      ...NO_STORE,
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="rsvp-to-me-account-${date}.json"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export const GET = withRequestLogging("/api/account/export", handleGet);
