import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@/tests/components/render";
import ProfileClient from "@/app/(app)/profile/ProfileClient";

const m = vi.hoisted(() => ({
  push: vi.fn(),
  requestAccountDeletion: vi.fn(),
}));

vi.mock("@/app/actions/profile", () => ({
  updateProfileSettings: vi.fn(),
  requestAccountDeletion: m.requestAccountDeletion,
  cancelMyAccountDeletion: vi.fn(),
}));
vi.mock("@/app/actions/event", () => ({ deleteEvent: vi.fn() }));
vi.mock("@/components/ui/AppShell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/notifications/NotificationPreferences", () => ({
  NotificationPreferences: () => null,
}));
vi.mock("@/lib/client-image", () => ({ compressImage: async (file: File) => file }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: m.push, replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/image", () => ({
  default: ({ src, alt }: { src: string; alt: string }) => React.createElement("img", { src, alt }),
}));

const initialProfile = {
  id: "user-1",
  name: "Alice",
  email: "alice@example.test",
  phone: null,
  avatarUrl: null,
  role: "HOST" as const,
  deletionRequestedAt: null,
  deletionScheduledAt: null,
};

function openAndConfirmDelete() {
  fireEvent.click(screen.getByRole("button", { name: "Delete my account" }));
  fireEvent.change(screen.getByLabelText("Type DELETE to confirm:"), {
    target: { value: "DELETE" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
}

describe("ProfileClient self-service deletion outcomes (#1032)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("redirects to sign-in with an error outcome when deletion scheduling is refused", async () => {
    m.requestAccountDeletion.mockResolvedValue({ success: false });
    render(<ProfileClient initialProfile={initialProfile} />);

    openAndConfirmDelete();

    await waitFor(() =>
      expect(m.push).toHaveBeenCalledWith("/auth/sign-in?error=account-delete-failed")
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("resets DELETE confirmation when the deletion request throws and the modal is reopened", async () => {
    m.requestAccountDeletion.mockRejectedValue(new Error("network failure"));
    render(<ProfileClient initialProfile={initialProfile} />);

    openAndConfirmDelete();

    await waitFor(() =>
      expect(screen.getByText("Failed to delete account. Please try again.")).toBeVisible()
    );
    expect(m.push).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();

    // Reopening the dialog must not leave DELETE prefilled or the destructive button armed.
    fireEvent.click(screen.getByRole("button", { name: "Delete my account" }));
    expect(screen.getByLabelText("Type DELETE to confirm:")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Confirm delete" })).toBeDisabled();
  });

  it("redirects to sign-in when deletion scheduling succeeds", async () => {
    m.requestAccountDeletion.mockResolvedValue({
      success: true,
      scheduledAt: new Date("2027-01-20T00:00:00Z"),
    });
    render(<ProfileClient initialProfile={initialProfile} />);

    openAndConfirmDelete();

    await waitFor(() => expect(m.push).toHaveBeenCalledWith("/auth/sign-in"));
  });
});
