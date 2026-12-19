// B7: user-written public event names reached webhook text with active mentions. #1055 then added
// Mattermost and Google Chat without covering their mention forms.
import { it, expect } from "vitest";
import { mentionSafe, renderPersonalAppriseBody } from "@/lib/notifications/personal-apprise-body";
import { providers, registry } from "@/lib/apprise/personal-providers";
it.each(["discord", "slack", "mmosts", "gchat"])(
  "neutralizes mentions in both %s fields",
  async (provider) => {
    const title =
      "Party @everyone @here <@123> <@&456> <!here> <!channel> <!everyone> @alice <users/all> <users/123>";
    const rendered = await renderPersonalAppriseBody(
      {
        kind: "event_update",
        id: "id",
        eventTitle: title,
        eventSlug: "party",
        hostName: null,
        body: "private update",
      },
      "en-US",
      "shared",
      {
        id: "id",
        title,
        slug: "party",
        visibility: "PUBLIC",
        passwordHash: null,
        status: "PUBLISHED",
        rsvpEnabled: true,
        startAt: new Date(),
        hostAlertsEnabled: true,
      },
      provider
    );
    expect(rendered).toBeTruthy();
    for (const text of [rendered!.title, rendered!.body]) {
      expect(text).toContain("Party");
      if (provider === "gchat") expect(text).not.toMatch(/<users\//i);
      else expect(text).not.toMatch(/@everyone|@here|<[@!]/i);
      if (provider === "mmosts") expect(text).not.toMatch(/@\w/);
    }
  }
);
it("gives every shared provider a mention style", () => {
  for (const key of providers.filter((k) => registry[k].tier === "shared"))
    expect(["none", "groups", "names", "google_chat"], key).toContain(registry[key].mentions);
});
it("leaves text alone for services without mentions", () => {
  expect(mentionSafe("ntfy", "Party @everyone")).toBe("Party @everyone");
  expect(mentionSafe(null, "Party @everyone")).toBe("Party @everyone");
});
