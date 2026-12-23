import { within } from "@testing-library/react";
// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@/tests/components/render";
import { NotificationsTab } from "@/app/(app)/admin/tabs/NotificationsTab";

const m = vi.hoisted(() => ({
  preview: vi.fn(),
  checkHealth: vi.fn(),
  saveBot: vi.fn(),
  testTelegram: vi.fn(),
  configure: vi.fn(),
  getDiagnostics: vi.fn(),
}));

vi.mock("@/app/actions/admin", () => ({
  checkAppriseHealthAction: m.checkHealth,
  saveTelegramBotAction: m.saveBot,
  previewTelegramBotAction: vi.fn(async () => ({ blocked: 0, revision: "reviewed" })),
  testTelegramConfigAction: m.testTelegram,
  getDeliveryDiagnosticsAction: m.getDiagnostics,
}));

beforeEach(() => {
  vi.clearAllMocks();
  m.getDiagnostics.mockResolvedValue({ available: true, entries: [] });
  m.preview.mockResolvedValue({
    blocked: 0,
    revision: "revision",
    server: {
      url: "https://apprise.example.com",
      credentialsCleared: true,
      hasAuth: false,
    },
  });
  m.checkHealth.mockResolvedValue({ ok: true, version: "2.2.0", schemaCount: 112 });
  m.saveBot.mockResolvedValue({
    success: true,
    status: "replaced",
    botId: "987654321",
    botUsername: "new_bot",
    revokedConnections: 2,
    revokedBindings: 3,
  });
  m.testTelegram.mockResolvedValue({ success: true });
  m.configure.mockResolvedValue({ ok: true });
});

vi.mock("@/app/actions/gateways", () => ({
  previewDelivery: m.preview,
  configureGateway: m.configure,
}));

afterEach(cleanup);

describe("Admin NotificationsTab", () => {
  it("preserves a masked credential when reverting to the same inherited server", async () => {
    const changed = vi.fn();
    const url = "http://apprise:8000";
    const mask = "••••••••";
    render(
      <NotificationsTab
        config={{ apprise_api_url: url, apprise_api_auth: mask }}
        onConfigChange={changed}
      />
    );
    const input = screen.getByLabelText(/Apprise API URL/);
    const auth = screen.getByLabelText(/Apprise Basic Auth/);
    fireEvent.change(input, { target: { value: "https://other.example.test" } });
    expect(auth).toHaveValue("");
    fireEvent.change(input, { target: { value: url } });
    expect(auth).toHaveValue(mask);
    fireEvent.change(input, { target: { value: "" } });
    m.preview.mockResolvedValueOnce({
      blocked: 0,
      revision: "inherited",
      server: { url, hasAuth: true, credentialsCleared: false },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save server settings" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save server settings" }));
    await waitFor(() =>
      expect(changed).toHaveBeenCalledWith({ apprise_api_url: url, apprise_api_auth: mask })
    );
    expect(m.configure).toHaveBeenCalledWith({ type: "apprise", url: "", auth: mask }, "inherited");
    expect(auth).toHaveValue(mask);
  });
  it("warns and clears masked Basic Auth locally when changing Apprise URL, checks health, and manages Telegram bot", async () => {
    const consoleError = vi.spyOn(console, "error");
    const onConfigChange = vi.fn();
    render(
      <NotificationsTab
        config={{
          apprise_api_url: "http://apprise:8000",
          apprise_api_auth: "••••••••",
          telegram_enabled: "false",
          telegram_bot_id: "123456789",
          telegram_bot_username: "old_bot",
          telegram_bot_token: "••••••••",
        }}
        onConfigChange={onConfigChange}
      />
    );

    await screen.findByText(/No delivery attempts recorded/);
    expect(m.getDiagnostics).toHaveBeenCalledWith();

    // Changing Apprise URL clears masked Basic Auth locally and shows notice.
    const urlInput = screen.getByLabelText(/Apprise API URL/) as HTMLInputElement;
    const authInput = screen.getByLabelText(/Apprise Basic Auth/) as HTMLInputElement;
    expect(authInput.value).toBe("••••••••");
    fireEvent.change(urlInput, { target: { value: "https://apprise.example.com" } });
    expect(authInput.value).toBe("");
    expect(
      screen.getByText(/Changing the Apprise server URL clears saved credentials/)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save server settings" }));
    const warning = await screen.findByRole("dialog");
    expect(warning).toHaveTextContent("Accounts with no other sign-in method: 0");
    fireEvent.click(within(warning).getByRole("button", { name: "Save server settings" }));
    await waitFor(() =>
      expect(m.configure).toHaveBeenCalledWith(
        { type: "apprise", url: "https://apprise.example.com", auth: "" },
        "revision"
      )
    );
    expect(
      await screen.findByText("Apprise server URL saved and previous credentials cleared.")
    ).toBeInTheDocument();

    await waitFor(() => expect(m.checkHealth).toHaveBeenCalledTimes(1));
    // Check health button renders strict health summary (wait for transition from save to finish).
    const checkHealthButton = screen.getByRole("button", { name: "Check server health" });
    await waitFor(() => expect(checkHealthButton).toBeEnabled());
    fireEvent.click(checkHealthButton);
    await waitFor(() => expect(m.checkHealth).toHaveBeenCalled());
    expect(
      await screen.findByText("Apprise API is reachable (version 2.2.0, 112 schemas).")
    ).toBeInTheDocument();

    // Toggle Telegram enabled.
    fireEvent.click(screen.getByRole("switch", { name: /Telegram notifications/ }));
    await waitFor(() =>
      expect(m.configure).toHaveBeenCalledWith(
        { type: "enabled", service: "telegram", enabled: true },
        "revision"
      )
    );

    // Replacing bot with a different bot ID opens confirm dialog before saving.
    const tokenInput = screen.getByLabelText(/Telegram bot token/) as HTMLInputElement;
    fireEvent.change(tokenInput, {
      target: { value: "987654321:CCDifferentBotTokenValueForReplacement12" },
    });
    const saveBotButton = screen.getByRole("button", { name: "Save bot token" });
    await waitFor(() => expect(saveBotButton).toBeEnabled());
    fireEvent.click(saveBotButton);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Replace bot" }));
    await waitFor(() =>
      expect(m.saveBot).toHaveBeenCalledWith("987654321:CCDifferentBotTokenValueForReplacement12", {
        revision: "reviewed",
      })
    );
    expect(
      await screen.findByText(
        "Switched to @new_bot. Revoked 2 account connections and 3 event bindings."
      )
    ).toBeInTheDocument();

    // Inline test send submits numeric chat ID and refreshes diagnostics.
    let resolveTest!: (value: { success: boolean }) => void;
    m.testTelegram.mockImplementationOnce(
      () =>
        new Promise<{ success: boolean }>((resolve) => {
          resolveTest = resolve;
        })
    );
    fireEvent.change(screen.getByLabelText(/Private Telegram chat ID/), {
      target: { value: "555666777" },
    });
    const sendTestButton = screen.getByRole("button", { name: "Send test message" });
    await waitFor(() => expect(sendTestButton).toBeEnabled());
    fireEvent.click(sendTestButton);
    expect(await screen.findByRole("button", { name: "Testing..." })).toBeDisabled();
    resolveTest({ success: true });
    await waitFor(() => expect(m.testTelegram).toHaveBeenCalledWith("555666777"));
    expect(await screen.findByText("Test message sent via Apprise.")).toBeInTheDocument();
    expect(
      consoleError.mock.calls.flat().some((msg) => String(msg).includes("MISSING_MESSAGE"))
    ).toBe(false);
    consoleError.mockRestore();
  });

  it("does not submit a blocked toggle or reflect a stale confirmation", async () => {
    const changed = vi.fn();
    render(<NotificationsTab config={{}} onConfigChange={changed} />);
    const toggle = screen.getByRole("switch", { name: /Telegram notifications/ });
    m.preview.mockResolvedValueOnce({ blocked: 2, revision: "blocked" });
    fireEvent.click(toggle);
    expect(
      await screen.findByText(/An administrator would lose their only way to sign in/)
    ).toBeInTheDocument();
    expect(m.configure).not.toHaveBeenCalled();
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await waitFor(() => expect(toggle).toBeEnabled());
    m.configure.mockResolvedValueOnce({ error: "saveFailed" });
    fireEvent.click(toggle);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Remove/ }));
    await waitFor(() => expect(m.configure).toHaveBeenCalledOnce());
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(changed).not.toHaveBeenCalled();
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  it("defaults Telegram switch to enabled when unset, surfaces localized bot errors, and handles server replacement prompt", async () => {
    render(<NotificationsTab config={{}} onConfigChange={vi.fn()} />);

    await screen.findByText(/No delivery attempts recorded/);
    expect(m.getDiagnostics).toHaveBeenCalledWith();
    expect(screen.getByRole("switch", { name: /Telegram notifications/ })).toHaveAttribute(
      "aria-checked",
      "true"
    );

    const tokenInput = screen.getByLabelText(/Telegram bot token/) as HTMLInputElement;
    fireEvent.change(tokenInput, {
      target: { value: "987654321:CCBadTokenRejectedByTelegramAPI1234567" },
    });
    m.saveBot.mockResolvedValueOnce({ success: false, errorCode: "auth_rejected" });
    fireEvent.click(screen.getByRole("button", { name: "Save bot token" }));
    expect(await screen.findByText("Telegram rejected this bot token.")).toBeInTheDocument();

    // If another admin saved a bot since page load, server replace_confirmation_required prompts ConfirmDialog.
    m.saveBot.mockResolvedValueOnce({
      success: false,
      errorCode: "replace_confirmation_required",
      currentBotId: "111222333",
      currentBotUsername: "stale_bot",
    });
    m.saveBot.mockResolvedValueOnce({
      success: true,
      status: "replaced",
      botId: "987654321",
      botUsername: "new_bot",
      revokedConnections: 1,
      revokedBindings: 0,
    });
    const retrySaveBot = await screen.findByRole("button", { name: "Save bot token" });
    await waitFor(() => expect(retrySaveBot).toBeEnabled());
    fireEvent.click(retrySaveBot);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Replace bot" }));
    await waitFor(() =>
      expect(m.saveBot).toHaveBeenLastCalledWith(
        "987654321:CCBadTokenRejectedByTelegramAPI1234567",
        {
          revision: "reviewed",
        }
      )
    );
    expect(
      await screen.findByText(
        "Switched to @new_bot. Revoked 1 account connections and 0 event bindings."
      )
    ).toBeInTheDocument();
  });
});

it("places the server before gateways and personal services after Telegram", () => {
  render(
    <NotificationsTab
      config={{ apprise_api_url_source: "environment", apprise_api_auth_source: "database" }}
      gatewayCards={<h3>Gateway slot</h3>}
      personalCard={<h3>Personal slot</h3>}
      onConfigChange={vi.fn()}
    />
  );
  expect(screen.getByText(/Using APPRISE_API_URL/).textContent).toContain("Saved credentials");
  const headings = screen.getAllByRole("heading").map((h) => h.textContent);
  expect(headings.indexOf("Gateway slot")).toBe(1);
  expect(headings.indexOf("Personal slot")).toBeGreaterThan(2);
  expect(headings.indexOf("Personal slot")).toBeLessThan(headings.length - 1);
});
