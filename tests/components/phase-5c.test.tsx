import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "./render";
import { APP_SHELL_THEME } from "@/lib/theme";
import { NotificationPreferences } from "@/components/notifications/NotificationPreferences";
import { PersonalPush } from "@/components/notifications/PersonalPush";
import { managementFixture, profileFixture } from "@/tests/helpers/notification-management";
import type { ManagementData } from "@/lib/notifications/manage";
import en from "@/messages/en-US.json";

const m = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  begin: vi.fn(),
  complete: vi.fn(),
  remove: vi.fn(),
  bind: vi.fn(),
  updatePush: vi.fn(),
}));

vi.mock("@/app/actions/notifications", () => ({
  getNotificationManagement: m.get,
  saveNotificationPreferences: m.save,
  beginNotificationProof: m.begin,
  completeNotificationProof: m.complete,
  removeNotificationConnection: m.remove,
  bindNotificationConnection: m.bind,
  updatePush: m.updatePush,
}));
vi.mock("@/components/ui/CaptchaProvider", () => ({
  useCaptcha: () => ({
    runWithCaptcha: async (_action: string, operation: (token: string) => Promise<unknown>) =>
      operation("fixture-captcha"),
  }),
}));

afterEach(cleanup);

let currentData: ManagementData = profileFixture();

describe("Phase 5C UI components", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentData = profileFixture();
    m.save.mockImplementation(async (_scope, input) => {
      currentData = {
        ...currentData,
        revision: input.revision + 1,
        rows: input.categories,
      };
      return {
        success: true,
        data: currentData,
      };
    });
    m.updatePush.mockResolvedValue({
      success: true,
      data: {
        revision: 2,
        mode: "CUSTOM",
        allowed: ["discord", "pushover"],
        endpoints: [
          {
            id: "ep-1",
            label: "Phone",
            provider: "pushover",
            tier: "private",
            selected: true,
            pending: false,
            paused: false,
          },
        ],
      },
    });
  });

  it("renders the Personal apps column in the Profile table and saves its choices", async () => {
    const data = profileFixture({
      offered: ["email", "sms", "apprise"],
      rows: [
        { category: "updates", channels: ["email"] },
        { category: "reminders", channels: ["email"] },
        { category: "confirmations", channels: ["email"] },
        { category: "host_alerts", channels: ["email", "apprise"] },
      ],
      contacts: [],
      push: {
        allowed: ["discord", "pushover"],
        revision: 1,
        mode: "INHERIT",
        endpoints: [
          {
            id: "ep-1",
            label: "Phone",
            provider: "pushover",
            tier: "private",
            selected: true,
            pending: false,
            paused: false,
          },
          {
            id: "ep-2",
            label: "Server chat",
            provider: "discord",
            tier: "shared",
            selected: false,
            pending: false,
            paused: false,
          },
        ],
      },
    });
    currentData = data;
    m.get.mockResolvedValue({ success: true, data });

    render(<NotificationPreferences scope={{ kind: "profile" }} />);
    const table = await screen.findByRole("table", { name: "What you get and where" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent)
    ).toEqual(["Message", "Email", "Text", "Personal apps"]);

    fireEvent.click(screen.getByRole("checkbox", { name: "Event updates: Personal apps" }));
    await waitFor(() => expect(m.save).toHaveBeenCalled());
    expect(m.save.mock.calls.at(-1)![1].categories[0]).toEqual({
      category: "updates",
      channels: ["email", "apprise"],
    });

    // Tier badges & hints appear inside PersonalPush card.
    expect(screen.getByText(new RegExp(en.Ui.Notifications.pushTierPrivate))).toBeTruthy();
    expect(screen.getByText(new RegExp(en.Ui.Notifications.pushTierShared))).toBeTruthy();
  });

  it("exposes PersonalPush INHERIT/CUSTOM only when RSVP is linked to signed-in user, and hides it for edit-token guests", async () => {
    const linkedRsvp: ManagementData = managementFixture({
      linked: true,
      offered: ["email", "apprise"],
      contacts: [],
      push: {
        allowed: ["pushover"],
        revision: 0,
        mode: "INHERIT",
        endpoints: [
          {
            id: "ep-1",
            label: "Phone",
            provider: "pushover",
            tier: "private",
            selected: true,
            pending: false,
            paused: false,
          },
        ],
      },
    });
    currentData = linkedRsvp;
    m.get.mockResolvedValueOnce({ success: true, data: linkedRsvp });
    render(<NotificationPreferences scope={{ kind: "rsvp", slug: "party", token: "tok" }} />);
    await screen.findByRole("table");
    expect(screen.getByText(en.Ui.Notifications.push)).toBeTruthy();
    expect(screen.getByText(new RegExp(en.Ui.Notifications.pushTierPrivate))).toBeTruthy();
    cleanup();

    const unsignedRsvp: ManagementData = managementFixture({
      linked: false,
      offered: ["email"],
      push: undefined,
    });
    currentData = unsignedRsvp;
    m.get.mockResolvedValueOnce({ success: true, data: unsignedRsvp });
    render(<NotificationPreferences scope={{ kind: "rsvp", slug: "party", token: "tok" }} />);
    await screen.findByRole("table");
    expect(screen.queryByText(en.Ui.Notifications.push)).toBeNull();
  });

  it("switches PersonalPush rsvp scope between INHERIT and CUSTOM", async () => {
    const onSaved = vi.fn();
    render(
      <PersonalPush
        theme={APP_SHELL_THEME}
        scope={{ kind: "rsvp", slug: "party", token: "tok" }}
        data={{
          allowed: ["pushover"],
          revision: 1,
          mode: "INHERIT",
          endpoints: [
            {
              id: "ep-1",
              label: "Phone",
              provider: "pushover",
              tier: "private",
              selected: true,
              pending: false,
              paused: false,
            },
          ],
        }}
        onSaved={onSaved}
      />
    );
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => {
      expect(m.updatePush).toHaveBeenCalledWith(
        { kind: "rsvp", slug: "party", token: "tok" },
        { action: "select", mode: "CUSTOM", ids: ["ep-1"], revision: 1 }
      );
      expect(onSaved).toHaveBeenCalled();
    });
  });
});
