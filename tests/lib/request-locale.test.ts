import { describe, it, expect, vi, beforeEach } from "vitest";
const { getSessionUser, get, getInstallationLocale } = vi.hoisted(() => ({
  getSessionUser: vi.fn(),
  get: vi.fn(),
  getInstallationLocale: vi.fn(),
}));
vi.mock("@/lib/session-user", () => ({ getSessionUser }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get }) }));
vi.mock("@/i18n/installation", () => ({ getInstallationLocale }));
import { getBrowserLocale, getRequestLocale } from "@/i18n/server";
describe("request locale precedence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getInstallationLocale.mockResolvedValue("en-US");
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
});
