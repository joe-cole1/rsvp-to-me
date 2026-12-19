import { expect, it, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "./render";
import { APP_SHELL_THEME, resolveTheme } from "@/lib/theme";
import { PersonalPush } from "@/components/notifications/PersonalPush";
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
  configureGateway: vi.fn(async () => true),
  testGateway: vi.fn(async () => true),
}));
vi.mock("@/app/actions/gateways", () => gateway);
vi.mock("@/app/actions/notifications", () => ({ updatePush: vi.fn() }));
afterEach(cleanup);
const themes = [
  APP_SHELL_THEME,
  ...(["DARK", "SOFT", "BOLD"] as const).map((base) =>
    resolveTheme(base, "#495685", "#723498", "#454994")
  ),
];
for (const [locale, messages] of [
  ["en-US", en],
  ["es-ES", es],
  ["de-DE", de],
  ["nl-NL", nl],
] as const) {
  it("clears gateway secrets when switching providers in " + locale, () => {
    const { container } = render(
      <>
        <GatewaySettings config={{}} changed={vi.fn()} />
        <GatewaySettings personal config={{}} changed={vi.fn()} />
      </>,
      {
        locale,
        messages,
      }
    );
    const password = container.querySelector("input[type=password]")!;
    fireEvent.change(password, { target: { value: "temporary" } });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "whatsapp" } });
    expect((container.querySelector("input[type=password]") as HTMLInputElement).value).toBe("");
    expect(screen.getByText(messages.Ui.Notifications.whatsappPolicyNotice)).toBeTruthy();
    expect(screen.getAllByRole("switch")).toHaveLength(providers.length + 2);
    expect(screen.getByText(messages.Ui.Notifications.origins)).toBeTruthy();
  });
}
it("submits the reviewed gateway then tests the saved channel without sending the URL again", async () => {
  const changed = vi.fn();
  const { container } = render(<GatewaySettings config={{}} changed={changed} />);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "sms" } });
  const secret = container.querySelector("input[type=password]") as HTMLInputElement;
  const url = "msgbird://" + "a".repeat(25) + "/+15550001001";
  fireEvent.change(secret, { target: { value: url } });
  fireEvent.click(screen.getByRole("button", { name: en.Ui.Common.save }));
  const operation = { type: "save", channel: "sms", url };
  await waitFor(() => expect(gateway.configureGateway).toHaveBeenCalledWith(operation, "reviewed"));
  expect(gateway.previewDelivery).toHaveBeenCalledWith(operation);
  expect(changed).toHaveBeenCalledWith({ apprise_sms_url: "••••••••", sms_provider: "apprise" });
  await waitFor(() => expect(secret.value).toBe(""));
  const to = "+15550001002";
  fireEvent.change(screen.getByPlaceholderText("+15551234567"), { target: { value: to } });
  fireEvent.click(screen.getByRole("button", { name: en.Ui.Notifications.gatewayTest }));
  expect(await screen.findByText(en.Ui.Notifications.testAccepted)).toBeTruthy();
  expect(gateway.testGateway).toHaveBeenCalledWith({ channel: "sms", to });
  expect(gateway.configureGateway).toHaveBeenCalledOnce();
});
themes.forEach((theme, i) =>
  it("labels inherited and paused personal endpoints on theme " + i, () => {
    render(
      <PersonalPush
        theme={theme}
        scope={{ kind: "organizer", eventId: "event" }}
        data={{
          allowed: ["ntfy"],
          revision: 1,
          mode: "INHERIT",
          endpoints: [
            {
              health: {
                lastFailureAt: Date.now() - 60000,
                consecutiveFailures: 2,
                lastSuccessAt: undefined,
              },
              id: "phone",
              label: "Phone",
              provider: "ntfy",
              selected: true,
              pending: false,
              paused: false,
            },
            {
              id: "other",
              label: "Other",
              provider: "ntfy",
              selected: false,
              pending: false,
              paused: true,
            },
          ],
        }}
        onSaved={vi.fn()}
      />
    );
    expect((screen.getByRole("checkbox", { name: /Phone/ }) as HTMLInputElement).disabled).toBe(
      true
    );
    expect(screen.getByText(/Last reported failure.*2 in a row/)).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /Other.*Paused/ })).toBeTruthy();
    expect(screen.getByRole("switch")).toBeTruthy();
  })
);

for (const [locale, messages] of [
  ["en-US", en],
  ["de-DE", de],
  ["es-ES", es],
  ["nl-NL", nl],
] as const) {
  it("fills editable fields and clears the pasted link in " + locale, () => {
    const t = messages.Ui.Notifications;
    render(
      <PersonalPush
        theme={APP_SHELL_THEME}
        scope={{ kind: "profile" }}
        data={{
          allowed: ["ntfy"],
          revision: 0,
          mode: "INHERIT",
          endpoints: [
            {
              id: "ep",
              label: "News",
              provider: "ntfy",
              pending: false,
              selected: true,
              paused: false,
            },
          ],
        }}
        onSaved={vi.fn()}
      />,
      { locale, messages }
    );
    expect(
      screen.getByRole("button", { name: t.removeAddress.replace("{destination}", "News") })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t.addContact }));
    const input = screen.getByLabelText(t.pasteLink) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "https://ntfy.sh/sample" } });
    expect(input.value).toBe("");
    expect(screen.getByDisplayValue("sample")).toBeTruthy();
    fireEvent.change(input, { target: { value: "https://ntfy.sh/sample?to=other" } });
    expect(screen.getByText(t.pasteInvalid)).toBeTruthy();
  });
}

import { providers } from "@/lib/apprise/provider-registry.cjs";
