// #962: an SMS reply about one event uses that event's language below the
// sender's saved language; other replies use the saved language or site default.
import { beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { updateGuestRsvp } from "@/lib/rsvp-service";
import { getTranslator } from "@/i18n/server";
import { POST } from "@/app/api/webhooks/twilio/route";
vi.mock("@/lib/db", () => ({
  db: {
    $queryRaw: vi.fn(),
    user: { findUnique: vi.fn() },
    invitation: { findMany: vi.fn() },
    rSVP: { findUnique: vi.fn() },
    event: { findMany: vi.fn() },
    systemConfig: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/sms", () => ({ resolveTwilioAuthToken: async () => "fixture-token" }));
vi.mock("@/lib/rsvp-service", () => ({ updateGuestRsvp: vi.fn() }));
vi.mock("@/lib/session-user", () => ({ getSessionUser: async () => null }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

function request(body: string) {
  const url = "http://localhost:3000/api/webhooks/twilio";
  const params = new URLSearchParams({ From: "+15551234567", Body: body });
  const canonical = [...params.keys()].sort().reduce((s, k) => s + k + params.get(k), url);
  const signature = crypto.createHmac("sha1", "fixture-token").update(canonical).digest("base64");
  return new NextRequest(url, {
    method: "POST",
    headers: { "x-twilio-signature": signature },
    body: params.toString(),
  });
}
const reply = async (body = "YES") => (await (await POST(request(body))).text()).trim();
const xml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(db.$queryRaw).mockResolvedValue([{ id: "inv" }] as never);
  vi.mocked(db.user.findUnique).mockResolvedValue(null);
  vi.mocked(db.invitation.findMany).mockResolvedValue([
    {
      id: "inv",
      eventId: "event",
      rsvpId: "rsvp",
      sentTo: "5551234567",
      event: { title: "Party", slug: "party", rsvpEnabled: true },
    },
  ] as never);
  vi.mocked(db.rSVP.findUnique).mockResolvedValue({
    editToken: "token",
    eventId: "event",
    contacts: [{ channel: "sms", destination: "+15551234567" }],
    guestPhone: "+15551234567",
    status: "INVITED",
    responded: false,
  } as never);
  vi.mocked(db.event.findMany).mockResolvedValue([{ id: "event", uiLocale: "de-DE" }] as never);
  vi.mocked(db.systemConfig.findUnique).mockResolvedValue({ value: "es-ES" } as never);
  vi.mocked(updateGuestRsvp).mockResolvedValue({ success: true, rsvpId: "rsvp", slug: "party" });
});

async function confirmed(locale: "de-DE" | "nl-NL") {
  const t = await getTranslator(locale);
  return t("Sms.webhook.confirmed", {
    status: t("Sms.webhook.status.GOING"),
    eventTitle: "Party",
    editUrl: "http://localhost:3000/e/party/rsvp?token=token",
  });
}

describe("#962 SMS reply language", () => {
  it("confirms a single-event reply in the event's language", async () => {
    expect(await reply()).toContain(xml(await confirmed("de-DE")));
  });

  it("keeps the sender's saved language ahead of the event's", async () => {
    vi.mocked(db.user.findUnique).mockResolvedValue({ preferredLocale: "nl-NL" } as never);
    expect(await reply()).toContain(xml(await confirmed("nl-NL")));
  });

  it("answers an unrecognized command in the site default", async () => {
    const t = await getTranslator("es-ES");
    expect(await reply("HELLO")).toContain(xml(t("Sms.webhook.invalid")));
  });
});
