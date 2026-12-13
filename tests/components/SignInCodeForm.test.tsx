import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "./render";
import SignInForm from "@/app/auth/sign-in/SignInForm";
import RegisterForm from "@/app/auth/register/RegisterForm";

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  register: vi.fn(),
  verify: vi.fn(),
  captcha: vi.fn(),
  startOidc: vi.fn(),
}));
vi.mock("@/app/actions/oidc", () => ({ startOidc: mocks.startOidc }));
vi.mock("@/app/actions/passkeys", () => ({
  startPasskeyAction: vi.fn(),
  finishPasskeyAction: vi.fn(),
}));
vi.mock("@/app/actions/auth", () => ({
  sendMagicLinkAction: mocks.send,
  registerHostAction: mocks.register,
  verifySignInCodeAction: mocks.verify,
}));
vi.mock("@/components/ui/CaptchaProvider", () => ({
  useCaptcha: () => ({ runWithCaptcha: mocks.captcha }),
}));
beforeEach(() => {
  vi.resetAllMocks();
  mocks.send.mockResolvedValue({ success: true });
  mocks.register.mockResolvedValue({ success: true });
  mocks.captcha.mockImplementation((_action: string, callback: (token: string) => unknown) =>
    callback("captcha-token")
  );
});
afterEach(() => vi.unstubAllGlobals());

function stubLocationAssign() {
  const assign = vi.fn();
  const originalWindow = window;
  vi.stubGlobal(
    "window",
    new Proxy(originalWindow, {
      get: (target, property) =>
        property === "location" ? { assign } : Reflect.get(target, property),
    })
  );
  return assign;
}

async function submitSignIn(identifier = "host@example.com", redirect = "/e/example") {
  render(<SignInForm openRegistration redirect={redirect} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: identifier } });
  fireEvent.click(
    screen.getByRole("button", {
      name: identifier.startsWith("+") ? "Send SMS code" : "Send email code",
    })
  );
  await screen.findByRole("heading", {
    name: "Check your messages",
  });
}
async function submitRegistration() {
  render(<RegisterForm openRegistration={false} />);
  fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "Host" } });
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "host@example.com" },
  });
  fireEvent.change(screen.getByLabelText("Invite code"), { target: { value: "invite" } });
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
  await screen.findByRole("heading", { name: "Check your messages" });
}

describe("SignInForm and shared code entry", () => {
  it("shows only enabled methods and starts social login without submitting the code form", async () => {
    const assign = stubLocationAssign();
    mocks.startOidc.mockResolvedValueOnce({ url: "https://identity.example/authorize" });
    render(
      <SignInForm
        openRegistration
        redirect="/dashboard"
        enabled={["email"]}
        options={{
          passkeys: true,
          providers: [
            { id: "google", label: "Google" },
            { id: "custom", label: "Example SSO" },
          ],
        }}
      />
    );
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("textbox")).toHaveAttribute("autocomplete", "username webauthn");
    const actions = screen.getAllByRole("button");
    expect(
      actions.map((button) => button.getAttribute("aria-label") ?? button.textContent?.trim())
    ).toEqual([
      "Send email code",
      "Use a passkey",
      "Continue with Google",
      "Continue with Example SSO",
    ]);
    fireEvent.click(screen.getByText("Example SSO"));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://identity.example/authorize"));
    expect(screen.getByRole("button", { name: "Continue with Example SSO" })).toHaveTextContent(
      "Example SSO"
    );
    expect(mocks.startOidc).toHaveBeenCalledWith({
      provider: "custom",
      purpose: "login",
      redirect: "/dashboard",
    });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.captcha).not.toHaveBeenCalled();
  });
  it("offers private alternatives only after submission and resends using the original identifier", async () => {
    mocks.send
      .mockResolvedValueOnce({ success: true, flowId: "first" })
      .mockResolvedValueOnce({ success: true, flowId: "second" })
      .mockResolvedValueOnce({ success: true, flowId: "third" });
    mocks.verify.mockResolvedValueOnce({ success: false, error: "Invalid code" });
    const phone = "+15551234567";
    render(
      <SignInForm
        openRegistration
        enabled={["email", "sms", "signal", "pushover"]}
        redirect="/profile"
      />
    );
    expect(screen.queryByRole("button", { name: "Send code another way" })).toBeNull();
    expect(screen.queryByRole("option", { name: "Pushover" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: phone } });
    const selector = screen.getByRole("combobox", { name: "Method" });
    expect(selector).toHaveValue("sms");
    fireEvent.change(selector, { target: { value: "signal" } });
    expect(screen.getByRole("textbox")).toHaveValue(phone);
    fireEvent.click(screen.getByRole("button", { name: "Send Signal code" }));
    fireEvent.click(await screen.findByRole("button", { name: "Send code another way" }));
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(phone, "/profile", "captcha-token", {
      source: "signal",
      target: "signal",
    });
    const alternate = screen.getByRole("combobox", { name: "Send code by" });
    await waitFor(() => expect(alternate).toHaveFocus());
    expect(screen.queryByRole("option", { name: "Signal" })).toBeNull();
    fireEvent.change(alternate, { target: { value: "pushover" } });
    fireEvent.click(screen.getByRole("button", { name: "Send code via Pushover" }));
    await screen.findByRole("status");
    expect(mocks.send).toHaveBeenLastCalledWith(phone, "/profile", "captcha-token", {
      source: "signal",
      target: "pushover",
      previous: "first",
    });
    await waitFor(() => expect(screen.getByLabelText("6-digit code")).toHaveFocus());
    fireEvent.click(screen.getByRole("button", { name: "Resend" }));
    await screen.findByRole("status");
    expect(mocks.send).toHaveBeenLastCalledWith(phone, "/profile", "captcha-token", {
      source: "signal",
      target: "pushover",
      previous: "second",
    });
    fireEvent.change(screen.getByLabelText("6-digit code"), { target: { value: "012345" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("alert");
    expect(mocks.verify).toHaveBeenCalledWith(phone, "012345", "third");
  });
  it("preserves the existing code and flow when a different delivery is cancelled after an error", async () => {
    mocks.send
      .mockResolvedValueOnce({ success: true, flowId: "original" })
      .mockResolvedValueOnce({ success: false, error: "auth_failed" });
    mocks.verify.mockResolvedValueOnce({ success: false, error: "Invalid code" });
    await submitSignIn();
    fireEvent.change(screen.getByLabelText("6-digit code"), { target: { value: "012345" } });
    fireEvent.click(screen.getByRole("button", { name: "Send code another way" }));
    fireEvent.click(screen.getByRole("button", { name: "Send code via SMS" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByLabelText("6-digit code")).toHaveValue("012345");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("alert");
    expect(mocks.verify).toHaveBeenCalledWith("host@example.com", "012345", "original");
  });
  it("does not offer another delivery if only one service can send codes", async () => {
    render(<SignInForm openRegistration enabled={["email"]} initial="host@example.com" />);
    fireEvent.click(screen.getByRole("button", { name: "Send email code" }));
    await screen.findByRole("button", { name: "Resend" });
    expect(screen.queryByRole("button", { name: "Send code another way" })).toBeNull();
  });
  it.each(["host@example.com", "+15551234567"])(
    "shows accessible explicit code entry for %s",
    async (identifier) => {
      await submitSignIn(identifier);
      const input = screen.getByLabelText("6-digit code");
      expect(input).toHaveAttribute("inputmode", "numeric");
      expect(input).toHaveAttribute("autocomplete", "one-time-code");
      expect(input).toHaveAttribute("maxlength", "6");
      const submit = screen.getByRole("button", { name: "Sign in" });
      expect(submit).toBeDisabled();
      fireEvent.change(input, { target: { value: "0a12b34567" } });
      expect(input).toHaveValue("012345");
      expect(submit).toBeEnabled();
      expect(mocks.verify).not.toHaveBeenCalled();
    }
  );
  it("shows verification errors and preserves the redirect", async () => {
    mocks.verify.mockResolvedValue({ success: false, error: "Invalid or expired code." });
    await submitSignIn();
    fireEvent.change(screen.getByLabelText("6-digit code"), { target: { value: "012345" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid or expired code.");
    expect(mocks.verify).toHaveBeenCalledWith("host@example.com", "012345", undefined);
  });
  it("navigates the whole document to the validated redirect on verified sign-in", async () => {
    const assign = stubLocationAssign();
    mocks.verify.mockResolvedValue({ success: true });
    await submitSignIn();
    fireEvent.change(screen.getByLabelText("6-digit code"), { target: { value: "012345" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/e/example"));
  });
  it("resends with signin CAPTCHA, clears the old code and confirms", async () => {
    await submitSignIn();
    fireEvent.change(screen.getByLabelText("6-digit code"), { target: { value: "012345" } });
    fireEvent.click(screen.getByRole("button", { name: "Resend" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "If you can sign in this way, you’ll receive a new code shortly."
    );
    expect(screen.getByLabelText("6-digit code")).toHaveValue("");
    expect(mocks.captcha).toHaveBeenLastCalledWith("signin", expect.any(Function));
    expect(mocks.send).toHaveBeenLastCalledWith(
      "host@example.com",
      "/e/example",
      "captcha-token",
      expect.objectContaining({ source: "email" })
    );
  });
  it("allows changing the identifier", async () => {
    await submitSignIn();
    fireEvent.click(screen.getByRole("button", { name: "Use a different email or phone" }));
    expect(screen.getByLabelText("Email or phone number")).toBeInTheDocument();
  });
  it("reports resend delivery errors next to the form", async () => {
    await submitSignIn();
    mocks.send.mockResolvedValue({ success: false, error: "auth_failed" });
    fireEvent.click(screen.getByRole("button", { name: "Resend" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong");
  });
});

describe("RegisterForm code entry", () => {
  it("starts provider registration separately from form submission and hides provider errors", async () => {
    mocks.startOidc.mockRejectedValueOnce(new Error("provider details"));
    render(
      <RegisterForm
        openRegistration={false}
        options={{ passkeys: true, providers: [{ id: "telegram", label: "Telegram" }] }}
      />
    );
    expect(screen.queryByRole("button", { name: "Use a passkey" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue with Telegram" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn’t sign you in. Please try again."
    );
    expect(screen.queryByText("provider details")).toBeNull();
    expect(mocks.startOidc).toHaveBeenCalledWith({
      provider: "telegram",
      purpose: "register",
      redirect: undefined,
    });
    expect(mocks.register).not.toHaveBeenCalled();
    expect(mocks.captcha).not.toHaveBeenCalled();
  });
  it("verifies without repeating registration and retains the sign-in link", async () => {
    mocks.verify.mockResolvedValue({ success: false, error: "Invalid or expired code." });
    await submitRegistration();
    expect(screen.queryByRole("button", { name: "Send code another way" })).toBeNull();
    fireEvent.change(screen.getByLabelText("6-digit code"), { target: { value: "012345" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("alert");
    expect(mocks.verify).toHaveBeenCalledWith("host@example.com", "012345", undefined);
    expect(mocks.register).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Go to sign in" })).toHaveAttribute(
      "href",
      "/auth/sign-in"
    );
  });
  it("resends through sendMagicLinkAction with signin CAPTCHA", async () => {
    await submitRegistration();
    fireEvent.click(screen.getByRole("button", { name: "Resend" }));
    await screen.findByRole("status");
    expect(mocks.captcha).toHaveBeenLastCalledWith("signin", expect.any(Function));
    expect(mocks.send).toHaveBeenCalledWith(
      "host@example.com",
      undefined,
      "captcha-token",
      expect.objectContaining({ source: "email" })
    );
    expect(mocks.register).toHaveBeenCalledExactlyOnceWith(
      "host@example.com",
      "Host",
      "invite",
      "captcha-token",
      "email"
    );
  });
});
