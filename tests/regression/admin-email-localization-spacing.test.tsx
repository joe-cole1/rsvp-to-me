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

function props(emailProvider: string): ComponentProps<typeof EmailTab> {
  const setter = vi.fn();
  return {
    config: {},
    handleToggleEmailEnabled: setter,
    handleSaveEmailConfig: setter,
    emailProvider,
    setEmailProvider: setter,
    emailFrom: "RSVP <rsvp@example.com>",
    setEmailFrom: setter,
    smtpHost: "",
    setSmtpHost: setter,
    smtpPort: "587",
    setSmtpPort: setter,
    smtpSecure: false,
    setSmtpSecure: setter,
    smtpUser: "",
    setSmtpUser: setter,
    smtpPass: "",
    setSmtpPass: setter,
    cfAccountId: "",
    setCfAccountId: setter,
    cfApiToken: "",
    setCfApiToken: setter,
    isPending: false,
    isTestingEmail: false,
    handleTestEmailConfig: vi.fn(async () => {}),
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
