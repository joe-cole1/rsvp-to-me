import { useReducer } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "./render";
import userEvent from "@testing-library/user-event";
import { APP_SHELL_THEME, resolveTheme } from "@/lib/theme";
import { NotificationPreferences } from "@/components/notifications/NotificationPreferences";
import { PersonalPush } from "@/components/notifications/PersonalPush";
import { GatewaySettings } from "@/app/(app)/admin/tabs/GatewaySettings";
import { InvitationComposer } from "@/components/event/InvitationComposer";
import { HostBar } from "@/components/event/HostBar";
import { emptyInvitationDraft, invitationDraftReducer } from "@/lib/invitation-draft-rows";
import { managementFixture, profileFixture } from "@/tests/helpers/notification-management";
import type { ManagementData } from "@/lib/notifications/manage";
import en from "@/messages/en-US.json";
import de from "@/messages/de-DE.json";
import es from "@/messages/es-ES.json";
import nl from "@/messages/nl-NL.json";

const m = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  begin: vi.fn(),
  complete: vi.fn(),
  remove: vi.fn(),
  bind: vi.fn(),
  updatePush: vi.fn(),
  updateWhatsAppContact: vi.fn(),
  previewDelivery: vi.fn(async () => ({
    blocked: 0,
    revision: "reviewed",
    smsProvider: "apprise",
  })),
  configureGateway: vi.fn(async () => true),
  testGateway: vi.fn(async () => true),
  previewGuestInvitations: vi.fn(),
  sendGuestInvitations: vi.fn(),
  getEventEmailPreview: vi.fn(async () => ({ subject: "Hello", html: "<p>Hello</p>" })),
}));

vi.mock("@/app/actions/notifications", () => ({
  getNotificationManagement: m.get,
  saveNotificationPreferences: m.save,
  beginNotificationProof: m.begin,
  completeNotificationProof: m.complete,
  removeNotificationConnection: m.remove,
  bindNotificationConnection: m.bind,
  updatePush: m.updatePush,
  updateWhatsAppContact: m.updateWhatsAppContact,
}));
vi.mock("@/app/actions/gateways", () => ({
  previewDelivery: m.previewDelivery,
  configureGateway: m.configureGateway,
  testGateway: m.testGateway,
}));
vi.mock("@/app/actions/event", () => ({
  sendBlast: vi.fn(),
  sendSmsBlast: vi.fn(),
  saveEventSettings: vi.fn(),
  previewGuestInvitations: m.previewGuestInvitations,
  sendGuestInvitations: m.sendGuestInvitations,
  getEventEmailPreview: m.getEventEmailPreview,
}));
vi.mock("@/components/ui/CaptchaProvider", () => ({
  useCaptcha: () => ({
    runWithCaptcha: async (_action: string, operation: (token: string) => Promise<unknown>) =>
      operation("fixture-captcha"),
  }),
}));

afterEach(cleanup);

const themes = [
  APP_SHELL_THEME,
  ...(["DARK", "SOFT", "BOLD"] as const).map((base) =>
    resolveTheme(base, "#495685", "#723498", "#454994")
  ),
];

function ComposerHarness({
  channelConfig = { email: true, sms: true, whatsappInvite: true },
  theme = APP_SHELL_THEME,
}: {
  channelConfig?: { email: boolean; sms: boolean; whatsappInvite?: boolean };
  theme?: typeof APP_SHELL_THEME;
}) {
  const [draft, dispatch] = useReducer(invitationDraftReducer, emptyInvitationDraft);
  return (
    <InvitationComposer
      eventId="event-1"
      channelConfig={channelConfig}
      draft={draft}
      dispatch={dispatch}
      theme={theme}
    />
  );
}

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
    m.updateWhatsAppContact.mockImplementation(async () => {
      currentData = {
        ...currentData,
        whatsapp: { optedIn: true, number: "•••• 4567", profileNumber: null, canEdit: true },
      };
      return { success: true, data: currentData };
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

  it("renders Personal apps and WhatsApp columns in Profile table and submits WhatsApp opt-in without verification", async () => {
    const data = profileFixture({
      offered: ["email", "sms", "whatsapp", "apprise"],
      rows: [
        { category: "updates", channels: ["email"] },
        { category: "reminders", channels: ["email"] },
        { category: "confirmations", channels: ["email"] },
        { category: "host_alerts", channels: ["email", "apprise"] },
      ],
      contacts: [],
      whatsapp: { optedIn: false, number: null, profileNumber: null, canEdit: true },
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
    ).toEqual(["Message", "Email", "Text", "WhatsApp", "Personal apps"]);

    fireEvent.click(screen.getByRole("checkbox", { name: "Event updates: Personal apps" }));
    await waitFor(() => expect(m.save).toHaveBeenCalled());
    expect(m.save.mock.calls.at(-1)![1].categories[0]).toEqual({
      category: "updates",
      channels: ["email", "apprise"],
    });

    // Tier badges & hints appear inside PersonalPush card.
    expect(screen.getByText(new RegExp(en.Ui.Notifications.pushTierPrivate))).toBeTruthy();
    expect(screen.getByText(new RegExp(en.Ui.Notifications.pushTierShared))).toBeTruthy();

    // WhatsApp opt-in saves number via updateWhatsAppContact (never triggers proof challenge).
    const whatsappHeading = screen.getByText(en.Ui.Notifications.whatsapp, { selector: "div" });
    const section = whatsappHeading.parentElement!;
    fireEvent.click(within(section).getByRole("button", { name: "Add" }));
    expect(screen.getAllByText(en.Ui.Notifications.whatsappOptInHint).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByPlaceholderText("+15551234567"), {
      target: { value: "+15551234567" },
    });
    fireEvent.click(within(section).getByRole("button", { name: en.Ui.Common.save }));
    await waitFor(() =>
      expect(m.updateWhatsAppContact).toHaveBeenCalledWith(
        { kind: "profile" },
        { action: "save", phone: "+15551234567" },
        "fixture-captcha"
      )
    );
    expect(m.begin).not.toHaveBeenCalled();
  });

  it("exposes PersonalPush INHERIT/CUSTOM only when RSVP is linked to signed-in user, and hides it for edit-token guests", async () => {
    const linkedRsvp: ManagementData = managementFixture({
      linked: true,
      offered: ["email", "whatsapp", "apprise"],
      contacts: [],
      whatsapp: { optedIn: false, number: null, profileNumber: null, canEdit: true },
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
      offered: ["email", "whatsapp"],
      whatsapp: { optedIn: false, number: null, profileNumber: null, canEdit: true },
      push: undefined,
    });
    currentData = unsignedRsvp;
    m.get.mockResolvedValueOnce({ success: true, data: unsignedRsvp });
    render(<NotificationPreferences scope={{ kind: "rsvp", slug: "party", token: "tok" }} />);
    await screen.findByRole("table");
    expect(screen.queryByText(en.Ui.Notifications.push)).toBeNull();
    const waSection = screen.getByText(en.Ui.Notifications.whatsapp, {
      selector: "div",
    }).parentElement!;
    expect(within(waSection).getByRole("button", { name: "Add" })).toBeTruthy();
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

  it("manages WhatsApp gateway toggle, policy notice, language mode, and Meta templates in GatewaySettings", async () => {
    const changed = vi.fn();
    render(
      <GatewaySettings
        config={{
          apprise_whatsapp_url: "••••••••",
          whatsapp_enabled: "true",
          whatsapp_template_lang_mode: "recipient",
        }}
        changed={changed}
      />
    );
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "whatsapp" } });
    expect(screen.getByText(en.Ui.Notifications.whatsappPolicyNotice)).toBeTruthy();

    fireEvent.click(screen.getByRole("switch", { name: en.Ui.Notifications.whatsappEnabledLabel }));
    await waitFor(() =>
      expect(m.configureGateway).toHaveBeenCalledWith(
        { type: "enabled", service: "whatsapp", enabled: false },
        "reviewed"
      )
    );

    fireEvent.change(screen.getByLabelText(en.Ui.Notifications.whatsappLangMode), {
      target: { value: "fixed" },
    });
    fireEvent.change(screen.getByLabelText(en.Ui.Notifications.whatsappFixedLang), {
      target: { value: "de_DE" },
    });
    fireEvent.change(screen.getByLabelText(en.Ui.Notifications.whatsappTemplateLabels.invitation), {
      target: { value: "rsvp_invite_v1" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: en.Ui.Notifications.whatsappSaveTemplates })
    );

    await waitFor(() =>
      expect(m.configureGateway).toHaveBeenCalledWith(
        {
          type: "whatsapp_templates",
          values: expect.objectContaining({
            whatsapp_template_lang_mode: "fixed",
            whatsapp_template_lang: "de_DE",
            whatsapp_template_invitation: "rsvp_invite_v1",
          }),
        },
        "reviewed"
      )
    );
  });

  for (const [index, [locale, messages]] of (
    [
      ["en-US", en],
      ["de-DE", de],
      ["es-ES", es],
      ["nl-NL", nl],
    ] as const
  ).entries()) {
    it(`supports SMS vs WHATSAPP invitation selection and template preview in ${locale} and theme ${index}`, async () => {
      render(<ComposerHarness theme={themes[index]} />, { locale, messages });
      const user = userEvent.setup();
      const invCopy = messages.Ui.Event.InvitationComposer;
      await user.type(
        screen.getByRole("textbox", {
          name: invCopy.nameLabel.replace("{number}", "1"),
        }),
        "Ada{Enter}"
      );
      await user.type(
        screen.getByRole("textbox", {
          name: invCopy.contactLabel.replace("{number}", "1"),
        }),
        "+15551234567"
      );

      const channelSelect = screen.getByRole("combobox", {
        name: invCopy.channelSelectLabel.replace("{number}", "1"),
      });
      await user.selectOptions(channelSelect, "WHATSAPP");

      m.previewGuestInvitations.mockResolvedValue({
        recipients: [
          { contact: "+15551234567", guestName: "Ada", disposition: "new", channel: "WHATSAPP" },
        ],
      });
      const reviewText = invCopy.review.split("one {")[1].split("}")[0].replace("#", "1");
      await user.click(screen.getByRole("button", { name: reviewText }));
      await user.click(await screen.findByRole("button", { name: invCopy.preview }));
      expect(
        await screen.findByText(invCopy.whatsappPreview.replace("{name}", "Ada"))
      ).toBeTruthy();
    });
  }

  it("hides WHATSAPP invite option in HostBar for passwordless PRIVATE events and shows it when password-protected", async () => {
    const channelConfig = { email: true, sms: true, whatsappInvite: true };
    const { rerender } = render(
      <HostBar
        eventId="event-private"
        eventSlug="private-party"
        theme={APP_SHELL_THEME}
        visibility="PRIVATE"
        hasPassword={false}
        channelConfig={channelConfig}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Invite" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Email or phone for recipient 1" }), {
      target: { value: "+15551234567" },
    });
    expect(screen.queryByRole("combobox", { name: "Delivery method for recipient 1" })).toBeNull();

    rerender(
      <HostBar
        eventId="event-private"
        eventSlug="private-party"
        theme={APP_SHELL_THEME}
        visibility="PRIVATE"
        hasPassword={true}
        channelConfig={channelConfig}
      />
    );
    expect(screen.getByRole("combobox", { name: "Delivery method for recipient 1" })).toBeTruthy();
  });
});
