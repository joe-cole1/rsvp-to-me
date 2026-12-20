import { cache } from "react";
import { headers } from "next/headers";
import { db } from "@/lib/db";
import { logger, safeErrorFields } from "@/lib/logger";
import { isLocale, type Locale } from "./config";
import { getInstallationLocale } from "./installation";
import { decodeEventSlugHeader, EVENT_SLUG_HEADER } from "./event-slug-header";

/** An event's own supported language, or null when it follows the site default. */
function eventLocale(event: { uiLocale?: string | null } | null | undefined): Locale | null {
  return isLocale(event?.uiLocale) ? event.uiLocale : null;
}

/**
 * The language of the event page being requested, for visitors with no account
 * or browser choice. Events that answer "not found" (missing, draft, or cancelled) do
 * not reveal their setting. Any failure falls back to the site default.
 */
export const getRequestEventLocale = cache(async (): Promise<Locale | null> => {
  let slug: string | null;
  try {
    slug = decodeEventSlugHeader((await headers()).get(EVENT_SLUG_HEADER));
  } catch {
    return null; // Not in a request (or a test without one): no event applies.
  }
  if (!slug) return null;
  try {
    const event = await db.event.findUnique({
      where: { slug },
      select: { uiLocale: true, status: true },
    });
    return event && event.status !== "CANCELLED" && event.status !== "DRAFT"
      ? eventLocale(event)
      : null;
  } catch (error) {
    // Using the site default. The raw error can hold personal data (#981).
    logger.warn("i18n.locale_fallback", { source: "event", ...safeErrorFields(error) });
    return null;
  }
});

async function loadEventLocales(ids: string[]) {
  if (!ids.length) return [];
  try {
    return await db.event.findMany({
      where: { id: { in: ids } },
      select: { id: true, uiLocale: true },
    });
  } catch (error) {
    logger.warn("i18n.locale_fallback", { source: "events", ...safeErrorFields(error) });
    return [];
  }
}

/**
 * Fallback languages for messages about events, for recipients with no saved
 * language: each event's own language, otherwise the site default.
 */
export async function eventFallbackLocales(
  eventIds: Iterable<string | null | undefined>
): Promise<(eventId: string | null | undefined) => Locale> {
  const ids = [...new Set([...eventIds].filter((id): id is string => !!id))];
  const [siteLocale, events] = await Promise.all([getInstallationLocale(), loadEventLocales(ids)]);
  const byEvent = new Map<string, Locale>();
  for (const event of events) {
    const locale = eventLocale(event);
    if (locale) byEvent.set(event.id, locale);
  }
  return (eventId) => (eventId ? byEvent.get(eventId) : undefined) ?? siteLocale;
}

/** The fallback language for messages about one event. */
export async function getEventFallbackLocale(eventId: string): Promise<Locale> {
  return (await eventFallbackLocales([eventId]))(eventId);
}
