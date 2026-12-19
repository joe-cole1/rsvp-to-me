import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPersonalAppriseBody } from "@/lib/notifications/personal-apprise-body";
import type { NotificationMessage } from "@/lib/notifications/types";

const event = {
  id: "event",
  title: "Garden Brunch",
  slug: "brunch-slug",
  visibility: "PUBLIC" as const,
  passwordHash: null,
  status: "PUBLISHED" as const,
  rsvpEnabled: true,
  startAt: new Date("2099-05-01T12:00:00Z"),
  hostAlertsEnabled: true,
};
type PrivateEvent = Omit<typeof event, "visibility"> & { visibility: "PRIVATE" };
// Bodies name the live event, never the copy the message was queued with.
const queued = { eventTitle: "Stale title", eventSlug: "stale-slug" };
const alert = {
  ...queued,
  guestName: "Ada Lovelace",
  status: "GOING" as const,
  plusOneCount: 2,
  note: `  ${"n".repeat(61)} `,
  goingCount: 4,
  maybeCount: 1,
  noCount: 0,
};
const messages: Record<string, NotificationMessage> = {
  alert: { kind: "host_alert", id: "1", options: alert },
  plainAlert: {
    kind: "host_alert",
    id: "2",
    options: { ...alert, status: "NO", plusOneCount: 0, note: null },
  },
  confirmation: {
    kind: "confirmation",
    id: "3",
    options: {
      ...queued,
      guestName: "Ada Lovelace",
      status: "GOING",
      startAt: event.startAt,
      editToken: "edit-token",
    },
  },
  approved: {
    kind: "approval",
    id: "4",
    options: { ...queued, guestName: "Ada Lovelace", approved: true, message: "Use the side door" },
  },
  declined: {
    kind: "approval",
    id: "5",
    options: { ...queued, guestName: "Ada Lovelace", approved: false },
  },
  update: {
    kind: "event_update",
    id: "6",
    ...queued,
    hostName: null,
    body: "The long email copy",
    smsBody: "The short copy",
  },
  reminder: {
    kind: "event_update",
    id: "7",
    ...queued,
    hostName: null,
    operation: "reminders",
    body: "Starts tomorrow",
  },
  verification: { kind: "connection_verification", id: "8", code: "012345" },
};

async function renderAll(tier: "private" | "shared", live: typeof event | PrivateEvent = event) {
  const bodies: Record<string, string | undefined> = {};
  for (const [name, message] of Object.entries(messages))
    bodies[name] = (await renderPersonalAppriseBody(message, "en-US", tier, live))?.body;
  return bodies;
}

beforeEach(() => vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://rsvp.test"));
afterEach(() => vi.unstubAllEnvs());

describe("personal Apprise bodies", () => {
  it("gives a private destination the full message", async () => {
    expect(await renderAll("private")).toMatchInlineSnapshot(`
      {
        "alert": "Ada Lovelace for Garden Brunch. "nnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn…"
      Going +2 — Going: 4, Maybe: 1, Can't go: 0
      https://rsvp.test/e/brunch-slug#guests
      https://rsvp.test/dashboard",
        "approved": "Ada Lovelace, your RSVP for Garden Brunch was approved ✓. Message from host: "Use the side door"",
        "confirmation": "Ada Lovelace, your RSVP for Garden Brunch is confirmed! Update your RSVP: https://rsvp.test/e/brunch-slug/rsvp?token=edit-token
      Manage notifications for this event: https://rsvp.test/e/brunch-slug/notifications?token=edit-token",
        "declined": "Ada Lovelace, your RSVP for Garden Brunch was declined.",
        "plainAlert": "Ada Lovelace for Garden Brunch.
      Cant Go — Going: 4, Maybe: 1, Can't go: 0
      https://rsvp.test/e/brunch-slug#guests
      https://rsvp.test/dashboard",
        "reminder": "Garden Brunch: Starts tomorrow https://rsvp.test/e/brunch-slug",
        "update": "Garden Brunch: The short copy https://rsvp.test/e/brunch-slug",
        "verification": undefined,
      }
    `);
  });

  it("gives a shared destination the public title and counts only", async () => {
    expect(await renderAll("shared")).toMatchInlineSnapshot(`
      {
        "alert": "Garden Brunch
      Going +2 — Going: 4, Maybe: 1, Can't go: 0
      https://rsvp.test/dashboard",
        "approved": "Your RSVP status for Garden Brunch changed. Open your dashboard to check it.
      https://rsvp.test/dashboard",
        "confirmation": "Your RSVP for Garden Brunch is confirmed. Open your dashboard to view or change it.
      https://rsvp.test/dashboard",
        "declined": "Your RSVP status for Garden Brunch changed. Open your dashboard to check it.
      https://rsvp.test/dashboard",
        "plainAlert": "Garden Brunch
      Cant Go — Going: 4, Maybe: 1, Can't go: 0
      https://rsvp.test/dashboard",
        "reminder": "Reminder for Garden Brunch. Open your dashboard for event details.
      https://rsvp.test/dashboard",
        "update": "Garden Brunch has a new update. Open your dashboard to read it.
      https://rsvp.test/dashboard",
        "verification": undefined,
      }
    `);
  });

  it("names nothing on a shared destination when the event is private", async () => {
    expect(await renderAll("shared", { ...event, visibility: "PRIVATE" })).toMatchInlineSnapshot(`
      {
        "alert": "You have a new RSVP. Open your dashboard.
      https://rsvp.test/dashboard",
        "approved": "Your RSVP status changed. Open your dashboard to check it.
      https://rsvp.test/dashboard",
        "confirmation": "Your RSVP is confirmed. Open your dashboard to view or change it.
      https://rsvp.test/dashboard",
        "declined": "Your RSVP status changed. Open your dashboard to check it.
      https://rsvp.test/dashboard",
        "plainAlert": "You have a new RSVP. Open your dashboard.
      https://rsvp.test/dashboard",
        "reminder": "You have an upcoming event reminder. Open your dashboard for details.
      https://rsvp.test/dashboard",
        "update": "An event you follow has a new update. Open your dashboard to read it.
      https://rsvp.test/dashboard",
        "verification": undefined,
      }
    `);
  });

  it("sends nothing shared when the rendered text looks like a private link", async () => {
    const bodies = await renderAll("shared", { ...event, title: "Reply at /rsvp now" });
    expect(Object.values(bodies).filter(Boolean)).toEqual([]);
  });
});

it.each(["en-US", "de-DE", "es-ES", "nl-NL"] as const)(
  "projects localized headings and severity in %s",
  async (locale) => {
    for (const [kind, type] of Object.entries({
      alert: "info",
      confirmation: "success",
      approved: "success",
      declined: "warning",
      update: "info",
      reminder: "info",
    })) {
      const result = await renderPersonalAppriseBody(messages[kind], locale, "private", event);
      expect(result?.title).toContain(event.title);
      expect(result?.type).toBe(type);
      const shared = await renderPersonalAppriseBody(messages[kind], locale, "shared", {
        ...event,
        visibility: "PRIVATE",
      });
      expect(shared?.title).toBe("RSVP to Me");
      expect(shared?.body).not.toContain(event.title);
    }
  }
);
