// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@/tests/components/render";
import { SignInSettingsTab } from "@/app/(app)/admin/tabs/SignInSettingsTab";

const actions = vi.hoisted(() => ({
  loadSignInSettings: vi.fn(),
  changeSignInSettings: vi.fn(),
}));
vi.mock("@/app/actions/signin-settings", () => actions);

const view = {
  passkeys: true,
  rpID: "events.example.org",
  version: "passkey-original",
};
const preview = { state: "preview", blocked: 0, token: "confirmation" };
beforeEach(() => {
  vi.resetAllMocks();
  actions.loadSignInSettings.mockResolvedValue(view);
});
afterEach(cleanup);

it("refuses a blocked toggle without showing a confirmation or updating the switch", async () => {
  actions.changeSignInSettings.mockResolvedValue({ ...preview, blocked: 2 });
  render(<SignInSettingsTab />);
  const toggle = await screen.findByRole("switch", { name: "Allow passkeys" });
  fireEvent.click(toggle);
  expect(
    await screen.findByText(
      "An administrator would lose their only way to sign in. Add another sign-in method for them first."
    )
  ).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(toggle).toBeChecked();
  expect(actions.changeSignInSettings).toHaveBeenCalledTimes(1);
});

it("shows how many other people lose sign-in before saving", async () => {
  actions.changeSignInSettings.mockResolvedValue({ ...preview, affected: 3 });
  render(<SignInSettingsTab />);
  fireEvent.click(await screen.findByRole("switch", { name: "Allow passkeys" }));
  const dialog = await screen.findByRole("dialog");
  expect(
    within(dialog).getByText(/^3 people who aren't administrators have no other/)
  ).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(actions.changeSignInSettings).toHaveBeenCalledOnce();
});

it("confirms the preview, then submits the saved version and reports a concurrent change", async () => {
  actions.changeSignInSettings
    .mockResolvedValueOnce(preview)
    .mockResolvedValueOnce({
      state: "saved",
      settings: {
        ...view,
        passkeys: false,
        version: "changed",
      },
    })
    .mockResolvedValueOnce({ state: "stale" });
  render(<SignInSettingsTab />);
  const toggle = await screen.findByRole("switch", { name: "Allow passkeys" });
  fireEvent.click(toggle);
  const dialog = await screen.findByRole("dialog", { name: "Save these sign-in settings?" });
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus());
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Sign-in settings saved.")).toBeVisible();
  expect(toggle).not.toBeChecked();
  expect(actions.changeSignInSettings).toHaveBeenLastCalledWith(
    { id: "passkey", enabled: false },
    view.version,
    preview.token
  );
  // The message appears just before the switch is enabled again.
  await waitFor(() => expect(toggle).toBeEnabled());
  fireEvent.click(toggle);
  expect(await screen.findByText(/Settings changed/)).toBeVisible();
  expect(actions.changeSignInSettings).toHaveBeenLastCalledWith(
    { id: "passkey", enabled: true },
    "changed"
  );
});

it("disables the passkey toggle when no valid domain is available", async () => {
  actions.loadSignInSettings.mockResolvedValue({ ...view, rpID: undefined, passkeys: false });
  render(<SignInSettingsTab />);
  const toggle = await screen.findByRole("switch", { name: "Allow passkeys" });
  expect(toggle).toBeDisabled();
  expect(toggle).toHaveAccessibleDescription("Configure a canonical HTTPS domain to use passkeys.");
});
