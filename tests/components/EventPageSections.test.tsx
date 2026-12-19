// Behavior the event page's sections own: drafts, optimistic updates, the undo-delete
// timer, the dialogs and the lazily loaded QR library. Rendered through EventPage so it holds wherever the state lives.
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@/tests/components/render";
import { testTheme } from "./helpers/theme";
import { qcEvent } from "@/tests/helpers/qc-event";
import type { EventData, GuestRsvp } from "@/components/event/event-page/types";

const m = vi.hoisted(() => ({
  addComment: vi.fn(),
  removeInfoSection: vi.fn(),
  reorderInfoSections: vi.fn(),
  addInfoSection: vi.fn(),
  updateInfoSection: vi.fn(),
  approveRsvp: vi.fn(),
  declineRsvp: vi.fn(),
  claimPotluckItem: vi.fn(),
  unclaimPotluckItem: vi.fn(),
  castVote: vi.fn(),
  addPollOption: vi.fn(),
  saveEventField: vi.fn(),
  removeCoverImage: vi.fn(),
  // A plain count: clearing the mocks must not hide an import at module load.
  qr: { loads: 0 },
  toDataURL: vi.fn(),
}));
vi.mock("@/app/actions/event", () => ({
  addComment: m.addComment,
  removeInfoSection: m.removeInfoSection,
  reorderInfoSections: m.reorderInfoSections,
  addInfoSection: m.addInfoSection,
  updateInfoSection: m.updateInfoSection,
  approveRsvp: m.approveRsvp,
  declineRsvp: m.declineRsvp,
  claimPotluckItem: m.claimPotluckItem,
  unclaimPotluckItem: m.unclaimPotluckItem,
  castVote: m.castVote,
  addPollOption: m.addPollOption,
  saveEventField: m.saveEventField,
  removeCoverImage: m.removeCoverImage,
}));
vi.mock("qrcode", () => {
  m.qr.loads += 1;
  return { default: { toDataURL: m.toDataURL } };
});
vi.mock("next/image", () => ({
  default: ({ src, alt }: { src: string; alt: string }) => createElement("img", { src, alt }),
}));
vi.mock("@/components/event/HostBar", () => ({ HostBar: () => null }));
vi.mock("@/components/ui/CaptchaProvider", () => ({
  useCaptcha: () => ({
    runWithCaptcha: async (_action: string, operation: (token: string) => Promise<unknown>) =>
      operation("captcha"),
  }),
}));

import { EventPage } from "@/components/event/EventPage";

const guest: GuestRsvp = {
  id: "rsvp-ada",
  guestName: "Ada",
  editToken: "ada-token",
  status: "GOING",
  hasAnswers: false,
  responded: true,
  approved: true,
};
const section = (id: string, content: string, order: number) => ({
  id,
  type: "info",
  title: null,
  content,
  url: null,
  order,
});
const open = (overrides: Partial<EventData> = {}): EventData => ({
  ...qcEvent,
  startAt: new Date("2035-12-01T18:00:00Z"),
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  m.toDataURL.mockResolvedValue("data:image/png;base64,AAAA");
});
afterEach(() => vi.useRealTimers());

describe("info sections", () => {
  const event = open({
    infoSections: [section("s1", "Bring cash", 0), section("s2", "Park behind", 1)],
  });

  it("restores an undone section in place without calling the server", async () => {
    vi.useFakeTimers();
    render(<EventPage event={event} isHost theme={testTheme} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove: Bring cash" }));
    expect(screen.queryByText("Bring cash")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    const restored = screen.getByText("Bring cash");
    expect(
      restored.compareDocumentPosition(screen.getByText("Park behind")) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(6000));
    expect(m.removeInfoSection).not.toHaveBeenCalled();
  });

  it("deletes after five seconds and logs the activity", async () => {
    vi.useFakeTimers();
    m.removeInfoSection.mockResolvedValue({
      success: true,
      activityEvent: {
        id: "a1",
        type: "info_delete",
        actorName: "Host",
        detail: "removed a section",
        createdAt: new Date(),
      },
    });
    render(<EventPage event={event} isHost theme={testTheme} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove: Bring cash" }));
    await act(() => vi.advanceTimersByTimeAsync(4900));
    expect(m.removeInfoSection).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(m.removeInfoSection).toHaveBeenCalledExactlyOnceWith("s1");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.getByText(/removed a section/)).toBeVisible();
  });

  it("commits the first pending delete at once when a second section is deleted", async () => {
    vi.useFakeTimers();
    m.removeInfoSection.mockResolvedValue({ success: true });
    render(<EventPage event={event} isHost theme={testTheme} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove: Bring cash" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Remove: Park behind" }));
    });
    expect(m.removeInfoSection).toHaveBeenCalledExactlyOnceWith("s1");
    await act(() => vi.advanceTimersByTimeAsync(5100));
    expect(m.removeInfoSection).toHaveBeenCalledTimes(2);
    expect(m.removeInfoSection).toHaveBeenLastCalledWith("s2");
  });

  it("still commits a pending delete when the host leaves the page", async () => {
    vi.useFakeTimers();
    m.removeInfoSection.mockResolvedValue({ success: true });
    const view = render(<EventPage event={event} isHost theme={testTheme} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove: Bring cash" }));
    view.unmount();
    await vi.advanceTimersByTimeAsync(5100);
    expect(m.removeInfoSection).toHaveBeenCalledExactlyOnceWith("s1");
  });

  it("puts the order back when the server refuses a move", async () => {
    m.reorderInfoSections.mockResolvedValue({ success: false });
    render(<EventPage event={event} isHost theme={testTheme} />);
    fireEvent.click(screen.getByRole("button", { name: "Move Down" }));
    await waitFor(() =>
      expect(m.reorderInfoSections).toHaveBeenCalledWith("event-1", ["s2", "s1"])
    );
    await waitFor(() =>
      expect(
        screen.getByText("Bring cash").compareDocumentPosition(screen.getByText("Park behind")) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
    );
  });

  it("adds a section from a preset chip and edits it in place", async () => {
    m.addInfoSection.mockResolvedValue({ success: true, id: "s3" });
    m.updateInfoSection.mockResolvedValue({ success: true });
    render(<EventPage event={open()} isHost theme={testTheme} />);
    fireEvent.click(screen.getByRole("button", { name: "Parking" }));
    const draft = screen.getByRole("textbox", { name: /parking/i });
    expect(draft).toHaveFocus();
    fireEvent.change(draft, { target: { value: "Lot B" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("button", { name: "Edit: Lot B" })).toBeVisible();
    expect(m.addInfoSection).toHaveBeenCalledWith(
      { eventId: "event-1", type: "parking", title: null, content: "Lot B", url: null, order: 0 },
      "captcha"
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit: Lot B" }));
    fireEvent.change(screen.getByDisplayValue("Lot B"), { target: { value: "Lot C" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("button", { name: "Edit: Lot C" })).toBeVisible();
    expect(m.updateInfoSection).toHaveBeenCalledWith(
      "s3",
      { type: "parking", title: null, content: "Lot C", url: null },
      "captcha"
    );
  });
});

describe("activity feed", () => {
  it("prepends a posted comment, clears the draft and returns to the first page", async () => {
    m.addComment.mockResolvedValue({ success: true, id: "c-new" });
    const updates = Array.from({ length: 12 }, (_, i) => ({
      id: `u${i}`,
      body: `Update ${i}`,
      notifyGuests: false,
      createdAt: new Date(2020, 0, 1, 0, i),
    }));
    render(
      <EventPage
        event={open({ comments: [], updates })}
        isHost={false}
        guestRsvp={guest}
        theme={testTheme}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /next/i }));
    expect(screen.getByText("Update 0")).toBeVisible();
    const draft = screen.getByRole("textbox", { name: "Leave a comment…" });
    fireEvent.change(draft, { target: { value: " Hello all " } });
    fireEvent.keyDown(draft, { key: "Enter" });
    expect(await screen.findByText("Hello all")).toBeVisible();
    expect(screen.queryByText("Update 0")).toBeNull();
    expect(draft).toHaveValue("");
    expect(m.addComment).toHaveBeenCalledWith(
      { eventId: "event-1", guestName: "Ada", body: "Hello all", guestEditToken: "ada-token" },
      "captcha"
    );
  });

  it("keeps the draft and says why when a comment fails", async () => {
    m.addComment.mockResolvedValue({ success: false, error: "Slow down" });
    render(<EventPage event={open()} isHost={false} guestRsvp={guest} theme={testTheme} />);
    const draft = screen.getByRole("textbox", { name: "Leave a comment…" });
    fireEvent.change(draft, { target: { value: "Hello" } });
    fireEvent.keyDown(draft, { key: "Enter" });
    expect(await screen.findByRole("alert")).toHaveTextContent("Slow down");
    expect(draft).toHaveValue("Hello");
  });

  it("adds a reply under its comment, and shows a failed reply's reason there", async () => {
    m.addComment.mockResolvedValueOnce({ success: false, error: "Slow down" });
    render(<EventPage event={open()} isHost={false} guestRsvp={guest} theme={testTheme} />);
    const toggle = screen.getByRole("button", { name: "Reply" });
    fireEvent.click(toggle);
    const draft = screen.getByRole("textbox", { name: "Write a reply..." });
    fireEvent.change(draft, { target: { value: "Me too" } });
    fireEvent.keyDown(draft, { key: "Enter" });
    expect(await screen.findByRole("alert")).toHaveTextContent("Slow down");
    // The error can show just before the submission settles, and Enter does nothing until it has.
    const send = within(draft.parentElement!).getByRole("button", { name: "Reply" });
    await waitFor(() => expect(send).toBeEnabled());
    m.addComment.mockResolvedValueOnce({ success: true, id: "r-new" });
    fireEvent.keyDown(draft, { key: "Enter" });
    await waitFor(() => expect(m.addComment).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Me too")).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Write a reply..." })).toBeNull();
    expect(m.addComment).toHaveBeenLastCalledWith(
      expect.objectContaining({ guestName: "Ada", body: "Me too", parentId: "comment-1" }),
      "captcha"
    );
  });
});

describe("potluck", () => {
  const item = {
    id: "item-1",
    label: "Pasta Salad",
    quantity: 3,
    createdAt: new Date(),
    claims: [],
  };

  it("claims and releases an item with the guest's edit token", async () => {
    m.claimPotluckItem.mockResolvedValue({
      success: true,
      claim: {
        id: "claim-1",
        potluckItemId: "item-1",
        guestName: "Ada",
        quantity: 2,
        createdAt: new Date().toISOString(),
      },
    });
    m.unclaimPotluckItem.mockResolvedValue({ success: true });
    render(
      <EventPage
        event={open({ potluckItems: [item] })}
        isHost={false}
        guestRsvp={guest}
        theme={testTheme}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "I'll bring it" }));
    expect(screen.getByRole("textbox", { name: "Your name" })).toHaveValue("Ada");
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Claim" }));
    const release = await screen.findByRole("button", { name: /Ada$/ });
    expect(m.claimPotluckItem).toHaveBeenCalledWith("item-1", "Ada", 2, "ada-token");
    expect(screen.queryByRole("spinbutton")).toBeNull();
    await act(async () => {
      fireEvent.click(release);
    });
    expect(m.unclaimPotluckItem).toHaveBeenCalledWith("item-1", "claim-1", "ada-token");
    expect(screen.queryByRole("button", { name: /Ada$/ })).toBeNull();
  });
});

describe("polls", () => {
  const poll: EventData["polls"][number] = {
    id: "poll-1",
    question: "Which drink?",
    multiChoice: false,
    allowGuestsToAdd: true,
    locked: false,
    hideVoters: false,
    createdAt: new Date(),
    options: [
      {
        id: "water",
        text: "Water",
        creatorName: null,
        createdAt: new Date(),
        votes: [{ id: "v1", voterName: "Ada", isMine: true, createdAt: new Date() }],
      },
      { id: "juice", text: "Juice", creatorName: null, createdAt: new Date(), votes: [] },
    ],
  };
  const renderPoll = (overrides: Partial<EventData> = {}) =>
    render(
      <EventPage
        event={open({ polls: [poll], ...overrides })}
        isHost={false}
        guestRsvp={guest}
        theme={testTheme}
      />
    );

  it("moves the vote at once and puts it back when the server refuses", async () => {
    const refusal = Promise.withResolvers<never>();
    m.castVote.mockReturnValue(refusal.promise);
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderPoll();
    const [water, juice] = screen.getAllByRole("radio");
    fireEvent.click(juice);
    expect(juice).toBeChecked();
    expect(water).not.toBeChecked();
    expect(m.castVote).toHaveBeenCalledWith("poll-1", "juice", "Ada", true, "ada-token");
    await act(async () => refusal.reject(new Error("Poll closed")));
    expect(screen.getByRole("alert")).toHaveTextContent("Poll closed");
    expect(water).toBeChecked();
    expect(juice).not.toBeChecked();
  });

  it("adds a suggested option and clears the suggestion", async () => {
    m.addPollOption.mockResolvedValue({ success: true, id: "tea" });
    renderPoll();
    const draft = screen.getByRole("textbox", { name: "Suggest another option..." });
    fireEvent.change(draft, { target: { value: "Tea" } });
    fireEvent.keyDown(draft, { key: "Enter" });
    expect(await screen.findByText("Tea")).toBeVisible();
    expect(draft).toHaveValue("");
    expect(m.addPollOption).toHaveBeenCalledWith("poll-1", "Tea", "Ada", "ada-token", "captcha");
  });

  it("shares one visitor name between polls and comments", () => {
    render(
      <EventPage
        event={open({ rsvpEnabled: false, polls: [{ ...poll, options: [poll.options[1]] }] })}
        isHost={false}
        theme={testTheme}
      />
    );
    fireEvent.change(screen.getByLabelText("Your name (required to vote)"), {
      target: { value: "Vic" },
    });
    expect(screen.getAllByDisplayValue("Vic")).toHaveLength(2);
  });
});

describe("pending approvals", () => {
  const event = open({
    pendingRsvps: [
      {
        id: "p1",
        guestName: "Pat",
        guestEmail: null,
        status: "GOING",
        plusOneCount: 1,
        createdAt: new Date(),
      },
    ],
  });

  it("approves with a trimmed message and moves the guest to the list", async () => {
    m.approveRsvp.mockResolvedValue({ success: true });
    render(<EventPage event={event} isHost theme={testTheme} />);
    fireEvent.click(screen.getByRole("button", { name: "Approve: Pat" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: " See you " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Pat +1")).toBeVisible();
    expect(m.approveRsvp).toHaveBeenCalledWith("p1", "See you", "captcha");
    expect(screen.queryByRole("button", { name: "Approve: Pat" })).toBeNull();
  });

  it("drops an abandoned message and declines without one", async () => {
    m.declineRsvp.mockResolvedValue({ success: true });
    render(<EventPage event={event} isHost theme={testTheme} />);
    const decline = screen.getByRole("button", { name: "Decline: Pat" });
    decline.focus();
    fireEvent.click(decline);
    fireEvent.change(within(screen.getByRole("dialog")).getByRole("textbox"), {
      target: { value: "Never mind" },
    });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(decline).toHaveFocus();
    fireEvent.click(decline);
    expect(within(screen.getByRole("dialog")).getByRole("textbox")).toHaveValue("");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(m.declineRsvp).toHaveBeenCalledWith("p1", undefined, "captcha"));
    await waitFor(() => expect(screen.queryByText("Pat")).toBeNull());
  });
});

describe("share QR code", () => {
  const event = open({ guestSharingEnabled: true });

  it("loads the QR library only once the dialog opens", async () => {
    render(<EventPage event={event} isHost={false} theme={testTheme} />);
    await act(async () => {});
    expect(m.qr.loads).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: /QR/ }));
    expect(await within(screen.getByRole("dialog")).findByRole("img")).toBeVisible();
    expect(m.qr.loads).toBe(1);
  });

  it("shows the event link's code and returns focus when closed", async () => {
    render(<EventPage event={event} isHost={false} theme={testTheme} />);
    const trigger = screen.getByRole("button", { name: /QR/ });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog");
    expect(await within(dialog).findByRole("img")).toHaveAttribute(
      "src",
      "data:image/png;base64,AAAA"
    );
    expect(m.toDataURL).toHaveBeenCalledWith(
      `${window.location.origin}/e/party`,
      expect.objectContaining({ width: 200, margin: 1 })
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("keeps the dialog usable when the code cannot be made", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    m.toDataURL.mockRejectedValue(new Error("no canvas"));
    render(<EventPage event={event} isHost={false} theme={testTheme} />);
    fireEvent.click(screen.getByRole("button", { name: /QR/ }));
    await waitFor(() => expect(logged).toHaveBeenCalled());
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByRole("img")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
