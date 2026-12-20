import { describe, it, expect, vi, beforeEach } from "vitest";
import { encryptConfig } from "@/lib/crypto";

const {
  mockUserCount,
  mockEventCount,
  mockRsvpCount,
  mockCheckInCount,
  mockHostInviteCodeCount,
  mockUserFindMany,
  mockUserFindUnique,
  mockUserCreate,
  mockUserUpdate,
  mockUserUpdateMany,
  mockUserDelete,
  mockMagicTokenCreate,
  mockEventFindMany,
  mockEventDelete,
  mockHostInviteCodeFindMany,
  mockHostInviteCodeCreate,
  mockHostInviteCodeDelete,
  mockHostInviteCodeFindUnique,
  mockSystemConfigFindMany,
  mockSystemConfigFindUnique,
  mockSystemConfigUpsert,
  mockSystemConfigDeleteMany,
  mockGetSession,
  mockTestEmailConfig,
  mockSendWelcomeEmail,
  mockRunBackup,
  mockListBackups,
  mockDeleteBackup,
  mockGetBackupKeepCount,
  mockTransaction,
  mockThemePresetFindMany,
  mockThemePresetAggregate,
  mockThemePresetCreate,
  mockThemePresetUpdate,
  mockThemePresetDelete,
  mockThemePresetFindUnique,
  mockRsvpDeleteMany,
  mockCoHostDeleteMany,
  mockMagicTokenDeleteMany,
  mockSessionDeleteMany,
  mockEventUpdateMany,
} = vi.hoisted(() => ({
  mockUserCount: vi.fn(),
  mockEventCount: vi.fn(),
  mockRsvpCount: vi.fn(),
  mockCheckInCount: vi.fn(),
  mockHostInviteCodeCount: vi.fn(),
  mockUserFindMany: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockUserCreate: vi.fn(),
  mockUserUpdate: vi.fn(),
  mockUserUpdateMany: vi.fn(),
  mockUserDelete: vi.fn(),
  mockMagicTokenCreate: vi.fn(),
  mockEventFindMany: vi.fn(),
  mockEventDelete: vi.fn(),
  mockHostInviteCodeFindMany: vi.fn(),
  mockHostInviteCodeCreate: vi.fn(),
  mockHostInviteCodeDelete: vi.fn(),
  mockHostInviteCodeFindUnique: vi.fn(),
  mockSystemConfigFindMany: vi.fn(),
  mockSystemConfigFindUnique: vi.fn(),
  mockSystemConfigUpsert: vi.fn(),
  mockSystemConfigDeleteMany: vi.fn(),
  mockGetSession: vi.fn(),
  mockTestEmailConfig: vi.fn(),
  mockSendWelcomeEmail: vi.fn(),
  mockRunBackup: vi.fn(),
  mockListBackups: vi.fn(),
  mockDeleteBackup: vi.fn(),
  mockGetBackupKeepCount: vi.fn(),
  mockTransaction: vi.fn((ops: unknown) =>
    typeof ops === "function" ? ops(mockDbProxy) : Promise.all(ops as Promise<unknown>[])
  ),
  mockThemePresetFindMany: vi.fn(),
  mockThemePresetAggregate: vi.fn(),
  mockThemePresetCreate: vi.fn(),
  mockThemePresetUpdate: vi.fn(),
  mockThemePresetDelete: vi.fn(),
  mockThemePresetFindUnique: vi.fn(),
  mockRsvpDeleteMany: vi.fn(),
  mockCoHostDeleteMany: vi.fn(),
  mockMagicTokenDeleteMany: vi.fn(),
  mockSessionDeleteMany: vi.fn(),
  mockEventUpdateMany: vi.fn(),
}));

const {
  mockNotificationConnectionUpdateMany,
  mockNotificationChallengeUpdateMany,
  mockNotificationBindingUpdateMany,
  mockDbProxy,
} = vi.hoisted(() => {
  const mockNotificationConnectionUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
  const mockNotificationChallengeUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
  const mockNotificationBindingUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
  const mockDbProxy: Record<string, unknown> = {};
  return {
    mockNotificationConnectionUpdateMany,
    mockNotificationChallengeUpdateMany,
    mockNotificationBindingUpdateMany,
    mockDbProxy,
  };
});

vi.mock("@/lib/db", () => {
  const db = {
    upload: {
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    notificationSettings: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    notificationConnection: {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      updateMany: mockNotificationConnectionUpdateMany,
    },
    notificationChallenge: {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      updateMany: mockNotificationChallengeUpdateMany,
    },
    notificationBinding: {
      updateMany: mockNotificationBindingUpdateMany,
    },
    $executeRaw: vi.fn().mockResolvedValue(1),
    user: {
      upsert: vi.fn().mockResolvedValue({}),
      count: mockUserCount,
      findMany: mockUserFindMany,
      findUnique: mockUserFindUnique,
      create: mockUserCreate,
      update: mockUserUpdate,
      updateMany: mockUserUpdateMany,
      delete: mockUserDelete,
    },
    welcomeReference: { create: mockMagicTokenCreate, deleteMany: vi.fn() },
    authTransaction: { deleteMany: vi.fn() },
    authFailure: { deleteMany: vi.fn() },
    adminRecoveryCode: { deleteMany: vi.fn() },
    signInMethod: { deleteMany: vi.fn(), updateMany: vi.fn() },
    magicToken: {
      create: mockMagicTokenCreate,
      deleteMany: mockMagicTokenDeleteMany,
    },
    event: {
      count: mockEventCount,
      findMany: mockEventFindMany,
      delete: mockEventDelete,
      updateMany: mockEventUpdateMany,
    },
    rSVP: {
      count: mockRsvpCount,
      deleteMany: mockRsvpDeleteMany,
    },
    questionnaireSubmission: {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    checkIn: {
      count: mockCheckInCount,
    },
    hostInviteCode: {
      count: mockHostInviteCodeCount,
      findMany: mockHostInviteCodeFindMany,
      create: mockHostInviteCodeCreate,
      delete: mockHostInviteCodeDelete,
      findUnique: mockHostInviteCodeFindUnique,
    },
    eventCoHost: {
      deleteMany: mockCoHostDeleteMany,
    },
    session: {
      findFirstOrThrow: vi.fn(async () => ({ id: "admin-session" })),
      deleteMany: mockSessionDeleteMany,
    },
    systemConfig: {
      findMany: mockSystemConfigFindMany,
      upsert: mockSystemConfigUpsert,
      deleteMany: mockSystemConfigDeleteMany,
      findUnique: mockSystemConfigFindUnique,
    },
    themePreset: {
      findMany: mockThemePresetFindMany,
      aggregate: mockThemePresetAggregate,
      create: mockThemePresetCreate,
      update: mockThemePresetUpdate,
      delete: mockThemePresetDelete,
      findUnique: mockThemePresetFindUnique,
    },
    $transaction: mockTransaction,
  };
  Object.assign(mockDbProxy, db);
  return { db };
});

vi.mock("@/lib/session", () => ({
  getSession: mockGetSession,
}));
vi.mock("@/i18n/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/i18n/server")>();
  return {
    ...actual,
    getRequestLocale: async () => "en-US" as const,
    getRequestTranslator: () => actual.getTranslator("en-US"),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/email", () => ({
  testEmailConfig: mockTestEmailConfig,
  sendWelcomeEmail: mockSendWelcomeEmail,
}));
vi.mock("@/lib/backup", () => ({
  runBackup: mockRunBackup,
  listBackups: mockListBackups,
  deleteBackup: mockDeleteBackup,
  getBackupKeepCount: mockGetBackupKeepCount,
}));

import {
  getAdminStats,
  getAdminUsers,
  updateUserRole,
  deleteUserAccount,
  cancelAccountDeletion,
  deleteUserAccountImmediately,
  createAdminUser,
  getAdminEvents,
  deleteEventAdmin,
  createInviteCode,
  getSystemConfig,
  updateSystemConfig,
  testEmailConfigAction,
  revokeInviteCode,
  getInviteCodes,
  createBackupAction,
  listBackupsAction,
  deleteBackupAction,
  getBackupConfig,
  updateBackupConfigAction,
  getThemePresets,
  createThemePreset,
  updateThemePreset,
  deleteThemePreset,
  getPresetIconSummaries,
  resetAllEmailTemplatesAction,
  getEmailTemplatesAdmin,
  previewEmailTemplateAction,
  saveTelegramBotAction,
  previewTelegramBotAction,
} from "@/app/actions/admin";
import { resolveEmailTheme } from "@/lib/email-theme";

describe("app/actions/admin", () => {
  const ADMIN_ID = "admin-1";

  beforeEach(() => {
    mockUserCount.mockResolvedValue(0);
    mockSystemConfigFindMany.mockResolvedValue([]);
    vi.clearAllMocks();
  });

  describe("Authorization check", () => {
    it("throws error if user is not an admin", async () => {
      mockGetSession.mockResolvedValue({ userId: "user-1", email: "u@example.com", role: "HOST" });
      await expect(getAdminStats()).rejects.toThrow("Forbidden: Admin access required");
      await expect(updateSystemConfig("default_locale", "es-ES")).rejects.toThrow(
        "Forbidden: Admin access required"
      );
      expect(mockSystemConfigUpsert).not.toHaveBeenCalled();
    });
  });

  describe("Admin operations (Authorized)", () => {
    beforeEach(() => {
      mockGetSession.mockResolvedValue({
        userId: ADMIN_ID,
        sessionId: "admin-session",
        email: "admin@example.com",
        role: "ADMIN",
      });
    });

    it("fetches system statistics", async () => {
      mockUserCount.mockResolvedValue(10);
      mockEventCount.mockResolvedValue(5);
      mockRsvpCount.mockResolvedValue(30);
      mockCheckInCount.mockResolvedValue(12);
      mockHostInviteCodeCount.mockResolvedValue(2);

      const stats = await getAdminStats();

      expect(stats.totalUsers).toBe(10);
      expect(stats.totalEvents).toBe(5);
      expect(stats.totalRsvps).toBe(30);
      expect(stats.totalCheckIns).toBe(12);
      expect(stats.totalInviteCodes).toBe(2);
    });

    it("lists all system users", async () => {
      const mockUsers = [{ id: "u-1", name: "Joe", email: "joe@example.com", role: "HOST" }];
      mockUserFindMany.mockResolvedValue(mockUsers);

      const users = await getAdminUsers();
      expect(users).toEqual({ items: mockUsers, page: 1, hasMore: false });
      expect(mockUserFindMany).toHaveBeenCalled();
    });

    it("updates user role", async () => {
      mockUserFindUnique.mockResolvedValueOnce({ role: "HOST" });
      mockUserUpdate.mockResolvedValue({ id: "u-1", role: "ADMIN" });
      const res = await updateUserRole("u-1", "ADMIN");
      expect(res.success).toBe(true);
      expect(mockUserUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "u-1", role: "HOST" },
          data: { role: "ADMIN" },
        })
      );
    });

    it("prevents changing own admin role", async () => {
      await expect(updateUserRole(ADMIN_ID, "HOST")).rejects.toThrow(
        "You cannot change your own admin role."
      );
    });

    it("prevents changing the role of the system user", async () => {
      await expect(updateUserRole("system", "HOST")).rejects.toThrow(
        "You cannot change the role of the system user."
      );
    });

    it("prevents scheduling the system user for deletion", async () => {
      await expect(deleteUserAccount("system")).rejects.toThrow(
        "You cannot delete the system user."
      );
    });

    it("schedules user account for deletion", async () => {
      mockUserFindUnique.mockResolvedValue({
        role: "HOST",
        deletedAt: null,
        deletionScheduledAt: null,
      });
      mockEventFindMany.mockResolvedValue([]);
      mockUserUpdateMany.mockResolvedValue({ count: 1 });

      const res = await deleteUserAccount("u-1");
      expect(res.success).toBe(true);
      expect(mockUserUpdateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "u-1", deletedAt: null },
          data: expect.objectContaining({
            deletionRequestedAt: expect.any(Date),
            deletionScheduledAt: expect.any(Date),
          }),
        })
      );
      expect(mockUserDelete).not.toHaveBeenCalled();
    });

    it("refuses to schedule deletion for an already-deleted account", async () => {
      mockUserFindUnique.mockResolvedValue({
        role: "GUEST",
        deletedAt: new Date("2026-12-01T00:00:00Z"),
        deletionScheduledAt: null,
      });

      const res = await deleteUserAccount("u-1");
      expect(res).toEqual({ success: false });
      expect(mockUserUpdateMany).not.toHaveBeenCalled();
    });

    it("blocks deletion when user has upcoming published events", async () => {
      mockUserFindUnique.mockResolvedValue({
        role: "HOST",
        deletedAt: null,
        deletionScheduledAt: null,
      });
      mockEventFindMany.mockResolvedValue([{ id: "e-1", title: "Big Party", slug: "big-party" }]);

      const res = await deleteUserAccount("u-1");
      expect("blocked" in res && res.blocked).toBe(true);
      expect(mockUserUpdateMany).not.toHaveBeenCalled();
    });

    it("lists events", async () => {
      mockEventFindMany.mockResolvedValue([
        {
          id: "e-1",
          title: "BBQ",
          slug: "bbq",
          startAt: new Date(),
          status: "PUBLISHED",
          visibility: "PUBLIC",
          host: { name: "Joe", email: "joe@example.com" },
          _count: { rsvps: 5 },
        },
      ]);

      const events = await getAdminEvents();
      expect(events.items[0].title).toBe("BBQ");
      expect(events.items[0].rsvpCount).toBe(5);
    });

    it("deletes event via admin moderation", async () => {
      mockEventDelete.mockResolvedValue({ id: "e-1", theme: null });
      const res = await deleteEventAdmin("e-1");
      expect(res.success).toBe(true);
      expect(mockEventDelete).toHaveBeenCalledWith({
        where: { id: "e-1" },
        include: { theme: true },
      });
    });

    it("manages invite codes", async () => {
      const mockCode = {
        id: "c-1",
        code: "TEST_CODE",
        maxUses: null,
        expiresAt: null,
        note: "Note",
      };
      mockHostInviteCodeCreate.mockResolvedValue(mockCode);

      // Stub findUnique to ensure code doesn't exist yet
      mockHostInviteCodeFindUnique.mockResolvedValue(null);

      const res = await createInviteCode({ code: "TEST_CODE", note: "Note" });
      expect(res.success).toBe(true);
      expect(res.code).toEqual(mockCode);
    });

    it("fetches system config, masks sensitive values, and strips legacy secrets", async () => {
      mockSystemConfigFindMany.mockResolvedValue([
        { key: "open_registration", value: "true" },
        { key: "smtp_pass", value: "super-secret-password" },
        { key: "cloudflare_worker_api_secret", value: "worker-api-token" },
        { key: "cloudflare_api_token", value: "cf-api-token" },
        { key: "twilio_auth_token", value: "iv:tag:encrypted-twilio-token" },
        { key: "apprise_api_auth", value: "v2:salt:iv:tag:cipher" },
        { key: "telegram_bot_token", value: "v2:salt:iv:tag:cipher" },
        { key: "oidc_example_secret", value: "hidden" },
      ]);
      const config = await getSystemConfig();
      expect(config.open_registration).toBe("true");
      expect(config.smtp_pass).toBe("••••••••");
      expect(config).not.toHaveProperty("cloudflare_worker_api_secret");
      expect(config.cloudflare_api_token).toBe("••••••••");
      // L-5: legacy Twilio auth token must never reach the admin client at all.
      expect(config).not.toHaveProperty("twilio_auth_token");
      expect(config.apprise_api_auth).toBe("••••••••");
      expect(config.telegram_bot_token).toBe("••••••••");
      expect(config).not.toHaveProperty("oidc_example_secret");
    });

    it("masks surviving env secrets and omits legacy env secrets from admin config (L-5)", async () => {
      mockSystemConfigFindMany.mockResolvedValue([]);
      process.env.TWILIO_AUTH_TOKEN = "env-twilio-secret";
      process.env.CLOUDFLARE_API_TOKEN = "env-cf-api-secret";
      try {
        const config = await getSystemConfig();
        expect(config.cloudflare_api_token).toBe("••••••••");
        expect(config).not.toHaveProperty("twilio_auth_token");
        expect(JSON.stringify(config)).not.toContain("env-twilio-secret");
        expect(JSON.stringify(config)).not.toContain("env-cf-api-secret");
      } finally {
        delete process.env.TWILIO_AUTH_TOKEN;
        delete process.env.CLOUDFLARE_API_TOKEN;
      }
    });

    it("defaults the Telegram switch to on before bot setup and preserves an explicit opt-out", async () => {
      mockSystemConfigFindMany.mockResolvedValue([]);
      expect(await getSystemConfig()).toMatchObject({
        telegram_enabled: "true",
        telegram_bot_id: "",
      });

      mockSystemConfigFindMany.mockResolvedValue([{ key: "telegram_enabled", value: "false" }]);
      expect((await getSystemConfig()).telegram_enabled).toBe("false");
    });

    it("updates system config setting", async () => {
      mockSystemConfigUpsert.mockResolvedValue({ key: "open_registration", value: "true" });
      const res = await updateSystemConfig("open_registration", "true");
      expect(res.success).toBe(true);
      expect(mockSystemConfigUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { key: "open_registration" },
          update: { value: "true" },
          create: { key: "open_registration", value: "true" },
        })
      );
    });

    it("saves a supported installation default language (#962)", async () => {
      mockSystemConfigUpsert.mockClear();
      const res = await updateSystemConfig("default_locale", "es-ES");
      expect(res.success).toBe(true);
      expect(mockSystemConfigUpsert).toHaveBeenCalledWith({
        where: { key: "default_locale" },
        update: { value: "es-ES" },
        create: { key: "default_locale", value: "es-ES" },
      });
    });

    it("rejects an unsupported installation default language without saving (#962)", async () => {
      mockSystemConfigUpsert.mockClear();
      for (const value of ["fr-FR", "constructor", ""])
        await expect(updateSystemConfig("default_locale", value)).rejects.toThrow(
          "Choose a supported language."
        );
      expect(mockSystemConfigUpsert).not.toHaveBeenCalled();
    });

    it("reports the effective installation default language (#962)", async () => {
      const { db } = await import("@/lib/db");
      mockSystemConfigFindMany.mockResolvedValue([]);
      vi.mocked(db.systemConfig.findUnique).mockResolvedValueOnce({
        key: "default_locale",
        value: "nl-NL",
      });
      expect((await getSystemConfig()).default_locale).toBe("nl-NL");
      vi.mocked(db.systemConfig.findUnique).mockResolvedValueOnce({
        key: "default_locale",
        value: "retired",
      });
      expect((await getSystemConfig()).default_locale).toBe("en-US");
    });

    it("skips updating sensitive config setting if the value is the mask placeholder", async () => {
      mockSystemConfigUpsert.mockClear();
      const res = await updateSystemConfig("smtp_pass", "••••••••");
      expect(res.success).toBe(true);
      expect(mockSystemConfigUpsert).not.toHaveBeenCalled();
    });

    it.each([
      "email_provider",
      "smtp_pass",
      "sms_provider",
      "twilio_auth_token",
      "sms_enabled",
      "signal_login",
      "apprise_api_url",
      "apprise_api_auth",
      "apprise_api_auth_url",
      "apprise_sms_url",
      "oidc_google_secret",
      "passkeys_enabled",
    ])("rejects raw writes to %s outside the validated preview flow", async (key) => {
      mockSystemConfigUpsert.mockClear();
      await expect(updateSystemConfig(key, "true")).rejects.toThrow();
      expect(mockSystemConfigUpsert).not.toHaveBeenCalled();
    });

    it("keeps Telegram credentials and identity behind their dedicated action", async () => {
      mockSystemConfigUpsert.mockClear();
      mockSystemConfigDeleteMany.mockClear();
      await expect(updateSystemConfig("telegram_bot_token", "invalid-token")).rejects.toThrow(
        "Use the Telegram gateway settings."
      );
      expect(mockSystemConfigUpsert).not.toHaveBeenCalled();

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(
          JSON.stringify({
            ok: true,
            result: { id: 123456789, is_bot: true, username: "rsvp_test_bot" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );
      try {
        await saveTelegramBotAction(" 123456789:AAHfiqksKZ8WmR2zSjiQ7_v4TMAKdiHm9T0 ");
      } finally {
        fetchSpy.mockRestore();
      }
      const telegramUpsert = mockSystemConfigUpsert.mock.calls.find(
        (c) => c[0]?.where?.key === "telegram_bot_token"
      )?.[0];
      const botIdUpsert = mockSystemConfigUpsert.mock.calls.find(
        (c) => c[0]?.where?.key === "telegram_bot_id"
      )?.[0];
      const botUserUpsert = mockSystemConfigUpsert.mock.calls.find(
        (c) => c[0]?.where?.key === "telegram_bot_username"
      )?.[0];
      expect(telegramUpsert.create.value).toMatch(/^v2:/);
      expect(botIdUpsert.create.value).toBe("123456789");
      expect(botUserUpsert.create.value).toBe("rsvp_test_bot");

      // Direct writes to immutable bot identity keys are rejected.
      await expect(updateSystemConfig("telegram_bot_id", "999999")).rejects.toThrow(
        "derived automatically"
      );
      await expect(updateSystemConfig("telegram_bot_username", "evil")).rejects.toThrow(
        "derived automatically"
      );

      // Whitespace-only telegram_bot_token clears the token and bot identity cleanly.
      mockSystemConfigUpsert.mockClear();
      mockSystemConfigDeleteMany.mockClear();
      await expect(updateSystemConfig("telegram_bot_token", "   ")).rejects.toThrow(
        "Use the Telegram gateway settings."
      );
      mockUserFindMany.mockResolvedValue([]);
      await saveTelegramBotAction("   ", await previewTelegramBotAction(""));
      expect(mockSystemConfigDeleteMany).toHaveBeenCalledWith({
        where: {
          key: {
            in: [
              "telegram_bot_token",
              "telegram_bot_id",
              "telegram_bot_username",
              "telegram_server",
              "oidc_telegram_enabled",
              "oidc_telegram_client_id",
              "oidc_telegram_secret",
              "oidc_telegram_generation",
            ],
          },
        },
      });
      expect(mockSystemConfigUpsert).not.toHaveBeenCalled();

      mockSystemConfigUpsert.mockClear();
      await updateSystemConfig("apprise_api_auth", "••••••••");
      await updateSystemConfig("telegram_bot_token", "••••••••");
      expect(mockSystemConfigUpsert).not.toHaveBeenCalled();
    });

    it("saveTelegramBotAction returns structured errorCode and enforces server-side replacement confirmation", async () => {
      expect(await saveTelegramBotAction("not-a-token")).toEqual({
        success: false,
        errorCode: "invalid_token",
      });

      mockSystemConfigFindMany.mockResolvedValue([
        { key: "telegram_bot_id", value: "123456789" },
        { key: "telegram_bot_username", value: "old_bot" },
      ]);

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        Response.json({
          ok: true,
          result: { id: 987654321, is_bot: true, username: "new_bot" },
        })
      );

      try {
        mockUserFindMany.mockResolvedValue([]);
        // A confirmation is bound to the exact change and previous configuration.
        expect(
          await saveTelegramBotAction("987654321:CCDifferentBotTokenValueForReplacement12")
        ).toEqual({
          success: false,
          errorCode: "replace_confirmation_required",
          currentBotId: "123456789",
          currentBotUsername: "old_bot",
        });

        expect(
          await saveTelegramBotAction("987654321:CCDifferentBotTokenValueForReplacement12", {
            ...(await previewTelegramBotAction(
              "987654321:CCDifferentBotTokenValueForReplacement12"
            )),
          })
        ).toMatchObject({
          success: true,
          status: "replaced",
          botId: "987654321",
          botUsername: "new_bot",
        });
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("resetAllEmailTemplatesAction clears every email_template_ override", async () => {
      mockSystemConfigDeleteMany.mockResolvedValue({ count: 3 });
      const res = await resetAllEmailTemplatesAction();
      expect(res).toEqual({ success: true, cleared: 3 });
      expect(mockSystemConfigDeleteMany).toHaveBeenCalledWith({
        where: { key: { startsWith: "email_template_" } },
      });
    });

    it("resetAllEmailTemplatesAction reports zero when nothing was overridden", async () => {
      mockSystemConfigDeleteMany.mockResolvedValue({ count: 0 });
      const res = await resetAllEmailTemplatesAction();
      expect(res).toEqual({ success: true, cleared: 0 });
    });

    it("getEmailTemplatesAdmin lists the active presets as preview sample themes", async () => {
      const presets = [{ id: "p-winter", name: "Winter", emoji: "❄️" }];
      mockThemePresetFindMany.mockResolvedValue(presets);
      const res = await getEmailTemplatesAdmin();
      expect(res.samplePresets).toEqual(presets);
      expect(mockThemePresetFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { active: true } })
      );
    });

    it("previewEmailTemplateAction renders a preset sample theme, including admin-created presets", async () => {
      const preset = {
        base: "BOLD" as const,
        gradientFrom: "#f59e0b",
        gradientTo: "#dc2626",
        accentColor: "#bae6fd",
        fontId: null,
      };
      mockThemePresetFindUnique.mockResolvedValue(preset);
      const { html } = await previewEmailTemplateAction("invite", {}, "admin-made-preset");
      expect(mockThemePresetFindUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "admin-made-preset" } })
      );
      const theme = resolveEmailTheme({ ...preset, baseTheme: preset.base });
      expect(html.toLowerCase()).toContain(theme.linkColor.toLowerCase());
      expect(html.toLowerCase()).toContain(theme.heroFallback.toLowerCase());
    });

    it("previewEmailTemplateAction falls back to the DARK defaults for an unknown sample", async () => {
      mockThemePresetFindUnique.mockResolvedValue(null);
      const { html } = await previewEmailTemplateAction("invite", {}, "missing");
      expect(html.toLowerCase()).toContain(resolveEmailTheme().heroFallback.toLowerCase());
    });

    it("keeps cloudflare_api_token write-only: echoing the mask back is a no-op (L-5)", async () => {
      mockSystemConfigUpsert.mockClear();
      const res = await updateSystemConfig("cloudflare_api_token", "••••••••");
      expect(res.success).toBe(true);
      expect(mockSystemConfigUpsert).not.toHaveBeenCalled();
    });

    it("runs testEmailConfigAction successfully, resolving only the selected provider's masked secret in one query", async () => {
      mockTestEmailConfig.mockResolvedValue({ success: true });
      const rows = [
        { key: "smtp_pass", value: encryptConfig("actual-smtp-password") },
        { key: "smtp_host", value: "smtp.example.com" },
        { key: "cloudflare_api_token", value: encryptConfig("actual-cf-api-token") },
        { key: "cloudflare_account_id", value: "cf-account-id" },
      ];
      mockSystemConfigFindMany.mockImplementation(
        async ({ where }: { where: { key: { in: string[] } } }) =>
          rows.filter((row) => where.key.in.includes(row.key))
      );

      mockSystemConfigFindMany.mockClear();
      mockTestEmailConfig.mockClear();
      const smtpRes = await testEmailConfigAction({
        provider: "smtp",
        from: "noreply@example.com",
        smtpHost: "smtp.example.com",
        smtpPort: "587",
        smtpSecure: false,
        smtpUser: "user",
        smtpPass: "••••••••",
        cfAccountId: "cf-account-id",
        cfApiToken: "••••••••",
      });

      expect(smtpRes.success).toBe(true);
      expect(mockSystemConfigFindMany).toHaveBeenCalledTimes(1);
      expect(mockSystemConfigFindMany).toHaveBeenCalledWith({
        where: { key: { in: ["smtp_pass", "smtp_host", "smtp_auth_mode"] } },
        select: { key: true, value: true },
      });
      expect(mockTestEmailConfig).toHaveBeenCalledWith(
        "admin@example.com",
        expect.objectContaining({
          provider: "smtp",
          smtp: expect.objectContaining({
            host: "smtp.example.com",
            pass: "actual-smtp-password",
          }),
          cloudflare: expect.objectContaining({
            accountId: "cf-account-id",
            apiToken: "",
          }),
        }),
        "en-US"
      );

      mockSystemConfigFindMany.mockClear();
      mockTestEmailConfig.mockClear();
      const cfRes = await testEmailConfigAction({
        provider: "cloudflare_api",
        from: "noreply@example.com",
        smtpHost: "smtp.example.com",
        smtpPort: "587",
        smtpSecure: false,
        smtpUser: "user",
        smtpPass: "••••••••",
        cfAccountId: "cf-account-id",
        cfApiToken: "••••••••",
      });

      expect(cfRes.success).toBe(true);
      expect(mockSystemConfigFindMany).toHaveBeenCalledTimes(1);
      expect(mockSystemConfigFindMany).toHaveBeenCalledWith({
        where: { key: { in: ["cloudflare_api_token", "cloudflare_account_id"] } },
        select: { key: true, value: true },
      });
      expect(mockTestEmailConfig).toHaveBeenCalledWith(
        "admin@example.com",
        expect.objectContaining({
          provider: "cloudflare_api",
          smtp: expect.objectContaining({
            host: "smtp.example.com",
            pass: "",
          }),
          cloudflare: expect.objectContaining({
            accountId: "cf-account-id",
            apiToken: "actual-cf-api-token",
          }),
        }),
        "en-US"
      );
    });

    it("runs testEmailConfigAction and respects non-masked secrets", async () => {
      mockTestEmailConfig.mockResolvedValue({ success: true });
      const res = await testEmailConfigAction({
        provider: "cloudflare_api",
        from: "noreply@example.com",
        smtpHost: "",
        smtpPort: "587",
        smtpSecure: false,
        smtpUser: "",
        smtpPass: "",
        cfAccountId: "cf-account-id",
        cfApiToken: "newly-generated-token",
      });

      expect(res.success).toBe(true);
      expect(mockTestEmailConfig).toHaveBeenCalledWith(
        "admin@example.com",
        expect.objectContaining({
          provider: "cloudflare_api",
          cloudflare: expect.objectContaining({
            accountId: "cf-account-id",
            apiToken: "newly-generated-token",
          }),
        }),
        "en-US"
      );
    });

    it("revokes invite code", async () => {
      mockHostInviteCodeDelete.mockResolvedValue({});
      const res = await revokeInviteCode("c-1");
      expect(res.success).toBe(true);
      expect(mockHostInviteCodeDelete).toHaveBeenCalledWith({ where: { id: "c-1" } });
    });

    it("gets invite codes", async () => {
      mockHostInviteCodeFindMany.mockResolvedValue([]);
      const res = await getInviteCodes();
      expect(res).toEqual([]);
      expect(mockHostInviteCodeFindMany).toHaveBeenCalled();
    });

    it("runs backup action", async () => {
      mockRunBackup.mockResolvedValue("backup.sql");
      const res = await createBackupAction();
      expect(res).toEqual({ success: true, filename: "backup.sql" });
    });

    it("lists backup files", async () => {
      mockListBackups.mockResolvedValue(["a.sql"]);
      const res = await listBackupsAction();
      expect(res).toEqual(["a.sql"]);
    });

    it("deletes a backup file", async () => {
      mockDeleteBackup.mockResolvedValue(true);
      const res = await deleteBackupAction("a.sql");
      expect(res).toEqual({ success: true });
    });

    it("gets backup configuration", async () => {
      mockSystemConfigFindMany.mockResolvedValue([]);
      mockGetBackupKeepCount.mockResolvedValue(5);
      const res = await getBackupConfig();
      expect(res.backup_schedule).toBe("disabled");
      expect(res.backup_keep_count).toBe(5);
    });

    it("updates backup configuration", async () => {
      mockTransaction.mockResolvedValue([{}, {}]);
      const res = await updateBackupConfigAction("*/5 * * * *", 10);
      expect(res.success).toBe(true);
      expect(mockTransaction).toHaveBeenCalled();
    });

    describe("Theme Presets", () => {
      const PRESET = {
        id: "dark-night",
        name: "Dark Night",
        emoji: "🌙",
        base: "DARK" as const,
        gradientFrom: "#7c3aed",
        gradientTo: "#1e40af",
        accentColor: "#a855f7",
        seasonal: false,
        month: null,
      };

      it("getThemePresets returns presets ordered by sortOrder then createdAt", async () => {
        mockThemePresetFindMany.mockResolvedValue([PRESET]);
        const res = await getThemePresets();
        expect(res).toEqual([PRESET]);
        expect(mockThemePresetFindMany).toHaveBeenCalledWith({
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        });
      });

      it("createThemePreset appends at end of sort order", async () => {
        mockThemePresetAggregate.mockResolvedValue({ _max: { sortOrder: 4 } });
        mockThemePresetCreate.mockResolvedValue({ ...PRESET, id: "new-preset", sortOrder: 5 });
        const res = await createThemePreset(PRESET);
        expect(mockThemePresetCreate).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ sortOrder: 5, active: true }),
          })
        );
        expect(res).toHaveProperty("id");
      });

      it("createThemePreset sets sortOrder 0 when table is empty", async () => {
        mockThemePresetAggregate.mockResolvedValue({ _max: { sortOrder: null } });
        mockThemePresetCreate.mockResolvedValue({ ...PRESET, id: "first", sortOrder: 0 });
        await createThemePreset(PRESET);
        expect(mockThemePresetCreate).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ sortOrder: 0 }) })
        );
      });

      it("updateThemePreset calls update with correct where and data", async () => {
        mockThemePresetUpdate.mockResolvedValue({});
        const res = await updateThemePreset("dark-night", { name: "Dark Night v2", active: false });
        expect(res).toEqual({ success: true });
        expect(mockThemePresetUpdate).toHaveBeenCalledWith({
          where: { id: "dark-night" },
          data: { name: "Dark Night v2", active: false },
        });
      });

      it("deleteThemePreset calls delete with correct id", async () => {
        mockThemePresetDelete.mockResolvedValue({});
        const res = await deleteThemePreset("dark-night");
        expect(res).toEqual({ success: true });
        expect(mockThemePresetDelete).toHaveBeenCalledWith({ where: { id: "dark-night" } });
      });

      // 01a1baab: preset presentation is checked against the local Noto catalog.
      const PRESENTATION = {
        category: "occasion",
        tileIconId: "noto:birthday-cake",
        effect: {
          effectId: "custom",
          effectIconIds: ["noto:balloon"],
          effectDensity: "medium",
          effectSpeed: "medium",
          effectSize: 5,
          effectMovement: "random",
        },
      };

      it("updateThemePreset saves a valid catalog presentation", async () => {
        mockThemePresetUpdate.mockResolvedValue({});
        await updateThemePreset("birthday", { presentation: PRESENTATION });
        expect(mockThemePresetUpdate).toHaveBeenCalledWith({
          where: { id: "birthday" },
          data: { presentation: PRESENTATION },
        });
      });

      it("rejects an unknown category, tile icon or mixture icon with a localized message", async () => {
        for (const presentation of [
          { ...PRESENTATION, category: "holiday" },
          { ...PRESENTATION, tileIconId: "noto:not-a-real-icon" },
          {
            ...PRESENTATION,
            effect: { ...PRESENTATION.effect, effectIconIds: ["noto:not-a-real-icon"] },
          },
        ])
          await expect(updateThemePreset("birthday", { presentation })).rejects.toThrow(
            "Choose a valid category, tile icon and effect for this preset."
          );
        expect(mockThemePresetUpdate).not.toHaveBeenCalled();
      });

      it("getPresetIconSummaries labels at most four well-formed icons", async () => {
        const items = await getPresetIconSummaries(["noto:balloon"]);
        expect(items.map((item) => item.id)).toEqual(["noto:balloon"]);
        const tooMany = ["a", "b", "c", "d", "e"].map((name) => `noto:${name}`);
        await expect(getPresetIconSummaries(tooMany)).rejects.toThrow(
          "Choose up to four available icons."
        );
        await expect(getPresetIconSummaries("noto:x" as unknown as string[])).rejects.toThrow(
          "Choose up to four available icons."
        );
      });
    });
  });

  describe("Non-admin access", () => {
    it("resetAllEmailTemplatesAction throws Forbidden for non-admin", async () => {
      mockGetSession.mockResolvedValue({ userId: "u-1", email: "u@example.com", role: "HOST" });
      await expect(resetAllEmailTemplatesAction()).rejects.toThrow("Forbidden");
      expect(mockSystemConfigDeleteMany).not.toHaveBeenCalled();
    });

    it("createThemePreset throws Forbidden for non-admin", async () => {
      mockGetSession.mockResolvedValue({ userId: "u-1", email: "u@example.com", role: "HOST" });
      await expect(
        createThemePreset({
          name: "x",
          emoji: "x",
          base: "DARK",
          gradientFrom: "#000",
          gradientTo: "#000",
          accentColor: "#000",
          seasonal: false,
          month: null,
        })
      ).rejects.toThrow("Forbidden");
    });

    it("updateThemePreset throws Forbidden for non-admin", async () => {
      mockGetSession.mockResolvedValue({ userId: "u-1", email: "u@example.com", role: "HOST" });
      await expect(updateThemePreset("dark-night", { active: false })).rejects.toThrow("Forbidden");
    });

    it("getPresetIconSummaries throws Forbidden for non-admin", async () => {
      mockGetSession.mockResolvedValue({ userId: "u-1", email: "u@example.com", role: "HOST" });
      await expect(getPresetIconSummaries(["noto:balloon"])).rejects.toThrow("Forbidden");
    });

    it("deleteThemePreset throws Forbidden for non-admin", async () => {
      mockGetSession.mockResolvedValue({ userId: "u-1", email: "u@example.com", role: "HOST" });
      await expect(deleteThemePreset("dark-night")).rejects.toThrow("Forbidden");
    });
  });

  describe("createAdminUser", () => {
    describe("non-admin access", () => {
      it("throws Forbidden for non-admin", async () => {
        mockGetSession.mockResolvedValue({ userId: "u-1", email: "u@example.com", role: "HOST" });
        await expect(createAdminUser({ email: "new@example.com", role: "GUEST" })).rejects.toThrow(
          "Forbidden"
        );
      });
    });

    describe("authorized (admin)", () => {
      beforeEach(() => {
        mockGetSession.mockResolvedValue({
          userId: "admin-1",
          email: "admin@example.com",
          role: "ADMIN",
        });
        mockSendWelcomeEmail.mockResolvedValue({ status: "accepted" });
        mockMagicTokenCreate.mockResolvedValue({});
      });

      it("returns error for missing email", async () => {
        const res = await createAdminUser({ email: "", role: "GUEST" });
        expect(res).toEqual({ success: false, error: "Email is required." });
      });

      it("returns error for invalid email format", async () => {
        const res = await createAdminUser({ email: "not-an-email", role: "GUEST" });
        expect(res).toEqual({ success: false, error: "Please enter a valid email address." });
      });

      it("returns error for invalid role", async () => {
        const res = await createAdminUser({
          email: "new@example.com",
          role: "SUPERUSER" as "GUEST",
        });
        expect(res).toEqual({ success: false, error: "Invalid role." });
      });

      it("returns error when email already exists", async () => {
        mockUserFindUnique.mockResolvedValue({ id: "existing-1", email: "new@example.com" });
        const res = await createAdminUser({ email: "new@example.com", role: "GUEST" });
        expect(res).toEqual({ success: false, error: "A user with this email already exists." });
      });

      it("returns error when phone already exists", async () => {
        mockUserFindUnique
          .mockResolvedValueOnce(null) // email check passes
          .mockResolvedValueOnce({ id: "existing-2", phone: "+15550001234" }); // phone check fails
        const res = await createAdminUser({
          email: "new@example.com",
          phone: "+15550001234",
          role: "GUEST",
        });
        expect(res).toEqual({
          success: false,
          error: "A user with this phone number already exists.",
        });
      });

      it("creates user, generates magic token, sends welcome email, and returns success", async () => {
        const { revalidatePath } = await import("next/cache");
        mockUserFindUnique.mockResolvedValue(null);
        mockUserCreate.mockResolvedValue({ id: "new-user-1", email: "new@example.com" });

        const res = await createAdminUser({
          name: "Jane Smith",
          email: "new@example.com",
          phone: "+15550009999",
          role: "HOST",
        });

        expect(res).toEqual({ success: true, welcomeEmailSent: true });
        expect(mockUserCreate).toHaveBeenCalledWith({
          data: {
            name: "Jane Smith",
            email: "new@example.com",
            phone: "+15550009999",
            role: "HOST",
          },
        });
        expect(mockMagicTokenCreate).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ userId: "new-user-1" }),
          })
        );
        expect(mockSendWelcomeEmail).toHaveBeenCalledWith(
          "new@example.com",
          expect.stringContaining("/auth/sign-in?welcome="),
          "en-US"
        );
        expect(revalidatePath).toHaveBeenCalledWith("/admin");
      });

      it("still returns success with welcomeEmailSent: false if welcome email fails", async () => {
        mockUserFindUnique.mockResolvedValue(null);
        mockUserCreate.mockResolvedValue({ id: "new-user-2", email: "fail@example.com" });
        mockSendWelcomeEmail.mockRejectedValue(new Error("SMTP down"));

        const res = await createAdminUser({ email: "fail@example.com", role: "GUEST" });
        expect(res).toEqual({ success: true, welcomeEmailSent: false });
      });

      it("returns success with welcomeEmailSent: false when welcome email is skipped", async () => {
        mockUserFindUnique.mockResolvedValue(null);
        mockUserCreate.mockResolvedValue({ id: "new-user-skip", email: "skip@example.com" });
        mockSendWelcomeEmail.mockResolvedValue({ status: "skipped", reason: "unavailable" });

        const res = await createAdminUser({ email: "skip@example.com", role: "GUEST" });
        expect(res).toEqual({ success: true, welcomeEmailSent: false });
      });

      it("returns success with welcomeEmailSent: false when welcomeReference creation fails", async () => {
        const { revalidatePath } = await import("next/cache");
        mockUserFindUnique.mockResolvedValue(null);
        mockUserCreate.mockResolvedValue({ id: "new-user-ref-fail", email: "ref@example.com" });
        mockMagicTokenCreate.mockRejectedValueOnce(new Error("DB write error"));

        const res = await createAdminUser({ email: "ref@example.com", role: "GUEST" });
        expect(res).toEqual({ success: true, welcomeEmailSent: false });
        expect(mockSendWelcomeEmail).not.toHaveBeenCalled();
        expect(revalidatePath).toHaveBeenCalledWith("/admin");
      });

      it("trims and lowercases email before saving", async () => {
        mockUserFindUnique.mockResolvedValue(null);
        mockUserCreate.mockResolvedValue({ id: "new-user-3", email: "trimmed@example.com" });

        await createAdminUser({ email: "  Trimmed@EXAMPLE.COM  ", role: "GUEST" });

        expect(mockUserCreate).toHaveBeenCalledWith({
          data: expect.objectContaining({ email: "trimmed@example.com" }),
        });
      });

      it("normalizes phone numbers before querying and saving", async () => {
        mockUserFindUnique.mockResolvedValue(null);
        mockUserCreate.mockResolvedValue({ id: "new-user-4", email: "norm@example.com" });

        await createAdminUser({
          email: "norm@example.com",
          phone: " (555) 867-5309 ",
          role: "GUEST",
        });

        expect(mockUserFindUnique).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({ where: { phone: "5558675309" } })
        );
        expect(mockUserCreate).toHaveBeenCalledWith({
          data: expect.objectContaining({ phone: "5558675309" }),
        });
      });
    });

    describe("cancelAccountDeletion", () => {
      it("throws error if unauthorized or not admin", async () => {
        mockGetSession.mockResolvedValue(null);
        await expect(cancelAccountDeletion("u-1")).rejects.toThrow(
          "Forbidden: Admin access required"
        );
      });

      it("cancels account deletion for the specified user", async () => {
        mockGetSession.mockResolvedValue({
          userId: "admin-1",
          email: "admin@example.com",
          role: "ADMIN",
        });
        const updateMany = vi.fn().mockResolvedValue({ count: 1 });
        const executeRaw = vi.fn().mockResolvedValue(0);
        mockTransaction.mockImplementationOnce(async (run: unknown) =>
          (run as (client: unknown) => Promise<unknown>)({
            $executeRaw: executeRaw,
            user: { updateMany },
          })
        );

        const res = await cancelAccountDeletion("u-1");
        expect(res.success).toBe(true);
        expect(executeRaw).toHaveBeenCalled();
        expect(updateMany).toHaveBeenCalledWith({
          where: { id: "u-1", deletedAt: null },
          data: { deletionRequestedAt: null, deletionScheduledAt: null },
        });
      });

      it("returns success: false when the account was already deleted before restore", async () => {
        mockGetSession.mockResolvedValue({
          userId: "admin-1",
          email: "admin@example.com",
          role: "ADMIN",
        });
        const updateMany = vi.fn().mockResolvedValue({ count: 0 });
        const executeRaw = vi.fn().mockResolvedValue(0);
        mockTransaction.mockImplementationOnce(async (run: unknown) =>
          (run as (client: unknown) => Promise<unknown>)({
            $executeRaw: executeRaw,
            user: { updateMany },
          })
        );

        const res = await cancelAccountDeletion("u-1");
        expect(res.success).toBe(false);
        expect(executeRaw).toHaveBeenCalled();
      });
    });

    describe("deleteUserAccountImmediately", () => {
      it("throws error if unauthorized or not admin", async () => {
        mockGetSession.mockResolvedValue(null);
        await expect(deleteUserAccountImmediately("u-1")).rejects.toThrow(
          "Forbidden: Admin access required"
        );
      });

      it("throws error if trying to delete own admin account", async () => {
        mockGetSession.mockResolvedValue({
          userId: "admin-1",
          email: "admin@example.com",
          role: "ADMIN",
        });
        await expect(deleteUserAccountImmediately("admin-1")).rejects.toThrow(
          "You cannot delete your own admin account."
        );
      });

      it("throws error if trying to delete the system user", async () => {
        mockGetSession.mockResolvedValue({
          userId: "admin-1",
          email: "admin@example.com",
          role: "ADMIN",
        });
        await expect(deleteUserAccountImmediately("system")).rejects.toThrow(
          "You cannot delete the system user."
        );
      });

      it("deletes user immediately and anonymizes details", async () => {
        mockGetSession.mockResolvedValue({
          userId: "admin-1",
          email: "admin@example.com",
          role: "ADMIN",
        });
        mockUserFindUnique.mockResolvedValue({ id: "u-1", name: "Joe", email: "joe@example.com" });
        mockUserUpdate.mockResolvedValue({});
        const tx = {
          ...mockDbProxy,
          rSVP: { deleteMany: vi.fn() },
          pollVote: { deleteMany: vi.fn() },
          potluckClaim: { deleteMany: vi.fn() },
        };
        // account deletion runs an interactive transaction rather than a batch.
        mockTransaction.mockImplementationOnce(async (run: unknown) => {
          await (run as (client: typeof tx) => Promise<unknown>)(tx);
          return [];
        });

        const res = await deleteUserAccountImmediately("u-1");
        expect(res.success).toBe(true);
        // #969, #982: guest RSVPs go in the transaction, and their votes and claims cascade.
        expect(tx.rSVP.deleteMany).toHaveBeenCalledWith({ where: { userId: "u-1" } });
        expect(tx.pollVote.deleteMany).toHaveBeenCalledWith({ where: { userId: "u-1" } });
        expect(tx.potluckClaim.deleteMany).toHaveBeenCalledWith({ where: { userId: "u-1" } });
        expect(mockCoHostDeleteMany).toHaveBeenCalledWith({ where: { userId: "u-1" } });
        expect(mockMagicTokenDeleteMany).toHaveBeenCalledWith({ where: { userId: "u-1" } });
        expect(mockSessionDeleteMany).toHaveBeenCalledWith({ where: { userId: "u-1" } });
        expect(mockEventUpdateMany).toHaveBeenCalledWith({
          where: { hostId: "u-1" },
          data: { hostId: "system" },
        });
        expect(mockUserUpdate).toHaveBeenCalledWith({
          where: { id: "u-1" },
          data: {
            email: null,
            phone: null,
            whatsappNumber: null,
            name: "Deleted User",
            deletedAt: expect.any(Date),
            activatedAt: null,
            passkeyOfferedAt: null,
            preferredLocale: null,
            avatarUrl: null,
            role: "GUEST",
            deletionRequestedAt: null,
            deletionScheduledAt: null,
          },
        });
      });
    });
  });
});
