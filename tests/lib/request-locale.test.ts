import { describe, it, expect, vi, beforeEach } from "vitest";
const { getSessionUser, get, getInstallationLocale, getRequestEventLocale } = vi.hoisted(() => ({
  getSessionUser: vi.fn(),
  get: vi.fn(),
  getInstallationLocale: vi.fn(),
  getRequestEventLocale: vi.fn(),
}));
vi.mock("@/lib/session-user", () => ({ getSessionUser }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get }) }));
vi.mock("@/i18n/installation", () => ({ getInstallationLocale }));
vi.mock("@/i18n/event-locale", () => ({ getRequestEventLocale }));
import { getBrowserLocale, getRequestLocale, getSiteRequestLocale } from "@/i18n/server";
describe("request locale precedence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getInstallationLocale.mockResolvedValue("en-US");
    getRequestEventLocale.mockResolvedValue(null);
  });
  it("uses account preference before conflicting cookie", async () => {
    getSessionUser.mockResolvedValue({ preferredLocale: "nl-NL" });
    get.mockReturnValue({ value: "en-US" });
    expect(await getRequestLocale()).toBe("nl-NL");
  });
  it("uses browser preference without account preference", async () => {
    getSessionUser.mockResolvedValue({ preferredLocale: null });
    get.mockReturnValue({ value: "nl-NL" });
    expect(await getRequestLocale()).toBe("nl-NL");
  });
  it("uses English for invalid cookie and no account when no site default is set", async () => {
    getSessionUser.mockResolvedValue(null);
    get.mockReturnValue({ value: "constructor" });
    expect(await getRequestLocale()).toBe("en-US");
  });
  describe("installation default (#962)", () => {
    it("uses the site default for a visitor with no account or browser choice", async () => {
      getInstallationLocale.mockResolvedValue("es-ES");
      getSessionUser.mockResolvedValue(null);
      get.mockReturnValue(undefined);
      expect(await getRequestLocale()).toBe("es-ES");
    });
    it("uses the site default when the cookie or saved preference is unsupported", async () => {
      getInstallationLocale.mockResolvedValue("de-DE");
      getSessionUser.mockResolvedValue({ preferredLocale: "retired" });
      get.mockReturnValue({ value: "__proto__" });
      expect(await getRequestLocale()).toBe("de-DE");
    });
    it("keeps account and browser choices ahead of the site default", async () => {
      getInstallationLocale.mockResolvedValue("es-ES");
      getSessionUser.mockResolvedValue({ preferredLocale: "nl-NL" });
      get.mockReturnValue({ value: "de-DE" });
      expect(await getRequestLocale()).toBe("nl-NL");
      getSessionUser.mockResolvedValue(null);
      expect(await getRequestLocale()).toBe("de-DE");
    });
    it("reports only supported browser choices", async () => {
      get.mockReturnValue({ value: "nl-NL" });
      expect(await getBrowserLocale()).toBe("nl-NL");
      get.mockReturnValue({ value: "toString" });
      expect(await getBrowserLocale()).toBeNull();
      get.mockReturnValue(undefined);
      expect(await getBrowserLocale()).toBeNull();
    });
  });
  describe("event language (#962)", () => {
    beforeEach(() => {
      getInstallationLocale.mockResolvedValue("es-ES");
      getRequestEventLocale.mockResolvedValue("de-DE");
    });
    it("uses the event's language before the site default", async () => {
      getSessionUser.mockResolvedValue(null);
      get.mockReturnValue(undefined);
      expect(await getRequestLocale()).toBe("de-DE");
    });
    it("keeps the visitor's account and browser choices ahead of the event's", async () => {
      getSessionUser.mockResolvedValue({ preferredLocale: "nl-NL" });
      get.mockReturnValue({ value: "en-US" });
      expect(await getRequestLocale()).toBe("nl-NL");
      getSessionUser.mockResolvedValue(null);
      expect(await getRequestLocale()).toBe("en-US");
      expect(getRequestEventLocale).not.toHaveBeenCalled();
    });
    it("falls back to the site default when the event has no language", async () => {
      getSessionUser.mockResolvedValue(null);
      get.mockReturnValue(undefined);
      getRequestEventLocale.mockResolvedValue(null);
      expect(await getRequestLocale()).toBe("es-ES");
    });
    it("keeps shared site chrome on the site language, ignoring the event", async () => {
      getSessionUser.mockResolvedValue(null);
      get.mockReturnValue(undefined);
      expect(await getSiteRequestLocale()).toBe("es-ES");
      get.mockReturnValue({ value: "nl-NL" });
      expect(await getSiteRequestLocale()).toBe("nl-NL");
      expect(getRequestEventLocale).not.toHaveBeenCalled();
    });
  });
});
