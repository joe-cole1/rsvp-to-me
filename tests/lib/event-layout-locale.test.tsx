// #962: event pages carry the event's language in their own provider and
// subtree, while the root layout (kept across client-side navigation) uses the
// site language, so leaving an event never leaves its language behind.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
const m = vi.hoisted(() => ({
  request: vi.fn(),
  site: vi.fn(),
}));
vi.mock("@/i18n/server", async (original) => ({
  ...(await original<typeof import("@/i18n/server")>()),
  getRequestLocale: m.request,
  getSiteRequestLocale: m.site,
}));
vi.mock("@/lib/session-user", () => ({ getSessionUser: async () => null }));
vi.mock("@/lib/captcha", () => ({ getCaptchaSiteKey: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => ({ get: () => null }) }));
import EventSlugLayout from "@/app/e/[slug]/layout";
import { NextIntlClientProvider } from "next-intl";

type Props = { locale?: string; messages?: { Ui: Record<string, unknown> }; children?: ReactNode };

beforeEach(() => {
  vi.clearAllMocks();
  m.site.mockResolvedValue("en-US");
});

describe("#962 event layout language", () => {
  it("provides the event-resolved language and messages to the event subtree", async () => {
    m.request.mockResolvedValue("de-DE");
    const tree = (await EventSlugLayout({
      children: "page",
      params: Promise.resolve({ slug: "party" }),
    })) as ReactElement<Props>;
    expect(tree.type).toBe(NextIntlClientProvider);
    expect(tree.props.locale).toBe("de-DE");
    expect(tree.props.messages?.Ui).toMatchObject({
      Event: { LanguagePanel: { eventLanguage: "Sprache der Veranstaltung" } },
    });
    const wrapper = tree.props.children as ReactElement<{ lang: string; dir: string }>;
    expect(isValidElement(wrapper)).toBe(true);
    expect(wrapper.props).toMatchObject({ lang: "de-DE", dir: "ltr" });
    expect(m.site).not.toHaveBeenCalled();
  });
});
