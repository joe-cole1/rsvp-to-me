// Root cause: every contact error was shown below the whole contact list. On a phone that
// is off screen, so a refused address or code looked as if nothing had happened.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@/tests/components/render";
import { NotificationPreferences } from "@/components/notifications/NotificationPreferences";
import { managementFixture, profileFixture } from "@/tests/helpers/notification-management";

const m = vi.hoisted(() => ({
  get: vi.fn(),
  begin: vi.fn(),
  complete: vi.fn(),
  remove: vi.fn(),
  bind: vi.fn(),
}));
vi.mock("@/app/actions/notifications", () => ({
  getNotificationManagement: m.get,
  saveNotificationPreferences: vi.fn(),
  beginNotificationProof: m.begin,
  completeNotificationProof: m.complete,
  removeNotificationConnection: m.remove,
  bindNotificationConnection: m.bind,
}));
vi.mock("@/components/ui/CaptchaProvider", () => ({
  useCaptcha: () => ({
    runWithCaptcha: (_action: string, operation: (token: string) => Promise<unknown>) =>
      operation("fixture-captcha"),
  }),
}));
const profile = { kind: "profile" } as const;
const rsvp = { kind: "rsvp", slug: "party", token: "private" } as const;
const refusal = { success: false, error: "That did not work." };
/** Waits: a message can show just before the button drops its "Saving…" label. */
const button = (name: string) => screen.findByRole("button", { name });
const follows = (first: Element, second: Element) =>
  !!(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
/** The error sits between the field and the button, is announced, and has the focus. */
async function expectErrorInForm(field: string, action: string) {
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain(refusal.error);
  expect(screen.getAllByText(refusal.error)).toHaveLength(1);
  expect(follows(screen.getByLabelText(field), alert)).toBe(true);
  expect(follows(alert, await button(action))).toBe(true);
  expect(alert.parentElement).toBe(document.activeElement);
}
const type = (field: string, value: string) =>
  fireEvent.change(screen.getByLabelText(field), { target: { value } });
beforeEach(() => vi.resetAllMocks());

describe("contact errors", () => {
  it("shows a refused address and a refused code inside the profile form", async () => {
    m.get.mockResolvedValue({ success: true, data: profileFixture() });
    m.begin.mockResolvedValueOnce(refusal);
    render(<NotificationPreferences scope={profile} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add" }));
    type("Email address", "new@example.com");
    fireEvent.click(await button("Send code"));
    await expectErrorInForm("Email address", "Send code");

    m.begin.mockResolvedValueOnce({ success: true, data: { challengeId: "challenge" } });
    fireEvent.click(await button("Send code"));
    await screen.findByLabelText("Verification code");
    expect(screen.queryByRole("alert")).toBeNull();
    m.complete.mockResolvedValue(refusal);
    type("Verification code", "12345678");
    fireEvent.click(await button("Verify"));
    await expectErrorInForm("Verification code", "Verify");
  });
  it("removes the old error while a retry runs, so the same error is announced again", async () => {
    m.get.mockResolvedValue({ success: true, data: profileFixture() });
    m.begin.mockResolvedValueOnce(refusal);
    render(<NotificationPreferences scope={profile} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add" }));
    type("Email address", "new@example.com");
    fireEvent.click(await button("Send code"));
    await screen.findByRole("alert");
    let finish: (value: unknown) => void = () => {};
    m.begin.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    fireEvent.click(await button("Send code"));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    finish(refusal);
    await expectErrorInForm("Email address", "Send code");
  });
  it("forgets the error when the form closes or the kind changes", async () => {
    m.get.mockResolvedValue({ success: true, data: profileFixture() });
    m.begin.mockResolvedValue(refusal);
    render(<NotificationPreferences scope={profile} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add" }));
    type("Email address", "new@example.com");
    fireEvent.click(await button("Send code"));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("radio", { name: "Text" }));
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Email" }));
    type("Email address", "new@example.com");
    fireEvent.click(await button("Send code"));
    await screen.findByRole("alert");
    fireEvent.click(await button("Cancel"));
    fireEvent.click(await button("Add"));
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("shows a failed removal under that contact, before the next one", async () => {
    m.get.mockResolvedValue({
      success: true,
      data: profileFixture({
        connections: [
          { id: "c1", channel: "email", destination: "r•••s@example.test", bound: false },
          { id: "c2", channel: "sms", destination: "•••• 2222", bound: false },
        ],
      }),
    });
    m.remove.mockResolvedValue(refusal);
    render(<NotificationPreferences scope={profile} />);
    await screen.findByText("•••• 2222");
    fireEvent.click(await button("Remove r•••s@example.test"));
    const alert = await screen.findByRole("alert");
    expect(follows(screen.getByText("r•••s@example.test"), alert)).toBe(true);
    expect(follows(alert, screen.getByText("•••• 2222"))).toBe(true);
    expect(alert.parentElement).toBe(document.activeElement);
  });
  it("shows a refused address inside the event form, before the next contact", async () => {
    m.get.mockResolvedValue({ success: true, data: managementFixture({ linked: false }) });
    m.begin.mockResolvedValue(refusal);
    render(<NotificationPreferences scope={rsvp} />);
    fireEvent.click(await screen.findByRole("button", { name: "Change" }));
    type("Email address", "new@example.com");
    fireEvent.click(await button("Send code"));
    await expectErrorInForm("Email address", "Send code");
    expect(follows(screen.getByRole("alert"), await button("Add"))).toBe(true);
  });
  it("shows a refused profile address next to its button", async () => {
    m.get.mockResolvedValue({
      success: true,
      data: managementFixture({
        connections: [
          { id: "c1", channel: "email", destination: "r•••s@example.test", bound: false },
        ],
      }),
    });
    m.bind.mockResolvedValue(refusal);
    render(<NotificationPreferences scope={rsvp} />);
    const use = await screen.findByRole("button", { name: /r•••s@example\.test/ });
    fireEvent.click(use);
    const alert = await screen.findByRole("alert");
    expect(use.parentElement?.nextElementSibling?.contains(alert)).toBe(true);
  });
});
