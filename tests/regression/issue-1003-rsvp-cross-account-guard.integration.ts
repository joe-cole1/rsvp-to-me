// Issue #1003 (task 62154a19) — real PostgreSQL integration regression suite
// covering both reachable cross-account RSVP takeover / editToken-exposure
// paths:
//   1. Recycled contact via EMAIL_CHANGE or PHONE_CHANGE: Account A owns an RSVP
//      with guestEmail/guestPhone, changes its email/phone via session-bound proof,
//      and Account B signs in with the freed contact via createLoginChallenge() +
//      verifyMagicToken(). Account B must neither reassign Account A's RSVP nor
//      receive its editToken in getDashboardInvites() nor bypass PRIVATE event
//      access in resolveEventAccess(), while unowned (userId: null) RSVPs
//      still link and appear.
//   2. Dual-contact public RSVP via createGuestRsvp(): Account A submits a
//      public RSVP with both guestEmail and guestPhone (upserting User by email
//      only, leaving A.phone null). Account B holding that phone signs in and
//      opens /dashboard; Account A's RSVP must stay owned by A and stay hidden
//      from Account B.

import "@/tests/helpers/english-request-locale";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../integration/helpers/db";
import { daysFromNow } from "../helpers/dates";
import { hashToken } from "@/lib/hash";
import { AddRsvpSchema } from "@/lib/schemas";
import { rsvpContacts } from "@/lib/rsvp-contact-proof";

const m = vi.hoisted(() => ({
  session: null as { userId: string; email: string; role: string; sessionId?: string } | null,
  createSession: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: async () => m.session,
  SESSION_TTL: 604800,
  writeSessionCookie: m.createSession,
}));
vi.mock("@/lib/notifications/service", () => ({
  notifyRsvp: vi.fn().mockResolvedValue(undefined),
  notifyHostAlert: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/activity", () => ({
  logActivity: vi.fn().mockResolvedValue(undefined),
  iconLabel: vi.fn().mockReturnValue(""),
}));

import { changeMethod } from "@/app/actions/login-methods";
const delivery = vi.hoisted(() => vi.fn());
vi.mock("@/lib/login-delivery", () => ({ enqueueProof: delivery, enqueue: vi.fn() }));
import { createLoginChallenge } from "@/lib/auth";
import { verifyMagicToken } from "@/tests/helpers/auth";
import { getDashboardInvites } from "@/app/actions/event/dashboard";
import { resolveEventAccess } from "@/lib/eventAccess";
import { createGuestRsvp } from "@/lib/rsvp-service";

function extractToken(link: string): string {
  return new URL(link).searchParams.get("token")!;
}

async function seedHost() {
  return db.user.create({
    data: {
      email: `host-${randomUUID()}@example.test`,
      name: "Host",
      role: "HOST",
    },
  });
}

async function seedEvent(hostId: string, overrides: Record<string, unknown> = {}) {
  return db.event.create({
    data: {
      title: `Event ${randomUUID().slice(0, 8)}`,
      slug: `evt-1003-${randomUUID().slice(0, 8)}`,
      hostId,
      startAt: daysFromNow(14),
      timezone: "America/New_York",
      status: "PUBLISHED",
      visibility: "PUBLIC",
      rsvpEnabled: true,
      ...overrides,
    },
  });
}

afterEach(() => vi.unstubAllEnvs());

beforeEach(async () => {
  vi.stubEnv("SMS_PROVIDER", "apprise");
  vi.stubEnv("APPRISE_API_URL", "http://apprise:8000");
  vi.stubEnv("APPRISE_SMS_URL", "msgbird://" + "a".repeat(25) + "/+15550001000");
  await truncateAll();
  vi.clearAllMocks();
  m.session = null;
});

describe("#1003 cross-account RSVP ownership & dashboard guard (PostgreSQL)", () => {
  it("prevents Account B from reassigning or reading Account A's RSVP after EMAIL_CHANGE, while still linking unowned RSVPs", async () => {
    const host = await seedHost();
    const privateEvent = await seedEvent(host.id, {
      title: "Private Soiree",
      visibility: "PRIVATE",
    });
    const unownedEvent = await seedEvent(host.id, {
      title: "Public Mixer",
      visibility: "PUBLIC",
    });

    const userA = await db.user.create({
      data: { email: "alice-old@example.test", name: "Alice", role: "GUEST" },
    });
    const rsvpA = await db.rSVP.create({
      data: {
        eventId: privateEvent.id,
        userId: userA.id,
        guestName: "Alice",
        guestEmail: "alice-old@example.test",
        contacts: { create: { channel: "email", destination: "alice-old@example.test" } },
        status: "GOING",
        approved: true,
        responded: true,
      },
    });

    const unownedRsvp = await db.rSVP.create({
      data: {
        eventId: unownedEvent.id,
        userId: null,
        guestName: "Unowned Guest",
        guestEmail: "alice-old@example.test",
        contacts: { create: { channel: "email", destination: "alice-old@example.test" } },
        status: "INVITED",
        approved: true,
        responded: false,
      },
    });

    // Account A completes an EMAIL_CHANGE to alice-new@example.test, freeing alice-old@example.test.
    const method = await db.signInMethod.findFirstOrThrow({
      where: { userId: userA.id, service: "email" },
    });
    await db.signInMethod.update({ where: { id: method.id }, data: { verifiedAt: new Date() } });
    const session = await db.session.create({
      data: {
        methodId: method.id,
        userId: userA.id,
        token: randomUUID(),
        expiresAt: daysFromNow(1),
      },
    });
    m.session = {
      userId: userA.id,
      sessionId: session.id,
      email: userA.email ?? "",
      role: userA.role,
    };
    const change = await changeMethod({ service: method.service, value: "alice-new@example.test" });
    expect(change.state).toBe("code");
    expect(
      await changeMethod({ flow: change.flow, code: delivery.mock.calls.at(-1)![0].code })
    ).toEqual({ state: "done" });

    // Account B registers / signs in with the freed address alice-old@example.test.
    const userB = await db.user.create({
      data: { email: "alice-old@example.test", name: "Bob", role: "GUEST" },
    });
    const challenge = await createLoginChallenge("alice-old@example.test");
    expect(challenge).not.toBeNull();
    expect(await verifyMagicToken(extractToken(challenge!.link))).toBe(true);

    const rsvpAAfter = await db.rSVP.findUniqueOrThrow({ where: { id: rsvpA.id } });
    const unownedAfter = await db.rSVP.findUniqueOrThrow({ where: { id: unownedRsvp.id } });
    expect(rsvpAAfter.userId).toBe(userA.id);
    expect(unownedAfter.userId).toBe(userB.id);

    // Account B checks /dashboard and tries to load Account A's PRIVATE event.
    m.session = { userId: userB.id, email: "alice-old@example.test", role: "GUEST" };
    const invitesB = await getDashboardInvites();
    expect(invitesB.map((invite) => invite.id)).toEqual([unownedEvent.id]);
    expect(invitesB[0].userRsvpEditToken).toBe(unownedRsvp.editToken);
    expect(invitesB.some((invite) => invite.userRsvpEditToken === rsvpA.editToken)).toBe(false);

    const accessB = await resolveEventAccess({ ...privateEvent, coHosts: [] }, privateEvent.slug);
    expect(accessB.decision).toBe("private-blocked");
    expect(accessB.loggedInUserRsvp).toBeNull();

    // Account A retains dashboard access and PRIVATE event access to its own RSVP.
    m.session = { userId: userA.id, email: "alice-new@example.test", role: "GUEST" };
    const invitesA = await getDashboardInvites();
    expect(invitesA.map((invite) => invite.id)).toEqual([privateEvent.id]);
    expect(invitesA[0].userRsvpEditToken).toBe(rsvpA.editToken);

    const accessA = await resolveEventAccess({ ...privateEvent, coHosts: [] }, privateEvent.slug);
    expect(accessA.decision).toBe("granted");
    expect(accessA.loggedInUserRsvp?.id).toBe(rsvpA.id);
  });

  it("prevents Account B from reassigning or reading Account A's RSVP after PHONE_CHANGE, while still linking unowned RSVPs", async () => {
    const host = await seedHost();
    const privateEvent = await seedEvent(host.id, { visibility: "PRIVATE" });
    const unownedEvent = await seedEvent(host.id, { visibility: "PUBLIC" });

    const userA = await db.user.create({
      data: { phone: "+15550001111", name: "Alice", role: "GUEST" },
    });
    const rsvpA = await db.rSVP.create({
      data: {
        eventId: privateEvent.id,
        userId: userA.id,
        guestName: "Alice",
        guestPhone: "+15550001111",
        contacts: { create: { channel: "sms", destination: "+15550001111" } },
        status: "GOING",
        approved: true,
        responded: true,
      },
    });
    const unownedRsvp = await db.rSVP.create({
      data: {
        eventId: unownedEvent.id,
        userId: null,
        guestName: "Unowned Phone Guest",
        guestPhone: "+15550001111",
        contacts: { create: { channel: "sms", destination: "+15550001111" } },
        status: "INVITED",
        approved: true,
        responded: false,
      },
    });

    // Account A completes PHONE_CHANGE to +15550002222, freeing +15550001111.
    const method = await db.signInMethod.findFirstOrThrow({
      where: { userId: userA.id, service: "sms" },
    });
    await db.signInMethod.update({ where: { id: method.id }, data: { verifiedAt: new Date() } });
    const session = await db.session.create({
      data: {
        methodId: method.id,
        userId: userA.id,
        token: randomUUID(),
        expiresAt: daysFromNow(1),
      },
    });
    m.session = {
      userId: userA.id,
      sessionId: session.id,
      email: userA.email ?? "",
      role: userA.role,
    };
    const change = await changeMethod({ service: method.service, value: "+15550002222" });
    expect(change.state).toBe("code");
    expect(
      await changeMethod({ flow: change.flow, code: delivery.mock.calls.at(-1)![0].code })
    ).toEqual({ state: "done" });

    // Account B holds the recycled phone number and signs in with formatted input.
    const userB = await db.user.create({
      data: { phone: "+15550001111", name: "Bob", role: "GUEST" },
    });
    const challenge = await createLoginChallenge("+1 (555) 000-1111");
    expect(challenge).not.toBeNull();
    expect(await verifyMagicToken(extractToken(challenge!.link))).toBe(true);

    const rsvpAAfter = await db.rSVP.findUniqueOrThrow({ where: { id: rsvpA.id } });
    const unownedAfter = await db.rSVP.findUniqueOrThrow({ where: { id: unownedRsvp.id } });
    expect(rsvpAAfter.userId).toBe(userA.id);
    expect(unownedAfter.userId).toBe(userB.id);

    m.session = { userId: userB.id, email: "+15550001111", role: "GUEST" };
    const invitesB = await getDashboardInvites();
    expect(invitesB.map((invite) => invite.id)).toEqual([unownedEvent.id]);
    expect(invitesB.some((invite) => invite.userRsvpEditToken === rsvpA.editToken)).toBe(false);
  });

  it("prevents Account B holding the secondary phone of a dual-contact public RSVP from taking over Account A's RSVP", async () => {
    const host = await seedHost();
    const publicEvent = await seedEvent(host.id, { visibility: "PUBLIC" });

    // Account B already owns +15559998888.
    const userB = await db.user.create({
      data: { phone: "+15559998888", name: "Bob", role: "GUEST" },
    });

    // Account A submits a dual-contact public RSVP (email + phone).
    const raw = {
      eventId: publicEvent.id,
      guestName: "Dual Guest",
      guestEmail: "dual@example.test",
      guestPhone: "+1 (555) 999-8888",
      status: "GOING" as const,
      plusOneCount: 0,
    };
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
          expiresAt: new Date(Date.now() + 15 * 60 * 1000),
        },
      });
      proofs.push({ challengeId: row.id, receipt });
    }

    const created = await createGuestRsvp(parsed, proofs);
    expect(created.success).toBe(true);
    if (!created.success) throw new Error("Expected createGuestRsvp to succeed");

    // createGuestRsvp upserts User by email only, leaving userA.phone null.
    const userA = await db.user.findUniqueOrThrow({ where: { email: "dual@example.test" } });
    expect(userA.phone).toBeNull();
    const storedRsvp = await db.rSVP.findUniqueOrThrow({ where: { id: created.id } });
    expect(storedRsvp.userId).toBe(userA.id);
    expect(storedRsvp.guestPhone).toBe("+15559998888");

    // Account B signs in with +15559998888 and opens /dashboard.
    const challenge = await createLoginChallenge("+15559998888");
    expect(challenge).not.toBeNull();
    expect(await verifyMagicToken(extractToken(challenge!.link))).toBe(true);

    const rsvpAfter = await db.rSVP.findUniqueOrThrow({ where: { id: created.id } });
    expect(rsvpAfter.userId).toBe(userA.id);

    m.session = { userId: userB.id, email: "+15559998888", role: "GUEST" };
    const invitesB = await getDashboardInvites();
    expect(invitesB).toEqual([]);

    m.session = { userId: userA.id, email: "dual@example.test", role: "GUEST" };
    const invitesA = await getDashboardInvites();
    expect(invitesA.map((invite) => invite.id)).toEqual([publicEvent.id]);
    expect(invitesA[0].userRsvpEditToken).toBe(created.editToken);
  });
});
