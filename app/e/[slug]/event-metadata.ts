import "server-only";
import type { Metadata } from "next";
import { db } from "@/lib/db";
import { SITE_NAME, isEventTitlePublic } from "@/lib/event-social";

/**
 * "Guest list · Event | RSVP to Me". The event's title only appears where its link preview
 * would show it too (published, not private, no password); otherwise "Guest list | RSVP to Me".
 * Absolute, because the event layout's own title stops the root title template from
 * reaching this child route.
 *
 * This read is for the title only. Pages authorize from the read that supplies their content.
 */
export async function eventSubpageMetadata(slug: string, page: string): Promise<Metadata> {
  const event = await db.event.findUnique({
    where: { slug },
    select: { title: true, status: true, visibility: true, passwordHash: true },
  });
  const title = event && isEventTitlePublic(event) ? `${page} · ${event.title}` : page;
  return { title: { absolute: `${title} | ${SITE_NAME}` } };
}
