// The event page kept acting as the guest it first rendered for.
//
// Root cause: EventPage copied guestName, the RSVP id and the edit token out of the
// `guestRsvp` prop into useState without setters. After router.refresh() delivered a new
// or changed RSVP (a first response, a renamed guest, a rotated token), the status and
// approval came from the new prop while the name and token stayed the old ones.
//
// Fix: the sections read all of them from the prop.

// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@/tests/components/render";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { testTheme } from "@/tests/components/helpers/theme";
import { qcEvent } from "@/tests/helpers/qc-event";
import type { GuestRsvp } from "@/components/event/event-page/types";

const mocks = vi.hoisted(() => ({ addComment: vi.fn(), claimPotluckItem: vi.fn() }));
vi.mock("@/app/actions/event", () => mocks);
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("@/components/event/HostBar", () => ({ HostBar: () => null }));

import { EventPage } from "@/components/event/EventPage";

const ada: GuestRsvp = {
  id: "rsvp-ada",
  guestName: "Ada",
  editToken: "ada-token",
  status: "GOING",
  hasAnswers: false,
  responded: true,
  approved: true,
};
const bea: GuestRsvp = { ...ada, id: "rsvp-bea", guestName: "Bea", editToken: "bea-token" };
const event = {
  ...qcEvent,
  startAt: new Date("2035-12-01T18:00:00Z"),
  potluckItems: [
    { id: "item-1", label: "Pasta Salad", quantity: 3, createdAt: new Date(), claims: [] },
  ],
};
const page = (guestRsvp: GuestRsvp | null) => (
  <EventPage event={event} isHost={false} guestRsvp={guestRsvp} theme={testTheme} />
);

describe("event page guest identity after a refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.addComment.mockResolvedValue({ success: false, error: "stop" });
    mocks.claimPotluckItem.mockResolvedValue({ success: false });
  });

  it.each([
    ["a changed RSVP", ada],
    ["a first RSVP", null],
  ])("uses the name and edit token of %s", async (_case, before) => {
    const view = render(page(before));
    view.rerender(page(bea));

    expect(screen.getByText("Bea", { selector: "strong" })).toBeTruthy();
    expect(view.container.querySelector('a[href*="bea-token"]')).toBeTruthy();
    expect(view.container.querySelector('a[href*="ada-token"]')).toBeNull();

    fireEvent.change(screen.getByRole("textbox", { name: "Leave a comment…" }), {
      target: { value: "Hi" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Leave a comment…" }));
    });
    expect(mocks.addComment).toHaveBeenCalledWith(
      expect.objectContaining({ guestName: "Bea", guestEditToken: "bea-token" }),
      null
    );

    fireEvent.click(screen.getByRole("button", { name: "I'll bring it" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Claim" }));
    });
    expect(mocks.claimPotluckItem).toHaveBeenCalledWith("item-1", "Bea", 1, "bea-token");
  });
});
