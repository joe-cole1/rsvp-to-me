// Review findings on #960 (task 58198a6b), fixed after it merged.
//
// 1. An API handler that threw was rethrown by withRequestLogging. Next.js then
//    sent its own 500 without the X-Request-ID header, and onRequestError,
//    which can't see the wrapper's generated ID, logged the same failure under
//    a different ID. Fix: the wrapper answers with an empty 500 carrying the ID.
// 2. The account export read NotificationSettings by userId only. Choices saved
//    for one RSVP are stored with userId null and owned through rsvpId, so they
//    were silently left out. Fix: also read settings owned through the
//    account's RSVPs, scoped to the RSVP's event.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => {
  const empty = () => vi.fn().mockResolvedValue([]);
  return {
    signInMethod: { findMany: empty() },
    user: { findUnique: vi.fn() },
    rSVP: { findMany: vi.fn() },
    notificationSettings: { findMany: vi.fn() },
    notificationConnection: { findMany: empty() },
    questionnaireSubmission: { findMany: empty() },
    pollVote: { findMany: empty() },
    potluckClaim: { findMany: empty() },
    comment: { findMany: empty() },
    eventCoHost: { findMany: empty() },
    event: { findMany: empty() },
    upload: { findMany: empty() },
  };
});
vi.mock("@/lib/db", () => ({ db }));

import { withRequestLogging } from "@/lib/request-logging";
import { REQUEST_ID_HEADER } from "@/lib/request-id";
import { buildAccountExport } from "@/lib/account-export";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("#960 review: request ID on a thrown API error", () => {
  it("answers with a 500 whose ID matches the logged line", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line: unknown) => {
      logged.push(String(line));
    });
    const GET = withRequestLogging("/api/x", () => {
      throw new Error("boom");
    });

    const res = await GET(new Request("http://localhost/api/x"));

    expect(res.status).toBe(500);
    const id = res.headers.get(REQUEST_ID_HEADER);
    expect(id).toBeTruthy();
    const line = JSON.parse(logged[0]) as {
      requestId: string;
      meta: { status: number; error: string; frames: string[] };
    };
    expect(line.requestId).toBe(id);
    expect(line.meta.status).toBe(500);
    // No stack or raw error may follow the request record, only where it happened.
    expect(line.meta).not.toHaveProperty("stack");
    expect(line.meta.frames).toEqual([expect.stringMatching(/^lib\/request-logging\.ts:\d+:\d+$/)]);
    expect(logged).toHaveLength(1);
  });
});

describe("#960 review: per-RSVP notification choices in the export", () => {
  beforeEach(() => {
    db.user.findUnique.mockResolvedValue({ id: "user-1", email: "owner@example.com" });
    db.rSVP.findMany.mockResolvedValue([
      {
        id: "rsvp-1",
        contacts: [],
        event: { title: "Garden party", slug: "garden-party", startAt: new Date() },
        answers: [],
        plusOneGuests: [],
        checkIn: null,
        notificationBindings: [],
      },
    ]);
    db.notificationSettings.findMany.mockResolvedValue([
      {
        channels: ["sms"],
        blockedChannels: [],
        event: null,
        rsvp: { event: { title: "Garden party", slug: "garden-party" } },
        categories: [],
        bindings: [],
      },
    ]);
  });

  it("reads settings owned through the account's RSVPs and labels their event", async () => {
    const data = await buildAccountExport("user-1");

    expect(db.notificationSettings.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { OR: [{ userId: "user-1" }, { rsvpId: { in: ["rsvp-1"] } }] },
      })
    );
    expect(data?.notifications.settings).toEqual([
      expect.objectContaining({
        scope: { rsvpFor: { title: "Garden party", slug: "garden-party" } },
        channels: ["sms"],
      }),
    ]);
  });
});
