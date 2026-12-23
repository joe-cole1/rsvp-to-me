// @vitest-environment jsdom
// Root cause (v3.0.0 audit F-12): previewDelivery and configureGateway turned every
// error into null or false, so the settings screen could only say "Could not save"
// when, for example, the SMTP password had to be entered again.
import { renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, expect, it, vi } from "vitest";
import { useDeliveryChange } from "@/app/(app)/admin/tabs/useDeliveryChange";
import { SettingsRefusal, refusalReason } from "@/lib/settings-refusal";
import de from "@/messages/de-DE.json";
import en from "@/messages/en-US.json";
import es from "@/messages/es-ES.json";
import nl from "@/messages/nl-NL.json";

const m = vi.hoisted(() => ({ preview: vi.fn(), configure: vi.fn() }));
vi.mock("@/app/actions/gateways", () => ({
  previewDelivery: m.preview,
  configureGateway: m.configure,
}));
const languages = { "de-DE": de, "en-US": en, "es-ES": es, "nl-NL": nl };
const reasons = [
  "incompleteSmtpAuth",
  "invalidCredentials",
  "invalidGateway",
  "invalidOrigins",
  "invalidServer",
  "missingConfiguration",
  "missingServer",
  "providerUnavailable",
  "reenterCloudflareApiToken",
  "reenterSmtpPassword",
  "saveFailed",
  "settingsChanged",
] as const;

async function change(locale: keyof typeof languages) {
  const { result } = renderHook(() => useDeliveryChange(async () => true), {
    wrapper: ({ children }) => (
      <NextIntlClientProvider locale={locale} messages={languages[locale]} timeZone="UTC">
        {children}
      </NextIntlClientProvider>
    ),
  });
  const fail = vi.fn();
  const saved = await result.current({ type: "email" }, fail);
  return { saved, messages: fail.mock.calls.flat() };
}
beforeEach(() => {
  m.preview.mockReset().mockResolvedValue({ blocked: 0, revision: "r" });
  m.configure.mockReset().mockResolvedValue({ ok: true });
});

it.each(Object.keys(languages) as (keyof typeof languages)[])(
  "explains every refusal in %s, from the preview and from the save",
  async (locale) => {
    const texts = languages[locale].Ui.Notifications.errors;
    for (const error of reasons) {
      expect(texts[error]).toBeTruthy();
      m.preview.mockResolvedValueOnce({ error });
      expect((await change(locale)).messages).toEqual([texts[error]]);
      m.configure.mockResolvedValueOnce({ error });
      expect(await change(locale)).toEqual({ saved: undefined, messages: [texts[error]] });
    }
  }
);
it("says which password to enter again, and stays generic about unexpected errors", async () => {
  m.preview.mockResolvedValueOnce({ error: "reenterSmtpPassword" });
  expect((await change("en-US")).messages).toEqual(["Re-enter the SMTP password."]);
  m.preview.mockRejectedValueOnce(new Error("535 secret provider text"));
  expect((await change("en-US")).messages).toEqual([en.Ui.Notifications.errors.saveFailed]);
  expect(refusalReason(new Error("535 secret provider text"))).toBe("saveFailed");
  expect(refusalReason(new SettingsRefusal("settingsChanged", "Stale"))).toBe("settingsChanged");
  expect((await change("en-US")).saved).toMatchObject({ revision: "r" });
});
