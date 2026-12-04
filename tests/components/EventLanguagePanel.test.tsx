import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "./render";
import { resolveTheme } from "@/lib/theme";
import german from "@/messages/de-DE.json";
import { menuLocales, locales } from "@/i18n/config";
import { LanguagePanel } from "@/components/event/settings-page/LanguagePanel";
import { SettingsMenu } from "@/components/event/settings-page/SettingsMenu";

const theme = resolveTheme("DARK", "#7c3aed", "#1e40af", "#a855f7");

describe("event Settings → Language (#962)", () => {
  it("is listed in the settings menu", () => {
    const open = vi.fn();
    render(<SettingsMenu isOwner openSection={open} t={theme} />);
    fireEvent.click(screen.getByRole("button", { name: /^Language/ }));
    expect(open).toHaveBeenCalledWith("language");
  });

  it("offers the site default, named, then every supported language", () => {
    render(
      <LanguagePanel
        uiLocale={null}
        siteLocale="es-ES"
        onChange={vi.fn()}
        isPending={false}
        t={theme}
      />
    );
    const select = screen.getByLabelText("Event language");
    expect(select).toHaveValue("");
    const options = [...(select as HTMLSelectElement).options];
    expect(options.map((option) => option.textContent)).toEqual([
      "Site default (Español)",
      ...menuLocales.map((locale) => locales[locale].nativeName),
    ]);
    expect(select).toHaveAccessibleDescription(
      /see this event's pages, emails and texts in Español/
    );
  });

  it("names the event's own language in the hint", () => {
    render(
      <LanguagePanel
        uiLocale="de-DE"
        siteLocale="es-ES"
        onChange={vi.fn()}
        isPending={false}
        t={theme}
      />
    );
    expect(screen.getByLabelText("Event language")).toHaveValue("de-DE");
    expect(screen.getByLabelText("Event language")).toHaveAccessibleDescription(/in Deutsch/);
  });

  it("treats an unsupported stored value as the site default", () => {
    render(
      <LanguagePanel
        uiLocale="fr-FR"
        siteLocale="en-US"
        onChange={vi.fn()}
        isPending={false}
        t={theme}
      />
    );
    expect(screen.getByLabelText("Event language")).toHaveValue("");
  });

  it("reports a language, or null for the site default, as soon as it changes", () => {
    const change = vi.fn();
    render(
      <LanguagePanel
        uiLocale="de-DE"
        siteLocale="en-US"
        onChange={change}
        isPending={false}
        t={theme}
      />
    );
    fireEvent.change(screen.getByLabelText("Event language"), { target: { value: "nl-NL" } });
    fireEvent.change(screen.getByLabelText("Event language"), { target: { value: "" } });
    expect(change.mock.calls).toEqual([["nl-NL"], [null]]);
  });

  it("is disabled while a save is in progress", () => {
    render(
      <LanguagePanel uiLocale={null} siteLocale="en-US" onChange={vi.fn()} isPending t={theme} />
    );
    expect(screen.getByLabelText("Event language")).toBeDisabled();
  });

  it("renders in the language of the surrounding messages", () => {
    render(
      <LanguagePanel
        uiLocale={null}
        siteLocale="de-DE"
        onChange={vi.fn()}
        isPending={false}
        t={theme}
      />,
      { locale: "de-DE", messages: german }
    );
    expect(screen.getByLabelText("Sprache der Veranstaltung")).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Standard der Website (Deutsch)" })
    ).toBeInTheDocument();
  });
});
