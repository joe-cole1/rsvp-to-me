// @vitest-environment jsdom
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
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

  it("expires tested unlock status client-side and passes clearSuccess when unmounted into clean state", async () => {
    const baseTime = new Date("2026-12-16T00:00:00.000Z").getTime();
    vi.useFakeTimers();
    vi.setSystemTime(baseTime);
    try {
      const unlocked = makeStatus({
        email: {
          channel: "email",
          state: "replacement_ready",
          uiState: "tested_ready",
          hasLegacyDb: true,
          legacyDbKeys: ["cloudflare_worker_email_url"],
          hasLegacyEnv: false,
          legacyEnvVars: [],
          retiredSelectorActive: false,
          legacyImplicit: false,
          effectiveProvider: "smtp",
          providerSource: "database",
          replacementReady: true,
          keysToRemove: ["cloudflare_worker_email_url"],
          survivingSummary: ["provider:smtp:database"],
          unlock: {
            confirmationToken: "tok-expire",
            testedProvider: "smtp",
            expiresAt: new Date(baseTime + 5_000).toISOString(),
            keysToRemove: ["cloudflare_worker_email_url"],
          },
        },
      });
      const allClean = makeStatus();
      const onRefreshStatus = vi.fn();
      const onClearSuccess = vi.fn();
      const onStatusChange = vi.fn();

      const { rerender, container } = render(
        <LegacyTransportMigration
          legacyStatus={unlocked}
          onStatusChange={onStatusChange}
          onRefreshStatus={onRefreshStatus}
          onClearSuccess={onClearSuccess}
          defaultEmailRecipient="admin@example.com"
        />
      );

      expect(screen.getByText("Test verified — ready to clear")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Clear legacy settings" })).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_100);
      });

      expect(onRefreshStatus).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Ready to test")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Clear legacy settings" })).toBeNull();

      // Re-unlock with fresh timer and clear into a completely clean state
      const freshUnlocked = makeStatus({
        email: {
          ...unlocked.email,
          unlock: {
            confirmationToken: "tok-clean",
            testedProvider: "smtp",
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            keysToRemove: ["cloudflare_worker_email_url"],
          },
        },
      });
      mocks.clearAction.mockResolvedValueOnce({
        ok: true,
        channel: "email",
        removedKeys: ["cloudflare_worker_email_url"],
        status: allClean,
      });

      rerender(
        <LegacyTransportMigration
          legacyStatus={freshUnlocked}
          onStatusChange={onStatusChange}
          onRefreshStatus={onRefreshStatus}
          onClearSuccess={onClearSuccess}
          defaultEmailRecipient="admin@example.com"
        />
      );

      vi.useRealTimers();
      fireEvent.click(screen.getByRole("button", { name: "Clear legacy settings" }));
      const confirmBtn = await screen.findByRole("button", { name: "Clear keys" });
      fireEvent.click(confirmBtn);

      await waitFor(() =>
        expect(onClearSuccess).toHaveBeenCalledWith(
          expect.stringContaining("cloudflare_worker_email_url")
        )
      );
      expect(onStatusChange).toHaveBeenCalledWith(allClean);
      rerender(
        <LegacyTransportMigration
          legacyStatus={allClean}
          onStatusChange={onStatusChange}
          onRefreshStatus={onRefreshStatus}
          onClearSuccess={onClearSuccess}
          defaultEmailRecipient="admin@example.com"
        />
      );
      expect(container.textContent).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reschedules later channel expiry even when parent refresh fails", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-16T00:00:00.000Z"));
      const onRefreshStatus = vi.fn().mockRejectedValue(new Error("network offline"));
      const onStatusChange = vi.fn();

      const baseStatus = makeStatus();
      const dualUnlocked = makeStatus({
        hasAnyNotice: true,
        email: {
          ...baseStatus.email,
          state: "replacement_ready",
          uiState: "tested_ready",
          hasLegacyDb: true,
          legacyDbKeys: ["cloudflare_worker_email_url"],
          keysToRemove: ["cloudflare_worker_email_url"],
          unlock: {
            confirmationToken: "tok-email",
            testedProvider: "smtp",
            expiresAt: new Date(Date.now() + 5_000).toISOString(),
            keysToRemove: ["cloudflare_worker_email_url"],
          },
        },
        sms: {
          ...baseStatus.sms,
          state: "replacement_ready",
          uiState: "tested_ready",
          hasLegacyDb: true,
          legacyDbKeys: ["twilio_account_sid"],
          replacementReady: true,
          keysToRemove: ["twilio_account_sid"],
          unlock: {
            confirmationToken: "tok-sms",
            testedProvider: "apprise_sms",
            expiresAt: new Date(Date.now() + 12_000).toISOString(),
            keysToRemove: ["twilio_account_sid"],
          },
        },
      });

      render(
        <LegacyTransportMigration
          legacyStatus={dualUnlocked}
          onStatusChange={onStatusChange}
          onRefreshStatus={onRefreshStatus}
          defaultEmailRecipient="admin@example.com"
        />
      );

      expect(screen.getAllByText("Test verified — ready to clear")).toHaveLength(2);
      expect(screen.getAllByRole("button", { name: "Clear legacy settings" })).toHaveLength(2);

      // First expiration fires for email; refresh fails and returns unchanged props.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_100);
      });

      expect(onRefreshStatus).toHaveBeenCalledTimes(1);
      expect(screen.getAllByText("Test verified — ready to clear")).toHaveLength(1);
      expect(screen.getAllByRole("button", { name: "Clear legacy settings" })).toHaveLength(1);
      expect(screen.getByText("Ready to test")).toBeTruthy();

      // Second expiration timer must still be scheduled for SMS without parent rerendering.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(7_100);
      });

      expect(onRefreshStatus).toHaveBeenCalledTimes(2);
      expect(screen.queryByText("Test verified — ready to clear")).toBeNull();
      expect(screen.queryByRole("button", { name: "Clear legacy settings" })).toBeNull();
      expect(screen.getAllByText("Ready to test")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves parent clear success across panel unmount and clears it on a later remediation failure", async () => {
    const baseStatus = makeStatus();
    const smsOnlyPending = makeStatus({
      hasAnyNotice: true,
      sms: {
        ...baseStatus.sms,
        state: "replacement_ready",
        uiState: "replacement_ready",
        hasLegacyDb: true,
        legacyDbKeys: ["twilio_account_sid"],
        replacementReady: true,
        keysToRemove: ["twilio_account_sid"],
        effectiveProvider: "apprise",
        providerSource: "database",
      },
    });
    const emailUnlockedSmsPending = makeStatus({
      hasAnyNotice: true,
      email: {
        ...baseStatus.email,
        state: "replacement_ready",
        uiState: "tested_ready",
        hasLegacyDb: true,
        legacyDbKeys: ["cloudflare_worker_email_url"],
        keysToRemove: ["cloudflare_worker_email_url"],
        unlock: {
          confirmationToken: "tok-e",
          testedProvider: "smtp",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          keysToRemove: ["cloudflare_worker_email_url"],
        },
      },
      sms: smsOnlyPending.sms,
    });

    mocks.clearAction.mockResolvedValueOnce({
      ok: true,
      channel: "email",
      removedKeys: ["cloudflare_worker_email_url"],
      status: smsOnlyPending,
    });
    mocks.testAction.mockResolvedValueOnce({
      ok: false,
      error: "Gateway test failed",
    });

    function ParentHarness() {
      const [status, setStatus] = useState(emailUnlockedSmsPending);
      const [clearBanner, setClearBanner] = useState<string | null>(null);
      return (
        <div>
          {clearBanner ? (
            <div data-testid="parent-clear-banner" role="status">
              {clearBanner}
            </div>
          ) : null}
          {status.hasAnyNotice ? (
            <LegacyTransportMigration
              legacyStatus={status}
              onStatusChange={setStatus}
              onClearSuccess={setClearBanner}
              defaultEmailRecipient="admin@example.com"
            />
          ) : null}
        </div>
      );
    }

    render(<ParentHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Clear legacy settings" }));
    fireEvent.click(await screen.findByRole("button", { name: "Clear keys" }));

    const banner = await screen.findByTestId("parent-clear-banner");
    expect(banner.textContent).toContain("cloudflare_worker_email_url");

    // Triggering SMS remediation (even failing validation/test) clears the old email success banner.
    const smsInput = screen.getByPlaceholderText("+15551234567");
    fireEvent.change(smsInput, { target: { value: "+15550001111" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify replacement" }));

    await waitFor(() => {
      expect(screen.queryByTestId("parent-clear-banner")).toBeNull();
    });
    expect(await screen.findByText("Gateway test failed")).toBeTruthy();

    // Completing SMS cleanup into clean state unmounts the panel while preserving parent success feedback.
    const smsUnlocked = makeStatus({
      hasAnyNotice: true,
      sms: {
        ...smsOnlyPending.sms,
        uiState: "tested_ready",
        unlock: {
          confirmationToken: "tok-s",
          testedProvider: "apprise",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          keysToRemove: ["twilio_account_sid"],
        },
      },
    });
    const allClean = makeStatus();
    mocks.testAction.mockResolvedValueOnce({
      ok: true,
      channel: "sms",
      testedProvider: "apprise",
      status: smsUnlocked,
    });
    mocks.clearAction.mockResolvedValueOnce({
      ok: true,
      channel: "sms",
      removedKeys: ["twilio_account_sid"],
      status: allClean,
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify replacement" }));
    fireEvent.click(await screen.findByRole("button", { name: "Clear legacy settings" }));
    fireEvent.click(await screen.findByRole("button", { name: "Clear keys" }));

    const finalBanner = await screen.findByTestId("parent-clear-banner");
    expect(finalBanner.textContent).toContain("twilio_account_sid");
    expect(
      screen.queryByRole("heading", { name: "Legacy transport migration and cleanup" })
    ).toBeNull();
  });
});
