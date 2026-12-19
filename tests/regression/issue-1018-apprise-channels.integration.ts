// #1018 integration verification against PostgreSQL: GUEST fixed-origin Apprise enrollment,
// all-category routing, INHERIT/CUSTOM per-RSVP scoping, edit-token isolation, private-tier
// personal login, post-queue cancellation, isolated WhatsApp opt-in/invitations, and migration backfill.
import "@/tests/helpers/english-request-locale";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { encryptConfig } from "@/lib/crypto";
import { db, truncateAll } from "../integration/helpers/db";
import {
  changePush,
  createPersonalAppriseAdapter,
  loginEndpoint,
  pushView,
} from "@/lib/notifications/push";
import { readManagement, saveManagement, updateWhatsAppOptIn } from "@/lib/notifications/manage";
import { previewGuestInvitations, sendGuestInvitations } from "@/app/actions/event/invites";
import { deliver } from "@/lib/notifications/service";
import { recipientSelect, resolveRecipients } from "@/lib/notifications/resolve";
import type { EventUpdateMessage, TransportContext } from "@/lib/notifications/types";

const state = vi.hoisted(() => ({
  send: vi.fn(),
  session: null as null | { userId: string; role: "ADMIN" | "HOST" | "GUEST"; email: string },
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/lib/apprise/client", () => ({ sendAppriseNotificationWithSignal: state.send }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: async () => ({ success: true }) }));
vi.mock("@/lib/clientIp", () => ({ isTrustedIpConfigured: () => false }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: async () => undefined }));
vi.mock("@/lib/session-user", () => ({
  getSessionUser: async () =>
    state.session
      ? {
          id: state.session.userId,
          role: state.session.role,
          email: state.session.email,
          phone: null,
          whatsappNumber: null,
        }
      : null,
}));
vi.mock("@/lib/session", () => ({
  getSession: async () =>
    state.session
      ? {
          userId: state.session.userId,
          role: state.session.role,
          email: state.session.email,
          sessionId: "sess-1",
        }
      : null,
}));

const hostId = "host-1";
const guestId = "guest-1";
const unsignedRsvpId = "rsvp-unsigned";
const linkedRsvpId = "rsvp-linked";
const eventId = "evt-5c";
const slug = "party-5c";

async function enrollEndpoint(
  userId: string,
  provider: "pushover" | "discord" | "barks",
  label: string
) {
  await db.notificationChallenge.updateMany({ data: { createdAt: new Date(Date.now() - 120000) } });
  const fields: Record<string, string> =
    provider === "pushover"
      ? {
          userKey: "uQiRzpo4DXghDmr9QzzfQu27cmVRsG",
          apiToken: "azGDORePK8gMaC0QOYAMyEEuzJnyUi",
          device: "pixel-9",
        }
      : provider === "discord"
        ? {
            webhookId: "123456789012345678",
            webhookToken: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
          }
        : { url: "barks://lan.example/deviceKey12345" };

  if (provider === "pushover") {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ status: 1, devices: ["pixel-9"] }))
    );
  }

  await changePush(userId, { action: "begin", provider, fields, label }, "en-US");
  vi.unstubAllGlobals();

  const row = await db.notificationConnection.findFirstOrThrow({ where: { userId, label } });
  const code = state.send.mock.calls.at(-1)?.[1].body.match(/\b\d{8}\b/)?.[0];
  expect(code).toMatch(/^\d{8}$/);
  await changePush(userId, { action: "verify", id: row.id, code }, "en-US");
  return row.id;
}

describe("#1018 PostgreSQL integration — personal Apprise & WhatsApp", () => {
  beforeEach(async () => {
    await truncateAll();
    vi.unstubAllGlobals();
    state.send.mockReset().mockResolvedValue({ status: "accepted" });
    state.session = null;

    await db.systemConfig.createMany({
      data: [
        { key: "apprise_api_url", value: "http://apprise:8000" },
        { key: "push_pushover", value: "true" },
        { key: "push_discord", value: "true" },
        { key: "push_barks", value: "true" },
        { key: "personal_login", value: "true" },
        {
          key: "apprise_whatsapp_url",
          value: encryptConfig(
            JSON.stringify({
              server: "http://apprise:8000",
              channel: "whatsapp",
              raw: "whatsapp://EAA1234567890abcdefghij@123456789012345",
            })
          ),
        },
        { key: "whatsapp_enabled", value: "true" },
        { key: "whatsapp_template_invitation", value: "rsvp_invitation" },
        { key: "whatsapp_template_confirmation", value: "rsvp_confirmation" },
        { key: "whatsapp_template_updates", value: "rsvp_updates" },
        { key: "whatsapp_template_reminders", value: "rsvp_reminders" },
        { key: "whatsapp_template_host_alerts", value: "rsvp_host" },
      ],
    });

    await db.user.createMany({
      data: [
        {
          id: hostId,
          email: "host@example.test",
          phone: "+15550000001",
          role: "HOST",
          name: "Host",
        },
        {
          id: guestId,
          email: "guest@example.test",
          phone: "+15550000002",
          role: "GUEST",
          name: "Guest",
        },
      ],
    });
    await db.event.create({
      data: {
        id: eventId,
        hostId,
        slug,
        title: "Rooftop Mixer",
        startAt: new Date("2099-06-01T18:00:00Z"),
        status: "PUBLISHED",
        visibility: "PUBLIC",
        rsvpEnabled: true,
        hostAlertsEnabled: true,
      },
    });
    await db.rSVP.createMany({
      data: [
        {
          id: linkedRsvpId,
          eventId,
          userId: guestId,
          guestName: "Ada",
          guestEmail: "guest@example.test",
          status: "GOING",
          editToken: "tok-linked",
          approved: true,
        },
        {
          id: unsignedRsvpId,
          eventId,
          userId: null,
          guestName: "Bob",
          guestEmail: "bob@example.test",
          status: "GOING",
          editToken: "tok-unsigned",
          approved: true,
        },
      ],
    });
  });

  it("tests only a caller-owned active destination, independently of event selection", async () => {
    const id = await enrollEndpoint(guestId, "discord", "Chat");
    state.send.mockClear();
    await expect(changePush(hostId, { action: "test", id }, "en-US")).rejects.toThrow(
      "unauthorized"
    );
    await changePush(guestId, { action: "test", id }, "en-US");
    expect(state.send).toHaveBeenCalledOnce();
    expect(state.send.mock.calls[0][1].body).toContain("Test notice");
    await changePush(guestId, { action: "remove", id }, "en-US");
    await expect(changePush(guestId, { action: "test", id }, "en-US")).rejects.toThrow();
    expect(state.send).toHaveBeenCalledOnce();
  });
  it("allows GUEST enrollment, all-category delivery, per-RSVP CUSTOM selection, and isolates edit-token viewers", async () => {
    const pushoverId = await enrollEndpoint(guestId, "pushover", "Ada Pixel");
    const discordId = await enrollEndpoint(guestId, "discord", "Ada Discord");
    await expect(enrollEndpoint(guestId, "barks", "Admin Only")).rejects.toThrow("unauthorized");

    // Select both endpoints at profile level, enable 'apprise' across all guest categories.
    await changePush(
      guestId,
      { action: "select", mode: "INHERIT", ids: [pushoverId, discordId], revision: 0 },
      "en-US"
    );
    state.session = { userId: guestId, role: "GUEST", email: "guest@example.test" };

    const profileData = await readManagement({ kind: "profile" });
    expect(profileData.offered).toContain("apprise");
    await saveManagement(
      { kind: "profile" },
      {
        revision: profileData.revision,
        categories: [
          { category: "updates", channels: ["email", "apprise"] },
          { category: "reminders", channels: ["email", "apprise"] },
          { category: "confirmations", channels: ["email", "apprise"] },
          { category: "host_alerts", channels: ["email", "apprise"] },
        ],
      }
    );

    // Signed-in linked RSVP viewer sees push controls; switches this event to Pushover-only CUSTOM.
    const linkedScope = { kind: "rsvp" as const, rsvpId: linkedRsvpId };
    const linkedView = await pushView(guestId, linkedScope);
    expect(linkedView?.endpoints).toHaveLength(2);
    await changePush(
      guestId,
      { action: "select", mode: "CUSTOM", ids: [pushoverId], revision: linkedView!.revision },
      "en-US",
      linkedScope
    );

    // Unsigned edit-token viewer never sees personal push controls.
    state.session = null;
    const unsignedData = await readManagement({ kind: "rsvp", slug, token: "tok-unsigned" });
    expect(unsignedData.push).toBeUndefined();
    expect(unsignedData.offered).not.toContain("apprise");
    await expect(
      changePush(guestId, { action: "select", mode: "CUSTOM", ids: [], revision: 0 }, "en-US", {
        kind: "rsvp",
        rsvpId: unsignedRsvpId,
      })
    ).rejects.toThrow();

    // Deliver update across both RSVPs: only Pushover (private tier, CUSTOM) receives the full message for Ada.
    state.send.mockClear();
    const row = await db.rSVP.findUniqueOrThrow({
      where: { id: linkedRsvpId },
      select: recipientSelect,
    });
    const msg: EventUpdateMessage = {
      kind: "event_update",
      id: "upd-live",
      operation: "updates",
      eventId,
      eventSlug: slug,
      eventTitle: "Rooftop Mixer",
      body: "Secret door code 7788",
      hostName: "Host",
    };
    const report = await deliver(msg, await resolveRecipients("updates", [row]));
    expect(report.summary.accepted).toBeGreaterThanOrEqual(1);
    const appriseCalls = state.send.mock.calls.map((c) => c[1].urls as string);
    expect(appriseCalls.some((u) => u.startsWith("pover://"))).toBe(true);
    expect(appriseCalls.some((u) => u.startsWith("discord://"))).toBe(false);
    expect(
      state.send.mock.calls.find((c) => (c[1].urls as string).startsWith("pover://"))?.[1].body
    ).toContain("Secret door code 7788");
  });

  it("enforces private-tier personal login for GUEST and blocks shared-tier and ADMIN-only providers", async () => {
    const pushoverId = await enrollEndpoint(guestId, "pushover", "Ada Phone");
    const discordId = await enrollEndpoint(guestId, "discord", "Ada Group");

    expect(await loginEndpoint(guestId, pushoverId, 1, "pushover")).not.toBeNull();
    expect(await loginEndpoint(guestId, discordId, 1, "discord")).toBeNull();
    expect(await loginEndpoint(guestId, pushoverId, 1, "barks")).toBeNull();

    await db.systemConfig.update({ where: { key: "personal_login" }, data: { value: "false" } });
    expect(await loginEndpoint(guestId, pushoverId, 1, "pushover")).toBeNull();
  });

  it("rechecks revocation, disabled provider, generation, preferences, and reminder drift before submission", async () => {
    const pushoverId = await enrollEndpoint(guestId, "pushover", "Ada Phone");
    await changePush(
      guestId,
      { action: "select", mode: "INHERIT", ids: [pushoverId], revision: 0 },
      "en-US"
    );
    state.session = { userId: guestId, role: "GUEST", email: "guest@example.test" };
    const profileBefore = await readManagement({ kind: "profile" });
    await saveManagement(
      { kind: "profile" },
      {
        revision: profileBefore.revision,
        categories: [
          { category: "updates", channels: ["apprise"] },
          { category: "reminders", channels: ["apprise"] },
          { category: "confirmations", channels: ["apprise"] },
          { category: "host_alerts", channels: ["apprise"] },
        ],
      }
    );
    state.session = null;

    const adapter = await createPersonalAppriseAdapter();
    const baseTarget = {
      recipientId: guestId,
      destination: `rsvp:${linkedRsvpId}`,
      locale: "en-US" as const,
    };

    for (const reason of [
      "generation",
      "disabled",
      "preferences",
      "reminderDate",
      "revoked",
    ] as const) {
      state.send.mockClear();
      const ctx: TransportContext = {
        async run(task) {
          if (reason === "generation") {
            await db.notificationConnection.update({
              where: { id: pushoverId },
              data: { generation: { increment: 1 } },
            });
          } else if (reason === "disabled") {
            await db.systemConfig.update({
              where: { key: "push_pushover" },
              data: { value: "false" },
            });
          } else if (reason === "preferences") {
            await db.notificationCategoryPreference.updateMany({
              where: { settingsId: `profile:${guestId}`, category: "reminders" },
              data: { channels: [] },
            });
          } else if (reason === "reminderDate") {
            await db.event.update({
              where: { id: eventId },
              data: { startAt: new Date("2099-07-01T18:00:00Z") },
            });
          } else if (reason === "revoked") {
            await changePush(guestId, { action: "remove", id: pushoverId }, "en-US");
          }
          return task(new AbortController().signal);
        },
      };

      const msg: EventUpdateMessage = {
        kind: "event_update",
        id: "rem-" + reason,
        operation: "reminders",
        eventId,
        eventSlug: slug,
        eventTitle: "Rooftop Mixer",
        expectedStartAt: new Date("2099-06-01T18:00:00Z").getTime(),
        body: "Reminder",
        hostName: "Host",
      };
      const [outcome] = await adapter.deliver(msg, [baseTarget], ctx);
      expect(outcome.status).toBe("skipped");
      expect(state.send).not.toHaveBeenCalled();

      // Restore state between cases.
      if (reason === "generation") {
        await db.notificationConnection.update({
          where: { id: pushoverId },
          data: { generation: 1 },
        });
      } else if (reason === "disabled") {
        await db.systemConfig.update({ where: { key: "push_pushover" }, data: { value: "true" } });
      } else if (reason === "preferences") {
        await db.notificationCategoryPreference.updateMany({
          where: { settingsId: `profile:${guestId}`, category: "reminders" },
          data: { channels: ["apprise"] },
        });
      } else if (reason === "reminderDate") {
        await db.event.update({
          where: { id: eventId },
          data: { startAt: new Date("2099-06-01T18:00:00Z") },
        });
      }
    }
  });

  it("isolates WhatsApp opt-in and host WhatsApp invitations from SMS phone numbers and proof", async () => {
    // 1. Explicit WhatsApp opt-in on profile never alters User.phone or NotificationConnection.
    state.session = { userId: guestId, role: "GUEST", email: "guest@example.test" };
    await updateWhatsAppOptIn({ kind: "profile" }, { action: "save", phone: "+447700900123" });
    const guest = await db.user.findUniqueOrThrow({ where: { id: guestId } });
    expect(guest.whatsappNumber).toBe("+447700900123");
    expect(guest.phone).toBe("+15550000002");
    expect(await db.notificationConnection.count({ where: { userId: guestId } })).toBe(0);

    // 2. Host sends explicit WHATSAPP invitation; creates Invitation(channel="WHATSAPP") + RsvpContact("whatsapp"), never SMS.
    state.session = { userId: hostId, role: "HOST", email: "host@example.test" };
    state.send.mockClear();
    const res = await sendGuestInvitations(
      eventId,
      [
        {
          contact: "+15557654321",
          name: "Carl",
          channel: "WHATSAPP",
          expectedDisposition: "new",
          expectedGuestName: "Carl",
        },
      ],
      "captcha-ok"
    );
    expect(res.results).toEqual([{ contact: "+15557654321", status: "sent", guestName: "Carl" }]);
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(state.send.mock.calls[0][1].urls).toContain("whatsapp://rsvp_invitation:");

    const inviteRow = await db.invitation.findFirstOrThrow({
      where: { eventId, sentTo: "+15557654321" },
    });
    expect(inviteRow.channel).toBe("WHATSAPP");
    const rsvpRow = await db.rSVP.findUniqueOrThrow({
      where: { id: inviteRow.rsvpId! },
      include: { contacts: true },
    });
    expect(rsvpRow.guestPhone).toBeNull();
    expect(rsvpRow.contacts).toEqual([
      expect.objectContaining({ channel: "whatsapp", destination: "+15557654321" }),
    ]);
  });

  it("backfills host_alerts with 'apprise' for existing Phase 4/5B organizers without touching guest categories", async () => {
    const sql = readFileSync(
      resolve(
        "prisma/postgres-migrations/20261214090000_phase_5c_apprise_channels_whatsapp/migration.sql"
      ),
      "utf8"
    )
      .replace(/^BEGIN;\s*/m, "")
      .replace(/\s*COMMIT;\s*$/m, "");

    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query(`
        CREATE SCHEMA phase5c_backfill_test;
        SET LOCAL search_path TO phase5c_backfill_test;
        CREATE TYPE "AppriseSelectionMode" AS ENUM ('INHERIT', 'CUSTOM');
        CREATE TYPE "NotificationChannel" AS ENUM ('EMAIL', 'SMS', 'BOTH');
        CREATE TABLE "User" (
          id TEXT PRIMARY KEY,
          "notificationChannel" "NotificationChannel" NOT NULL DEFAULT 'BOTH',
          "emailNotifications" BOOLEAN NOT NULL DEFAULT true,
          "smsNotifications" BOOLEAN NOT NULL DEFAULT true,
          "deletedAt" TIMESTAMPTZ
        );
        CREATE TABLE "NotificationSettings" (
          id TEXT PRIMARY KEY,
          "userId" TEXT,
          channels TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          "blockedChannels" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          "legacyChannels" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
          revision INTEGER NOT NULL DEFAULT 0,
          "appriseSelectionMode" "AppriseSelectionMode" NOT NULL DEFAULT 'INHERIT'
        );
        CREATE TABLE "NotificationCategoryPreference" (
          id TEXT PRIMARY KEY,
          "settingsId" TEXT NOT NULL,
          category TEXT NOT NULL,
          channels TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]
        );
        CREATE TABLE "NotificationConnection" (
          id TEXT PRIMARY KEY,
          "userId" TEXT NOT NULL,
          channel TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'ACTIVE',
          "revokedAt" TIMESTAMPTZ,
          selected BOOLEAN NOT NULL DEFAULT false,
          generation INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE "NotificationBinding" (
          id TEXT PRIMARY KEY,
          "settingsId" TEXT,
          channel TEXT NOT NULL,
          "connectionId" TEXT,
          "connectionGeneration" INTEGER,
          "revokedAt" TIMESTAMPTZ
        );
        INSERT INTO "User" (id) VALUES ('host-5c');
        INSERT INTO "NotificationConnection" (id, "userId", channel, selected)
        VALUES ('conn-5c', 'host-5c', 'apprise', true);
        INSERT INTO "NotificationSettings" (id, "userId", channels)
        VALUES ('profile:host-5c', 'host-5c', ARRAY['email', 'sms']::TEXT[]);
        INSERT INTO "NotificationSettings" (id, "userId", channels, "appriseSelectionMode")
        VALUES ('organizer:evt-5c:host-5c', 'host-5c', ARRAY['email', 'sms']::TEXT[], 'CUSTOM');
        INSERT INTO "NotificationBinding" (id, "settingsId", channel, "connectionId", "connectionGeneration")
        VALUES ('bind-5c', 'organizer:evt-5c:host-5c', 'apprise', 'conn-5c', 1);
      `);
      await client.query(sql);

      const waCol = await client.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = 'phase5c_backfill_test' AND table_name = 'User' AND column_name = 'whatsappNumber'`
      );
      expect(waCol.rows).toHaveLength(1);

      const profileCats = await client.query(
        `SELECT category, channels FROM "NotificationCategoryPreference" WHERE "settingsId" = 'profile:host-5c'`
      );
      expect(profileCats.rows.find((c) => c.category === "host_alerts")?.channels).toContain(
        "apprise"
      );
      expect(profileCats.rows.find((c) => c.category === "updates")).toBeUndefined();

      const orgCats = await client.query(
        `SELECT category, channels FROM "NotificationCategoryPreference" WHERE "settingsId" = 'organizer:evt-5c:host-5c'`
      );
      expect(orgCats.rows.find((c) => c.category === "host_alerts")?.channels).toContain("apprise");
      await client.query("ROLLBACK");
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      await client.end();
    }
  });

  it("allows profile WhatsApp opt-in when only host_alerts template is configured while keeping RSVP opt-in guest-only", async () => {
    await db.systemConfig.updateMany({
      where: {
        key: {
          in: [
            "whatsapp_template_confirmation",
            "whatsapp_template_updates",
            "whatsapp_template_reminders",
          ],
        },
      },
      data: { value: "" },
    });

    state.session = { userId: hostId, role: "HOST", email: "host@example.test" };
    const hostProfile = await readManagement({ kind: "profile" });
    expect(hostProfile.offered).toContain("whatsapp");
    await updateWhatsAppOptIn({ kind: "profile" }, { action: "save", phone: "+447700900456" });
    await saveManagement(
      { kind: "profile" },
      {
        revision: hostProfile.revision,
        categories: [
          { category: "updates", channels: ["email"] },
          { category: "reminders", channels: ["email"] },
          { category: "confirmations", channels: ["email"] },
          { category: "host_alerts", channels: ["email", "whatsapp"] },
        ],
      }
    );
    const updatedHost = await db.user.findUniqueOrThrow({ where: { id: hostId } });
    expect(updatedHost.whatsappNumber).toBe("+447700900456");

    state.session = { userId: guestId, role: "GUEST", email: "guest@example.test" };
    const guestRsvp = await readManagement({ kind: "rsvp", slug, token: "tok-linked" });
    expect(guestRsvp.offered).not.toContain("whatsapp");
    await expect(
      updateWhatsAppOptIn(
        { kind: "rsvp", slug, token: "tok-linked" },
        { action: "save", phone: "+447700900789" }
      )
    ).rejects.toThrow("verificationUnavailable");
  });

  it("blocks WHATSAPP invitations on passwordless PRIVATE events in preview and send, allowing once a password is set", async () => {
    await db.event.update({
      where: { id: eventId },
      data: { visibility: "PRIVATE", passwordHash: null },
    });

    state.session = { userId: hostId, role: "HOST", email: "host@example.test" };
    await expect(
      previewGuestInvitations(eventId, [
        { contact: "+15557650001", name: "Eve", channel: "WHATSAPP" },
      ])
    ).rejects.toThrow("private access links");

    const blocked = await sendGuestInvitations(
      eventId,
      [
        {
          contact: "+15557650001",
          name: "Eve",
          channel: "WHATSAPP",
          expectedDisposition: "new",
          expectedGuestName: "Eve",
        },
      ],
      "captcha-ok"
    );
    expect(blocked.success).toBe(false);
    expect(blocked.results[0].status).toBe("failed");
    expect(blocked.results[0].error).toContain("private access links");
    expect(await db.invitation.count({ where: { eventId, sentTo: "+15557650001" } })).toBe(0);
    expect(
      await db.rsvpContact.count({
        where: { eventId, channel: "whatsapp", destination: "+15557650001" },
      })
    ).toBe(0);

    await db.event.update({ where: { id: eventId }, data: { passwordHash: "$2b$10$hash" } });
    state.send.mockClear();
    const allowed = await sendGuestInvitations(
      eventId,
      [
        {
          contact: "+15557650001",
          name: "Eve",
          channel: "WHATSAPP",
          expectedDisposition: "new",
          expectedGuestName: "Eve",
        },
      ],
      "captcha-ok"
    );
    expect(allowed.results).toEqual([
      { contact: "+15557650001", status: "sent", guestName: "Eve" },
    ]);
  });
});
