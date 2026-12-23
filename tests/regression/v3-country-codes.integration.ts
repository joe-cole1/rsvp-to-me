// Root cause (v3.0.0 audit F-07): forms accepted phone numbers without a country
// code, but texts are only sent to numbers that have one, so those guests were
// skipped without a word. New numbers now need the code. Guests saved with an old
// number stay on the list, editable, and found at the door by that number.
import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db, truncateAll } from "@/tests/integration/helpers/db";
import en from "@/messages/en-US.json";

const m = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: m.session }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { addWalkIn } from "@/app/actions/event/checkins";
import { addRSVP, updateRSVP, updateRsvpAsHost } from "@/app/actions/event/rsvp";
import { previewGuestInvitations, sendGuestInvitations } from "@/app/actions/event/invites";
import { createSmsNotificationAdapter } from "@/lib/sms";
import { createTransportContext } from "@/lib/notifications/transport";
import { dispatchNotification } from "@/lib/notifications/dispatch";
import { recentDeliveryDiagnostics } from "@/lib/delivery-diagnostics";

const needsCode = en.Ui.Common.phoneCountryCode;
const old = "5550001111";
let eventId = "";
let rsvp: { id: string; editToken: string };

beforeEach(async () => {
  await truncateAll();
  vi.stubEnv("TURNSTILE_SITE_KEY", "");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "");
  vi.stubEnv("SMS_PROVIDER", "apprise");
  vi.stubEnv("APPRISE_API_URL", "http://apprise:8000");
  vi.stubEnv("APPRISE_SMS_URL", "msgbird://" + "a".repeat(25) + "/+15559999999");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ error: null, details: [] }))
  );
  const host = await db.user.create({
    data: { name: "Host", email: "host@example.test", role: "HOST" },
  });
  m.session.mockResolvedValue({ userId: host.id, email: host.email, role: host.role });
  eventId = (
    await db.event.create({
      data: {
        title: "Party",
        slug: "country-codes",
        hostId: host.id,
        startAt: new Date("2099-01-01T12:00:00Z"),
        status: "PUBLISHED",
      },
    })
  ).id;
  rsvp = await db.rSVP.create({
    data: {
      eventId,
      guestName: "Ada",
      guestPhone: old,
      status: "GOING",
      responded: true,
      contacts: { create: { channel: "sms", destination: old } },
    },
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("checks in an old number at the door but asks for the code on a new one", async () => {
  const walkIn = { eventId, guestName: "Ada", totalPartySize: 1 };
  expect(await addWalkIn({ ...walkIn, guestPhone: "(555) 000-1111" })).toMatchObject({
    success: true,
    kind: "existing",
    rsvpId: rsvp.id,
  });
  expect(await addWalkIn({ ...walkIn, guestPhone: "555 000 2222" })).toEqual({
    success: false,
    error: needsCode,
  });
  expect(await db.rSVP.count()).toBe(1);
  expect(await addWalkIn({ ...walkIn, guestPhone: "+1 555 000 2222" })).toMatchObject({
    kind: "created",
    rsvp: { guestPhone: "+15550002222" },
  });
});
it("keeps a guest with an old number editable by the host and by their link", async () => {
  const change = { guestName: "Ada L.", status: "MAYBE", plusOneCount: 0 };
  expect(await updateRsvpAsHost(rsvp.id, change)).toMatchObject({ success: true });
  expect(await updateRSVP(rsvp.editToken, { ...change, status: "GOING" })).toMatchObject({
    success: true,
  });
  expect(await db.rSVP.findUniqueOrThrow({ where: { id: rsvp.id } })).toMatchObject({
    guestName: "Ada L.",
    status: "GOING",
    guestPhone: old,
  });
});
it("refuses a new RSVP or invitation without a code, and saves nothing", async () => {
  expect(
    await addRSVP({ eventId, guestName: "Grace", status: "GOING", guestPhone: "555 000 3333" })
  ).toEqual({ success: false, error: needsCode });
  const contact = "5550003333";
  await expect(previewGuestInvitations(eventId, [{ contact }])).rejects.toThrow(needsCode);
  await expect(
    sendGuestInvitations(eventId, [
      { contact, expectedDisposition: "new", expectedGuestName: "Guest" },
    ])
  ).rejects.toThrow(needsCode);
  expect(await db.rSVP.count()).toBe(1);
  expect(await db.invitation.count()).toBe(0);
});
it("counts skipped texts for the host and logs one row for the whole batch", async () => {
  const recipient = (id: string, sms: string) => ({
    id,
    locale: "en-US" as const,
    destinations: { sms },
    policy: { channels: ["sms"] },
  });
  const report = await dispatchNotification(
    {
      kind: "event_update",
      id: "u",
      eventId,
      eventSlug: "s",
      eventTitle: "Party",
      body: "Hi",
      hostName: null,
    },
    [recipient("a", old), recipient("b", "5550004444"), recipient("c", "+15550005555")],
    [await createSmsNotificationAdapter()],
    createTransportContext()
  );
  expect(report.summary).toEqual({
    accepted: 1,
    skipped: 2,
    failed: 0,
    uncertain: 0,
    needsCountryCode: 2,
  });
  expect(fetch).toHaveBeenCalledOnce();
  await vi.waitFor(async () => {
    const history = await recentDeliveryDiagnostics("sms");
    if (!history.available) throw new Error("No history");
    expect(history.entries.map(({ outcome, reason }) => [outcome, reason]).sort()).toEqual([
      ["accepted", undefined],
      ["skipped", "country_code"],
    ]);
    expect(JSON.stringify(history.entries)).not.toContain("555");
  });
});
