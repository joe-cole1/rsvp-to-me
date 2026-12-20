// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@/tests/components/render";
import { testTheme } from "./helpers/theme";

const mocks = vi.hoisted(() => ({
  checkInRsvp: vi.fn(),
  undoCheckIn: vi.fn(),
  addWalkIn: vi.fn(),
  approveRsvp: vi.fn(),
  deleteRsvpAsHost: vi.fn(),
  deleteInvitationAsHost: vi.fn(),
}));

vi.mock("@/app/actions/event", () => ({
  addWalkIn: mocks.addWalkIn,
  approveRsvp: mocks.approveRsvp,
  checkInRsvp: mocks.checkInRsvp,
  declineRsvp: vi.fn(),
  deleteRsvpAsHost: mocks.deleteRsvpAsHost,
  deleteInvitationAsHost: mocks.deleteInvitationAsHost,
  previewGuestInvitations: vi.fn(),
  sendGuestInvitations: vi.fn(),
  undoCheckIn: mocks.undoCheckIn,
}));
vi.mock("next/image", () => ({ default: () => null }));

import { GuestListFilter } from "@/components/event/GuestListFilter";
import { serializeGuestRsvp } from "@/lib/guestList";

const going = {
  id: "going-1",
  guestName: "Ada Guest",
  guestEmail: "ada@example.com",
  guestPhone: "+15550001111",
  status: "GOING" as const,
  plusOneCount: 1,
  note: null,
  createdAt: "2026-07-14T18:00:00.000Z",
  answers: [],
  plusOneGuests: ["Grace Guest"],
  editToken: "token-1",
  user: null,
  checkIn: {
    checkedInAt: "2026-07-14T20:00:00.000Z",
    checkedInBy: "host@example.com",
  },
};

const maybe = {
  ...going,
  id: "maybe-1",
  guestName: "Maybe Guest",
  guestEmail: "maybe@example.com",
  guestPhone: null,
  status: "MAYBE" as const,
  plusOneCount: 0,
  plusOneGuests: [],
  editToken: "token-2",
  checkIn: null,
};

const invited = {
  id: "invited-1",
  rsvpId: "invited-1",
  sentTo: "ivy@example.com",
  channel: "EMAIL" as const,
  sentAt: "2026-07-13T18:00:00.000Z",
  guestName: "Ivy Invitee",
  plusOneCount: 0,
  checkIn: null,
};

function renderList(overrides: Partial<React.ComponentProps<typeof GuestListFilter>> = {}) {
  return render(
    <GuestListFilter
      going={[going]}
      maybe={[maybe]}
      no={[]}
      invited={[]}
      isHost
      eventId="event-1"
      slug="party"
      timezone="America/New_York"
      channelConfig={{ email: true, sms: true }}
      t={testTheme}
      {...overrides}
    />
  );
}

const card = (name: string) =>
  within(screen.getByText(name).closest<HTMLElement>("div[style*='margin-bottom']")!);

describe("GuestListFilter attendance controls", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows whole-party progress and searches host-only contact fields", () => {
    renderList();

    expect(screen.getByText(/1 of 2 parties/)).toHaveTextContent(
      "1 of 2 parties · 2 of 3 people arrived"
    );
    fireEvent.change(screen.getByLabelText("Search guest list"), {
      target: { value: "+15550001111" },
    });
    expect(screen.getByText("Ada Guest")).toBeInTheDocument();
    expect(screen.queryByText("Maybe Guest")).not.toBeInTheDocument();
  });

  it("filters to eligible parties that have not arrived", () => {
    renderList();
    fireEvent.click(screen.getByRole("button", { name: /Not arrived/ }));

    expect(screen.getByText("Maybe Guest")).toBeInTheDocument();
    expect(screen.queryByText("Ada Guest")).not.toBeInTheDocument();
  });

  it("optimistically checks in and reconciles the server timestamp", async () => {
    mocks.checkInRsvp.mockResolvedValue({
      success: true,
      checkIn: {
        checkedInAt: new Date("2026-07-14T21:00:00.000Z"),
        checkedInBy: "host@example.com",
      },
    });
    renderList();

    fireEvent.click(screen.getByRole("button", { name: "Check in" }));
    expect(screen.getAllByText("✓ Arrived")).toHaveLength(2);
    await waitFor(() => expect(mocks.checkInRsvp).toHaveBeenCalledWith("maybe-1"));
    await waitFor(() => expect(screen.getByText(/2 of 2 parties/)).toBeInTheDocument());
  });

  it("asks for confirmation of one undo at a time, and puts a refused undo back", async () => {
    mocks.undoCheckIn.mockRejectedValue(new Error("Try later"));
    renderList({ invited: [{ ...invited, checkIn: going.checkIn }] });

    fireEvent.click(card("Ada Guest").getByRole("button", { name: "Undo check-in" }));
    expect(card("Ada Guest").getByRole("button", { name: "Confirm undo" })).toBeVisible();
    fireEvent.click(card("Ivy Invitee").getByRole("button", { name: "Undo check-in" }));
    expect(card("Ada Guest").getByRole("button", { name: "Undo check-in" })).toBeVisible();
    expect(mocks.undoCheckIn).not.toHaveBeenCalled();

    fireEvent.click(card("Ivy Invitee").getByRole("button", { name: "Confirm undo" }));
    await waitFor(() => expect(mocks.undoCheckIn).toHaveBeenCalledExactlyOnceWith("invited-1"));
    expect(await screen.findByText("Try later")).toHaveAttribute("role", "status");
    expect(card("Ivy Invitee").getByText("✓ Arrived")).toBeVisible();
  });

  it("orders each row's actions and leaves edit and remove off pending requests", async () => {
    mocks.approveRsvp.mockResolvedValue({ success: true });
    renderList({
      invited: [invited, { ...invited, id: "inv-2", rsvpId: undefined, guestName: "Unlinked" }],
      pending: [{ ...maybe, id: "pending-1", guestName: "Pat Pending", status: "GOING" }],
    });
    const actions = (name: string) =>
      [...card(name).queryAllByRole("button"), ...card(name).queryAllByRole("link")]
        .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
        .map((el) => el.textContent);
    expect(actions("Maybe Guest")).toEqual(["Check in", "Edit", "Remove"]);
    expect(actions("Ivy Invitee")).toEqual(["Check in", "Resend invite", "Edit", "Remove"]);
    expect(actions("Unlinked")).toEqual(["Resend invite", "Remove"]);

    fireEvent.click(screen.getByRole("button", { name: /Pending Approval/ }));
    expect(actions("Pat Pending")).toEqual(["Check in", "Approve", "Decline"]);
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.queryByText("Pat Pending")).not.toBeInTheDocument());

    // An approved guest joins the end of their own group, ahead of the next one.
    fireEvent.click(screen.getByRole("button", { name: /^All/ }));
    expect(
      screen.getAllByText(/^(Ada|Pat|Maybe) (Guest|Pending)$/).map((el) => el.textContent)
    ).toEqual(["Ada Guest", "Pat Pending", "Maybe Guest"]);
  });

  it("removes a linked guest and an unlinked invitation through their own actions", async () => {
    mocks.deleteRsvpAsHost.mockResolvedValue({ success: true });
    mocks.deleteInvitationAsHost.mockResolvedValue({ success: true });
    renderList({
      invited: [invited, { ...invited, id: "inv-2", rsvpId: undefined, guestName: "Unlinked" }],
    });
    for (const name of ["Ivy Invitee", "Unlinked"]) {
      fireEvent.click(card(name).getByRole("button", { name: "Remove" }));
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }));
      await waitFor(() => expect(screen.queryByText(name)).not.toBeInTheDocument());
    }
    expect(mocks.deleteRsvpAsHost).toHaveBeenCalledExactlyOnceWith("invited-1");
    expect(mocks.deleteInvitationAsHost).toHaveBeenCalledExactlyOnceWith("inv-2");
  });

  it("keeps an unfinished walk-in across Cancel and shows why adding one failed", async () => {
    mocks.addWalkIn.mockResolvedValueOnce({ success: false, error: "RSVPs are off" });
    renderList();
    fireEvent.click(screen.getByRole("button", { name: "+ Add walk-in" }));
    fireEvent.change(screen.getByLabelText("Walk-in guest name"), { target: { value: "Wil" } });
    fireEvent.change(screen.getByLabelText("Total party size"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Walk-in guest name")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "+ Add walk-in" }));
    expect(screen.getByLabelText("Walk-in guest name")).toHaveValue("Wil");

    fireEvent.click(screen.getByRole("button", { name: "Add and check in" }));
    expect(await screen.findByText("RSVPs are off")).toHaveAttribute("role", "status");
    expect(screen.getByLabelText("Walk-in guest name")).toHaveValue("Wil");

    mocks.addWalkIn.mockResolvedValueOnce({
      success: true,
      kind: "created",
      rsvp: { ...going, id: "walk-1", guestName: "Wil", plusOneCount: 2, createdAt: new Date() },
      checkIn: { checkedInAt: new Date(), checkedInBy: "host@example.com" },
    });
    const retryButton = await screen.findByRole("button", { name: "Add and check in" });
    await waitFor(() => expect(retryButton).toBeEnabled());
    fireEvent.click(retryButton);
    expect(await screen.findByText("Wil")).toBeVisible();
    await waitFor(() => expect(screen.queryByText("RSVPs are off")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Search guest list")).toHaveValue("Wil");
    expect(mocks.addWalkIn).toHaveBeenLastCalledWith(
      { eventId: "event-1", guestName: "Wil", totalPartySize: 3, guestEmail: "", guestPhone: "" },
      null
    );
    fireEvent.click(screen.getByRole("button", { name: "+ Add walk-in" }));
    expect(screen.getByLabelText("Walk-in guest name")).toHaveValue("");
  });

  it("formats ADDRESS and TERMS answers for hosts, searches collected answers, and strips them for non-hosts", () => {
    const withTypedAnswers = {
      ...going,
      answers: [
        {
          label: "Mailing address",
          fieldType: "ADDRESS",
          value: JSON.stringify({
            line1: "Kerkstraat 12",
            city: "Amsterdam",
            postalCode: "1017 GD",
          }),
        },
        { label: "Waiver", fieldType: "TERMS", value: "ACCEPTED" },
        { label: "Day-of phone", fieldType: "PHONE", value: "+31 6 9988 7766" },
      ],
    };

    render(
      <GuestListFilter
        going={[withTypedAnswers]}
        maybe={[maybe]}
        no={[]}
        invited={[]}
        isHost
        eventId="event-1"
        slug="party"
        timezone="America/New_York"
        channelConfig={{ email: true, sms: true }}
        t={testTheme}
      />
    );

    expect(screen.getByText("Kerkstraat 12, Amsterdam, 1017 GD")).toBeInTheDocument();
    expect(screen.getByText("Agreed")).toBeInTheDocument();
    expect(screen.getByText("+31 6 9988 7766")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search guest list"), {
      target: { value: "Amsterdam" },
    });
    expect(screen.getByText("Ada Guest")).toBeInTheDocument();
    expect(screen.queryByText("Maybe Guest")).not.toBeInTheDocument();

    const guestPayload = serializeGuestRsvp(
      {
        id: "r1",
        guestName: "Ada Guest",
        guestEmail: "ada@example.com",
        guestPhone: "+15550001111",
        status: "GOING",
        plusOneCount: 0,
        note: null,
        createdAt: new Date("2026-07-14T18:00:00.000Z"),
        answers: [
          {
            value: JSON.stringify({
              line1: "Kerkstraat 12",
              city: "Amsterdam",
              postalCode: "1017 GD",
            }),
            rsvpField: { label: "Mailing address", fieldType: "ADDRESS" },
          },
        ],
        plusOneGuests: [],
        editToken: "secret",
        user: null,
        checkIn: null,
      },
      false
    );
    expect(guestPayload.answers).toEqual([]);
    expect(guestPayload.guestEmail).toBeNull();
    expect(guestPayload.guestPhone).toBeNull();
  });
});
