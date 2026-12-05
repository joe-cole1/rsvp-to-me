// @vitest-environment jsdom
// #954 L5: Settings → RSVP options offers "Delete dormant RSVPs" only on an
// info-only event that still holds RSVPs, always behind a confirm dialog.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import english from "@/messages/en-US.json";
import { resolveTheme } from "@/lib/theme";

const { mockDeleteDormant } = vi.hoisted(() => ({ mockDeleteDormant: vi.fn() }));

vi.mock("@/app/actions/event", () => ({ deleteDormantRsvps: mockDeleteDormant }));
vi.mock("@/app/actions/notifications", () => ({
  getNotificationManagement: vi.fn().mockResolvedValue({ success: false, error: "ok" }),
  saveNotificationPreferences: vi.fn().mockResolvedValue({ success: true }),
}));

import { RsvpOptionsPanel } from "@/components/event/settings-page/RsvpOptionsPanel";

const theme = resolveTheme("DARK", "#7c3aed", "#1e40af", "#a855f7");
const noop = vi.fn();

function Providers({ children }: { children: ReactNode }) {
  return (
    <NextIntlClientProvider locale="en-US" messages={english}>
      {children}
    </NextIntlClientProvider>
  );
}

function renderPanel({ rsvpEnabled = false, count = 3 } = {}) {
  return render(
    <RsvpOptionsPanel
      rsvpEnabled={rsvpEnabled}
      setRsvpEnabled={noop}
      existingRsvpCount={count}
      dormantRsvpCount={count}
      plusOneAllowed={false}
      setPlusOneAllowed={noop}
      plusOneMax={0}
      setPlusOneMax={noop}
      plusOneNamesRequired={false}
      setPlusOneNamesRequired={noop}
      approvalRequired={false}
      setApprovalRequired={noop}
      maybeEnabled
      setMaybeEnabled={noop}
      showTimestamps={false}
      setShowTimestamps={noop}
      capacity=""
      setCapacity={noop}
      rsvpDeadline=""
      setRsvpDeadline={noop}
      allowEditAfterDeadline={false}
      setAllowEditAfterDeadline={noop}
      hostAlertEmail={false}
      setHostAlertEmail={noop}
      hostAlertSms={false}
      setHostAlertSms={noop}
      channelConfig={{ email: true, sms: false }}
      triggerSaveSettings={noop}
      eventId="evt-1"
      onNotificationStatus={() => {}}
      t={theme}
    />,
    { wrapper: Providers }
  );
}

const button = () => screen.queryByRole("button", { name: /Delete dormant RSVPs/ });

beforeEach(() => {
  mockDeleteDormant.mockReset();
});

describe("Delete dormant RSVPs (#954)", () => {
  it("shows only on an info-only event that still holds RSVPs", () => {
    const { unmount } = renderPanel({ rsvpEnabled: true, count: 3 });
    expect(button()).toBeNull();
    unmount();

    const second = renderPanel({ rsvpEnabled: false, count: 0 });
    expect(button()).toBeNull();
    second.unmount();

    renderPanel({ rsvpEnabled: false, count: 3 });
    expect(button()).toHaveTextContent("Delete dormant RSVPs (3)");
  });

  it("does nothing when the host cancels", async () => {
    renderPanel();
    fireEvent.click(button()!);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Delete 3 dormant RSVPs?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockDeleteDormant).not.toHaveBeenCalled();
    expect(button()).not.toBeNull();
  });

  it("deletes after confirmation and reports the result next to the control", async () => {
    mockDeleteDormant.mockResolvedValue({ success: true, count: 3 });
    renderPanel();
    fireEvent.click(button()!);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("invitations are kept");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Deleted 3 RSVPs.");
    expect(mockDeleteDormant).toHaveBeenCalledWith("evt-1");
    expect(button()).toBeNull();
  });

  it("shows a refusal inline and keeps the button", async () => {
    mockDeleteDormant.mockResolvedValue({
      success: false,
      error: "Turn off Collect RSVPs before deleting dormant RSVPs.",
    });
    renderPanel();
    fireEvent.click(button()!);
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" })
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Turn off Collect RSVPs before deleting dormant RSVPs."
    );
    expect(button()).not.toBeNull();
  });

  it("shows a generic failure when the action throws", async () => {
    mockDeleteDormant.mockRejectedValue(new Error("Forbidden"));
    renderPanel();
    fireEvent.click(button()!);
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" })
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't delete the RSVPs. Try again."
    );
  });
});
