import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  providers,
  registry,
  privateServices,
  isCustom,
} from "@/lib/apprise/provider-registry.cjs";
import { REVIEWED_PERSONAL_PROVIDERS, type ReviewedProviderInput } from "@/lib/apprise/builders";
import { getRecipientTier, isLoginService } from "@/lib/notifications/channels";
describe("personal provider contracts", () => {
  it("preserves stored keys and aliases", () => {
    expect(providers).toEqual([
      "discord",
      "pushover",
      "ntfy",
      "slack",
      "pushbullet",
      "telegram",
      "barks",
      "ntfys",
      "gotifys",
      "mmosts",
      "gchat",
      "prowl",
    ]);
    expect(privateServices).toEqual({
      pushover: "pushover",
      pushbullet: "pushbullet",
      personal_telegram: "telegram",
      barks: "barks",
    });
    type Fixed = ReviewedProviderInput["provider"];
    const builders: Record<Fixed, true> = {
      discord: true,
      pushover: true,
      ntfy: true,
      slack: true,
      pushbullet: true,
      telegram: true,
      gchat: true,
      prowl: true,
    };
    expect(REVIEWED_PERSONAL_PROVIDERS).toEqual(Object.keys(builders));
  });
  it.each(providers)("describes %s across all consumers", (key) => {
    const d = registry[key];
    expect(d.schemas.length).toBeGreaterThan(0);
    expect(getRecipientTier(key)).toBe(d.tier);
    expect(d.fields).toEqual(expect.arrayContaining(d.recipientFields));
    if (isCustom(key)) expect(d.patterns.url).toBeInstanceOf(RegExp);
    if (d.loginService) expect(isLoginService(d.loginService)).toBe(true);
    for (const locale of ["en-US", "de-DE", "es-ES", "nl-NL"]) {
      const messages = JSON.parse(readFileSync("messages/" + locale + ".json", "utf8")).Ui
        .Notifications;
      for (const label of [...d.fields, d.hintKey]) expect(messages[label]).toBeTruthy();
    }
  });
});
