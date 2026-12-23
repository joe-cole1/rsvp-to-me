// v3.0.0 QC: event cards on the dashboard showed "Ui.Dashboard.rsvpsBy" instead of the
// RSVP deadline, and "Ui.Dashboard.rsvpsClosed" once it had passed.
//
// Root cause: the card asked for two message keys that no catalog had. next-intl only logs a
// missing key and shows its name, and every card fixture had no deadline, so nothing failed.
// The second test covers the whole class: a literal key in the code must be in the catalog.
// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@/tests/components/render";
import { EventCard, type DashboardItem } from "@/components/dashboard/EventCard";
import type { Locale } from "@/i18n/config";
import de from "@/messages/de-DE.json";
import en from "@/messages/en-US.json";
import es from "@/messages/es-ES.json";
import nl from "@/messages/nl-NL.json";

vi.mock("@/components/ui/UploadedImage", () => ({ default: () => null }));
afterEach(cleanup);

const item: DashboardItem = {
  id: "event",
  slug: "party",
  title: "Party",
  startAt: new Date("2099-07-01T12:00:00Z"),
  timezone: "UTC",
  status: "PUBLISHED",
  theme: null,
  going: 0,
  maybe: 0,
  pending: 0,
  isCohost: false,
  isInvite: false,
  host: { name: "Host", avatarUrl: null },
  coHosts: [],
  commentCount: 0,
  rsvpDeadline: null,
  hostDisplayName: null,
};

describe("the RSVP deadline on a dashboard card", () => {
  it.each([
    ["en-US", en, "RSVP by Jun 15", "RSVPs Closed"],
    ["de-DE", de, "Rückmeldung bis 15. Juni", "Rückmeldungen geschlossen"],
    ["es-ES", es, "Responde hasta el 15 jun", "Plazo de respuesta cerrado"],
    ["nl-NL", nl, "Aanmelden t/m 15 jun", "Aanmelden niet meer mogelijk"],
  ])("is readable in %s, before and after it", (locale, messages, open, closed) => {
    for (const [year, text] of [
      [2099, open],
      [2001, closed],
    ] as const) {
      const { container } = render(
        <EventCard
          // Midday, so that every test machine's timezone shows the same day.
          item={{ ...item, rsvpDeadline: new Date(`${year}-06-15T12:00:00Z`) }}
          menuOpen={false}
          onMenuOpenChange={() => {}}
        />,
        { locale: locale as Locale, messages }
      );
      expect(container.textContent).toContain(text);
      expect(container.textContent).not.toContain("Ui.");
      cleanup();
    }
  });
});

describe("message keys written in the code", () => {
  const has = (key: string) =>
    key.split(".").reduce<unknown>((node, part) => (node as never)?.[part], en) !== undefined;

  /** Literal keys in `source` that the English catalog lacks. Built keys can't be checked here. */
  function missingKeys(source: string) {
    const namespaces = new Map<string, string[]>();
    const bind = (name: string, prefix: string) =>
      namespaces.set(name, [...(namespaces.get(name) ?? []), prefix]);
    for (const [, name, namespace] of source.matchAll(
      /\b(\w+) = useTranslations\(\s*(?:"([\w.]+)")?\s*\)/g
    ))
      bind(name, namespace ? `${namespace}.` : "");
    for (const [, name] of source.matchAll(
      /\b(\w+) = await (?:getRequestTranslator|getTranslator)\(/g
    ))
      bind(name, "");

    const missing: string[] = [];
    for (const [name, prefixes] of namespaces)
      for (const [, direct, yes, no] of source.matchAll(
        new RegExp(
          `(?<![\\w.])${name}(?:\\.rich)?\\(\\s*(?:"([\\w.]+)"|[^"()]+\\?\\s*"([\\w.]+)"\\s*:\\s*"([\\w.]+)")\\s*[,)]`,
          "g"
        )
      ))
        for (const key of [direct, yes, no])
          if (key && !prefixes.some((prefix) => has(prefix + key))) missing.push(prefixes[0] + key);
    return missing;
  }

  it("are all in the English catalog", () => {
    let checked = 0;
    for (const root of ["app", "components", "i18n", "lib"])
      for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
        if (!/\.tsx?$/.test(file) || /^generated[\\/]/.test(file)) continue;
        const source = readFileSync(join(root, file), "utf8");
        expect.soft(missingKeys(source), join(root, file)).toEqual([]);
        checked += /useTranslations|Translator/.test(source) ? 1 : 0;
      }
    expect(checked).toBeGreaterThan(50);
  });

  it("are found by this check when they are missing", () => {
    expect(
      missingKeys(`const tr = useTranslations("Ui.Dashboard");
        tr("hostedBy"); tr(closed ? "noSuchKey" : "settings"); tr("alsoMissing", { date });`)
    ).toEqual(["Ui.Dashboard.noSuchKey", "Ui.Dashboard.alsoMissing"]);
  });
});
