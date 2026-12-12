import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { Prisma } from "@/app/generated/prisma/client";
import { truncateAll, db } from "../helpers/db";

// Mock only Next.js runtime APIs that don't exist in Node.js
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }),
}));
// addRSVP throttles via getClientIp()/rateLimit() (SEC-23). getClientIp calls
// next/headers `headers()`, which has no request scope here, and rate limiting
// is exercised by its own unit tests — stub both so this suite stays focused on
// addRSVP's real DB behavior.
vi.mock("@/lib/clientIp", () => ({
  isTrustedIpConfigured: () => true,
  getClientIp: vi.fn().mockResolvedValue("127.0.0.1"),
}));
vi.mock("@/lib/rateLimit", () => ({
  rateLimit: vi
    .fn()
    .mockResolvedValue({ success: true, limit: 15, remaining: 14, reset: new Date() }),
}));
vi.mock("@/lib/notifications/service", () => ({
  notifyRsvp: vi.fn().mockResolvedValue(undefined),
  notifyHostAlert: vi.fn().mockResolvedValue(undefined),
}));
// Email/SMS are fire-and-forget (.catch(() => {})), but mock to avoid SMTP/Twilio errors
vi.mock("@/lib/email", () => ({
  sendRsvpConfirmationEmail: vi.fn().mockResolvedValue(undefined),
  sendApprovalEmail: vi.fn().mockResolvedValue(undefined),
  sendBlastEmail: vi.fn().mockResolvedValue(undefined),
  sendEventInviteEmail: vi.fn().mockResolvedValue(undefined),
  sendHostRsvpAlertEmail: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/sms", () => ({
  sendRsvpConfirmationSms: vi.fn().mockResolvedValue(undefined),
  sendApprovalSms: vi.fn().mockResolvedValue(undefined),
  sendSmsBlast: vi.fn().mockResolvedValue(undefined),
  sendEventInviteSms: vi.fn().mockResolvedValue(undefined),
  sendHostRsvpAlertSms: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/activity", () => ({
  logActivity: vi.fn().mockResolvedValue(undefined),
  iconLabel: vi.fn().mockReturnValue(""),
}));

import { addRSVP as submitRsvp, updateRSVP } from "@/app/actions/event";
import { logActivity } from "@/lib/activity";
import { notifyRsvp } from "@/lib/notifications/service";
import { randomUUID } from "node:crypto";
import { hashToken } from "@/lib/hash";
import { AddRsvpSchema } from "@/lib/schemas";
import { rsvpContacts } from "@/lib/rsvp-contact-proof";
import { daysFromNow } from "../../helpers/dates";
import { cookies } from "next/headers";

// Existing DB behavior cases submit already-proved contacts. #792's regression
// suite exercises actual issuance, guessing, verification, and missing proof.
async function addRSVP(raw: unknown) {
  const parsed = AddRsvpSchema.parse(raw);
  const proofs = [];
  for (const contact of rsvpContacts(parsed)) {
    const receipt = randomUUID();
    const row = await db.rsvpContactChallenge.create({
      data: {
        eventId: parsed.eventId,
        ...contact,
        secretHash: hashToken("12345678"),
        receiptHash: hashToken(receipt),
        verifiedAt: new Date(),
        expiresAt: new Date(Date.now() + 900000),
      },
    });
    proofs.push({ challengeId: row.id, receipt });
  }
  return submitRsvp(raw, null, proofs);
}

async function seedHost() {
  return db.user.create({
    data: { email: `host-${Date.now()}@test.com`, name: "Test Host", role: "HOST" },
  });
}

async function seedEvent(hostId: string, overrides: Record<string, unknown> = {}) {
  return db.event.create({
    data: {
      plusOneAllowed: true,
      title: "Integration Test Party",
      slug: `int-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      status: "PUBLISHED",
      visibility: "PUBLIC",
      startAt: daysFromNow(30),
      timezone: "America/New_York",
      locationType: "PHYSICAL",
      hostId,
      ...overrides,
    },
  });
}

beforeEach(async () => {
  await truncateAll();
});

describe("addRSVP — real DB integration", () => {
  it("creates an RSVP row in the database", async () => {
    const host = await seedHost();
    const event = await seedEvent(host.id);

    const result = await addRSVP({
      eventId: event.id,
      guestName: "Alice",
      status: "GOING",
    });

    expect(result).toMatchObject({ success: true });
    if (!result.success) throw new Error("Expected success");

    const rsvp = await db.rSVP.findUnique({ where: { id: result.id } });
    expect(rsvp).not.toBeNull();
    expect(rsvp!.guestName).toBe("Alice");
    expect(rsvp!.status).toBe("GOING");
    expect(rsvp!.approved).toBe(true);
  });

  it("enforces event capacity for GOING RSVPs", async () => {
    const host = await seedHost();
    const event = await seedEvent(host.id, { capacity: 2 });

    // Fill capacity
    await addRSVP({ eventId: event.id, guestName: "Guest 1", status: "GOING" });
    await addRSVP({ eventId: event.id, guestName: "Guest 2", status: "GOING" });

    // Third GOING RSVP should be rejected
    const result = await addRSVP({ eventId: event.id, guestName: "Guest 3", status: "GOING" });
    expect(result).toMatchObject({ success: false, error: "Event is at capacity" });

    // MAYBE should still be allowed
    const maybeResult = await addRSVP({
      eventId: event.id,
      guestName: "Guest 4",
      status: "MAYBE",
    });
    expect(maybeResult).toMatchObject({ success: true });
  });

  it("sets approved:false when approvalRequired is true", async () => {
    const host = await seedHost();
    const event = await seedEvent(host.id, { approvalRequired: true });

    const result = await addRSVP({ eventId: event.id, guestName: "Bob", status: "GOING" });
    expect(result).toMatchObject({ success: true });
    if (!result.success) throw new Error("Expected success");

    const rsvp = await db.rSVP.findUnique({ where: { id: result.id } });
    expect(rsvp!.approved).toBe(false);
  });

  it("promotes an INVITED RSVP after the guest proves its email", async () => {
    const host = await seedHost();
    const event = await seedEvent(host.id);

    // Create an invited guest user + INVITED RSVP
    const guestUser = await db.user.create({
      data: { email: "alice@example.com", name: "Alice" },
    });
    await db.rSVP.create({
      data: {
        eventId: event.id,
        guestName: "Alice",
        guestEmail: "alice@example.com",
        contacts: { create: { channel: "email", destination: "alice@example.com" } },
        status: "INVITED",
        approved: false,
        responded: false,
        userId: guestUser.id,
      },
    });

    // Guest RSVPs via the form after proving the same email
    const result = await addRSVP({
      eventId: event.id,
      guestName: "Alice",
      guestEmail: "alice@example.com",
      status: "GOING",
    });
    // #792: proof authorizes the original RSVP and its private link.
    expect(result).toMatchObject({ success: true, editToken: expect.any(String) });

    // Should only have one RSVP (the original was updated, not duplicated)
    const rsvps = await db.rSVP.findMany({ where: { eventId: event.id } });
    expect(rsvps).toHaveLength(1);
    expect(rsvps[0].status).toBe("GOING");
    expect(rsvps[0].responded).toBe(true);
  });

  // Regression: an older invite could exist without an rsvpId. When the guest
  // later submitted the RSVP form, that orphaned history row stayed visible as
  // a second, unanswered guest-list card.
  it("links an unlinked email invitation when its guest RSVPs manually", async () => {
    const host = await seedHost();
    const event = await seedEvent(host.id);
    const invitation = await db.invitation.create({
      data: { eventId: event.id, sentTo: "alice@example.com", channel: "EMAIL" },
    });

    const result = await addRSVP({
      eventId: event.id,
      guestName: "Alice",
      guestEmail: "alice@example.com",
      status: "GOING",
    });
    if (!result.success) throw new Error("Expected success");

    const updatedInvitation = await db.invitation.findUnique({ where: { id: invitation.id } });
    expect(updatedInvitation?.rsvpId).toBe(result.id);
    expect(await db.rSVP.count({ where: { eventId: event.id } })).toBe(1);
  });

  it("returns error for non-existent event", async () => {
    const result = await addRSVP({
      eventId: "does-not-exist",
      guestName: "Alice",
      status: "GOING",
    });
    expect(result).toMatchObject({ success: false, error: "Event not found" });
  });

  // SEC-28: editToken is the sole guest edit credential and a PRIVATE-event gate
  // bypass. It previously defaulted to cuid() (timestamp + counter → partially
  // predictable). It must now be an unguessable CSPRNG token (v4 UUID). This runs
  // against a real DB because the token is generated by the Prisma engine, not
  // application code.
  it("SEC-28: assigns an unguessable random editToken (v4 UUID, not a cuid)", async () => {
    const host = await seedHost();
    const event = await seedEvent(host.id);

    const result = await addRSVP({ eventId: event.id, guestName: "Alice", status: "GOING" });
    if (!result.success) throw new Error("Expected success");

    const rsvp = await db.rSVP.findUnique({ where: { id: result.id } });
    const token = rsvp!.editToken;

    // v4 UUID shape (version nibble 4, variant nibble 8/9/a/b).
    expect(token).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    // Must NOT look like a cuid (leading 'c' + a run of lowercase alnum, no dashes).
    expect(token).not.toMatch(/^c[a-z0-9]{20,}$/);
    // The token returned to the caller matches the stored one.
    expect(result.editToken).toBe(token);
  });
});

type TransactionAction = (tx: Prisma.TransactionClient) => Promise<unknown>;

/** Runs the next transaction's writes for real, then fails it before commit. */
function failNextTransactionBeforeCommit() {
  const run = db.$transaction.bind(db) as unknown as (
    action: TransactionAction
  ) => Promise<unknown>;
  return vi.spyOn(db, "$transaction").mockImplementationOnce(((action: TransactionAction) =>
    run(async (tx) => {
      await action(tx);
      throw new Error("injected failure before commit");
    })) as unknown as typeof db.$transaction);
}

describe("updateRSVP — an invited guest's first response, real DB", () => {
  const ANSWER = {
    status: "GOING" as const,
    plusOneCount: 1,
    plusOneGuestNames: ["Bob"],
    guestName: "Alice",
  };

  async function seedInvited() {
    const host = await seedHost();
    const event = await seedEvent(host.id);
    const rsvp = await db.rSVP.create({
      data: {
        eventId: event.id,
        guestName: "Alice",
        guestEmail: "alice@example.com",
        contacts: { create: { channel: "email", destination: "alice@example.com" } },
        status: "INVITED",
        responded: false,
      },
    });
    return { event, rsvp };
  }

  const firstResponseLogs = () =>
    vi.mocked(logActivity).mock.calls.filter(([, type]) => type === "rsvp_new");

  beforeEach(() => {
    vi.mocked(notifyRsvp).mockClear();
    vi.mocked(logActivity).mockClear();
  });

  it("rolls the claim back with a failed save, so the retry still notifies", async () => {
    const { rsvp } = await seedInvited();

    const failing = failNextTransactionBeforeCommit();
    await expect(updateRSVP(rsvp.editToken, ANSWER)).rejects.toThrow("injected failure");
    failing.mockRestore();

    expect(await db.rSVP.findUnique({ where: { id: rsvp.id } })).toMatchObject({
      status: "INVITED",
      responded: false,
      plusOneCount: 0,
    });
    expect(await db.plusOneGuest.count({ where: { rsvpId: rsvp.id } })).toBe(0);
    expect(notifyRsvp).not.toHaveBeenCalled();
    expect(firstResponseLogs()).toHaveLength(0);

    expect(await updateRSVP(rsvp.editToken, ANSWER)).toMatchObject({ success: true });
    expect(await db.rSVP.findUnique({ where: { id: rsvp.id } })).toMatchObject({
      status: "GOING",
      responded: true,
      plusOneCount: 1,
    });
    expect(await db.plusOneGuest.count({ where: { rsvpId: rsvp.id } })).toBe(1);
    expect(notifyRsvp).toHaveBeenCalledTimes(1);
    expect(firstResponseLogs()).toHaveLength(1);
  });

  it("notifies once when two first answers are submitted at the same time", async () => {
    const { rsvp } = await seedInvited();

    const results = await Promise.all([
      updateRSVP(rsvp.editToken, ANSWER),
      updateRSVP(rsvp.editToken, { ...ANSWER, status: "MAYBE" as const }),
    ]);

    expect(results.map((result) => result.success)).toEqual([true, true]);
    expect((await db.rSVP.findUnique({ where: { id: rsvp.id } }))?.responded).toBe(true);
    expect(notifyRsvp).toHaveBeenCalledTimes(1);
    expect(firstResponseLogs()).toHaveLength(1);
  });
});

describe("guest confirmation language (#962)", () => {
  const browser = (value?: string) =>
    vi.mocked(cookies).mockResolvedValue({
      get: (name: string) => (name === "rsvp-locale" && value ? { value } : undefined),
      set: vi.fn(),
      delete: vi.fn(),
    } as never);

  beforeEach(() => vi.mocked(notifyRsvp).mockClear());
  afterEach(() => browser());

  it("passes the guest's own browser choice to a new RSVP's confirmation", async () => {
    browser("nl-NL");
    const host = await seedHost();
    const event = await seedEvent(host.id);
    const result = await addRSVP({ eventId: event.id, guestName: "Alice", status: "GOING" });
    expect(result).toMatchObject({ success: true });
    await vi.waitFor(() =>
      expect(notifyRsvp).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ kind: "confirmation" }),
        "nl-NL"
      )
    );
    // Rendering only: no account language is saved from a guest submission.
    expect(await db.user.count({ where: { preferredLocale: { not: null } } })).toBe(0);
  });

  it("passes the browser choice for an invited guest's first answer", async () => {
    browser("de-DE");
    const host = await seedHost();
    const event = await seedEvent(host.id);
    const rsvp = await db.rSVP.create({
      data: {
        eventId: event.id,
        guestName: "Alice",
        guestEmail: "alice@example.com",
        contacts: { create: { channel: "email", destination: "alice@example.com" } },
        status: "INVITED",
        responded: false,
      },
    });
    expect(
      await updateRSVP(rsvp.editToken, { status: "GOING", plusOneCount: 0, guestName: "Alice" })
    ).toMatchObject({ success: true });
    await vi.waitFor(() =>
      expect(notifyRsvp).toHaveBeenCalledWith(
        rsvp.id,
        expect.objectContaining({ kind: "confirmation" }),
        "de-DE"
      )
    );
  });

  it("passes no browser choice when the cookie is missing or unsupported", async () => {
    browser("fr-FR");
    const host = await seedHost();
    const event = await seedEvent(host.id);
    await addRSVP({ eventId: event.id, guestName: "Alice", status: "GOING" });
    await vi.waitFor(() =>
      expect(notifyRsvp).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ kind: "confirmation" }),
        null
      )
    );
  });
});
