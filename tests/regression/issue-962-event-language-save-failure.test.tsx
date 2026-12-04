// @vitest-environment jsdom
// #962 review (task 6985fd04): a failed event-language save left the unsaved
// choice on screen.
//
// Found: 2026-12-04, review of PR #963. Settings → Language showed the new
// language as soon as it was picked. When the save failed, the picker and its
// hint kept the unsaved value (only a generic page error appeared), so the host
// could believe messages would use it, and picking the same option again fired
// no change, so nothing retried. Design principle 4 requires a failed save to
// restore the confirmed state and say what happened: the picker now returns to
// the confirmed language and names it next to the picker.
import "@testing-library/jest-dom/vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@/tests/components/render";
import { SettingsPage } from "@/components/event/SettingsPage";
import type { EventInput } from "@/components/event/settings-page/types";

const m = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  usePathname: () => "/e/party/settings",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/app/actions/event", () => ({ saveEventSettings: m.save, saveEventTheme: vi.fn() }));

const event = {
  id: "evt-1",
  slug: "party",
  title: "Party",
  uiLocale: "de-DE",
  hostId: "host",
  host: { id: "host", name: "Host", email: "host@example.com" },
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
  coHosts: [],
  coHostInvitations: [],
  rsvpFields: [],
  polls: [],
  potluckItems: [],
} as unknown as EventInput;

async function openLanguage(uiLocale: string | null = "de-DE") {
  render(<SettingsPage event={{ ...event, uiLocale }} isOwner siteLocale="es-ES" />);
  fireEvent.click(screen.getByRole("button", { name: /^Language/ }));
  return screen.findByLabelText("Event language");
}
const choose = async (select: HTMLElement, value: string) => {
  await act(async () => {
    fireEvent.change(select, { target: { value } });
  });
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("#962 review: failed event-language save", () => {
  it.each([
    ["a rejected save", () => m.save.mockResolvedValueOnce({ success: false, error: "No." })],
    ["a thrown save", () => m.save.mockRejectedValueOnce(new Error("network"))],
  ])("restores the confirmed language after %s and names it", async (_label, fail) => {
    const select = await openLanguage();
    fail();
    await choose(select, "nl-NL");
    await waitFor(() => expect(select).toHaveValue("de-DE"));
    expect(
      screen.getByText("We couldn't save the event language. It is still Deutsch.")
    ).toBeInTheDocument();
    expect(select).toHaveAccessibleDescription(/in Deutsch/);
  });

  it("names the site default when that was the confirmed choice", async () => {
    const select = await openLanguage(null);
    m.save.mockResolvedValueOnce({ success: false });
    await choose(select, "nl-NL");
    await waitFor(() => expect(select).toHaveValue(""));
    expect(
      screen.getByText("We couldn't save the event language. It is still Site default (Español).")
    ).toBeInTheDocument();
  });

  it("retries when the same language is chosen again, and keeps a successful save", async () => {
    const select = await openLanguage();
    m.save.mockResolvedValueOnce({ success: false });
    await choose(select, "nl-NL");
    await waitFor(() => expect(select).toHaveValue("de-DE"));
    m.save.mockResolvedValue({ success: true });
    await choose(select, "nl-NL");
    await waitFor(() => expect(m.save).toHaveBeenCalledTimes(2));
    expect(m.save.mock.calls[1][1]).toEqual({ uiLocale: "nl-NL" });
    await waitFor(() =>
      expect(screen.queryByText(/couldn't save the event language/)).not.toBeInTheDocument()
    );
    expect(select).toHaveValue("nl-NL");
    // A later failure now restores the newly confirmed language.
    m.save.mockResolvedValueOnce({ success: false });
    await choose(select, "en-US");
    await waitFor(() => expect(select).toHaveValue("nl-NL"));
  });
});
