"use client";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";

import { APP_SHELL } from "@/lib/theme";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { Button, buttonProps } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/Feedback";
import { APP_SHELL_THEME as T } from "@/lib/theme";
import type { SafeLegacyNotificationStatus } from "@/lib/legacy-notification-config";
import type { SavedCodeStatus } from "@/lib/recovery/saved-codes";
import type { AdminStats } from "./types";

export function OverviewTab({
  initialStats,
  legacyStatus,
  recoveryArmed,
  recoveryCodes,
  onOpenNotifications,
}: {
  initialStats: AdminStats;
  legacyStatus?: SafeLegacyNotificationStatus;
  recoveryArmed?: boolean;
  recoveryCodes?: SavedCodeStatus;
  onOpenNotifications?: () => void;
}) {
  const tr = useTranslations("Ui.Admin");
  const format = useFormatter();
  const hasRetiredSelected =
    legacyStatus?.email.state === "retired_selected" ||
    legacyStatus?.sms.state === "retired_selected" ||
    legacyStatus?.email.state === "replacement_missing" ||
    legacyStatus?.sms.state === "replacement_missing";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "32px" }}>
      {recoveryArmed && (
        <InlineAlert theme={T} tone="warning" style={{ marginBottom: 0 }}>
          <strong>{tr("RecoveryNotice.title")}</strong>
          <div>{tr("RecoveryNotice.body")}</div>
        </InlineAlert>
      )}
      {recoveryCodes?.lastUsedAt && (
        <InlineAlert theme={T} tone="warning" style={{ marginBottom: 0 }}>
          <strong>{tr("RecoveryCodes.usedTitle")}</strong>
          <div>
            {tr("RecoveryCodes.used", {
              date: format.dateTime(recoveryCodes.lastUsedAt, {
                dateStyle: "medium",
                timeStyle: "short",
              }),
            })}
          </div>
        </InlineAlert>
      )}
      {recoveryCodes && (
        <InlineAlert theme={T} tone="info" style={{ marginBottom: 0 }}>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "12px",
            }}
          >
            <div>
              <strong>{tr("RecoveryCodes.title")}</strong>
              <div>
                {recoveryCodes.remaining > 0
                  ? tr("RecoveryCodes.remaining", {
                      remaining: recoveryCodes.remaining,
                      total: recoveryCodes.total,
                    })
                  : tr("RecoveryCodes.none")}
              </div>
              {recoveryCodes.admins > 1 && (
                <div>
                  {tr("RecoveryCodes.covered", {
                    covered: recoveryCodes.covered,
                    admins: recoveryCodes.admins,
                  })}
                </div>
              )}
            </div>
            <Link href="/profile#recovery-codes" {...buttonProps(T, { variant: "secondary" })}>
              {tr("RecoveryCodes.manage")}
            </Link>
          </div>
        </InlineAlert>
      )}
      {legacyStatus?.hasAnyNotice && (
        <InlineAlert
          theme={T}
          tone={hasRetiredSelected ? "warning" : "info"}
          style={{ marginBottom: 0 }}
        >
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "12px",
            }}
          >
            <div>
              <strong>{tr("LegacyCleanup.overviewTitle")}</strong>
              <div>
                {hasRetiredSelected
                  ? tr("LegacyCleanup.overviewRetiredSelected")
                  : tr("LegacyCleanup.overviewPendingCleanup")}
              </div>
            </div>
            {onOpenNotifications && (
              <Button theme={T} variant="secondary" type="button" onClick={onOpenNotifications}>
                {tr("LegacyCleanup.overviewButton")}
              </Button>
            )}
          </div>
        </InlineAlert>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
        {[
          {
            label: tr("totalUsers"),
            val: initialStats.totalUsers,
            glow: "rgba(168, 85, 247, 0.4)",
            emoji: "👥",
          },
          {
            label: tr("totalEvents"),
            val: initialStats.totalEvents,
            glow: "rgba(236, 72, 153, 0.4)",
            emoji: "🎈",
          },
          {
            label: tr("totalRsvps"),
            val: initialStats.totalRsvps,
            glow: "rgba(16, 185, 129, 0.4)",
            emoji: "✓",
          },
          {
            label: tr("guestCheckIns"),
            val: initialStats.totalCheckIns,
            glow: "rgba(14, 165, 233, 0.4)",
            emoji: "📍",
          },
        ].map((card, idx) => (
          <div
            key={idx}
            style={{
              ...appCardStyle,
              padding: "24px",
              position: "relative",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                position: "absolute",
                right: "-20px",
                bottom: "-20px",
                fontSize: "80px",
                opacity: 0.05,
                userSelect: "none",
              }}
            >
              {card.emoji}
            </div>
            <div
              style={{
                color: APP_SHELL.textSecondary,
                fontSize: "14px",
                fontWeight: 600,
              }}
            >
              {card.label}
            </div>
            <div
              style={{
                color: APP_SHELL.textPrimary,
                fontSize: "40px",
                fontWeight: 800,
                marginTop: "12px",
              }}
            >
              {card.val}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
