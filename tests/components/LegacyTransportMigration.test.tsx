// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { render } from "./render";
import { LegacyTransportMigration } from "@/app/(app)/admin/tabs/LegacyTransportMigration";
import type { SafeLegacyNotificationStatus } from "@/lib/legacy-notification-config";

const mocks = vi.hoisted(() => ({
  testAction: vi.fn(),
  clearAction: vi.fn(),
}));

vi.mock("@/app/actions/legacy-cleanup", () => ({
  testLegacyReplacementAction: mocks.testAction,
  clearLegacyNotificationConfigAction: mocks.clearAction,
}));

function makeStatus(
  overrides: Partial<SafeLegacyNotificationStatus> = {}
): SafeLegacyNotificationStatus {
  const email = {
    channel: "email" as const,
    state: "clean" as const,
    uiState: "clean" as const,
    hasLegacyDb: false,
    legacyDbKeys: [],
    hasLegacyEnv: false,
    legacyEnvVars: [],
    retiredSelectorActive: false,
    legacyImplicit: false,
    effectiveProvider: "smtp",
    providerSource: "database" as const,
    replacementReady: true,
    keysToRemove: [],
    survivingSummary: ["provider:smtp:database", "smtp"],
    unlock: null,
    ...overrides.email,
  };
  const sms = {
    channel: "sms" as const,
    state: "clean" as const,
    uiState: "clean" as const,
    hasLegacyDb: false,
    legacyDbKeys: [],
    hasLegacyEnv: false,
    legacyEnvVars: [],
    retiredSelectorActive: false,
    legacyImplicit: false,
    effectiveProvider: "apprise",
    providerSource: "none" as const,
    replacementReady: false,
    keysToRemove: [],
    survivingSummary: [],
    unlock: null,
    ...overrides.sms,
  };
  return {
    email,
    sms,
    hasAnyLegacyDb: email.hasLegacyDb || sms.hasLegacyDb,
    hasAnyLegacyEnv: email.hasLegacyEnv || sms.hasLegacyEnv,
    hasAnyNotice: email.state !== "clean" || sms.state !== "clean",
  };
}

describe("LegacyTransportMigration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders nothing when both channels are clean", () => {
    const { container } = render(
      <LegacyTransportMigration legacyStatus={makeStatus()} onStatusChange={vi.fn()} />
    );
    expect(container.textContent).toBe("");
  });

  it("renders independent email and SMS states and supports test-to-unlock cleanup", async () => {
    const initial = makeStatus({
      email: {
        channel: "email",
        state: "replacement_ready",
        uiState: "replacement_ready",
        hasLegacyDb: true,
        legacyDbKeys: ["cloudflare_worker_email_url", "cloudflare_worker_api_secret"],
        hasLegacyEnv: true,
        legacyEnvVars: ["CLOUDFLARE_WORKER_EMAIL_URL"],
        retiredSelectorActive: false,
        legacyImplicit: false,
        effectiveProvider: "smtp",
        providerSource: "database",
        replacementReady: true,
        keysToRemove: ["cloudflare_worker_email_url", "cloudflare_worker_api_secret"],
        survivingSummary: ["provider:smtp:database", "smtp"],
        unlock: null,
      },
      sms: {
        channel: "sms",
        state: "retired_selected",
        uiState: "retired_selected",
        hasLegacyDb: true,
        legacyDbKeys: ["sms_provider", "twilio_account_sid"],
        hasLegacyEnv: false,
        legacyEnvVars: [],
        retiredSelectorActive: true,
        legacyImplicit: false,
        effectiveProvider: "retired",
        providerSource: "database",
        replacementReady: false,
        keysToRemove: ["sms_provider", "twilio_account_sid"],
        survivingSummary: [],
        unlock: null,
      },
    });

    const unlocked: SafeLegacyNotificationStatus = makeStatus({
      email: {
        ...initial.email,
        uiState: "tested_ready",
        unlock: {
          confirmationToken: "tok-email-1",
          testedProvider: "smtp",
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
          keysToRemove: ["cloudflare_worker_email_url", "cloudflare_worker_api_secret"],
        },
      },
      sms: initial.sms,
    });

    const cleaned: SafeLegacyNotificationStatus = makeStatus({
      email: {
        ...initial.email,
        state: "env_only",
        uiState: "env_only",
        hasLegacyDb: false,
        legacyDbKeys: [],
        keysToRemove: [],
        unlock: null,
      },
      sms: initial.sms,
    });

    mocks.testAction.mockResolvedValue({
      ok: true,
      channel: "email",
      confirmationToken: "tok-email-1",
      testedProvider: "smtp",
      expiresAt: unlocked.email.unlock!.expiresAt,
      keysToRemove: ["cloudflare_worker_email_url", "cloudflare_worker_api_secret"],
      status: unlocked,
    });
    mocks.clearAction.mockResolvedValue({
      ok: true,
      channel: "email",
      removedKeys: ["cloudflare_worker_email_url", "cloudflare_worker_api_secret"],
      status: cleaned,
    });

    const onStatusChange = vi.fn();
    const { rerender } = render(
      <LegacyTransportMigration
        legacyStatus={initial}
        onStatusChange={onStatusChange}
        defaultEmailRecipient=""
      />
    );

    expect(screen.getByText("Email (Cloudflare Email Worker)")).toBeTruthy();
    expect(screen.getByText("SMS (direct Twilio)")).toBeTruthy();
    expect(screen.getByText("Ready to test")).toBeTruthy();
    expect(screen.getByText("Retired — disabled")).toBeTruthy();
    expect(
      screen.getByText(/cloudflare_worker_email_url, cloudflare_worker_api_secret/)
    ).toBeTruthy();

    // Empty recipient produces an accessible validation error without calling server action
    fireEvent.click(screen.getByRole("button", { name: "Verify replacement" }));
    expect(mocks.testAction).not.toHaveBeenCalled();

    const input = screen.getByLabelText("Test email recipient");
    fireEvent.change(input, { target: { value: "admin@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify replacement" }));

    await waitFor(() =>
      expect(mocks.testAction).toHaveBeenCalledWith({
        channel: "email",
        recipient: "admin@example.com",
      })
    );
    expect(onStatusChange).toHaveBeenCalledWith(unlocked);

    rerender(
      <LegacyTransportMigration
        legacyStatus={unlocked}
        onStatusChange={onStatusChange}
        defaultEmailRecipient="admin@example.com"
      />
    );

    const clearBtn = screen.getByRole("button", { name: "Clear legacy settings" });
    fireEvent.click(clearBtn);

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("cloudflare_worker_email_url");
    expect(dialog.textContent).toContain("SMTP");

    const confirmBtn = screen.getByRole("button", { name: "Clear keys" });
    fireEvent.click(confirmBtn);

    await waitFor(() =>
      expect(mocks.clearAction).toHaveBeenCalledWith({
        channel: "email",
        confirmationToken: "tok-email-1",
      })
    );
    expect(onStatusChange).toHaveBeenCalledWith(cleaned);
  });
});
