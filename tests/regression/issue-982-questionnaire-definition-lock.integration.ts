// #982 §3 (QC audit #977, task 782f0fbb): a questionnaire answer could commit
// under a question definition it was never checked against.
//
// Root cause: the type-change update refuses once answers exist, but answers were
// checked against questions read before the answer was saved. The standalone
// questionnaire and the host RSVP edit read the questions outside any lock, and
// the guest RSVP path held the event's RSVP lock, which question edits did not
// take. A type change could commit in between, leaving a free-text answer stored
// under a dropdown (or the reverse).
//
// Fix: the event's RSVP lock (lib/capacityLock.ts) is also the questionnaire
// lock. Question edits take it, and every answer write re-reads the questions
// and re-checks its answers inside it. PostgreSQL grants the waiting lock
// requests in order, which these tests use to commit the two writes in each order.
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../integration/helpers/db";
import { holdTransaction, waitForLockWaiters } from "../integration/helpers/concurrency";

const m = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: m.session }));
vi.mock("@/lib/session-user", () => ({ getSessionUser: async () => null }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn() }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock("@/lib/clientIp", () => ({
  isTrustedIpConfigured: () => true,
  getClientIp: vi.fn().mockResolvedValue("127.0.0.1"),
}));
vi.mock("@/lib/redis", () => ({ isRedisEnabled: () => false }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (name === "rsvp_poll_voter" ? { value: "browser-982" } : undefined),
    set: vi.fn(),
    delete: vi.fn(),
  })),
  headers: vi.fn(async () => new Headers()),
}));
vi.mock("@/lib/notifications/service", () => ({
  notifyRsvp: vi.fn().mockResolvedValue(undefined),
  notifyHostAlert: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/activity", () => ({
  logActivity: vi.fn().mockResolvedValue(undefined),
  iconLabel: vi.fn().mockReturnValue(""),
}));

import { submitQuestionnaireResponse, updateRsvpField } from "@/app/actions/event/rsvpFields";
import { updateRsvpAsHost } from "@/app/actions/event/rsvp";
import { createGuestRsvp } from "@/lib/rsvp-service";
import { AddRsvpSchema } from "@/lib/schemas";

const FREE_TEXT = "Anything at all";
const TO_DROPDOWN = {
  fieldType: "SELECT" as const,
  options: JSON.stringify(["Morning", "Afternoon"]),
};
const LOCKED = "This question already has answers, so its type can't change.";

async function seed({ rsvpEnabled }: { rsvpEnabled: boolean }) {
  const host = await db.user.create({
    data: { email: `host-${Math.random()}@example.com`, role: "HOST" },
  });
  const event = await db.event.create({
    data: {
      title: "Party",
      slug: `party-982-${Math.random().toString(36).slice(2)}`,
      hostId: host.id,
      startAt: new Date("2099-01-01"),
      status: "PUBLISHED",
      visibility: "PUBLIC",
      rsvpEnabled,
    },
  });
  const question = await db.rSVPField.create({
    data: { eventId: event.id, label: "Slot", fieldType: "TEXT", required: false },
  });
  return { host, event, question };
}

/** Hold the event's RSVP lock, the same one the app takes, until released. */
function holdEventLock(eventId: string) {
  return holdTransaction(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `rsvp-cap:${eventId}`,
  ]);
}

const asHost = (host: { id: string; email: string | null }) =>
  m.session.mockResolvedValue({ userId: host.id, email: host.email, role: "HOST" });

/**
 * Queue `first` then `second` behind the held lock, release it, and settle both.
 * Each must be waiting before the next starts, so they commit in this order.
 */
async function inOrder<A, B>(eventId: string, first: () => Promise<A>, second: () => Promise<B>) {
  const lock = await holdEventLock(eventId);
  const a = first().then(
    (value) => ({ ok: true as const, value }),
    (error: Error) => ({ ok: false as const, error })
  );
  await waitForLockWaiters(1);
  const b = second().then(
    (value) => ({ ok: true as const, value }),
    (error: Error) => ({ ok: false as const, error })
  );
  await waitForLockWaiters(2);
  await lock.release();
  return [await a, await b] as const;
}

beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
});

describe("#982 §3: standalone questionnaire answers and a type change", () => {
  const submit = (eventId: string, questionId: string) => () =>
    submitQuestionnaireResponse({
      eventId,
      respondentName: "Visitor",
      answers: { [questionId]: FREE_TEXT },
    });

  it("refuses the type change when the answer commits first", async () => {
    const { host, event, question } = await seed({ rsvpEnabled: false });
    m.session.mockResolvedValue(null);

    const [answer, edit] = await inOrder(event.id, submit(event.id, question.id), () => {
      asHost(host);
      return updateRsvpField(question.id, TO_DROPDOWN);
    });

    expect(answer).toMatchObject({ ok: true, value: { success: true } });
    expect(edit).toMatchObject({ ok: false });
    expect(!edit.ok && edit.error.message).toContain(LOCKED);
    const stored = await db.rSVPField.findUniqueOrThrow({ where: { id: question.id } });
    expect(stored.fieldType).toBe("TEXT");
    expect(await db.questionnaireAnswer.count({ where: { value: FREE_TEXT } })).toBe(1);
  });

  it("re-checks the answer against the new type when the type change commits first", async () => {
    const { host, event, question } = await seed({ rsvpEnabled: false });
    asHost(host);

    const [edit, answer] = await inOrder(
      event.id,
      () => updateRsvpField(question.id, TO_DROPDOWN),
      () => {
        m.session.mockResolvedValue(null);
        return submit(event.id, question.id)();
      }
    );

    expect(edit).toMatchObject({ ok: true, value: { success: true } });
    expect(answer).toMatchObject({
      ok: true,
      value: { success: false, fieldErrors: { [question.id]: expect.any(String) } },
    });
    expect(await db.questionnaireAnswer.count()).toBe(0);
  });
});

describe("#982 §3: guest RSVP answers and a type change", () => {
  const rsvp = (eventId: string, questionId: string) => () =>
    createGuestRsvp(
      AddRsvpSchema.parse({
        eventId,
        guestName: "Alice",
        status: "GOING",
        answers: { [questionId]: FREE_TEXT },
      })
    );

  it("refuses the type change when the RSVP commits first", async () => {
    const { host, event, question } = await seed({ rsvpEnabled: true });

    const [created, edit] = await inOrder(event.id, rsvp(event.id, question.id), () => {
      asHost(host);
      return updateRsvpField(question.id, TO_DROPDOWN);
    });

    expect(created).toMatchObject({ ok: true, value: { success: true } });
    expect(edit).toMatchObject({ ok: false });
    expect(!edit.ok && edit.error.message).toContain(LOCKED);
    expect((await db.rSVPField.findUniqueOrThrow({ where: { id: question.id } })).fieldType).toBe(
      "TEXT"
    );
    expect(await db.rSVPAnswer.count({ where: { value: FREE_TEXT } })).toBe(1);
  });

  it("refuses the RSVP's answer when the type change commits first", async () => {
    const { host, event, question } = await seed({ rsvpEnabled: true });
    asHost(host);

    const [edit, created] = await inOrder(
      event.id,
      () => updateRsvpField(question.id, TO_DROPDOWN),
      rsvp(event.id, question.id)
    );

    expect(edit).toMatchObject({ ok: true, value: { success: true } });
    expect(created).toMatchObject({ ok: true, value: { success: false } });
    expect(await db.rSVPAnswer.count()).toBe(0);
    expect(await db.rSVP.count()).toBe(0);
  });
});

describe("#982 §3: a host's RSVP edit and a type change", () => {
  async function withGuest() {
    const seeded = await seed({ rsvpEnabled: true });
    const guest = await db.rSVP.create({
      data: { eventId: seeded.event.id, guestName: "Alice", status: "GOING" },
    });
    asHost(seeded.host);
    return { ...seeded, guest };
  }
  const hostEdit = (rsvpId: string, questionId: string) => () =>
    updateRsvpAsHost(rsvpId, {
      status: "GOING",
      plusOneCount: 0,
      answers: { [questionId]: FREE_TEXT },
    });

  it("refuses the type change when the host's edit commits first", async () => {
    const { event, question, guest } = await withGuest();

    const [saved, edit] = await inOrder(event.id, hostEdit(guest.id, question.id), () =>
      updateRsvpField(question.id, TO_DROPDOWN)
    );

    expect(saved).toMatchObject({ ok: true, value: { success: true } });
    expect(edit).toMatchObject({ ok: false });
    expect(!edit.ok && edit.error.message).toContain(LOCKED);
    expect(await db.rSVPAnswer.count({ where: { value: FREE_TEXT } })).toBe(1);
  });

  it("refuses the host's answer when the type change commits first", async () => {
    const { event, question, guest } = await withGuest();

    const [edit, saved] = await inOrder(
      event.id,
      () => updateRsvpField(question.id, TO_DROPDOWN),
      hostEdit(guest.id, question.id)
    );

    expect(edit).toMatchObject({ ok: true, value: { success: true } });
    expect(saved).toMatchObject({ ok: true, value: { success: false } });
    expect(await db.rSVPAnswer.count()).toBe(0);
  });
});
