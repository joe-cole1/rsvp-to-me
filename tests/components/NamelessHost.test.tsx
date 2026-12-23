// @vitest-environment jsdom
// Root cause (v3.0.0 final QC, blocker 2b): visitors never receive the host's address, so a host
// without a profile name had neither, and the page read the first letter of nothing. Every visitor
// got an error page. The first administrator of a new site has no name until they add one.
import { afterEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { cleanup, render, screen } from "@/tests/components/render";
import { testTheme } from "./helpers/theme";

vi.mock("@/app/actions/event", () => ({}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/e/party",
}));

import { EventPage } from "@/components/event/EventPage";
import type { EventData } from "@/components/event/event-page/types";

const cohost = (id: string, email: string | null = null) => ({
  id,
  userId: id,
  displayName: null,
  user: { name: null, email },
});
const event = {
  id: "e",
  slug: "party",
  title: "Party",
  description: null,
  startAt: new Date("2099-12-01T20:00:00Z"),
  endAt: null,
  timezone: "UTC",
  locationType: "TBD",
  locationName: null,
  locationAddress: null,
  virtualUrl: null,
  rsvpEnabled: true,
  status: "PUBLISHED",
  commentsEnabled: true,
  plusOneAllowed: false,
  plusOneMax: 0,
  plusOneNamesRequired: false,
  guestSharingEnabled: false,
  guestsCanInvite: false,
  approvalRequired: false,
  maybeEnabled: true,
  questionnaireEnabled: false,
  showTimestamps: false,
  guestListVis: "ALL",
  visibility: "PUBLIC",
  hostDisplayName: null,
  allowEditAfterDeadline: false,
  host: { id: "h", name: null, email: null, avatarUrl: null },
  coHosts: [],
  theme: null,
  infoSections: [],
  rsvps: [],
  comments: [],
  rsvpFields: [],
  updates: [{ id: "u", body: "See you soon", notifyGuests: false, createdAt: new Date(0) }],
  potluckItems: [],
  rsvpDeadline: null,
  pendingRsvps: [],
  activityEvents: [],
  polls: [],
} satisfies EventData;

afterEach(cleanup);

describe.each([
  ["a visitor", false],
  ["the host", true],
])("the event page for %s", (_label, isHost) => {
  const show = (changes: Partial<EventData>) =>
    render(<EventPage event={{ ...event, ...changes }} isHost={isHost} theme={testTheme} />);

  it("renders when the host and a co-host have no name", () => {
    const { container } = show({ coHosts: [cohost("c1")] });
    expect(screen.getByText("Hosted by Host")).toBeInTheDocument();
    expect(container.textContent).toContain("+ Co-host");
    expect(screen.getByText("See you soon")).toBeInTheDocument();
  });

  it("lists several co-hosts without a name", async () => {
    show({ coHosts: [cohost("c1"), cohost("c2", "c2@example.test")] });
    await userEvent.click(screen.getByRole("button", { name: /2 others/ }));
    expect(screen.getByText("Co-host")).toBeInTheDocument();
    expect(screen.getByText("c2")).toBeInTheDocument();
    expect(screen.queryByText("c2@example.test")).not.toBeInTheDocument();
  });

  it("gives the host's photo to the host, not to someone whose name starts the same", () => {
    const comment = (id: string, guestName: string) => ({
      id,
      guestName,
      body: `from ${guestName}`,
      createdAt: new Date(0),
      replies: [],
    });
    show({
      host: {
        ...event.host,
        name: "Ann",
        avatarUrl: "/api/uploads/00000000-0000-4000-8000-000000000001.webp",
      },
      comments: [comment("1", "Ann"), comment("2", "Annabel")],
    });
    // Once beside the title and once beside the host's own comment.
    expect(screen.getAllByAltText("Ann")).toHaveLength(2);
    expect(screen.queryByAltText("Annabel")).not.toBeInTheDocument();
  });

  it("does not share one guest's photo with everyone shown as Guest", () => {
    const photo = "/api/uploads/00000000-0000-4000-8000-000000000002.webp";
    const guest = (id: string, avatarUrl: string | null) =>
      ({
        id,
        guestName: "Guest",
        status: "GOING",
        plusOneCount: 0,
        note: null,
        user: { avatarUrl },
      }) as unknown as EventData["rsvps"][number];
    show({
      rsvps: [guest("1", photo), guest("2", null)],
      comments: [{ id: "c", guestName: "Guest", body: "Hi", createdAt: new Date(0), replies: [] }],
    });
    expect(screen.getAllByAltText("Guest")).toHaveLength(1);
  });
});
