import { expect, it, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "./render";
import { APP_SHELL_THEME, resolveTheme } from "@/lib/theme";
import { PersonalPush } from "@/components/notifications/PersonalPush";
import { GatewaySettings } from "@/app/(app)/admin/tabs/GatewaySettings";
import en from "@/messages/en-US.json";
import es from "@/messages/es-ES.json";
import de from "@/messages/de-DE.json";
import nl from "@/messages/nl-NL.json";
vi.mock("@/app/actions/gateways", () => ({ configureGateway: vi.fn() }));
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
    const { container } = render(<GatewaySettings config={{}} changed={vi.fn()} />, {
      locale,
      messages,
    });
    const password = container.querySelector("input[type=password]")!;
    fireEvent.change(password, { target: { value: "temporary" } });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "whatsapp" } });
    expect((container.querySelector("input[type=password]") as HTMLInputElement).value).toBe("");
    expect(screen.getByText(/WhatsApp/).textContent).toContain(messages.Ui.Notifications.testOnly);
    expect(screen.getAllByRole("switch")).toHaveLength(8);
  });
}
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
    expect(screen.getByRole("checkbox", { name: /Other.*Paused/ })).toBeTruthy();
    expect(screen.getByRole("switch")).toBeTruthy();
  })
);
