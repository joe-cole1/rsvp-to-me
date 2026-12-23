// @vitest-environment jsdom
// Root cause (v3.0.0 final QC, blocker 2b): the hosts section read the first letter of a
// co-host's name or address, and an account that only has a phone number has neither.
import { expect, it, vi } from "vitest";
import { render, screen } from "@/tests/components/render";
import { SettingsPage } from "@/components/event/SettingsPage";
import type { EventInput } from "@/components/event/settings-page/types";

vi.mock("@/app/actions/event", () => ({}));
vi.mock("@/components/event/EventAtmosphere", () => ({ EventAtmosphere: () => null }));

const nobody = (id: string) => ({ id, name: null, email: null, avatarUrl: null });

it("shows the hosts section when the host and a co-host only have a phone number", async () => {
  window.history.replaceState(null, "", "/e/party/settings?section=hosts");
  const event = {
    id: "e",
    slug: "party",
    title: "Party",
    hostId: "h",
    host: nobody("h"),
    hostDisplayName: null,
    rsvpEnabled: true,
    guestListVis: "ALL",
    visibility: "PUBLIC",
    theme: null,
    coHosts: [
      { id: "1", displayName: null, user: nobody("c1") },
      { id: "2", displayName: null, user: { ...nobody("c2"), email: "c2@example.test" } },
    ],
    coHostInvitations: [],
    rsvpFields: [],
    polls: [],
    potluckItems: [],
  } as unknown as EventInput;
  render(
    <SettingsPage
      event={event}
      isOwner={false}
      themePresets={[]}
      sessionUser={{
        id: "c2",
        email: "c2@example.test",
        name: null,
        avatarUrl: null,
        role: "HOST",
      }}
    />
  );
  expect(await screen.findByText("Co-host")).toBeInTheDocument();
  expect(screen.getByText("Host")).toBeInTheDocument();
  // Organizers still see each other's address.
  expect(screen.getByText(/c2@example\.test/)).toBeInTheDocument();
});
