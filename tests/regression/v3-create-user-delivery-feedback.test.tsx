// @vitest-environment jsdom
// Root cause (V3-QC-11): CreateUserModal always closed with a success toast
// claiming "User created and welcome email sent." even when sendWelcomeEmail()
// failed in createAdminUser(). createAdminUser() now reports welcomeEmailSent,
// and CreateUserModal stays open with a persistent warning InlineAlert directing
// the admin to Admin → Notifications or direct sign-in at /auth/sign-in.
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { waitFor } from "@testing-library/react";
import { render, screen } from "@/tests/components/render";
import { CreateUserModal } from "@/app/(app)/admin/tabs/CreateUserModal";
import en from "@/messages/en-US.json";
import de from "@/messages/de-DE.json";
import es from "@/messages/es-ES.json";
import nl from "@/messages/nl-NL.json";

const mocks = vi.hoisted(() => ({ createAdminUser: vi.fn() }));
vi.mock("@/app/actions/admin", () => ({
  createAdminUser: mocks.createAdminUser,
}));

const locales = [
  { locale: "en-US", messages: en },
  { locale: "de-DE", messages: de },
  { locale: "es-ES", messages: es },
  { locale: "nl-NL", messages: nl },
] as const;

describe("CreateUserModal welcome email delivery feedback (V3-QC-11)", () => {
  beforeEach(() => {
    mocks.createAdminUser.mockReset();
  });

  it("closes with a success message when the welcome email is sent", async () => {
    mocks.createAdminUser.mockResolvedValue({ success: true, welcomeEmailSent: true });
    const onClose = vi.fn();
    const onCreated = vi.fn();
    const setFeedback = vi.fn();
    const user = userEvent.setup();

    render(
      <CreateUserModal open onClose={onClose} onCreated={onCreated} setFeedback={setFeedback} />
    );
    await user.type(screen.getByLabelText(en.Ui.Admin.email2), "alice@example.test");
    await user.click(screen.getByRole("button", { name: en.Ui.Admin.createUser2 }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onCreated).toHaveBeenCalledOnce();
    expect(setFeedback).toHaveBeenLastCalledWith({
      type: "success",
      message: en.Ui.Admin.userCreatedAndWelcomeEmailSent,
    });
  });

  it.each(locales)(
    "stays open with localized warning guidance when welcome email fails ($locale)",
    async ({ locale, messages }) => {
      mocks.createAdminUser.mockResolvedValue({ success: true, welcomeEmailSent: false });
      const onClose = vi.fn();
      const onCreated = vi.fn();
      const setFeedback = vi.fn();
      const user = userEvent.setup();

      const { rerender } = render(
        <CreateUserModal open onClose={onClose} onCreated={onCreated} setFeedback={setFeedback} />,
        { locale, messages }
      );
      await user.type(screen.getByLabelText(messages.Ui.Admin.email2), "  NewUser@Example.test  ");
      await user.click(screen.getByRole("button", { name: messages.Ui.Admin.createUser2 }));

      const expectedWarning = messages.Ui.Admin.userCreatedWelcomeEmailFailed.replace(
        "{email}",
        "newuser@example.test"
      );
      const alert = await screen.findByRole("status");
      expect(alert.textContent).toBe(expectedWarning);
      expect(alert.textContent).not.toContain(messages.Ui.Admin.userCreatedAndWelcomeEmailSent);
      expect(onClose).not.toHaveBeenCalled();
      expect(onCreated).toHaveBeenCalledOnce();
      expect(setFeedback).not.toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));

      const closeBtn = screen.getByRole("button", { name: messages.Ui.Common.close });
      expect(document.activeElement).toBe(closeBtn);
      await user.click(closeBtn);
      expect(onClose).toHaveBeenCalledOnce();

      // Reopening resets cleanly back to the empty form.
      rerender(
        <CreateUserModal
          open={false}
          onClose={onClose}
          onCreated={onCreated}
          setFeedback={setFeedback}
        />
      );
      rerender(
        <CreateUserModal open onClose={onClose} onCreated={onCreated} setFeedback={setFeedback} />
      );
      expect(screen.queryByRole("status")).toBeNull();
      expect((screen.getByLabelText(messages.Ui.Admin.email2) as HTMLInputElement).value).toBe("");
    }
  );

  it("reports a warning toast and keeps the next opening clean when dismissed mid-submit", async () => {
    let resolveCreate!: (value: { success: true; welcomeEmailSent: false }) => void;
    mocks.createAdminUser.mockReturnValue(
      new Promise((resolve) => {
        resolveCreate = resolve;
      })
    );
    const onClose = vi.fn();
    const onCreated = vi.fn();
    const setFeedback = vi.fn();
    const user = userEvent.setup();

    const { rerender } = render(
      <CreateUserModal open onClose={onClose} onCreated={onCreated} setFeedback={setFeedback} />
    );
    await user.type(screen.getByLabelText(en.Ui.Admin.email2), "  Away@Example.test ");
    await user.click(screen.getByRole("button", { name: en.Ui.Admin.createUser2 }));

    // Dismiss the dialog before the server action settles.
    rerender(
      <CreateUserModal
        open={false}
        onClose={onClose}
        onCreated={onCreated}
        setFeedback={setFeedback}
      />
    );

    resolveCreate({ success: true, welcomeEmailSent: false });
    const expectedWarning = en.Ui.Admin.userCreatedWelcomeEmailFailed.replace(
      "{email}",
      "away@example.test"
    );
    await waitFor(() =>
      expect(setFeedback).toHaveBeenLastCalledWith({
        type: "warning",
        message: expectedWarning,
      })
    );
    expect(onCreated).toHaveBeenCalledOnce();

    // Reopening shows a clean empty form with no stale warning inside the modal.
    rerender(
      <CreateUserModal open onClose={onClose} onCreated={onCreated} setFeedback={setFeedback} />
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect((screen.getByLabelText(en.Ui.Admin.email2) as HTMLInputElement).value).toBe("");
  });

  it.each([
    { welcomeEmailSent: false, feedbackType: "warning" as const },
    { welcomeEmailSent: true, feedbackType: "success" as const },
  ])(
    "preserves a reopened second draft when an earlier dismissed submission resolves (welcomeEmailSent=$welcomeEmailSent)",
    async ({ welcomeEmailSent, feedbackType }) => {
      let resolveFirst!: (value: { success: true; welcomeEmailSent: boolean }) => void;
      mocks.createAdminUser.mockReturnValue(
        new Promise((resolve) => {
          resolveFirst = resolve;
        })
      );
      const onClose = vi.fn();
      const onCreated = vi.fn();
      const setFeedback = vi.fn();
      const user = userEvent.setup();

      const { rerender } = render(
        <CreateUserModal open onClose={onClose} onCreated={onCreated} setFeedback={setFeedback} />
      );
      await user.type(screen.getByLabelText(en.Ui.Admin.email2), "first@example.test");
      await user.click(screen.getByRole("button", { name: en.Ui.Admin.createUser2 }));

      // Dismiss and immediately reopen with a second draft before the first request settles.
      rerender(
        <CreateUserModal
          open={false}
          onClose={onClose}
          onCreated={onCreated}
          setFeedback={setFeedback}
        />
      );
      rerender(
        <CreateUserModal open onClose={onClose} onCreated={onCreated} setFeedback={setFeedback} />
      );
      const emailInput = screen.getByLabelText(en.Ui.Admin.email2) as HTMLInputElement;
      await user.clear(emailInput);
      await user.type(emailInput, "second@example.test");

      // While the first request is still pending, submit stays disabled so it cannot be resubmitted.
      expect(
        (screen.getByRole("button", { name: en.Ui.Admin.creating }) as HTMLButtonElement).disabled
      ).toBe(true);
      expect(mocks.createAdminUser).toHaveBeenCalledTimes(1);

      resolveFirst({ success: true, welcomeEmailSent });
      const expectedMessage = welcomeEmailSent
        ? en.Ui.Admin.userCreatedAndWelcomeEmailSent
        : en.Ui.Admin.userCreatedWelcomeEmailFailed.replace("{email}", "first@example.test");
      await waitFor(() =>
        expect(setFeedback).toHaveBeenLastCalledWith({
          type: feedbackType,
          message: expectedMessage,
        })
      );
      expect(onCreated).toHaveBeenCalledOnce();
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.queryByRole("status")).toBeNull();
      expect((screen.getByLabelText(en.Ui.Admin.email2) as HTMLInputElement).value).toBe(
        "second@example.test"
      );
      expect(
        (screen.getByRole("button", { name: en.Ui.Admin.createUser2 }) as HTMLButtonElement)
          .disabled
      ).toBe(false);
    }
  );

  it("catches rejected createAdminUser calls with localized error feedback and preserves the draft", async () => {
    mocks.createAdminUser.mockRejectedValueOnce(new Error("Network down"));
    const onClose = vi.fn();
    const onCreated = vi.fn();
    const setFeedback = vi.fn();
    const user = userEvent.setup();

    render(
      <CreateUserModal open onClose={onClose} onCreated={onCreated} setFeedback={setFeedback} />
    );
    await user.type(screen.getByLabelText(en.Ui.Admin.email2), "retry@example.test");
    await user.click(screen.getByRole("button", { name: en.Ui.Admin.createUser2 }));

    await waitFor(() =>
      expect(setFeedback).toHaveBeenLastCalledWith({
        type: "error",
        message: en.Ui.Admin.failedToCreateUser,
      })
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
    expect((screen.getByLabelText(en.Ui.Admin.email2) as HTMLInputElement).value).toBe(
      "retry@example.test"
    );
    expect(
      (screen.getByRole("button", { name: en.Ui.Admin.createUser2 }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("keeps the form open with the draft preserved when user creation itself fails", async () => {
    mocks.createAdminUser.mockResolvedValue({ success: false, error: "Email already exists." });
    const onClose = vi.fn();
    const onCreated = vi.fn();
    const setFeedback = vi.fn();
    const user = userEvent.setup();

    render(
      <CreateUserModal open onClose={onClose} onCreated={onCreated} setFeedback={setFeedback} />
    );
    await user.type(screen.getByLabelText(en.Ui.Admin.email2), "dup@example.test");
    await user.click(screen.getByRole("button", { name: en.Ui.Admin.createUser2 }));

    await waitFor(() =>
      expect(setFeedback).toHaveBeenLastCalledWith({
        type: "error",
        message: "Email already exists.",
      })
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
    expect((screen.getByLabelText(en.Ui.Admin.email2) as HTMLInputElement).value).toBe(
      "dup@example.test"
    );
  });
});
