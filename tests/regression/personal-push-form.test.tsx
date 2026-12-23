// @vitest-environment jsdom
// #1055 root cause: one success path and one paste handler reset the whole add form, and paused
// destinations were dropped from every selection change.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@/tests/components/render";
import { PersonalPush } from "@/components/notifications/PersonalPush";
import { GatewaySettings } from "@/app/(app)/admin/tabs/GatewaySettings";
import { APP_SHELL_THEME } from "@/lib/theme";
import en from "@/messages/en-US.json";

const updatePush = vi.hoisted(() => vi.fn());
const gateway = vi.hoisted(() => ({
  previewDelivery: vi.fn(async () => ({ blocked: 0, revision: "r", smsProvider: "apprise" })),
  configureGateway: vi.fn(async () => ({ ok: true })),
  testGateway: vi.fn(async () => true),
}));
vi.mock("@/app/actions/notifications", () => ({ updatePush }));
vi.mock("@/app/actions/gateways", () => gateway);
const t = en.Ui.Notifications;
const endpoint = { provider: "ntfy" as const, pending: false, selected: true, paused: false };
function setup() {
  render(
    <PersonalPush
      theme={APP_SHELL_THEME}
      scope={{ kind: "profile" }}
      data={{
        allowed: ["pushover", "ntfy", "ntfys"],
        revision: 3,
        mode: "INHERIT",
        endpoints: [
          { ...endpoint, id: "phone", label: "Phone" },
          {
            ...endpoint,
            id: "paused",
            label: "Server",
            provider: "ntfys",
            paused: true,
            pauseReason: "origin",
          },
        ],
      }}
      onSaved={vi.fn()}
    />
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  updatePush.mockResolvedValue({ success: true, data: {} });
});
afterEach(cleanup);

it("keeps typed credentials through a bad paste and a test of another destination", async () => {
  setup();
  fireEvent.click(screen.getByRole("button", { name: t.addContact }));
  const key = screen.getByLabelText(t.userKey) as HTMLInputElement;
  fireEvent.change(key, { target: { value: "typed-key" } });
  fireEvent.change(screen.getByLabelText(t.pasteLink), { target: { value: "x" } });
  expect(screen.getByText(t.pasteInvalid)).toBeTruthy();
  expect(key.value).toBe("typed-key");
  fireEvent.click(screen.getByRole("button", { name: t.gatewayTest }));
  expect(await screen.findByText(t.testAccepted)).toBeTruthy();
  expect((screen.getByLabelText(t.userKey) as HTMLInputElement).value).toBe("typed-key");
});
it("keeps a paused destination selected when another one changes", async () => {
  setup();
  fireEvent.click(screen.getByRole("checkbox", { name: /Phone/ }));
  await waitFor(() =>
    expect(updatePush).toHaveBeenCalledWith(
      { kind: "profile" },
      { action: "select", mode: "CUSTOM", ids: ["paused"], revision: 3 }
    )
  );
});
it("names an invalid approved origin and saves the normalized list", async () => {
  const changed = vi.fn();
  render(<GatewaySettings personal config={{}} changed={changed} />);
  const input = screen.getByLabelText(t.origins) as HTMLInputElement;
  const save = screen.getByRole("button", { name: en.Ui.Common.save });
  fireEvent.change(input, { target: { value: "https://a.example https://b.example/path" } });
  fireEvent.click(save);
  expect(
    screen.getByText(t.originInvalid.replace("{origin}", "https://b.example/path"))
  ).toBeTruthy();
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(gateway.previewDelivery).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "https://a.example/" } });
  fireEvent.click(save);
  await waitFor(() =>
    expect(gateway.previewDelivery).toHaveBeenCalledWith({
      type: "origins",
      value: "https://a.example",
    })
  );
  expect(input.value).toBe("https://a.example");
});

it("copies only usable inherited destinations when toggling event INHERIT to CUSTOM (V3-QC-02 / F-06)", async () => {
  render(
    <PersonalPush
      theme={APP_SHELL_THEME}
      scope={{ kind: "organizer", eventId: "evt-1" }}
      data={{
        allowed: ["ntfy"],
        revision: 2,
        mode: "INHERIT",
        endpoints: [
          { ...endpoint, id: "usable", label: "Usable", provider: "ntfy", selected: true },
          {
            ...endpoint,
            id: "paused",
            label: "Paused",
            provider: "ntfy",
            selected: true,
            paused: true,
            pauseReason: "origin",
          },
          {
            ...endpoint,
            id: "unavailable",
            label: "Unavailable",
            provider: "ntfy",
            selected: true,
            paused: true,
            pauseReason: "unavailable",
          },
        ],
      }}
      onSaved={vi.fn()}
    />
  );
  fireEvent.click(screen.getByRole("switch"));
  await waitFor(() =>
    expect(updatePush).toHaveBeenCalledWith(
      { kind: "organizer", eventId: "evt-1" },
      { action: "select", mode: "CUSTOM", ids: ["usable"], revision: 2 }
    )
  );
});

it("allows unchecking a paused disabled-provider item on Profile while keeping unselected ones disabled (V3-QC-02 / F-06)", async () => {
  render(
    <PersonalPush
      theme={APP_SHELL_THEME}
      scope={{ kind: "profile" }}
      data={{
        allowed: ["ntfy"],
        revision: 3,
        mode: "INHERIT",
        endpoints: [
          {
            ...endpoint,
            id: "selected-disabled",
            label: "SelectedDisabled",
            provider: "ntfys",
            selected: true,
            paused: true,
            pauseReason: "disabled",
          },
          {
            ...endpoint,
            id: "unselected-disabled",
            label: "UnselectedDisabled",
            provider: "ntfys",
            selected: false,
            paused: true,
            pauseReason: "disabled",
          },
        ],
      }}
      onSaved={vi.fn()}
    />
  );

  const selectedBox = screen.getByRole("checkbox", {
    name: /SelectedDisabled/,
  }) as HTMLInputElement;
  const unselectedBox = screen.getByRole("checkbox", {
    name: /UnselectedDisabled/,
  }) as HTMLInputElement;
  expect(selectedBox.disabled).toBe(false);
  expect(unselectedBox.disabled).toBe(true);

  fireEvent.click(selectedBox);
  await waitFor(() =>
    expect(updatePush).toHaveBeenCalledWith(
      { kind: "profile" },
      { action: "select", mode: "CUSTOM", ids: [], revision: 3 }
    )
  );
});

it("preserves visible paused origin bindings on event CUSTOM saves and allows unchecking them (V3-QC-02 / F-06)", async () => {
  render(
    <PersonalPush
      theme={APP_SHELL_THEME}
      scope={{ kind: "organizer", eventId: "evt-1" }}
      data={{
        allowed: ["ntfy", "ntfys"],
        revision: 4,
        mode: "CUSTOM",
        endpoints: [
          { ...endpoint, id: "usable", label: "Usable", provider: "ntfy", selected: false },
          {
            ...endpoint,
            id: "bound-paused",
            label: "BoundPaused",
            provider: "ntfys",
            selected: true,
            paused: true,
            pauseReason: "origin",
          },
          {
            ...endpoint,
            id: "unbound-paused",
            label: "UnboundPaused",
            provider: "ntfys",
            selected: false,
            paused: true,
            pauseReason: "origin",
          },
        ],
      }}
      onSaved={vi.fn()}
    />
  );

  const boundCheckbox = screen.getByRole("checkbox", { name: /BoundPaused/ }) as HTMLInputElement;
  const unboundCheckbox = screen.getByRole("checkbox", {
    name: /UnboundPaused/,
  }) as HTMLInputElement;
  expect(boundCheckbox.disabled).toBe(false);
  expect(unboundCheckbox.disabled).toBe(true);

  fireEvent.click(screen.getByRole("checkbox", { name: /Usable/ }));
  await waitFor(() =>
    expect(updatePush).toHaveBeenCalledWith(
      { kind: "organizer", eventId: "evt-1" },
      { action: "select", mode: "CUSTOM", ids: ["bound-paused", "usable"], revision: 4 }
    )
  );

  updatePush.mockClear();
  fireEvent.click(boundCheckbox);
  await waitFor(() =>
    expect(updatePush).toHaveBeenCalledWith(
      { kind: "organizer", eventId: "evt-1" },
      { action: "select", mode: "CUSTOM", ids: [], revision: 4 }
    )
  );
});
