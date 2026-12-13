import { StrictMode } from "react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@/tests/components/render";
import { PasskeyButton } from "@/components/auth/PasskeyButton";
import { PasskeyOffer } from "@/components/auth/PasskeyOffer";
import { SecurityMethods, type SecurityView } from "@/components/auth/SecurityMethods";
const m = vi.hoisted(() => ({
  start: vi.fn(),
  finish: vi.fn(),
  available: vi.fn(),
  autofill: vi.fn(),
  login: vi.fn(),
  register: vi.fn(),
  cancel: vi.fn(),
  claim: vi.fn(),
  list: vi.fn(),
  edit: vi.fn(),
  code: vi.fn(),
}));
vi.mock("@/app/actions/security-methods", () => ({
  claimPasskeyOffer: m.claim,
  securityMethods: m.list,
  editSecurityMethod: m.edit,
  checkSecurityCode: m.code,
}));
vi.mock("@/app/actions/oidc", () => ({ startOidc: vi.fn() }));
vi.mock("@/app/actions/passkeys", () => ({
  startPasskeyAction: m.start,
  finishPasskeyAction: m.finish,
}));
vi.mock("@simplewebauthn/browser", () => ({
  browserSupportsWebAuthn: m.available,
  browserSupportsWebAuthnAutofill: m.autofill,
  startAuthentication: m.login,
  startRegistration: m.register,
  WebAuthnAbortService: { cancelCeremony: m.cancel },
}));

beforeEach(() => {
  vi.resetAllMocks();
  m.available.mockReturnValue(true);
  m.autofill.mockResolvedValue(true);
  m.start.mockResolvedValue({
    purpose: "authenticate",
    flowId: "flow",
    options: { challenge: "challenge" },
  });
  m.finish.mockResolvedValue(true);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("allows explicit login to supersede conditional autofill even if the browser returns a late assertion", async () => {
  let complete!: (value: { id: string }) => void;
  m.login
    .mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      })
    )
    .mockResolvedValueOnce({ id: "manual" });
  m.finish.mockResolvedValue(false);
  render(<PasskeyButton purpose="login" autoFill />);
  await waitFor(() =>
    expect(m.login).toHaveBeenCalledWith(expect.objectContaining({ useBrowserAutofill: true }))
  );
  const button = screen.getByRole("button", { name: "Use a passkey" });
  fireEvent.click(button);
  await screen.findByText(/verification was not completed/);
  expect(m.cancel).toHaveBeenCalled();
  await act(async () => complete({ id: "late" }));
  expect(m.finish).toHaveBeenCalledOnce();
  expect(m.finish).toHaveBeenCalledWith("flow", { id: "manual" });
  expect(button).toBeEnabled();
});

it("submits a selected autofill credential without a manual click and offers a retry on failure", async () => {
  m.login.mockResolvedValue({ id: "selected" });
  m.finish.mockResolvedValue(false);
  render(<PasskeyButton purpose="login" autoFill />);
  await screen.findByText(/verification was not completed/);
  expect(m.finish).toHaveBeenCalledWith("flow", { id: "selected" });
  expect(screen.getByRole("button", { name: "Use a passkey" })).toBeEnabled();
});

it("does not allocate a challenge when conditional mediation is unavailable", async () => {
  m.autofill.mockResolvedValue(false);
  render(<PasskeyButton purpose="login" autoFill />);
  await waitFor(() => expect(m.autofill).toHaveBeenCalled());
  expect(m.start).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Use a passkey" })).toBeEnabled();
});

it("cancels conditional autofill on navigation and never prompts for enrollment on mount", async () => {
  m.login.mockReturnValue(new Promise(() => {}));
  const { unmount } = render(<PasskeyButton purpose="login" autoFill />);
  await waitFor(() =>
    expect(m.login).toHaveBeenCalledWith(expect.objectContaining({ useBrowserAutofill: true }))
  );
  expect(m.register).not.toHaveBeenCalled();
  unmount();
  expect(m.cancel).toHaveBeenCalled();
  expect(m.finish).not.toHaveBeenCalled();
});
it("keeps sign-in available after the user cancels a device prompt", async () => {
  m.login.mockRejectedValue(new DOMException("cancelled", "NotAllowedError"));
  render(<PasskeyButton purpose="login" />);
  const button = screen.getByRole("button", { name: "Use a passkey" });
  fireEvent.click(button);
  await screen.findByText(/verification was not completed/);
  expect(button).toBeEnabled();
  expect(m.finish).not.toHaveBeenCalled();
});
it("binds an identity check to the requested method", async () => {
  const success = vi.fn();
  m.login.mockResolvedValue({ id: "cred" });
  render(<PasskeyButton purpose="check" methodId="key" onSuccess={success} />);
  fireEvent.click(screen.getByRole("button", { name: "Verify with a passkey" }));
  await waitFor(() => expect(success).toHaveBeenCalledOnce());
  expect(m.start).toHaveBeenCalledWith({ purpose: "check", methodId: "key" });
  expect(m.finish).toHaveBeenCalledWith("flow", { id: "cred" });
});
it("only requests registration after an explicit user action", async () => {
  const success = vi.fn();
  m.start.mockResolvedValue({
    purpose: "enroll",
    flowId: "flow",
    options: { challenge: "challenge" },
  });
  m.register.mockResolvedValue({ id: "new" });
  render(<PasskeyButton purpose="enroll" onSuccess={success} />);
  expect(m.start).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Create a passkey" }));
  await waitFor(() => expect(success).toHaveBeenCalledOnce());
  expect(m.finish).toHaveBeenCalledWith("flow", { id: "new" });
  expect(m.login).not.toHaveBeenCalled();
});

it("claims the optional invitation once across React effect replay and dismisses it without enrollment", async () => {
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("PublicKeyCredential", class {});
  m.claim.mockResolvedValueOnce(true).mockResolvedValue(false);
  const { unmount } = render(
    <StrictMode>
      <PasskeyOffer />
    </StrictMode>
  );
  const later = await screen.findByRole("button", { name: "Not now" });
  expect(m.claim).toHaveBeenCalledOnce();
  fireEvent.click(later);
  expect(screen.queryByRole("button", { name: "Create a passkey" })).toBeNull();
  unmount();
  await act(async () => {
    render(<PasskeyOffer />);
  });
  expect(m.claim).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: "Create a passkey" })).toBeNull();
  expect(m.start).not.toHaveBeenCalled();
  expect(m.register).not.toHaveBeenCalled();
});

it.each([false, true])(
  "does not consume the invitation on an unsupported browser (secure %s)",
  (secure) => {
    vi.stubGlobal("isSecureContext", secure);
    vi.stubGlobal("PublicKeyCredential", secure ? undefined : class {});
    render(<PasskeyOffer />);
    expect(m.claim).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Create a passkey" })).toBeNull();
  }
);

const key = {
  id: "primary",
  current: true,
  available: true,
  delivery: null,
  provider: null,
  passkey: true,
  label: "Travel key",
  createdAt: new Date("2026-12-01T12:00:00Z"),
  lastUsedAt: null,
  last: false,
};
const view: SecurityView = {
  passkeys: true,
  providers: [],
  addProviders: [],
  recent: true,
  recoveryHint: false,
  methods: [
    key,
    { ...key, id: "paused", label: "Paused key", current: false, available: false },
    { ...key, id: "backup", label: "Backup key", current: false },
  ],
};
function renderSettings(settings: SecurityView) {
  render(
    <NextIntlClientProvider locale="en-US" timeZone="UTC">
      <SecurityMethods view={settings} providerError={false} />
    </NextIntlClientProvider>
  );
}

it("requires a usable alternative to remove the current passkey and preserves it after cancellation", async () => {
  m.list.mockResolvedValue(view);
  m.login.mockRejectedValue(new DOMException("cancelled", "NotAllowedError"));
  renderSettings(view);
  fireEvent.click(screen.getByRole("button", { name: "Remove Travel key" }));
  const picker = await screen.findByRole("combobox", { name: "Confirm your identity" });
  expect(picker).toHaveValue("backup");
  expect(screen.getAllByRole("option")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Verify with a passkey" }));
  await screen.findByText(/verification was not completed/);
  expect(m.start).toHaveBeenCalledWith({ purpose: "check", methodId: "backup" });
  expect(m.code).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("button", { name: "Remove Travel key" })).toBeEnabled();
  expect(m.edit).not.toHaveBeenCalled();
});

it("hides removal for the last usable passkey without blocking renaming or adding another", () => {
  renderSettings({ ...view, methods: [{ ...key, last: true }], recoveryHint: true });
  expect(screen.queryByRole("button", { name: "Remove Travel key" })).toBeNull();
  expect(screen.getByRole("button", { name: "Create a passkey" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Rename Travel key" }));
  const name = screen.getByRole("textbox", { name: "Passkey name" });
  expect(name).toHaveValue("Travel key");
  fireEvent.change(name, { target: { value: " " } });
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
});
