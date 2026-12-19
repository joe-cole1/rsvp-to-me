import { describe, expect, it } from "vitest";
import { allowedProviders, isCustom, providers } from "@/lib/apprise/personal-providers";

describe("personal Apprise provider role gating", () => {
  const allEnabled = Object.fromEntries(providers.map((key) => [`push_${key}`, "true"]));

  it("allows reviewed fixed-origin providers for GUEST and HOST when admin-enabled", () => {
    const reviewed = [
      "discord",
      "pushover",
      "ntfy",
      "slack",
      "pushbullet",
      "telegram",
      "gchat",
      "prowl",
    ];
    expect(allowedProviders(allEnabled, "GUEST")).toEqual(reviewed);
    expect(allowedProviders(allEnabled, "HOST")).toEqual(reviewed);
  });

  it("keeps self-hosted and custom-origin providers restricted without approved origins", () => {
    expect(isCustom("barks")).toBe(true);
    expect(isCustom("ntfys")).toBe(true);
    expect(isCustom("discord")).toBe(false);

    expect(allowedProviders(allEnabled, "ADMIN")).toEqual([
      "discord",
      "pushover",
      "ntfy",
      "slack",
      "pushbullet",
      "telegram",
      "barks",
      "ntfys",
      "gchat",
      "prowl",
    ]);
    expect(allowedProviders(allEnabled, "GUEST")).not.toContain("barks");
    expect(allowedProviders(allEnabled, "GUEST")).not.toContain("ntfys");
    expect(allowedProviders(allEnabled, "HOST")).not.toContain("barks");
    expect(allowedProviders(allEnabled, "HOST")).not.toContain("ntfys");
  });

  it("respects per-provider admin enable toggles and rejects unknown roles", () => {
    const subset = {
      push_discord: "true",
      push_pushover: "false",
      push_ntfy: "true",
      push_barks: "true",
    };
    expect(allowedProviders(subset, "GUEST")).toEqual(["discord", "ntfy"]);
    expect(allowedProviders(subset, "ADMIN")).toEqual(["discord", "ntfy", "barks"]);
    expect(allowedProviders(allEnabled, "UNKNOWN")).toEqual([]);
  });
});
