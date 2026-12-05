// #952 (2026-12): dormant RSVP tokens on info-only events established an RSVP
// voting identity and skipped access/CAPTCHA/rate limits. Open polls with an
// active RSVP also skipped publication/password checks. Exercise real event
// access decisions with mocked persistence and request identity.
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  sessionUser: vi.fn(),
  cookie: vi.fn(),
  captcha: vi.fn(),
  rateLimit: vi.fn(),
  rsvp: vi.fn(),
  poll: vi.fn(),
  createVote: vi.fn(),
  createOption: vi.fn(),
  user: vi.fn(),
  transaction: vi.fn(),
  createToken: vi.fn(),
  readToken: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: async () => ({ get: mocks.cookie }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: mocks.session }));
vi.mock("@/lib/session-user", () => ({ getSessionUser: mocks.sessionUser }));
vi.mock("@/lib/crypto", () => ({ getUnlockSignature: () => "valid-unlock" }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: mocks.captcha }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: mocks.rateLimit }));
vi.mock("@/lib/clientIp", () => ({
  isTrustedIpConfigured: () => true,
  getClientIp: async () => "192.0.2.1",
}));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/poll-voter-token", () => ({
  getOrCreatePollVoterTokenHash: mocks.createToken,
  readPollVoterTokenHash: mocks.readToken,
}));
vi.mock("@/lib/db", () => {
  const client = {
    $executeRaw: vi.fn(),
    poll: { findUnique: mocks.poll },
    rSVP: { findFirst: mocks.rsvp },
    user: { findUnique: mocks.user },
    pollOption: {
      findUnique: vi.fn().mockResolvedValue({ id: "option", text: "Pizza" }),
      findFirst: vi.fn().mockResolvedValue(null),
      create: mocks.createOption,
    },
    pollVote: { deleteMany: vi.fn(), create: mocks.createVote },
  };
  mocks.transaction.mockImplementation(async (callback: (tx: typeof client) => Promise<unknown>) =>
    callback(client)
  );
  return { db: { ...client, $transaction: mocks.transaction } };
});

import { addPollOption, castVote } from "@/app/actions/event/polls";

function pollRow(rsvpEnabled = false) {
  return {
    id: "poll",
    eventId: "event",
    question: "Dinner?",
    locked: false,
    multiChoice: false,
    hideVoters: false,
    requireRsvp: true,
    allowGuestsToAdd: true,
    event: {
      id: "event",
      slug: "dinner",
      hostId: "host",
      coHosts: [] as { userId: string }[],
      rsvpEnabled,
      status: "PUBLISHED",
      visibility: "PUBLIC",
      passwordHash: null as string | null,
    },
  };
}

let poll = pollRow();
beforeEach(() => {
  vi.clearAllMocks();
  poll = pollRow();
  mocks.poll.mockImplementation(async () => poll);
  mocks.session.mockResolvedValue(null);
  mocks.sessionUser.mockResolvedValue(null);
  mocks.cookie.mockReturnValue(undefined);
  mocks.captcha.mockResolvedValue(undefined);
  mocks.rateLimit.mockResolvedValue({ success: true });
  mocks.rsvp.mockResolvedValue({
    id: "dormant-rsvp",
    guestName: "Dormant name",
    status: "GOING",
    responded: true,
    approved: true,
  });
  mocks.user.mockResolvedValue({ name: "Account name" });
  mocks.createVote.mockResolvedValue({ id: "vote" });
  mocks.createOption.mockResolvedValue({ id: "new-option" });
  mocks.createToken.mockResolvedValue("browser-hash");
  mocks.readToken.mockResolvedValue("browser-hash");
});

const actions = [
  {
    name: "castVote",
    call: () => castVote("poll", "option", "Visitor", true, "old-token", "captcha"),
    captchaAction: "poll_vote",
  },
  {
    name: "addPollOption",
    call: () => addPollOption("poll", "Salad", "Visitor", "old-token", "captcha"),
    captchaAction: "poll_option",
  },
];

describe.each(actions)("#952 $name", ({ name, call, captchaAction }) => {
  function expectNoMutation() {
    expect(mocks.createVote).not.toHaveBeenCalled();
    expect(mocks.createOption).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  }

  it.each([
    { label: "private", visibility: "PRIVATE", passwordHash: null, status: "PUBLISHED" },
    {
      label: "private password",
      visibility: "PRIVATE",
      passwordHash: "password-hash",
      status: "PUBLISHED",
    },
    {
      label: "public password",
      visibility: "PUBLIC",
      passwordHash: "password-hash",
      status: "PUBLISHED",
    },
    { label: "draft", visibility: "PUBLIC", passwordHash: null, status: "DRAFT" },
  ])(
    "denies dormant RSVP on $label info-only events",
    async ({ visibility, passwordHash, status }) => {
      Object.assign(poll.event, { visibility, passwordHash, status });
      await expect(call()).rejects.toThrow("Forbidden");
      expectNoMutation();
      expect(mocks.rsvp).not.toHaveBeenCalled();
    }
  );

  it.each(["PUBLIC", "UNLISTED", "PRIVATE"])(
    "accepts authorized %s info-only requests without dormant identity",
    async (visibility) => {
      poll.event.visibility = visibility;
      if (visibility === "PRIVATE") {
        poll.event.passwordHash = "password-hash";
        mocks.cookie.mockReturnValue({ value: "valid-unlock" });
      }
      await expect(call()).resolves.toMatchObject({ success: true });
      expect(mocks.rsvp).not.toHaveBeenCalled();
      expect(mocks.captcha).toHaveBeenCalledWith(captchaAction, "captcha");
      expect(mocks.rateLimit).toHaveBeenCalledWith("poll-vote:event:192.0.2.1", 30, 600);
      if (name === "castVote") {
        expect(mocks.createVote).toHaveBeenCalledWith({
          data: expect.objectContaining({
            voterName: "Visitor",
            rsvpId: null,
            userId: null,
            voterTokenHash: "browser-hash",
          }),
        });
      } else {
        expect(mocks.createOption).toHaveBeenCalledWith({
          data: expect.objectContaining({ creatorName: "Visitor" }),
        });
        expect(mocks.createToken).not.toHaveBeenCalled();
      }
    }
  );

  it("denies a dormant token when CAPTCHA fails", async () => {
    mocks.captcha.mockRejectedValue(new Error("CAPTCHA denied"));
    await expect(call()).rejects.toThrow("CAPTCHA denied");
    expectNoMutation();
  });

  it("denies a dormant token when rate limited", async () => {
    mocks.rateLimit.mockResolvedValue({ success: false });
    await expect(call()).rejects.toThrow("Too many poll actions");
    expectNoMutation();
  });

  it("uses the signed-in account rather than its dormant RSVP", async () => {
    mocks.session.mockResolvedValue({ userId: "account" });
    mocks.sessionUser.mockResolvedValue({ id: "account" });
    await expect(call()).resolves.toMatchObject({ success: true });
    expect(mocks.rsvp).not.toHaveBeenCalled();
    if (name === "castVote") {
      expect(mocks.createVote).toHaveBeenCalledWith({
        data: expect.objectContaining({
          voterName: "Account name",
          rsvpId: null,
          userId: "account",
          voterTokenHash: null,
        }),
      });
    } else {
      expect(mocks.createOption).toHaveBeenCalledWith({
        data: expect.objectContaining({ creatorName: "Account name" }),
      });
    }
  });

  it.each(["DRAFT", "password"])(
    "checks %s access even with an active RSVP on an open poll",
    async (gate) => {
      poll.event.rsvpEnabled = true;
      poll.requireRsvp = false;
      if (gate === "DRAFT") poll.event.status = "DRAFT";
      else poll.event.passwordHash = "password-hash";
      await expect(call()).rejects.toThrow("Forbidden");
      expectNoMutation();
    }
  );

  it("retains active RSVP identity for an accessible open poll", async () => {
    poll.event.rsvpEnabled = true;
    poll.requireRsvp = false;
    await expect(call()).resolves.toMatchObject({ success: true });
    if (name === "castVote") {
      expect(mocks.createVote).toHaveBeenCalledWith({
        data: expect.objectContaining({ voterName: "Dormant name", rsvpId: "dormant-rsvp" }),
      });
    } else {
      expect(mocks.createOption).toHaveBeenCalledWith({
        data: expect.objectContaining({ creatorName: "Dormant name" }),
      });
    }
  });

  it.each(["host", "cohost", "admin"])(
    "retains %s management access to a private draft",
    async (role) => {
      poll.event.visibility = "PRIVATE";
      poll.event.status = "DRAFT";
      poll.allowGuestsToAdd = false;
      if (role === "cohost") poll.event.coHosts = [{ userId: "organizer" }];
      mocks.session.mockResolvedValue({
        userId: role === "host" ? "host" : "organizer",
        role: role === "admin" ? "ADMIN" : "HOST",
      });
      await expect(call()).resolves.toMatchObject({ success: true });
      expect(mocks.rsvp).not.toHaveBeenCalled();
    }
  );
});
