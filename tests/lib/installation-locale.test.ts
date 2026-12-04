// Installation default language (#962): an administrator-chosen fallback for people
// with no saved or browser language. Missing, unsupported or unreadable values must
// fall back to English, and only registered languages may be stored.
import { describe, it, expect, vi, beforeEach } from "vitest";
const { findUnique, upsert } = vi.hoisted(() => ({ findUnique: vi.fn(), upsert: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { systemConfig: { findUnique, upsert } } }));
import { resolveLocale } from "@/i18n/config";
import {
  getInstallationLocale,
  INSTALLATION_LOCALE_KEY,
  saveInstallationLocale,
} from "@/i18n/installation";
import { groupRecipientsByLocale } from "@/emails/recipients";

describe("installation default language", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads the stored supported language", async () => {
    findUnique.mockResolvedValue({ value: "es-ES" });
    expect(await getInstallationLocale()).toBe("es-ES");
    expect(findUnique).toHaveBeenCalledWith({
      where: { key: INSTALLATION_LOCALE_KEY },
      select: { value: true },
    });
  });

  it.each([null, { value: "" }, { value: "fr-FR" }, { value: "__proto__" }])(
    "falls back to English for a missing or unsupported value (%j)",
    async (row) => {
      findUnique.mockResolvedValue(row);
      expect(await getInstallationLocale()).toBe("en-US");
    }
  );

  it("falls back to English when the setting cannot be read", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    findUnique.mockRejectedValue(new Error("database unavailable"));
    expect(await getInstallationLocale()).toBe("en-US");
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("stores only registered languages", async () => {
    expect(await saveInstallationLocale("nl-NL")).toBe("nl-NL");
    expect(upsert).toHaveBeenCalledWith({
      where: { key: INSTALLATION_LOCALE_KEY },
      update: { value: "nl-NL" },
      create: { key: INSTALLATION_LOCALE_KEY, value: "nl-NL" },
    });
    upsert.mockClear();
    for (const value of ["fr-FR", "constructor", "", null, undefined, 1])
      expect(await saveInstallationLocale(value)).toBeNull();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("uses a caller's fallback only for unsupported values", () => {
    expect(resolveLocale("de-DE", "es-ES")).toBe("de-DE");
    expect(resolveLocale(null, "es-ES")).toBe("es-ES");
    expect(resolveLocale("retired", "es-ES")).toBe("es-ES");
    expect(resolveLocale("retired")).toBe("en-US");
  });

  it("groups recipients without a saved language under the site default", () => {
    const groups = groupRecipientsByLocale(
      [
        { address: "nl", preferredLocale: "nl-NL" },
        { address: "none", preferredLocale: null },
        { address: "retired", preferredLocale: "retired" },
      ],
      "es-ES"
    );
    expect(groups.get("nl-NL")).toEqual(["nl"]);
    expect(groups.get("es-ES")).toEqual(["none", "retired"]);
    expect(groups.has("en-US")).toBe(false);
  });
});
