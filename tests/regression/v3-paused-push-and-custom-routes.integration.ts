// Batch 1.2 PostgreSQL integration tests (V3-QC-02 / F-06 and F-05):
// - V3-QC-02 / F-06: switching an event from INHERIT to CUSTOM must not create new bindings for
//   profile-selected paused or sidecar-unavailable destinations; existing same-scope paused
//   bindings stay retained across unrelated saves (including disabled-provider bindings across
//   both Organizer and RSVP scopes), produce zero sends while paused (with positive send control),
//   reject non-empty ids on Event INHERIT, and Profile deselection must clear a paused
//   disabled-provider selection.
// - F-05: CUSTOM route resolution must require exact owner userId, ACTIVE status, non-nullish
//   verifiedAt, and valid endpointKind; originFilter() must verify server match for ALL personal
//   Apprise providers (applying origin checks only to custom providers).
import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../integration/helpers/db";
import { encryptConfig } from "@/lib/crypto";
import { invalidateCapabilities } from "@/lib/apprise/capabilities";
import { changePush } from "@/lib/notifications/push";
import { describeRsvpRoutes, originFilter, rsvpRouteStates } from "@/lib/notifications/resolve";
import { describeOrganizerRoutes, notifyHostAlert, notifyRsvp } from "@/lib/notifications/service";

const send = vi.hoisted(() => vi.fn());
vi.mock("@/lib/apprise/client", () => ({ sendAppriseNotificationWithSignal: send }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: async () => ({ success: true }) }));
vi.mock("@/lib/clientIp", () => ({ isTrustedIpConfigured: () => false }));

const userId = "owner";
const eventId = "event";
const rsvpId = "rsvp-1";
const SERVER_A = "https://apprise-a.example.test";
const SERVER_B = "https://apprise-b.example.test";

let availableSchemes = ["discord", "ntfy", "ntfys"];
let onDetails: (() => Promise<void> | void) | null = null;

const setConfig = (key: string, value: string) =>
  db.systemConfig.upsert({ where: { key }, create: { key, value }, update: { value } });

async function createActiveEndpoint(opts: {
  label: string;
  providerKey: "ntfys" | "discord";
  urls: string;
  server?: string;
  selected?: boolean;
}) {
  return db.notificationConnection.create({
    data: {
      userId,
      channel: "apprise",
      providerKey: opts.providerKey,
      endpointKind: opts.providerKey === "ntfys" ? "admin_custom" : "reviewed_provider",
      label: opts.label,
      status: "ACTIVE",
      selected: opts.selected ?? false,
      verifiedAt: new Date(),
      destination: encryptConfig(
        JSON.stringify({
          userId,
          provider: opts.providerKey,
          server: opts.server ?? SERVER_A,
          urls: opts.urls,
        })
      ),
    },
  });
}

function sendHostAlert() {
  return notifyHostAlert(eventId, {
    id: `alert-${Math.random().toString(36).slice(2)}`,
    kind: "host_alert",
    options: {
      eventTitle: "Party",
      eventSlug: "party",
      guestName: "Alice",
      status: "GOING",
      plusOneCount: 0,
      goingCount: 1,
      maybeCount: 0,
      noCount: 0,
    },
  });
}

function sendConfirmation() {
  return notifyRsvp(rsvpId, {
    id: `confirm-${Math.random().toString(36).slice(2)}`,
    kind: "confirmation",
    options: {
      eventTitle: "Party",
      eventSlug: "party",
      guestName: "Host Guest",
      status: "GOING",
      editToken: "edit-token-123",
      startAt: new Date("2099-01-01T18:00:00Z"),
    },
  });
}

beforeEach(async () => {
  await truncateAll();
  invalidateCapabilities();
  availableSchemes = ["discord", "ntfy", "ntfys"];
  onDetails = null;
  vi.stubEnv("ENCRYPTION_KEY", "test-encryption-key-that-is-at-least-32-bytes");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/status")) {
        return new Response(
          JSON.stringify({
            degraded: false,
            stateless_enabled: true,
            status: { details: ["OK"] },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.endsWith("/details")) {
        if (onDetails) await onDetails();
        return new Response(
          JSON.stringify({
            version: "2.4.0",
            schemas: [
              {
                protocols: availableSchemes.filter((s) => s !== "ntfys"),
                secure_protocols: availableSchemes.filter((s) => s === "ntfys"),
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("not found", { status: 404 });
    })
  );
  send.mockReset().mockResolvedValue({ status: "accepted" });
  await setConfig("apprise_api_url", SERVER_A);
  await setConfig("push_ntfys", "true");
  await setConfig("push_discord", "true");
  await setConfig("apprise_trusted_origins", "https://one.example");

  await db.user.create({
    data: { id: userId, email: "host@example.test", role: "HOST", preferredLocale: "en-US" },
  });
  await db.event.create({
    data: {
      id: eventId,
      hostId: userId,
      slug: "party",
      title: "Party",
      startAt: new Date("2099-01-01T18:00:00Z"),
      status: "PUBLISHED",
      visibility: "PUBLIC",
      hostAlertsEnabled: true,
    },
  });
  await db.rSVP.create({
    data: {
      id: rsvpId,
      eventId,
      userId,
      guestName: "Host Guest",
      status: "GOING",
      approved: true,
      editToken: "edit-token-123",
    },
  });
  await db.notificationSettings.create({
    data: {
      id: `profile:${userId}`,
      userId,
      channels: ["email", "apprise"],
      categories: {
        create: [
          { category: "host_alerts", channels: ["apprise"] },
          { category: "confirmations", channels: ["apprise"] },
        ],
      },
    },
  });
});

afterEach(() => {
  invalidateCapabilities();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("V3-QC-02 / F-06: paused destination retention scoping", () => {
  it("refuses creating new event CUSTOM bindings for profile-selected paused destinations and produces zero sends while paused (with positive control)", async () => {
    const usable = await createActiveEndpoint({
      label: "Usable",
      providerKey: "discord",
      urls: "discord://123456789012345678/test-token",
      selected: true,
    });
    const paused = await createActiveEndpoint({
      label: "PausedOrigin",
      providerKey: "ntfys",
      urls: "ntfys://two.example/second",
      selected: true,
    });

    // Event INHERIT rejects non-empty ids explicitly.
    await expect(
      changePush(
        userId,
        { action: "select", mode: "INHERIT", ids: [usable.id], revision: 0 },
        "en-US",
        eventId
      )
    ).rejects.toThrow();
    await expect(
      changePush(
        userId,
        { action: "select", mode: "INHERIT", ids: [usable.id], revision: 0 },
        "en-US",
        { kind: "rsvp", rsvpId }
      )
    ).rejects.toThrow();

    // Organizer and RSVP INHERIT -> CUSTOM cannot include profile-selected paused endpoint.
    await expect(
      changePush(
        userId,
        { action: "select", mode: "CUSTOM", ids: [usable.id, paused.id], revision: 0 },
        "en-US",
        eventId
      )
    ).rejects.toThrow();
    await expect(
      changePush(
        userId,
        { action: "select", mode: "CUSTOM", ids: [usable.id, paused.id], revision: 0 },
        "en-US",
        { kind: "rsvp", rsvpId }
      )
    ).rejects.toThrow();

    // Switching with usable IDs only succeeds in both scopes.
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [usable.id], revision: 0 },
      "en-US",
      eventId
    );
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [usable.id], revision: 0 },
      "en-US",
      { kind: "rsvp", rsvpId }
    );

    // Positive send control while active.
    await sendHostAlert();
    await sendConfirmation();
    expect(send).toHaveBeenCalledTimes(2);

    // Pause the usable endpoint by changing apprise_api_url; zero sends occur.
    send.mockClear();
    await setConfig("apprise_api_url", SERVER_B);
    await sendHostAlert();
    await sendConfirmation();
    expect(send).not.toHaveBeenCalled();

    // Same-scope paused binding is preserved on unrelated save.
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [usable.id], revision: 1 },
      "en-US",
      eventId
    );
    expect(
      await db.notificationBinding.count({
        where: { settingsId: `organizer:${eventId}:${userId}`, connectionId: usable.id },
      })
    ).toBe(1);

    // Restoring server resumes sends.
    await setConfig("apprise_api_url", SERVER_A);
    await sendHostAlert();
    await sendConfirmation();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("blocks newly selecting sidecar-unavailable schemes while retaining existing same-scope bindings", async () => {
    const discord = await createActiveEndpoint({
      label: "Discord",
      providerKey: "discord",
      urls: "discord://123456789012345678/test-token",
    });

    // Sidecar omits discord scheme -> new selection rejected with providerUnavailable in Profile,
    // Organizer, and RSVP scopes.
    availableSchemes = ["ntfy", "ntfys"];
    invalidateCapabilities();
    await expect(
      changePush(
        userId,
        { action: "select", mode: "INHERIT", ids: [discord.id], revision: 0 },
        "en-US"
      )
    ).rejects.toThrow("providerUnavailable");
    await expect(
      changePush(
        userId,
        { action: "select", mode: "CUSTOM", ids: [discord.id], revision: 0 },
        "en-US",
        eventId
      )
    ).rejects.toThrow("providerUnavailable");
    await expect(
      changePush(
        userId,
        { action: "select", mode: "CUSTOM", ids: [discord.id], revision: 0 },
        "en-US",
        { kind: "rsvp", rsvpId }
      )
    ).rejects.toThrow("providerUnavailable");

    // Sidecar restores discord -> bind in Organizer and RSVP scopes.
    availableSchemes = ["discord", "ntfy", "ntfys"];
    invalidateCapabilities();
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [discord.id], revision: 0 },
      "en-US",
      eventId
    );
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [discord.id], revision: 0 },
      "en-US",
      { kind: "rsvp", rsvpId }
    );

    // Sidecar drops discord again -> retaining already-bound same-scope CUSTOM binding succeeds.
    availableSchemes = ["ntfy", "ntfys"];
    invalidateCapabilities();
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [discord.id], revision: 1 },
      "en-US",
      eventId
    );
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [discord.id], revision: 1 },
      "en-US",
      { kind: "rsvp", rsvpId }
    );
    expect(
      await db.notificationBinding.count({
        where: { settingsId: `organizer:${eventId}:${userId}`, connectionId: discord.id },
      })
    ).toBe(1);
    expect(
      await db.notificationBinding.count({
        where: { settingsId: `rsvp:${rsvpId}`, connectionId: discord.id },
      })
    ).toBe(1);
  });

  it("clears a disabled-provider selection on Profile, preserves omitted event bindings, and resumes after re-enable", async () => {
    const custom = await createActiveEndpoint({
      label: "Custom",
      providerKey: "ntfys",
      urls: "ntfys://one.example/first",
      selected: true,
    });
    const usable = await createActiveEndpoint({
      label: "Discord",
      providerKey: "discord",
      urls: "discord://123456789012345678/test-token",
    });

    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [custom.id], revision: 0 },
      "en-US",
      eventId
    );
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [custom.id], revision: 0 },
      "en-US",
      { kind: "rsvp", rsvpId }
    );

    await setConfig("push_ntfys", "false");
    // Unrelated CUSTOM saves omitting the hidden disabled-provider binding preserve it in both Event scopes.
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [usable.id], revision: 1 },
      "en-US",
      eventId
    );
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [usable.id], revision: 1 },
      "en-US",
      { kind: "rsvp", rsvpId }
    );
    expect(
      await db.notificationBinding.count({
        where: { settingsId: `organizer:${eventId}:${userId}`, connectionId: custom.id },
      })
    ).toBe(1);
    expect(
      await db.notificationBinding.count({
        where: { settingsId: `rsvp:${rsvpId}`, connectionId: custom.id },
      })
    ).toBe(1);

    // While push_ntfys is disabled, sends deliver only to usable, never to custom.
    send.mockClear();
    await sendHostAlert();
    await sendConfirmation();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.map(([, req]) => req.urls)).toEqual([
      "discord://123456789012345678/test-token",
      "discord://123456789012345678/test-token",
    ]);

    // Clearing usable leaves the preserved disabled-provider bindings intact, reports missing, and sends nothing.
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [], revision: 2 },
      "en-US",
      eventId
    );
    await changePush(userId, { action: "select", mode: "CUSTOM", ids: [], revision: 2 }, "en-US", {
      kind: "rsvp",
      rsvpId,
    });
    expect(
      await db.notificationBinding.count({
        where: { settingsId: `organizer:${eventId}:${userId}`, connectionId: custom.id },
      })
    ).toBe(1);
    expect(
      await db.notificationBinding.count({
        where: { settingsId: `rsvp:${rsvpId}`, connectionId: custom.id },
      })
    ).toBe(1);
    expect((await describeOrganizerRoutes(eventId, userId))?.states.apprise.state).toBe("missing");
    expect((await describeRsvpRoutes(rsvpId, ["confirmations"]))?.contacts.apprise.state).toBe(
      "missing"
    );
    send.mockClear();
    await sendHostAlert();
    await sendConfirmation();
    expect(send).not.toHaveBeenCalled();

    // Profile deselection clears the paused disabled-provider selection and blocks re-selection.
    await changePush(userId, { action: "select", mode: "INHERIT", ids: [], revision: 0 }, "en-US");
    expect(
      (await db.notificationConnection.findUniqueOrThrow({ where: { id: custom.id } })).selected
    ).toBe(false);
    await expect(
      changePush(
        userId,
        { action: "select", mode: "INHERIT", ids: [custom.id], revision: 1 },
        "en-US"
      )
    ).rejects.toThrow();

    // Re-enabling restores delivery to the original preserved bindings in both Event scopes
    // without any additional Event selection save.
    await setConfig("push_ntfys", "true");
    expect((await describeOrganizerRoutes(eventId, userId))?.states.apprise.state).toBe("ready");
    expect((await describeRsvpRoutes(rsvpId, ["confirmations"]))?.contacts.apprise.state).toBe(
      "ready"
    );
    send.mockClear();
    await sendHostAlert();
    await sendConfirmation();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.map(([, req]) => req.urls)).toEqual([
      "ntfys://one.example/first",
      "ntfys://one.example/first",
    ]);

    // Profile can re-select custom once enabled again.
    await changePush(
      userId,
      { action: "select", mode: "INHERIT", ids: [custom.id], revision: 1 },
      "en-US"
    );
    expect(
      (await db.notificationConnection.findUniqueOrThrow({ where: { id: custom.id } })).selected
    ).toBe(true);
  });

  it("rejects new event selections when sidecar config changes between capability probe and transactional write", async () => {
    const discord = await createActiveEndpoint({
      label: "Discord",
      providerKey: "discord",
      urls: "discord://123456789012345678/test-token",
    });

    // Direct probe-to-write drift: rotate apprise_api_auth during /details.
    onDetails = async () => {
      await setConfig("apprise_api_auth", encryptConfig("rotated:creds"));
      await setConfig("apprise_api_auth_url", SERVER_A);
    };
    invalidateCapabilities();
    await expect(
      changePush(
        userId,
        { action: "select", mode: "CUSTOM", ids: [discord.id], revision: 0 },
        "en-US",
        eventId
      )
    ).rejects.toThrow("providerUnavailable");
    expect(
      await db.notificationBinding.count({
        where: { settingsId: `organizer:${eventId}:${userId}`, connectionId: discord.id },
      })
    ).toBe(0);

    // Concurrent exclusive config lock: admin commits auth change while changePush waits on
    // the shared telegram:bot-config advisory lock after its capability probe finishes.
    await setConfig("apprise_api_auth", "");
    await setConfig("apprise_api_auth_url", "");
    invalidateCapabilities();

    let probeDone!: () => void;
    const probeFinished = new Promise<void>((resolve) => {
      probeDone = resolve;
    });
    let lockHeld!: (pid: number) => void;
    const adminHoldsLock = new Promise<number>((resolve) => {
      lockHeld = resolve;
    });
    let releaseAdmin!: () => void;
    const adminCanCommit = new Promise<void>((resolve) => {
      releaseAdmin = resolve;
    });
    onDetails = () => {
      probeDone();
    };

    const adminTx = db.$transaction(async (tx) => {
      const [{ pid: adminPid }] = await tx.$queryRaw<
        Array<{ pid: number }>
      >`SELECT pg_backend_pid()::int AS pid`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('telegram:bot-config',0))`;
      lockHeld(adminPid);
      await adminCanCommit;
      await tx.systemConfig.upsert({
        where: { key: "apprise_api_auth" },
        create: { key: "apprise_api_auth", value: encryptConfig("concurrent:creds") },
        update: { value: encryptConfig("concurrent:creds") },
      });
      await tx.systemConfig.upsert({
        where: { key: "apprise_api_auth_url" },
        create: { key: "apprise_api_auth_url", value: SERVER_A },
        update: { value: SERVER_A },
      });
    });

    let changePromise: Promise<unknown> | undefined;
    try {
      const adminPid = await adminHoldsLock;
      changePromise = changePush(
        userId,
        { action: "select", mode: "CUSTOM", ids: [discord.id], revision: 0 },
        "en-US",
        eventId
      );
      await probeFinished;

      // Poll briefly until changePush is waiting on the shared advisory lock held by adminPid.
      let waiting = 0;
      for (let i = 0; i < 40; i++) {
        const rows = await db.$queryRaw<Array<{ waiting: number }>>`
          SELECT count(*)::int AS waiting
          FROM pg_locks
          WHERE locktype = 'advisory'
            AND mode = 'ShareLock'
            AND NOT granted
            AND ${adminPid} = ANY(pg_blocking_pids(pid))
        `;
        waiting = rows[0]?.waiting ?? 0;
        if (waiting > 0) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(waiting).toBeGreaterThan(0);

      releaseAdmin();
      await adminTx;
      await expect(changePromise).rejects.toThrow("providerUnavailable");
    } finally {
      releaseAdmin();
      await adminTx.catch(() => {});
      await changePromise?.catch(() => {});
    }

    expect(
      await db.notificationBinding.count({
        where: { settingsId: `organizer:${eventId}:${userId}`, connectionId: discord.id },
      })
    ).toBe(0);
  });
});

describe("F-05: CUSTOM route resolution enforces ACTIVE status, owner, proof, endpointKind, and server match", () => {
  it("reports pending, revoked, unverified, wrong/missing owner, and missing endpointKind connections as missing", async () => {
    const ep = await createActiveEndpoint({
      label: "Discord",
      providerKey: "discord",
      urls: "discord://123456789012345678/test-token",
    });

    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [ep.id], revision: 0 },
      "en-US",
      eventId
    );
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [ep.id], revision: 0 },
      "en-US",
      { kind: "rsvp", rsvpId }
    );

    expect((await describeOrganizerRoutes(eventId, userId))?.states.apprise.state).toBe("ready");
    expect((await describeRsvpRoutes(rsvpId, ["confirmations"]))?.contacts.apprise.state).toBe(
      "ready"
    );

    const now = new Date();
    for (const badStatus of ["PENDING", "REVOKED"] as const) {
      await db.notificationConnection.update({
        where: { id: ep.id },
        data: {
          status: badStatus,
          verifiedAt: badStatus === "PENDING" ? null : now,
          revokedAt: badStatus === "REVOKED" ? now : null,
          expiresAt: badStatus === "PENDING" ? new Date(Date.now() + 60_000) : null,
        },
      });
      expect((await describeOrganizerRoutes(eventId, userId))?.states.apprise.state).toBe(
        "missing"
      );
      expect((await describeRsvpRoutes(rsvpId, ["confirmations"]))?.contacts.apprise.state).toBe(
        "missing"
      );
    }

    // Pure route resolver rejects missing owner and missing/undefined verifiedAt.
    const baseBinding = {
      rsvpId,
      settingsId: `rsvp:${rsvpId}`,
      channel: "apprise",
      destination: null,
      revokedAt: null,
      connectionId: ep.id,
      connectionGeneration: 1,
    };
    const rsvpOpts = {
      appriseConfigured: true,
      allowedAppriseProviders: ["discord"],
      settingsById: new Map([[`rsvp:${rsvpId}`, { appriseSelectionMode: "CUSTOM" }]]),
    };
    for (const badConnection of [
      { status: "ACTIVE", verifiedAt: now, revokedAt: null, generation: 1, providerKey: "discord" },
      {
        userId,
        status: "ACTIVE",
        verifiedAt: undefined,
        revokedAt: null,
        generation: 1,
        providerKey: "discord",
      },
      {
        userId,
        status: "ACTIVE",
        verifiedAt: null,
        revokedAt: null,
        generation: 1,
        providerKey: "discord",
      },
    ]) {
      expect(
        rsvpRouteStates(
          { id: rsvpId, userId, user: { role: "HOST", preferredLocale: "en-US" } },
          [{ ...baseBinding, connection: badConnection }],
          [],
          null,
          rsvpOpts
        ).apprise.state
      ).toBe("missing");
    }

    // originFilter rejects personal Apprise rows with missing or mismatched endpointKind.
    const eligible = await originFilter(
      { apprise_api_url: SERVER_A, push_discord: "true" },
      new Map([[userId, "HOST"]])
    );
    expect(
      eligible({
        userId,
        channel: "apprise",
        providerKey: "discord",
        destination: ep.destination,
      })
    ).toBe(false);
    expect(
      eligible({
        userId,
        channel: "apprise",
        providerKey: "discord",
        endpointKind: "admin_custom",
        destination: ep.destination,
      })
    ).toBe(false);
    expect(
      eligible({
        userId,
        channel: "apprise",
        providerKey: "discord",
        endpointKind: "reviewed_provider",
        destination: ep.destination,
      })
    ).toBe(true);

    await db.notificationConnection.update({
      where: { id: ep.id },
      data: { status: "ACTIVE", expiresAt: null, revokedAt: null, verifiedAt: now },
    });
    expect((await describeOrganizerRoutes(eventId, userId))?.states.apprise.state).toBe("ready");
    expect((await describeRsvpRoutes(rsvpId, ["confirmations"]))?.contacts.apprise.state).toBe(
      "ready"
    );
  });

  it("checks server match for all personal providers and applies origin checks only to custom providers", async () => {
    const reviewed = await createActiveEndpoint({
      label: "Discord",
      providerKey: "discord",
      urls: "discord://123456789012345678/test-token",
      selected: true,
    });
    await setConfig("apprise_trusted_origins", "");
    expect((await describeOrganizerRoutes(eventId, userId))?.states.apprise.state).toBe("ready");
    expect((await describeRsvpRoutes(rsvpId, ["confirmations"]))?.contacts.apprise.state).toBe(
      "ready"
    );

    await setConfig("apprise_api_url", SERVER_B);
    expect((await describeOrganizerRoutes(eventId, userId))?.states.apprise.state).toBe("missing");
    expect((await describeRsvpRoutes(rsvpId, ["confirmations"]))?.contacts.apprise.state).toBe(
      "missing"
    );

    await setConfig("apprise_api_url", SERVER_A);
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [reviewed.id], revision: 0 },
      "en-US",
      eventId
    );
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [reviewed.id], revision: 0 },
      "en-US",
      { kind: "rsvp", rsvpId }
    );
    await setConfig("apprise_api_url", SERVER_B);
    expect((await describeOrganizerRoutes(eventId, userId))?.states.apprise.state).toBe("missing");
    expect((await describeRsvpRoutes(rsvpId, ["confirmations"]))?.contacts.apprise.state).toBe(
      "missing"
    );

    await setConfig("apprise_api_url", SERVER_A);
    await setConfig("apprise_trusted_origins", "https://one.example");
    const custom = await createActiveEndpoint({
      label: "CustomNtfy",
      providerKey: "ntfys",
      urls: "ntfys://one.example/first",
      selected: true,
    });
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [custom.id], revision: 1 },
      "en-US",
      eventId
    );
    await changePush(
      userId,
      { action: "select", mode: "CUSTOM", ids: [custom.id], revision: 1 },
      "en-US",
      { kind: "rsvp", rsvpId }
    );

    expect((await describeOrganizerRoutes(eventId, userId))?.states.apprise.state).toBe("ready");
    expect((await describeRsvpRoutes(rsvpId, ["confirmations"]))?.contacts.apprise.state).toBe(
      "ready"
    );

    await setConfig("apprise_trusted_origins", "https://other.example");
    expect((await describeOrganizerRoutes(eventId, userId))?.states.apprise.state).toBe("missing");
    expect((await describeRsvpRoutes(rsvpId, ["confirmations"]))?.contacts.apprise.state).toBe(
      "missing"
    );

    await setConfig("apprise_trusted_origins", "https://one.example");
    expect((await describeOrganizerRoutes(eventId, userId))?.states.apprise.state).toBe("ready");
    expect((await describeRsvpRoutes(rsvpId, ["confirmations"]))?.contacts.apprise.state).toBe(
      "ready"
    );
  });
});
