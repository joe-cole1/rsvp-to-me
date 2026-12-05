// @vitest-environment jsdom
// #964 (QC audit #951, task c42f9118): Settings switches kept an unsaved value
// after a failed save.
//
// Root cause: the immediately saved controls in Display options, RSVP options and
// Hosts set their new value and then called triggerSaveSettings without outcome
// callbacks, so a failed save only showed a generic page error while the switch
// kept claiming the unsaved value (and flipping it back sent a second change
// instead of a retry). The host display name also saved on every keystroke. Each
// control now goes through useSettingSave: a failed save restores the value the
// server last accepted and says so directly under the control (design principle 4).
import "@testing-library/jest-dom/vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@/tests/components/render";
import { SettingsPage } from "@/components/event/SettingsPage";
import type { EventInput } from "@/components/event/settings-page/types";

const m = vi.hoisted(() => ({ save: vi.fn(), cohost: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  usePathname: () => "/e/party/settings",
  useSearchParams: () => new URLSearchParams(),
}));
// Organizer alert channels load on their own; they are not part of this fix.
vi.mock("@/components/notifications/NotificationPreferences", () => ({
  NotificationPreferences: () => null,
}));
vi.mock("@/app/actions/event", () => ({
  saveEventSettings: m.save,
  saveEventTheme: vi.fn(),
  updateCoHostDisplayName: m.cohost,
}));

const KEPT = "The previous setting is still in effect.";

const event = {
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
  visibility: "PUBLIC",
  maybeEnabled: true,
  questionnaireEnabled: false,
  showTimestamps: true,
  passwordHash: null,
  hostDisplayName: null,
  hostAlertEmail: true,
  hostAlertSms: false,
  theme: null,
  reminderSettings: null,
  coHosts: [
    {
      id: "ch-1",
      displayName: "Sam",
      user: { id: "co", name: "Co Host", email: "co@example.com" },
    },
  ],
  coHostInvitations: [],
  rsvpFields: [],
  polls: [],
  potluckItems: [],
} as unknown as EventInput;

function open(section: RegExp) {
  render(<SettingsPage event={event} isOwner />);
  fireEvent.click(screen.getByRole("button", { name: section }));
}

/** The error next to a control (not the page's status line, which is an alert too). */
const inlineError = () => screen.queryByText(new RegExp(KEPT.replace(".", "\\.")));

const click = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};

/** A save the test resolves later, to finish saves out of order. */
function deferred() {
  let resolve!: (value: { success: boolean; error?: string }) => void;
  const promise = new Promise<{ success: boolean; error?: string }>((r) => (resolve = r));
  return { promise, resolve };
}

beforeEach(() => {
  // SettingsPage keeps the open section in the URL; start each test at the menu.
  window.history.replaceState(null, "", "/e/party/settings");
  vi.clearAllMocks();
  m.save.mockReset().mockResolvedValue({ success: true });
  m.cohost.mockReset().mockResolvedValue({ success: true });
});

describe("#964: Display options", () => {
  it("restores Allow guest comments after a rejected save and says why next to it", async () => {
    open(/^Display options/);
    const comments = await screen.findByRole("switch", { name: "Allow guest comments" });
    m.save.mockResolvedValueOnce({ success: false, error: "Comments are locked." });

    await click(comments);

    await waitFor(() => expect(inlineError()).not.toBeNull());
    expect(comments).toHaveAttribute("aria-checked", "true");
    expect(m.save.mock.calls[0][1]).toEqual({ commentsEnabled: false });
    const alert = inlineError();
    expect(alert).toHaveTextContent(`Comments are locked. ${KEPT}`);
    // Directly under the switch it belongs to.
    expect(comments.nextElementSibling).toBe(alert);
  });

  it("uses the generic message after a thrown save, and a retry clears it", async () => {
    open(/^Display options/);
    const comments = await screen.findByRole("switch", { name: "Allow guest comments" });
    m.save.mockRejectedValueOnce(new Error("network"));

    await click(comments);
    await waitFor(() =>
      expect(inlineError()).toHaveTextContent(`Failed to save settings. ${KEPT}`)
    );
    expect(comments).toHaveAttribute("aria-checked", "true");

    await click(comments);
    await waitFor(() => expect(m.save).toHaveBeenCalledTimes(2));
    expect(m.save.mock.calls[1][1]).toEqual({ commentsEnabled: false });
    await waitFor(() => expect(comments).toHaveAttribute("aria-checked", "false"));
    expect(inlineError()).toBeNull();
  });

  it("shows what is saved when an older save lands after the newest one failed", async () => {
    open(/^Display options/);
    const comments = await screen.findByRole("switch", { name: "Allow guest comments" });
    const first = deferred();
    m.save.mockReturnValueOnce(first.promise);
    m.save.mockResolvedValueOnce({ success: false });

    await click(comments); // off, still saving
    await click(comments); // back on, fails
    await waitFor(() => expect(inlineError()).not.toBeNull());
    // Nothing is confirmed yet, so the switch shows the value the page opened with.
    expect(comments).toHaveAttribute("aria-checked", "true");

    await act(async () => first.resolve({ success: true }));
    // The server now holds "off": the switch must not claim otherwise.
    await waitFor(() => expect(comments).toHaveAttribute("aria-checked", "false"));
  });
});

describe("#964: RSVP options", () => {
  it("restores Require host approval after a failed save, then keeps a successful retry", async () => {
    open(/^RSVP options/);
    const approval = await screen.findByRole("switch", {
      name: "Require host approval for each RSVP",
    });
    m.save.mockResolvedValueOnce({ success: false });

    await click(approval);
    await waitFor(() => expect(inlineError()).not.toBeNull());
    expect(approval).toHaveAttribute("aria-checked", "false");
    expect(inlineError()).toHaveTextContent(`Failed to save settings. ${KEPT}`);
    expect(approval.nextElementSibling).toBe(inlineError());

    await click(approval);
    await waitFor(() => expect(m.save).toHaveBeenCalledTimes(2));
    expect(m.save.mock.calls[1][1]).toEqual({ approvalRequired: true });
    expect(approval).toHaveAttribute("aria-checked", "true");
    await waitFor(() => expect(inlineError()).toBeNull());
  });
});

describe("#964: Hosts", () => {
  it("saves the display name when the field is left and restores it after a failure", async () => {
    open(/^Hosts/);
    const name = await screen.findByLabelText(/^display name override$/i);

    fireEvent.change(name, { target: { value: "The Hosts" } });
    expect(m.save).not.toHaveBeenCalled();
    m.save.mockResolvedValueOnce({ success: false, error: "That name is too long." });
    await act(async () => {
      fireEvent.blur(name);
    });

    await waitFor(() => expect(inlineError()).not.toBeNull());
    expect(m.save).toHaveBeenCalledTimes(1);
    expect(m.save.mock.calls[0][1]).toEqual({ hostDisplayName: "The Hosts" });
    expect(name).toHaveValue("");
    expect(inlineError()).toHaveTextContent(`That name is too long. ${KEPT}`);
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name).toHaveAccessibleDescription(`That name is too long. ${KEPT}`);
  });

  it("keeps a name typed after a save started when that save fails (PR #972 review)", async () => {
    open(/^Hosts/);
    const name = await screen.findByLabelText(/^display name override$/i);
    const first = deferred();
    m.save.mockReturnValueOnce(first.promise);

    fireEvent.change(name, { target: { value: "First" } });
    await act(async () => {
      fireEvent.blur(name);
    });
    await waitFor(() => expect(m.save).toHaveBeenCalledTimes(1));
    // Typing again before the first save answers.
    fireEvent.change(name, { target: { value: "Second draft" } });

    await act(async () => first.resolve({ success: false, error: "Try later." }));

    expect(inlineError()).toHaveTextContent(`Try later. ${KEPT}`);
    expect(name).toHaveValue("Second draft");
    // Leaving the field saves the draft as usual.
    await act(async () => {
      fireEvent.blur(name);
    });
    await waitFor(() => expect(m.save).toHaveBeenCalledTimes(2));
    expect(m.save.mock.calls[1][1]).toEqual({ hostDisplayName: "Second draft" });
  });

  it("restores a co-host's display name after a failed save", async () => {
    open(/^Hosts/);
    const name = await screen.findByLabelText(/^co-host display name override$/i);
    expect(name).toHaveValue("Sam");
    m.cohost.mockRejectedValueOnce(new Error("network"));

    fireEvent.change(name, { target: { value: "Samantha" } });
    await act(async () => {
      fireEvent.blur(name);
    });

    await waitFor(() => expect(inlineError()).not.toBeNull());
    expect(m.cohost.mock.calls[0].slice(0, 2)).toEqual(["ch-1", "Samantha"]);
    expect(name).toHaveValue("Sam");
    expect(inlineError()).toHaveTextContent(`Failed to save settings. ${KEPT}`);
  });
});
