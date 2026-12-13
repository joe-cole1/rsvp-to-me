// @vitest-environment jsdom
// Root cause: native controls in the new login flows missed the shared
// theme's field appearance and keyboard focus treatment.
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "../components/render";
import SignInForm from "@/app/auth/sign-in/SignInForm";
import RegisterForm from "@/app/auth/register/RegisterForm";
import { LoginControl } from "@/components/notifications/LoginControl";
import { APP_SHELL_THEME as theme } from "@/lib/theme";
import en from "@/messages/en-US.json";
import es from "@/messages/es-ES.json";
import de from "@/messages/de-DE.json";
import nl from "@/messages/nl-NL.json";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/actions/auth", () => ({
  sendMagicLinkAction: vi.fn(),
  registerHostAction: vi.fn(),
  verifySignInCodeAction: vi.fn(),
}));
vi.mock("@/app/actions/login-methods", () => ({ contactMethods: vi.fn(), changeMethod: vi.fn() }));
vi.mock("@/app/actions/notifications", () => ({
  beginNotificationProof: vi.fn(),
  completeNotificationProof: vi.fn(),
}));
vi.mock("@/components/ui/CaptchaProvider", () => ({
  useCaptcha: () => ({ runWithCaptcha: vi.fn() }),
}));
afterEach(cleanup);

function themed(control: HTMLElement) {
  control.focus();
  expect(document.activeElement).toBe(control);
  expect(control.style.getPropertyValue("--rsvp-focus")).toBe(theme.accent);
  const expected = document.createElement("input").style;
  expected.accentColor = theme.accent;
  expected.backgroundColor = theme.inputBg;
  if (control instanceof HTMLSelectElement)
    expect(control.style.backgroundColor).toBe(expected.backgroundColor);
  else expect(control.style.accentColor).toBe(expected.accentColor);
}
for (const [locale, messages] of [
  ["en-US", en],
  ["de-DE", de],
  ["es-ES", es],
  ["nl-NL", nl],
] as const) {
  it("keeps named, themed authentication controls interactive in " + locale, () => {
    const t = messages.Ui.Login;
    const signIn = render(
      <SignInForm initial="+15550001001" enabled={["email", "sms", "signal"]} openRegistration />,
      { locale, messages }
    );
    const service = screen.getByRole("combobox", { name: messages.Ui.SignInOptions.method });
    themed(service);
    fireEvent.change(service, { target: { value: "signal" } });
    expect((service as HTMLSelectElement).value).toBe("signal");
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("+15550001001");
    expect(screen.getByRole("button", { name: messages.Ui.SignInOptions.sendSignal })).toBeTruthy();
    fireEvent.change(service, { target: { value: "sms" } });
    expect((service as HTMLSelectElement).value).toBe("sms");
    signIn.unmount();
    const register = render(
      <RegisterForm openRegistration enabled={["email", "sms", "signal"]} />,
      { locale, messages }
    );
    const source = screen.getByRole("combobox", { name: messages.Ui.SignInOptions.method });
    themed(source);
    fireEvent.change(source, { target: { value: "signal" } });
    expect(
      screen.getByRole("textbox", { name: messages.Ui.SignInOptions.phoneNumber })
    ).toBeTruthy();
    register.unmount();
    render(
      <LoginControl
        service="email"
        view={{ enabled: ["email"], methods: [], matches: [], personal: [], bot: "" }}
      />,
      { locale, messages }
    );
    fireEvent.click(screen.getByRole("button", { name: t.use }));
    const consent = screen.getByRole("checkbox", { name: t.also });
    themed(consent);
    expect((consent as HTMLInputElement).checked).toBe(false);
    fireEvent.click(consent);
    expect((consent as HTMLInputElement).checked).toBe(true);
  });
}
