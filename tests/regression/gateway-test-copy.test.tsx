// @vitest-environment jsdom
// B1/B2: failed tests used save copy and confirmations exposed raw provider IDs.
import { expect, it, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "../components/render";

import { GatewaySettings } from "@/app/(app)/admin/tabs/GatewaySettings";
import en from "@/messages/en-US.json";
import es from "@/messages/es-ES.json";
import de from "@/messages/de-DE.json";
import nl from "@/messages/nl-NL.json";
const gateway = vi.hoisted(() => ({
  previewDelivery: vi.fn(async () => ({
    blocked: 0,
    revision: "reviewed",
    smsProvider: "apprise",
  })),
  configureGateway: vi.fn(async () => ({ ok: true })),
  testGateway: vi.fn(async () => true),
}));
vi.mock("@/app/actions/gateways", () => gateway);
vi.mock("@/app/actions/notifications", () => ({ updatePush: vi.fn() }));
afterEach(cleanup);

for (const [locale, messages] of [
  ["en-US", en],
  ["de-DE", de],
  ["es-ES", es],
  ["nl-NL", nl],
] as const) {
  it("explains unavailable providers and asks before pausing in " + locale, async () => {
    const t = messages.Ui.Notifications;
    render(
      <GatewaySettings
        personal
        config={{ push_discord: "true", apprise_support_slack: "unavailable_on_server" }}
        changed={vi.fn()}
      />,
      { locale, messages }
    );
    expect(screen.getByRole("switch", { name: "Slack" }).hasAttribute("disabled")).toBe(true);
    const toggle = screen.getByRole("switch", { name: "Discord" });
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    expect(await screen.findByText(t.stopProvider.replace("{provider}", "Discord"))).toBeTruthy();
  });
  it("uses test-specific feedback in " + locale, async () => {
    gateway.testGateway.mockResolvedValueOnce(false);
    const t = messages.Ui.Notifications;
    render(<GatewaySettings config={{}} changed={vi.fn()} />, { locale, messages });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "sms" } });
    fireEvent.change(screen.getByPlaceholderText("+15551234567"), {
      target: { value: "+15550001002" },
    });
    fireEvent.click(screen.getByRole("button", { name: t.gatewayTest }));
    await waitFor(() => expect(screen.getByText(t.gatewayFailure)).toBeTruthy());
  });
}
