// @vitest-environment jsdom
// Root cause: extracting trimmed guide fragments removed the spaces before
// inline provider labels, joining words such as "UnderPermissions" in both locales.
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "../components/render";
import dutch from "@/messages/nl-NL.json";
import { EmailTab } from "@/app/(app)/admin/tabs/EmailTab";

vi.mock("@/app/(app)/admin/tabs/EmailTemplatesSection", () => ({
  EmailTemplatesSection: () => null,
}));

vi.mock("@/app/actions/admin", () => ({}));

function props(provider: string): ComponentProps<typeof EmailTab> {
  return {
    config: {},
    email: {
      draft: {
        provider,
        from: "RSVP <rsvp@example.com>",
        smtpHost: "",
        smtpPort: "587",
        smtpSecure: false,
        smtpAuthEnabled: false,
        smtpUser: "",
        smtpPass: "",
        cfAccountId: "",
        cfApiToken: "",
      },
      change: vi.fn(),
      isPending: false,
      isTesting: false,
      test: vi.fn(async () => {}),
      save: vi.fn(),
      toggleEnabled: vi.fn(),
    },
  };
}

const cases = [
  {
    locale: "en-US" as const,
    messages: undefined,
    setup: "Email Setup",
    permission: "Under Permissions, select:",
  },
  {
    locale: "nl-NL" as const,
    messages: dutch,
    setup: "E-mailinstellingen",
    permission: "Onder Permissions, kies:",
  },
];
function readable(element: Element): string {
  return element.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

describe("localized admin email guide spacing", () => {
  it.each(cases)("translates both section subtitles in $locale", ({ locale, messages }) => {
    render(<EmailTab {...props("cloudflare_api")} />, { locale, messages });
    const setupSubtitle =
      locale === "en-US"
        ? "Guest notifications toggle, delivery provider, and connection test"
        : "Gastmeldingen in- of uitschakelen, bezorgprovider en verbindingstest";
    const templatesSubtitle =
      locale === "en-US"
        ? "Customize copy and content blocks, preview each themed email, and send yourself a test"
        : "Pas tekst en inhoudsblokken aan, bekijk e-mails met elk thema en stuur jezelf een testmail";
    expect(screen.getByText(setupSubtitle).textContent).toBe(setupSubtitle);
    expect(screen.getByText(templatesSubtitle).textContent).toBe(templatesSubtitle);
  });
  it.each(cases)(
    "separates API guide provider labels in $locale",
    ({ locale, messages, setup, permission }) => {
      const { container } = render(<EmailTab {...props("cloudflare_api")} />, { locale, messages });
      fireEvent.click(screen.getByRole("button", { name: new RegExp(setup) }));
      const instruction = [...container.querySelectorAll("li")].find((item) =>
        readable(item).startsWith(permission)
      );
      expect(instruction).toBeDefined();
    }
  );
});
