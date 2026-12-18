// @vitest-environment jsdom
// Only one settings section renders at a time, so a panel unmounts when the host
// opens another one. These tests pin what must outlive that: edits the server
// already accepted, saves still in flight, and drafts the host has not saved yet.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@/tests/components/render";
import { SettingsPage } from "@/components/event/SettingsPage";
import type { EventInput } from "@/components/event/settings-page/types";

const m = vi.hoisted(() => ({
  saveEventSettings: vi.fn(),
  saveEventTheme: vi.fn(),
  addCoHost: vi.fn(),
  removeCoHost: vi.fn(),
  updateCoHostDisplayName: vi.fn(),
  cancelCoHostInvitation: vi.fn(),
  addRsvpField: vi.fn(),
  updateRsvpField: vi.fn(),
  deleteRsvpField: vi.fn(),
  createPoll: vi.fn(),
  deletePoll: vi.fn(),
  addPollOption: vi.fn(),
  deletePollOption: vi.fn(),
  updatePollSettings: vi.fn(),
  addPotluckItem: vi.fn(),
  removePotluckItem: vi.fn(),
  unclaimPotluckItem: vi.fn(),
}));
vi.mock("@/app/actions/event", () => m);
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/components/event/EventAtmosphere", () => ({ EventAtmosphere: () => null }));
vi.mock("@/components/notifications/NotificationPreferences", () => ({
  NotificationPreferences: () => null,
}));
vi.mock("@/components/notifications/ReminderSchedule", () => ({
  ReminderSchedule: () => <p>reminder schedule</p>,
}));

const when = new Date("2030-01-01T00:00:00Z");
const event: EventInput = {
  id: "evt-1",
  slug: "party",
  title: "Party",
  uiLocale: null,
  hostId: "host",
  host: { id: "host", name: "Host", email: "host@example.com" },
  rsvpEnabled: true,
  commentsEnabled: true,
  plusOneAllowed: false,
  plusOneMax: 0,
  plusOneNamesRequired: false,
  guestSharingEnabled: true,
  guestsCanInvite: false,
  approvalRequired: false,
  rsvpDeadline: null,
  allowEditAfterDeadline: true,
  capacity: null,
  guestListVis: "ALL",
  visibility: "PRIVATE",
  maybeEnabled: true,
  questionnaireEnabled: false,
  showTimestamps: true,
  hasPassword: true,
  hostDisplayName: null,
  hostAlertsEnabled: true,
  theme: {
    baseTheme: "DARK",
    gradientFrom: "#111111",
    gradientTo: "#222222",
    accentColor: "#333333",
    coverImageUrl: null,
    appliedPresetId: "custom-preset",
    cardOpacity: 0.8,
    fontId: "playfair",
    effectId: "confetti",
    effectIconIds: [],
    effectDensity: "medium",
    effectSpeed: "medium",
    effectSize: 3,
    effectMovement: null,
  },
  coHosts: [
    { id: "ch-1", displayName: "Sam", user: { id: "co", name: "Co", email: "co@example.com" } },
  ],
  coHostInvitations: [],
  rsvpFields: [
    {
      id: "f-1",
      label: "Song",
      description: null,
      fieldType: "TEXT",
      required: false,
      goingOnly: false,
      options: null,
      order: 0,
    },
  ],
  polls: [
    {
      id: "p-1",
      eventId: "evt-1",
      question: "Drinks?",
      multiChoice: false,
      allowGuestsToAdd: false,
      locked: false,
      hideVoters: false,
      requireRsvp: true,
      createdAt: when,
      updatedAt: when,
      options: ["Tea", "Juice", "Water"].map((text, i) => ({
        id: `o-${i}`,
        pollId: "p-1",
        text,
        creatorName: null,
        createdAt: when,
        votes: [],
      })),
    },
  ],
  potluckItems: [
    {
      id: "pot-1",
      eventId: "evt-1",
      label: "Salad",
      quantity: 2,
      createdAt: when,
      claims: [
        { id: "c-1", potluckItemId: "pot-1", guestName: "Ada", quantity: 1, createdAt: when },
      ],
    },
  ],
};

const renderSettings = (overrides: Partial<EventInput> = {}) =>
  render(<SettingsPage event={{ ...event, ...overrides }} isOwner />);

/** Opens a section from the menu by its title. */
const open = (title: string) =>
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${title}`) }));

/** Goes back to the menu with the breadcrumb, which unmounts the open panel. */
async function leave() {
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  await screen.findByRole("heading", { level: 1, name: "Event settings" });
}

/** Leaves the open section, visits another one, and returns. */
async function visitElsewhereAndReturn(section: string) {
  await leave();
  open("Language");
  await leave();
  open(section);
}

const click = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};
const type = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });
const button = (name: string | RegExp) => screen.getByRole("button", { name });

beforeEach(() => {
  window.history.replaceState(null, "", "/e/party/settings");
  vi.clearAllMocks();
  for (const action of Object.values(m)) action.mockReset().mockResolvedValue({ success: true });
});

describe("switching settings sections and back", () => {
  it("keeps questions: saved edits, the open new question and unsaved drafts", async () => {
    m.addRsvpField.mockResolvedValue({ success: true, id: "f-2" });
    renderSettings();
    open("Questionnaire");

    await click(button("Add Question"));
    type(screen.getByPlaceholderText("Question text *"), "Allergies");
    await click(button("Add Question"));
    expect(m.addRsvpField.mock.calls[0]).toEqual([
      "evt-1",
      {
        label: "Allergies",
        description: null,
        fieldType: "TEXT",
        required: false,
        goingOnly: false,
        options: undefined,
        order: 1,
      },
      null,
    ]);
    await click(screen.getAllByRole("checkbox", { name: "Required" })[0]);
    expect(m.updateRsvpField).toHaveBeenCalledWith("f-1", { required: true }, null);

    // Not saved yet: an edited label that still has focus, and a half-written question.
    type(screen.getByDisplayValue("Song"), "Favorite song");
    await click(button("Phone number"));
    type(screen.getByPlaceholderText("Question text *"), "Emergency phone");

    await visitElsewhereAndReturn("Questionnaire");

    expect(screen.getByDisplayValue("Allergies")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Favorite song")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Emergency phone")).toBeInTheDocument();
    expect(screen.getAllByRole("checkbox", { name: "Required" })[0]).toBeChecked();

    await click(button("Remove: Allergies"));
    expect(m.deleteRsvpField).toHaveBeenCalledWith("f-2");
    await visitElsewhereAndReturn("Questionnaire");
    expect(screen.queryByDisplayValue("Allergies")).not.toBeInTheDocument();
  });

  it("keeps polls: saved edits and unsaved drafts", async () => {
    m.createPoll.mockResolvedValue({ success: true, id: "p-2" });
    m.addPollOption.mockResolvedValue({ success: true, id: "o-new" });
    renderSettings();
    open("Polls");

    const optionDraft = () => screen.getAllByRole("textbox", { name: /Add option/ })[0];
    type(optionDraft(), "Coffee");
    await click(button("Add"));
    expect(m.addPollOption).toHaveBeenCalledWith("p-1", "Coffee", "Host", undefined, null);
    await click(button("Delete: Tea"));
    expect(m.deletePollOption).toHaveBeenCalledWith("p-1", "o-0");
    await click(screen.getByRole("switch", { name: "Hide voter names" }));
    expect(m.updatePollSettings).toHaveBeenCalledWith("p-1", { hideVoters: true }, null);

    type(optionDraft(), "Lemonade");
    await click(button("Add Poll"));
    type(screen.getByRole("textbox", { name: "Create a New Poll" }), "When?");

    await visitElsewhereAndReturn("Polls");

    expect(screen.getByText(/^Coffee/)).toBeInTheDocument();
    expect(screen.queryByText(/^Tea/)).not.toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Hide voter names" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    expect(optionDraft()).toHaveValue("Lemonade");
    // The form closes with the panel; what was typed is still there when it reopens.
    await click(button("Add Poll"));
    expect(screen.getByRole("textbox", { name: "Create a New Poll" })).toHaveValue("When?");

    type(screen.getByRole("textbox", { name: "Option 1" }), "Friday");
    type(screen.getByRole("textbox", { name: "Option 2" }), "Saturday");
    await click(button("Create Poll"));
    expect(m.createPoll).toHaveBeenCalledWith(
      "evt-1",
      "When?",
      ["Friday", "Saturday"],
      false,
      true,
      false,
      null,
      true
    );
    await visitElsewhereAndReturn("Polls");
    expect(screen.getByText("When?")).toBeInTheDocument();
    // A created poll clears the draft.
    await click(button("Add Poll"));
    expect(screen.getByRole("textbox", { name: "Create a New Poll" })).toHaveValue("");
  });

  it("shows a poll whose save finished while another section was open", async () => {
    let finish!: (value: { success: boolean; id: string }) => void;
    m.createPoll.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderSettings();
    open("Polls");
    await click(button("Add Poll"));
    type(screen.getByRole("textbox", { name: "Create a New Poll" }), "Late?");
    type(screen.getByRole("textbox", { name: "Option 1" }), "Yes");
    type(screen.getByRole("textbox", { name: "Option 2" }), "No");
    await click(button("Create Poll"));
    await leave();
    await act(async () => finish({ success: true, id: "p-9" }));
    open("Polls");
    expect(screen.getByText("Late?")).toBeInTheDocument();
  });

  it("keeps potluck items and the unsaved item", async () => {
    m.addPotluckItem.mockResolvedValue({ id: "pot-2" });
    renderSettings();
    open("Potluck");

    await click(button("Add Item"));
    type(screen.getByRole("textbox", { name: /Item name/ }), "Bread");
    type(screen.getByRole("spinbutton", { name: "Qty" }), "3");
    await click(button("Add Item"));
    expect(m.addPotluckItem).toHaveBeenCalledWith("evt-1", "Bread", 3, null);
    await click(button("Unclaim"));
    expect(m.unclaimPotluckItem).toHaveBeenCalledWith("pot-1", "c-1");
    await click(button("Add Item"));
    type(screen.getByRole("textbox", { name: /Item name/ }), "Cake");

    await visitElsewhereAndReturn("Potluck");

    expect(screen.getByText(/^Bread/)).toBeInTheDocument();
    expect(screen.queryByText(/Ada/)).not.toBeInTheDocument();
    await click(button("Add Item"));
    expect(screen.getByRole("textbox", { name: /Item name/ })).toHaveValue("Cake");
    await click(button("Cancel"));

    await click(screen.getAllByRole("button", { name: "Remove" })[0]);
    expect(m.removePotluckItem).toHaveBeenCalledWith("pot-1");
    await visitElsewhereAndReturn("Potluck");
    expect(screen.queryByText(/^Salad/)).not.toBeInTheDocument();
  });

  it("keeps hosts: invitations, removals, names and unsaved drafts", async () => {
    m.addCoHost.mockResolvedValueOnce({
      success: true,
      invitationId: "inv-1",
      email: "new@example.com",
    });
    renderSettings();
    open("Hosts");
    const emailField = () => screen.getByRole("textbox", { name: "Add Co-Host" });

    type(emailField(), " new@example.com ");
    await click(button("Add Co-Host"));
    expect(m.addCoHost).toHaveBeenCalledWith("evt-1", "new@example.com", null);
    expect(emailField()).toHaveValue("");

    m.addCoHost.mockResolvedValueOnce({ success: false, error: "Already invited." });
    type(emailField(), "again@example.com");
    await click(button("Add Co-Host"));
    expect(screen.getByText("Already invited.")).toBeInTheDocument();

    const cohostName = () => screen.getByLabelText(/^co-host display name override$/i);
    type(cohostName(), "Samantha");
    await act(async () => {
      fireEvent.blur(cohostName());
    });
    expect(m.updateCoHostDisplayName).toHaveBeenCalledWith("ch-1", "Samantha", null);
    type(screen.getByLabelText(/^display name override$/i), "The Hosts");

    await visitElsewhereAndReturn("Hosts");

    expect(screen.getByText("new@example.com")).toBeInTheDocument();
    expect(emailField()).toHaveValue("again@example.com");
    expect(screen.getByText("Already invited.")).toBeInTheDocument();
    expect(cohostName()).toHaveValue("Samantha");
    expect(screen.getByLabelText(/^display name override$/i)).toHaveValue("The Hosts");

    await click(button("Cancel invitation"));
    expect(m.cancelCoHostInvitation).toHaveBeenCalledWith("inv-1");
    await click(button("Remove co-host"));
    expect(m.removeCoHost).toHaveBeenCalledWith("ch-1");
    await visitElsewhereAndReturn("Hosts");
    expect(screen.queryByText("new@example.com")).not.toBeInTheDocument();
    expect(screen.queryByText(/co@example\.com/)).not.toBeInTheDocument();
  });

  it("keeps the theme editor: saved colors, the search and the open color editor", async () => {
    renderSettings();
    open("Theme");
    type(screen.getByRole("textbox", { name: "Search themes…" }), "zzz");
    await click(screen.getByRole("button", { name: "Customize colors" }));
    await click(screen.getByTitle("Purple"));
    // Every theme save sends the whole snapshot, so a color never drops the rest.
    expect(m.saveEventTheme.mock.calls[0]).toEqual([
      "evt-1",
      "DARK",
      "#111111",
      "#222222",
      "#a855f7",
      "custom-preset",
      0.8,
      {
        fontId: "playfair",
        effectId: "confetti",
        effectIconIds: [],
        effectDensity: "medium",
        effectSpeed: "medium",
        effectSize: 3,
        effectMovement: null,
      },
      null,
    ]);
    await click(button("Effects"));

    await visitElsewhereAndReturn("Theme");

    // The sub-tab starts over; the rest is as the host left it.
    expect(screen.getByRole("textbox", { name: "Search themes…" })).toHaveValue("zzz");
    expect(screen.getByRole("button", { name: "Customize colors" })).toHaveAttribute(
      "aria-expanded",
      "true"
    );
    expect(screen.getByTitle("Purple")).toHaveAttribute("aria-pressed", "true");

    // A later save builds on the confirmed change.
    await click(button("Font"));
    await click(button("Theme default"));
    expect(m.saveEventTheme.mock.calls[1].slice(1, 8)).toEqual([
      "DARK",
      "#111111",
      "#222222",
      "#a855f7",
      "custom-preset",
      0.8,
      expect.objectContaining({ fontId: null, effectId: "confetti" }),
    ]);

    // Reset returns to the page's opening theme and keeps the applied preset.
    await click(button("Theme"));
    await click(button("↺ Reset"));
    expect(m.saveEventTheme.mock.calls[2].slice(1, 8)).toEqual([
      "DARK",
      "#111111",
      "#222222",
      "#333333",
      "custom-preset",
      0.8,
      expect.objectContaining({ fontId: "playfair", effectId: "confetti" }),
    ]);
  });

  it("restores the theme and reports the error when a save fails after leaving", async () => {
    let fail!: (error: Error) => void;
    m.saveEventTheme.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    renderSettings();
    open("Theme");
    await click(screen.getByRole("button", { name: "Customize colors" }));
    await click(screen.getByTitle("Purple"));
    await leave();
    await act(async () => fail(new Error("network")));
    expect(screen.getByText("Failed to save theme settings.")).toBeInTheDocument();
    open("Theme");
    expect(screen.getByTitle("Purple")).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps display options and the unsaved password", async () => {
    renderSettings();
    open("Display options");
    await click(screen.getByRole("switch", { name: "Allow guest comments" }));
    await click(screen.getByRole("radio", { name: /host only/i }));
    type(screen.getByLabelText("Event password (optional)"), "draft");

    await visitElsewhereAndReturn("Display options");

    expect(screen.getByRole("switch", { name: "Allow guest comments" })).toHaveAttribute(
      "aria-checked",
      "false"
    );
    expect(screen.getByRole("radio", { name: /host only/i })).toBeChecked();
    expect(screen.getByLabelText("Event password (optional)")).toHaveValue("draft");
    expect(m.saveEventSettings.mock.calls.map((call) => call[1])).toEqual([
      { commentsEnabled: false },
      { guestListVis: "HOST_ONLY" },
    ]);
  });

  it("keeps RSVP options and the unsaved capacity", async () => {
    renderSettings();
    open("RSVP options");
    await click(screen.getByRole("switch", { name: "Require host approval for each RSVP" }));
    type(screen.getByPlaceholderText("No limit"), "40");

    await visitElsewhereAndReturn("RSVP options");

    expect(
      screen.getByRole("switch", { name: "Require host approval for each RSVP" })
    ).toHaveAttribute("aria-checked", "true");
    expect(screen.getByPlaceholderText("No limit")).toHaveValue(40);
  });

  it("applies Collect RSVPs to every section at once", async () => {
    renderSettings();
    open("Polls");
    expect(screen.getByRole("switch", { name: /Require RSVP/ })).toBeInTheDocument();
    await leave();
    open("RSVP options");
    await click(screen.getByRole("switch", { name: /Collect RSVPs/ }));
    await leave();

    expect(screen.queryByRole("button", { name: /^Potluck/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Auto-Reminders/i })).not.toBeInTheDocument();
    open("Polls");
    expect(screen.queryByRole("switch", { name: /Require RSVP/ })).not.toBeInTheDocument();
  });

  it("keeps a chosen event language", async () => {
    renderSettings();
    open("Language");
    await act(async () => {
      type(screen.getByRole("combobox"), "nl-NL");
    });
    await leave();
    open("Language");
    expect(screen.getByRole("combobox")).toHaveValue("nl-NL");
  });
});

describe("settings sections in the URL", () => {
  it("opens the section the URL names and ignores unknown ones", async () => {
    window.history.replaceState(null, "", "/e/party/settings?section=polls");
    const first = renderSettings();
    expect(await screen.findByText("Drinks?")).toBeInTheDocument();
    first.unmount();

    window.history.replaceState(null, "", "/e/party/settings?section=nope");
    renderSettings();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(screen.getByRole("heading", { level: 1, name: "Event settings" })).toBeInTheDocument();
  });

  it("follows the browser's Back and Forward buttons", async () => {
    renderSettings();
    open("Polls");
    expect(window.location.search).toBe("?section=polls");
    act(() => window.history.back());
    await screen.findByRole("heading", { level: 1, name: "Event settings" });
    expect(window.location.search).toBe("");
    act(() => window.history.forward());
    expect(await screen.findByText("Drinks?")).toBeInTheDocument();
  });

  it("shows the menu instead of an RSVP-only section on an info-only event", async () => {
    window.history.replaceState(null, "", "/e/party/settings?section=reminders");
    renderSettings({ rsvpEnabled: false });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(screen.queryByText("reminder schedule")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Event settings" })).toBeInTheDocument();
    await waitFor(() => expect(button(/^Polls/)).toBeInTheDocument());
  });
});
