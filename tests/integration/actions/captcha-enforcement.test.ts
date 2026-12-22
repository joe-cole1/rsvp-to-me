// Removing assertCaptcha() from addRSVP or updateRSVP used to leave every test
// passing, because the action suites mock it. Here the real check runs, with real
// sessions and PostgreSQL. Each case makes one call twice: without a token it must
// fail the captcha check and write nothing, and with a token Cloudflare accepts it
// must take effect, which proves the first call was stopped by captcha alone.
import "@/tests/helpers/english-request-locale";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../helpers/db";

const m = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) =>
      m.cookies.has(name) ? { name, value: m.cookies.get(name)! } : undefined,
    set: (name: string, value: string) => void m.cookies.set(name, value),
    delete: (name: string) => void m.cookies.delete(name),
  }),
}));
// Delivery after the response is not under test.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: vi.fn(),
}));

import { registerHostAction, sendMagicLinkAction, startAdminSetupAction } from "@/app/actions/auth";
import { createEvent } from "@/app/actions/createEvent";
import * as actions from "@/app/actions/event";
import {
  getNotificationSchedule,
  saveNotificationSchedule,
} from "@/app/actions/notification-schedule";
import {
  beginNotificationProof,
  updatePush,
  updateWhatsAppContact,
} from "@/app/actions/notifications";
import { finishOidc } from "@/app/actions/oidc";
import { updateProfileSettings } from "@/app/actions/profile";
import { POST } from "@/app/api/upload/route";
import { CaptchaVerificationError } from "@/lib/captcha";
import { CAPTCHA_RESPONSE_FIELD, type CaptchaAction } from "@/lib/captcha-types";
import { encryptConfig } from "@/lib/crypto";
import { logger } from "@/lib/logger";
import { digest } from "@/lib/login-methods";
import { finishCookie } from "@/lib/oidc";
import { COOKIE_NAME, sealSession } from "@/lib/session";

const TOKEN = "token-accepted-by-cloudflare";
const COVER = "11111111-1111-4111-8111-111111111111.png";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const APP = path.resolve(__dirname, "../../../app");

let root: string;
const uploads = () => readdirSync(path.join(root, "data", "uploads")).sort();

async function seed() {
  const [host, cohost, guest] = await Promise.all(
    (["host", "cohost", "guest"] as const).map((name) =>
      db.user.create({
        data: { name, email: `${name}@example.test`, role: name === "guest" ? "GUEST" : "HOST" },
      })
    )
  );
  const event = await db.event.create({
    data: {
      title: "Party",
      slug: "captcha-party",
      hostId: host.id,
      startAt: new Date(Date.now() + 14 * 86_400_000),
      timezone: "UTC",
      status: "PUBLISHED",
      visibility: "PUBLIC",
      passwordHash: null,
      coHosts: { create: { userId: cohost.id } },
      infoSections: { create: { type: "info", content: "Bring a coat" } },
      rsvpFields: { create: { label: "Song request", fieldType: "TEXT" } },
      polls: {
        create: {
          question: "When?",
          requireRsvp: false,
          allowGuestsToAdd: true,
          options: { create: { text: "Now" } },
        },
      },
    },
    include: {
      coHosts: true,
      infoSections: true,
      rsvpFields: true,
      polls: { include: { options: true } },
    },
  });
  const rsvp = (guestName: string, approved: boolean) =>
    db.rSVP.create({
      data: { eventId: event.id, guestName, status: "GOING", responded: true, approved },
    });
  return {
    host,
    guest,
    event,
    poll: event.polls[0],
    going: await rsvp("Going guest", true),
    pending: await rsvp("Pending guest", false),
  };
}
type Seed = Awaited<ReturnType<typeof seed>>;
type Actor = "host" | "guest" | "anonymous";
type Call = (s: Seed, token: string | null) => Promise<unknown>;
interface Case {
  /** Function that makes the check, as "<file under app/>#<function>". */
  site: string;
  label: CaptchaAction;
  as: Actor;
  call: Call;
  prepare?: (s: Seed) => Promise<unknown>;
  /** For actions that return their result without writing anything. */
  effect?: (result: unknown) => void;
}

const row = (
  site: string,
  label: CaptchaAction,
  as: Actor,
  call: Call,
  extra: Pick<Case, "prepare" | "effect"> = {}
): Case => ({ site, label, as, call, ...extra });

const patchEvent = (data: Parameters<typeof db.event.update>[0]["data"]) => (s: Seed) =>
  db.event.update({ where: { id: s.event.id }, data });

const form = (values: Record<string, string | Blob>, token: string | null) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  if (token) data.set(CAPTCHA_RESPONSE_FIELD, token);
  return data;
};

const E = "actions/event/";
const cases: Record<string, Case> = {
  // Account, sign-in and profile
  startAdminSetupAction: row(
    "actions/auth.ts#startAdminSetupAction",
    "register",
    "anonymous",
    (_, t) => startAdminSetupAction("admin@example.test", "Admin", t)
  ),
  sendMagicLinkAction: row("actions/auth.ts#sendMagicLinkAction", "signin", "anonymous", (_, t) =>
    sendMagicLinkAction("guest@example.test", undefined, t)
  ),
  registerHostAction: row("actions/auth.ts#registerHostAction", "register", "anonymous", (_, t) =>
    registerHostAction("new@example.test", "New host", "", t)
  ),
  finishOidc: row(
    "actions/oidc.ts#finishOidc",
    "register",
    "anonymous",
    (_, t) => finishOidc("receipt", { name: "New host", inviteCode: "" }, t),
    {
      prepare: async () => {
        m.cookies.set(finishCookie(), "pending-key");
        await db.authTransaction.create({
          data: {
            id: digest("oidc:pending", "pending-key"),
            browserHash: digest("oidc:finish", "pending-key"),
            purpose: "oidc:finish",
            provider: "google",
            expiresAt: new Date(Date.now() + 60_000),
            data: encryptConfig(
              JSON.stringify({
                issuer: "https://accounts.google.com",
                subject: "subject",
                email: null,
                name: "New host",
                chatId: null,
                redirect: "/",
                register: true,
              })
            ),
          },
        });
      },
    }
  ),
  updateProfileSettings: row(
    "actions/profile.ts#updateProfileSettings",
    "profile_edit",
    "guest",
    (_, t) => updateProfileSettings({ name: "Renamed" }, t)
  ),
  beginNotificationProof: row(
    "actions/notifications.ts#beginNotificationProof",
    "profile_edit",
    "guest",
    (_, t) =>
      beginNotificationProof(
        { kind: "profile" },
        { channel: "email", destination: "other@example.test" },
        t
      )
  ),
  "updatePush (begin)": row(
    "actions/notifications.ts#updatePush",
    "profile_edit",
    "guest",
    (_, t) =>
      updatePush(
        { kind: "profile" },
        {
          action: "begin",
          provider: "ntfys",
          label: "Phone",
          fields: { url: "ntfys://ntfy.sh/captcha-topic" },
        },
        t
      )
  ),
  "updateWhatsAppContact (save)": row(
    "actions/notifications.ts#updateWhatsAppContact",
    "profile_edit",
    "guest",
    (_, t) =>
      updateWhatsAppContact({ kind: "profile" }, { action: "save", phone: "+14155550111" }, t),
    // No WhatsApp gateway is configured, so the accepted call stops at the next check.
    { effect: (result) => expect(result).toMatchObject({ code: "verificationUnavailable" }) }
  ),

  // Guests
  requestRsvpVerification: row(
    `${E}rsvp.ts#requestRsvpVerification`,
    "rsvp_create",
    "anonymous",
    (s, t) =>
      actions.requestRsvpVerification(
        { eventId: s.event.id, channel: "email", destination: "new@example.test" },
        t
      )
  ),
  verifyEventPassword: row(
    `${E}rsvp.ts#verifyEventPassword`,
    "event_password",
    "anonymous",
    (s, t) => actions.verifyEventPassword(s.event.slug, "open sesame", t),
    { prepare: async (s) => patchEvent({ passwordHash: await bcrypt.hash("open sesame", 4) })(s) }
  ),
  addRSVP: row(`${E}rsvp.ts#addRSVP`, "rsvp_create", "anonymous", (s, t) =>
    actions.addRSVP({ eventId: s.event.id, guestName: "New guest", status: "GOING" }, t)
  ),
  updateRSVP: row(`${E}rsvp.ts#updateRSVP`, "rsvp_edit", "anonymous", (s, t) =>
    actions.updateRSVP(s.going.editToken, { status: "MAYBE" }, t)
  ),
  submitQuestionnaireResponse: row(
    `${E}rsvpFields.ts#submitQuestionnaireResponse`,
    "questionnaire_submit",
    "anonymous",
    (s, t) =>
      actions.submitQuestionnaireResponse(
        {
          eventId: s.event.id,
          respondentName: "Visitor",
          answers: { [s.event.rsvpFields[0].id]: "Any" },
        },
        t
      ),
    { prepare: patchEvent({ rsvpEnabled: false }) }
  ),
  addComment: row(`${E}comments.ts#addComment`, "comment", "anonymous", (s, t) =>
    actions.addComment(
      {
        eventId: s.event.id,
        guestName: "Going guest",
        body: "See you there",
        guestEditToken: s.going.editToken,
      },
      t
    )
  ),
  "castVote (vote)": row(`${E}polls.ts#castVote`, "poll_vote", "anonymous", (s, t) =>
    actions.castVote(s.poll.id, s.poll.options[0].id, "Visitor", true, undefined, t)
  ),
  "castVote (retract)": row(`${E}polls.ts#ownedVoteIdentities`, "poll_vote", "anonymous", (s, t) =>
    actions.castVote(s.poll.id, s.poll.options[0].id, "Visitor", false, undefined, t)
  ),
  addPollOption: row(`${E}polls.ts#addPollOption`, "poll_option", "anonymous", (s, t) =>
    actions.addPollOption(s.poll.id, "Later", "Visitor", undefined, t)
  ),
  inviteFriendAsGuest: row(
    `${E}invites.ts#inviteFriendAsGuest`,
    "guest_invite",
    "anonymous",
    (s, t) =>
      actions.inviteFriendAsGuest(
        s.event.id,
        s.going.editToken,
        "friend@example.test",
        t,
        "Friend"
      ),
    { prepare: patchEvent({ visibility: "PRIVATE", guestsCanInvite: true }) }
  ),

  // Hosts
  createEvent: row("actions/createEvent.ts#createEvent", "event_create", "host", (_, t) =>
    createEvent(form({ title: "Second", startDate: "2099-01-01", startTime: "19:00" }, t))
  ),
  updateRsvpAsHost: row(`${E}rsvp.ts#updateRsvpAsHost`, "rsvp_edit", "host", (s, t) =>
    actions.updateRsvpAsHost(s.going.id, { status: "MAYBE" }, t)
  ),
  approveRsvp: row(`${E}rsvp.ts#moderateRsvp`, "rsvp_moderation", "host", (s, t) =>
    actions.approveRsvp(s.pending.id, undefined, t)
  ),
  declineRsvp: row(`${E}rsvp.ts#moderateRsvp`, "rsvp_moderation", "host", (s, t) =>
    actions.declineRsvp(s.pending.id, undefined, t)
  ),
  addWalkIn: row(`${E}checkins.ts#addWalkIn`, "walkin_create", "host", (s, t) =>
    actions.addWalkIn({ eventId: s.event.id, guestName: "Walk-in", totalPartySize: 1 }, t)
  ),
  sendGuestInvitations: row(`${E}invites.ts#sendGuestInvitations`, "host_invite", "host", (s, t) =>
    actions.sendGuestInvitations(
      s.event.id,
      [
        {
          contact: "friend@example.test",
          name: "Friend",
          expectedDisposition: "new",
          expectedGuestName: "Friend",
        },
      ],
      t
    )
  ),
  createPoll: row(`${E}polls.ts#createPoll`, "poll_manage", "host", (s, t) =>
    actions.createPoll(s.event.id, "Where?", ["Here", "There"], false, false, false, t)
  ),
  updatePollSettings: row(`${E}polls.ts#updatePollSettings`, "poll_manage", "host", (s, t) =>
    actions.updatePollSettings(s.poll.id, { locked: true }, t)
  ),
  addPotluckItem: row(`${E}potluck.ts#addPotluckItem`, "potluck_manage", "host", (s, t) =>
    actions.addPotluckItem(s.event.id, "Salad", 1, t)
  ),
  addCoHost: row(`${E}cohosts.ts#addCoHost`, "cohost_manage", "host", (s, t) =>
    actions.addCoHost(s.event.id, "helper@example.test", t)
  ),
  updateCoHostDisplayName: row(
    `${E}cohosts.ts#updateCoHostDisplayName`,
    "cohost_manage",
    "host",
    (s, t) => actions.updateCoHostDisplayName(s.event.coHosts[0].id, "Helper", t)
  ),
  sendBlast: row(`${E}blasts.ts#sendBlast`, "message_send", "host", (s, t) =>
    actions.sendBlast(s.event.id, "Doors open at seven", ["ALL"], t)
  ),
  addEventUpdate: row(`${E}blasts.ts#addEventUpdate`, "event_update", "host", (s, t) =>
    actions.addEventUpdate(s.event.id, "New parking area", false, t)
  ),
  sendEventEmailTest: row(`${E}emails.ts#sendEventEmailTest`, "email_test", "host", (s, t) =>
    actions.sendEventEmailTest(s.event.id, "invite", t)
  ),
  addRsvpField: row(`${E}rsvpFields.ts#addRsvpField`, "rsvp_field", "host", (s, t) =>
    actions.addRsvpField(
      s.event.id,
      { label: "Diet", fieldType: "TEXT", required: false, order: 1 },
      t
    )
  ),
  updateRsvpField: row(`${E}rsvpFields.ts#updateRsvpField`, "rsvp_field", "host", (s, t) =>
    actions.updateRsvpField(s.event.rsvpFields[0].id, { label: "Diet" }, t)
  ),
  addInfoSection: row(`${E}infoSections.ts#addInfoSection`, "event_content", "host", (s, t) =>
    actions.addInfoSection(
      { eventId: s.event.id, type: "info", title: null, content: "Hello", url: null, order: 1 },
      t
    )
  ),
  updateInfoSection: row(`${E}infoSections.ts#updateInfoSection`, "event_content", "host", (s, t) =>
    actions.updateInfoSection(s.event.infoSections[0].id, { content: "New", url: null }, t)
  ),
  previewEventUrl: row(
    `${E}urls.ts#previewEventUrl`,
    "event_settings",
    "host",
    (s, t) => actions.previewEventUrl(s.event.id, "party", t),
    { effect: (result) => expect(result).toMatchObject({ slug: expect.stringMatching(/^party/) }) }
  ),
  saveEventUrl: row(`${E}urls.ts#saveEventUrl`, "event_settings", "host", (s, t) =>
    actions.saveEventUrl(
      s.event.id,
      {
        expectedSlug: s.event.slug,
        expectedVisibility: "PUBLIC",
        slug: "renamed-party",
        visibility: "PUBLIC",
        confirmLinkChange: true,
      },
      t
    )
  ),
  saveNotificationSchedule: row(
    "actions/notification-schedule.ts#saveNotificationSchedule",
    "event_settings",
    "host",
    async (s, t) => {
      const current = await getNotificationSchedule(s.event.id);
      if (!current.success) throw new Error("schedule fixture failed");
      const { revision } = current.data;
      return saveNotificationSchedule(s.event.id, { revision, hours: [24], nudge: false }, t);
    }
  ),
  saveEventField: row(`${E}settings.ts#saveEventField`, "event_edit", "host", (s, t) =>
    actions.saveEventField(s.event.id, "title", "Renamed", t)
  ),
  saveEventLocation: row(`${E}settings.ts#saveEventLocation`, "event_edit", "host", (s, t) =>
    actions.saveEventLocation(
      s.event.id,
      { locationType: "PHYSICAL", locationName: "Hall", locationAddress: null, virtualUrl: null },
      t
    )
  ),
  saveEventTheme: row(`${E}settings.ts#saveEventTheme`, "event_theme", "host", (s, t) =>
    actions.saveEventTheme(
      s.event.id,
      "BOLD",
      "#111111",
      "#222222",
      "#333333",
      null,
      null,
      undefined,
      t
    )
  ),
  saveEventSettings: row(`${E}settings.ts#saveEventSettings`, "event_settings", "host", (s, t) =>
    actions.saveEventSettings(s.event.id, { capacity: 50 }, t)
  ),
  saveEventDates: row(`${E}settings.ts#saveEventDates`, "event_edit", "host", (s, t) =>
    actions.saveEventDates(s.event.id, "2099-01-01T12:00", null, t)
  ),
  saveCoverImage: row(`${E}settings.ts#saveCoverImage`, "image_assign", "host", (s, t) =>
    actions.saveCoverImage(s.event.id, `/api/uploads/${COVER}`, t)
  ),
};

const uploadCase = row("api/upload/route.ts#handlePost", "image_upload", "host", (_, t) =>
  POST(
    new NextRequest("http://localhost:3000/api/upload", {
      method: "POST",
      body: form({ file: new File([PNG], "photo.png", { type: "image/png" }) }, t),
    })
  )
);

/** One digest per table, so any insert, update or delete anywhere is noticed. */
async function databaseState() {
  const tables = await db.$queryRaw<{ name: string }[]>`
    SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema() ORDER BY 1`;
  const parts = tables.map(
    ({ name }) =>
      `SELECT '${name}' AS name, md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS digest FROM "${name}" t`
  );
  const rows = await db.$queryRawUnsafe<{ name: string; digest: string }[]>(
    parts.join(" UNION ALL ")
  );
  return Object.fromEntries(rows.map((r) => [r.name, r.digest]));
}

async function signIn(s: Seed, actor: Actor) {
  if (actor === "anonymous") return;
  const user = s[actor];
  const session = await db.session.create({
    data: {
      userId: user.id,
      token: `captcha-${actor}`,
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  m.cookies.set(
    COOKIE_NAME,
    await sealSession({
      userId: user.id,
      email: user.email!,
      role: user.role,
      sessionId: session.id,
    })
  );
}

/** Actions report a failed check by throwing or by returning an error. */
const settle = (promise: Promise<unknown>) =>
  promise.then(
    (value) => ({ value, error: undefined }),
    (error: unknown) => ({ value: undefined, error })
  );

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "captcha-uploads-"));
  mkdirSync(path.join(root, "data", "uploads"), { recursive: true });
  writeFileSync(path.join(root, "data", "uploads", COVER), PNG);
  await truncateAll();
  m.cookies.clear();
  vi.stubEnv("TURNSTILE_SITE_KEY", "test-site-key");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "test-secret-key");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

async function enforce({ label, as, call, prepare, effect }: Case) {
  const s = await seed();
  await prepare?.(s);
  await signIn(s, as);
  const siteverify = vi.fn(async (url: unknown) => {
    if (!String(url).startsWith("https://challenges.cloudflare.com/"))
      throw new Error("unexpected network request");
    return Response.json({ success: true, action: label, hostname: "localhost" });
  });
  vi.stubGlobal("fetch", siteverify);
  vi.spyOn(process, "cwd").mockReturnValue(root);
  const warn = vi.spyOn(logger, "warn");
  const captchaFailures = () => warn.mock.calls.filter(([event]) => event === "captcha.failed");

  const before = await databaseState();
  const cookiesBefore = [...m.cookies];
  const rejected = await settle(call(s, null));
  expect(captchaFailures()).toEqual([
    ["captcha.failed", { action: label, reason: "missing_or_invalid_token" }],
  ]);
  if (rejected.value instanceof Response) expect(rejected.value.status).toBe(400);
  else if (rejected.error) expect(rejected.error).toBeInstanceOf(CaptchaVerificationError);
  else
    expect(rejected.value).toSatisfy(
      (v: { success?: boolean; error?: unknown }) => v.success !== true && !!v.error
    );
  expect(await databaseState()).toEqual(before);
  expect([...m.cookies]).toEqual(cookiesBefore);
  expect(uploads()).toEqual([COVER]);
  expect(siteverify).not.toHaveBeenCalled();

  const accepted = await settle(call(s, TOKEN));
  expect(siteverify).toHaveBeenCalled();
  expect(captchaFailures()).toHaveLength(1);
  if (effect) effect(accepted.value);
  else expect(await databaseState()).not.toEqual(before);
}

describe("captcha enforcement", () => {
  it.each(Object.entries(cases))("%s needs a captcha token", async (_name, testCase) => {
    await enforce(testCase);
  });

  it("the upload route needs a captcha token and stores no file without one", async () => {
    await enforce(uploadCase);
    expect(uploads()).toHaveLength(2);
  });

  it("covers every function under app/ that checks captcha", () => {
    const sites = readdirSync(APP, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !file.startsWith("generated"))
      .flatMap((file) => {
        let current = "";
        return readFileSync(path.join(APP, file), "utf8")
          .split("\n")
          .flatMap((line) => {
            current = /^(?:export )?(?:async )?function (\w+)/.exec(line)?.[1] ?? current;
            return /\bassertCaptcha\(/.test(line) ? [`${file}#${current}`] : [];
          });
      });
    const covered = [...Object.values(cases), uploadCase].map((testCase) => testCase.site);
    expect([...new Set(covered)].sort()).toEqual(sites.sort());
  });
});
