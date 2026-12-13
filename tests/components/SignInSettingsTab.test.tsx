// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@/tests/components/render";
import { SignInSettingsTab } from "@/app/(app)/admin/tabs/SignInSettingsTab";

const actions = vi.hoisted(() => ({
  loadSignInSettings: vi.fn(),
  changeSignInSettings: vi.fn(),
  testSignInProvider: vi.fn(),
}));
vi.mock("@/app/actions/signin-settings", () => actions);

const custom = {
  id: "custom",
  enabled: true,
  available: true,
  clientId: "events",
  secretSet: true,
  issuer: "https://id.example.org",
  label: "Example",
  scopes: "openid email",
  version: "initial",
  callback: "https://events.example.org/auth/oidc/custom/callback",
};
const view = {
  passkeys: true,
  rpID: "events.example.org",
  version: "passkey-original",
  providers: [custom],
};
const preview = { state: "preview", blocked: 0, token: "confirmation" };
beforeEach(() => {
  vi.resetAllMocks();
  actions.loadSignInSettings.mockResolvedValue(view);
});
afterEach(cleanup);

it("shows named controls and tests the draft without saving, clearing the secret when changing issuer", async () => {
  actions.testSignInProvider.mockResolvedValue(true);
  render(<SignInSettingsTab />);
  const card = within(await screen.findByRole("form", { name: "Custom OpenID Connect provider" }));
  expect(card.getByRole("checkbox", { name: "Allow sign-in with this provider" })).toBeChecked();
  expect(card.getByLabelText("Callback URL")).toHaveValue(custom.callback);
  expect(card.getByLabelText("Callback URL")).toHaveAttribute("readonly");
  const secret = card.getByLabelText("Client secret");
  expect(secret).toHaveValue("");
  expect(secret).toHaveAttribute("type", "password");
  expect(secret).toHaveAccessibleDescription("Leave blank to keep the saved secret.");
  fireEvent.change(secret, { target: { value: "example-secret" } });
  fireEvent.click(card.getByRole("button", { name: "Test connection" }));
  expect(await card.findByText(/Discovery and signing keys are reachable/)).toBeVisible();
  expect(actions.testSignInProvider).toHaveBeenCalledWith(
    expect.objectContaining({ secret: "example-secret" })
  );
  expect(actions.changeSignInSettings).not.toHaveBeenCalled();
  fireEvent.change(card.getByLabelText("Issuer URL"), {
    target: { value: "https://other.example.org" },
  });
  expect(secret).toHaveValue("");
  expect(secret).toBeRequired();
  expect(card.queryByText(/Discovery and signing keys are reachable/)).toBeNull();
});

it("refuses a blocked toggle without showing a confirmation or updating the switch", async () => {
  actions.changeSignInSettings.mockResolvedValue({ ...preview, blocked: 2 });
  render(<SignInSettingsTab />);
  const toggle = await screen.findByRole("switch", { name: "Allow passkeys" });
  fireEvent.click(toggle);
  expect(await screen.findByText("Accounts with no other sign-in method: 2")).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(toggle).toBeChecked();
  expect(actions.changeSignInSettings).toHaveBeenCalledTimes(1);
});

it("confirms the preview and preserves the original version of another unsaved form", async () => {
  actions.changeSignInSettings
    .mockResolvedValueOnce(preview)
    .mockResolvedValueOnce({
      state: "saved",
      settings: {
        ...view,
        passkeys: false,
        version: "changed",
        providers: [{ ...custom, version: "other-admin-edit" }],
      },
    })
    .mockResolvedValueOnce({ state: "stale" });
  render(<SignInSettingsTab />);
  const toggle = await screen.findByRole("switch", { name: "Allow passkeys" });
  fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "My edit" } });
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
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(/Settings changed/)).toBeVisible();
  expect(actions.changeSignInSettings).toHaveBeenLastCalledWith(
    expect.objectContaining({ label: "My edit" }),
    custom.version
  );
});

it("disables the passkey toggle when no valid domain is available", async () => {
  actions.loadSignInSettings.mockResolvedValue({ ...view, rpID: undefined, passkeys: false });
  render(<SignInSettingsTab />);
  const toggle = await screen.findByRole("switch", { name: "Allow passkeys" });
  expect(toggle).toBeDisabled();
  expect(toggle).toHaveAccessibleDescription("Configure a canonical HTTPS domain to use passkeys.");
});
