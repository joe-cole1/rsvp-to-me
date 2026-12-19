// B7: user-written public event names reached webhook text with active mentions.
import { it, expect } from "vitest";
import { renderPersonalAppriseBody } from "@/lib/notifications/personal-apprise-body";
it.each(["discord", "slack"])("neutralizes mentions in both %s fields", async (provider) => {
  const title = "Party @everyone @here <@123> <@&456> <!here> <!channel> <!everyone>";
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
    expect(text).not.toMatch(/@everyone|@here|<[@!]/i);
  }
});
