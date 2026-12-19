// @vitest-environment jsdom
// The form of a saved recovery code (#1050) and where the wizard offers one.
import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashSavedCode, parseSavedCode } from "@/lib/recovery/saved-codes";
import { Wizard } from "@/lib/recovery/Wizard";
import { loadMessages } from "@/i18n/catalogs";
import { locales, type Locale } from "@/i18n/config";

vi.mock("@/lib/login-delivery", () => ({ enqueue: vi.fn() }));
beforeEach(() => vi.stubEnv("ENCRYPTION_KEY", randomUUID()));
afterEach(() => vi.unstubAllEnvs());

const code = "0123-4567-89AB-CDEF-GHJK-MNPQ-RSTV";
const plain = code.replaceAll("-", "");

describe("parseSavedCode", () => {
  it("accepts a code as people type it", () => {
    for (const typed of [code, plain, code.toLowerCase(), " " + code.replaceAll("-", " ") + "\n"])
      expect(parseSavedCode(typed)).toBe(plain);
    expect(parseSavedCode("OIL3" + plain.slice(4))).toBe("0113" + plain.slice(4));
  });

  it("rejects other lengths and symbols, including every server code", () => {
    for (const typed of [
      "",
      plain.slice(1),
      plain + "0",
      "U" + plain.slice(1),
      "é" + plain.slice(1),
    ])
      expect(parseSavedCode(typed)).toBeNull();
    // 18 random bytes in base64url.
    expect(parseSavedCode("A".repeat(24))).toBeNull();
  });
});

it("stores a hash that depends on the installation's key", () => {
  const hash = hashSavedCode(plain);
  expect(hash).toMatch(/^[a-f0-9]{64}$/);
  expect(hashSavedCode(plain)).toBe(hash);
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  expect(hashSavedCode(plain)).not.toBe(hash);
});

describe("recovery wizard", () => {
  async function page(upgrade: boolean, locale: Locale, status?: string) {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(await Wizard({ state: null, locale, upgrade, status }));
    return host;
  }

  it.each(Object.keys(locales) as Locale[])(
    "offers a saved code on a running site in %s",
    async (locale) => {
      const m = (await loadMessages(locale)).Ui.Recovery;
      const running = await page(false, locale, "expired");
      expect(running.querySelector("label")?.textContent).toContain(m.anyCode);
      expect(running.querySelector("[role=alert]")?.textContent).toBe(m.expiredSaved);
      expect(running.textContent).toContain("admin-recover");
    }
  );

  it.each(Object.keys(locales) as Locale[])(
    "never mentions one during a paused upgrade in %s",
    async (locale) => {
      const m = (await loadMessages(locale)).Ui.Recovery;
      const paused = await page(true, locale, "expired");
      expect(paused.querySelector("label")?.textContent).toContain(m.operator);
      expect(paused.querySelector("[role=alert]")?.textContent).toBe(m.expired);
      expect(paused.textContent).not.toContain(m.instructionsSaved);
      expect(paused.textContent).not.toContain(m.anyCode);
    }
  );

  it("explains the per-client limit", async () => {
    const m = (await loadMessages("en-US")).Ui.Recovery;
    expect((await page(false, "en-US", "blocked")).textContent).toContain(m.blocked);
  });
});
