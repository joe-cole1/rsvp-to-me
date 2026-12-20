"use client";
import { useTranslations } from "next-intl";

import { useState, useEffect, type ReactNode } from "react";
import type { AdminPage } from "@/lib/admin-pagination";
import { useRouter, useSearchParams } from "next/navigation";
import { Menu } from "lucide-react";
import { APP_SHELL_THEME as T } from "@/lib/theme";
import { Button } from "@/components/ui/Button";
import { InlineAlert, Toast } from "@/components/ui/Feedback";
import { useAdminAction } from "./tabs/useAdminAction";
import { useDeliveryChange } from "./tabs/useDeliveryChange";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { AppShell } from "@/components/ui/AppShell";
import { getLegacyNotificationStatusAction } from "@/app/actions/legacy-cleanup";
import type { SafeLegacyNotificationStatus } from "@/lib/legacy-notification-config";
import { LegacyTransportMigration } from "./tabs/LegacyTransportMigration";
import { AdminMobileDrawer } from "./tabs/AdminMobileDrawer";
import { useAdminTabMeta } from "./tabs/AdminNavItems";
import { AdminSidebar } from "./tabs/AdminSidebar";
import { BackupsTab } from "./tabs/BackupsTab";
import { DefaultsTab } from "./tabs/DefaultsTab";
import { SignInSettingsTab } from "./tabs/SignInSettingsTab";
import { appriseAvailabilityAction } from "@/app/actions/admin/delivery";
import { GatewaySettings } from "./tabs/GatewaySettings";
import { EmailTab, useEmailSettings } from "./tabs/EmailTab";
import { EventsTab } from "./tabs/EventsTab";
import { InvitesTab } from "./tabs/InvitesTab";
import { KeepAliveTab } from "./tabs/KeepAliveTab";
import { OverviewTab } from "./tabs/OverviewTab";
import type { SavedCodeStatus } from "@/lib/recovery/saved-codes";
import { NotificationsTab } from "./tabs/NotificationsTab";
import { SmsTab } from "./tabs/SmsTab";
import { ThemesTab } from "./tabs/ThemesTab";
import { UsersTab } from "./tabs/UsersTab";
import {
  ADMIN_TABS,
  type AdminEvent,
  type AdminFeedback,
  type AdminInviteCode,
  type AdminStats,
  type AdminThemePreset,
  type AdminUser,
  type BackupConfig,
  type BackupFile,
  type TabId,
} from "./tabs/types";

interface AdminClientProps {
  initialStats: AdminStats;
  initialUsers: AdminPage<AdminUser>;
  initialEvents: AdminPage<AdminEvent>;
  initialInviteCodes: AdminInviteCode[];
  initialConfig: Record<string, string>;
  initialBackupConfig: BackupConfig;
  initialBackups: BackupFile[];
  initialThemePresets: AdminThemePreset[];
  initialLegacyStatus?: SafeLegacyNotificationStatus;
  /** ADMIN_RECOVERY is on: the app writes a recovery code to its logs at every start. */
  recoveryArmed?: boolean;
  recoveryCodes?: SavedCodeStatus;
  /** The server-rendered guides, sent only while the URL names the documentation tab. */
  documentation?: ReactNode;
  sessionUser: {
    id: string;
    name: string | null;
    email: string | null;
    role: "GUEST" | "HOST" | "ADMIN";
    avatarUrl: string | null;
  } | null;
}

export default function AdminClient({
  initialStats,
  initialUsers,
  initialEvents,
  initialInviteCodes,
  initialConfig,
  initialBackupConfig,
  initialBackups,
  initialThemePresets,
  initialLegacyStatus,
  recoveryArmed,
  recoveryCodes,
  documentation,
  sessionUser,
}: AdminClientProps) {
  const tr = useTranslations("Ui.Admin");
  const tabMeta = useAdminTabMeta();
  const { confirm, dialog: confirmDialog } = useConfirm(T);
  const saveDelivery = useDeliveryChange(confirm);

  const router = useRouter();
  const searchParams = useSearchParams();
  const [activeTab, setActiveTab] = useState<TabId>("overview");

  const [config, setConfig] = useState(initialConfig);
  const [legacyStatus, setLegacyStatus] = useState(initialLegacyStatus);
  const [legacyClearMessage, setLegacyClearMessage] = useState<string | null>(null);

  const refreshLegacyStatus = async () => {
    try {
      setLegacyStatus(await getLegacyNotificationStatusAction());
    } catch {
      // Preserve last known status if background refresh fails.
    }
  };

  const [feedback, setFeedback] = useState<AdminFeedback | null>(null);

  useEffect(() => {
    if (feedback && feedback.type !== "warning") {
      const timer = setTimeout(() => setFeedback(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [feedback]);

  // Sync active tab from URL query param (?tab=backups)
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const legacy = searchParams.get("tab");
    const tab = (legacy === "email" || legacy === "sms" ? "notifications" : legacy) as TabId | null;
    if (tab && ADMIN_TABS.includes(tab)) {
      setActiveTab(tab);
    }
  }, [searchParams]);
  /* eslint-enable react-hooks/set-state-in-effect */

  function handleTabChange(id: TabId) {
    setActiveTab(id);
    router.replace(`/admin?tab=${id}`, { scroll: false });
  }

  const deliveryAction = useAdminAction(setFeedback);
  const email = useEmailSettings({
    config,
    setConfig,
    saveDelivery,
    refreshLegacyStatus,
    setFeedback,
    action: deliveryAction,
    testRecipient: sessionUser?.email,
  });
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  // Other tabs' renders omit the guides; keep the last ones so only a first visit waits.
  const [guides, setGuides] = useState(documentation);
  if (documentation && documentation !== guides) setGuides(documentation);

  useEffect(() => {
    if (activeTab !== "notifications") return;
    let active = true;
    void appriseAvailabilityAction()
      .then((patch) => {
        if (active) setConfig((old) => ({ ...old, ...patch }));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [activeTab, config.apprise_api_url, config.apprise_api_auth]);
  return (
    <AppShell>
      <div
        style={{
          maxWidth: "1200px",
          margin: "40px auto",
          padding: "0 20px",
          boxSizing: "border-box",
        }}
      >
        {/* Banner */}
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            gap: "16px",
            marginBottom: "32px",
          }}
        >
          {/* Hamburger trigger for the mobile drawer — sidebar is hidden below lg */}
          {/* The wrapper carries lg:hidden: the button's inline display would override it. */}
          <div className="lg:hidden" style={{ flexShrink: 0, marginTop: "4px" }}>
            <Button
              theme={T}
              variant="icon"
              type="button"
              aria-label={tr("openAdminNavigation")}
              onClick={() => setIsDrawerOpen(true)}
            >
              <Menu size={20} aria-hidden="true" />
            </Button>
          </div>
          <div>
            {/* Plain text: gradient-clipped text turned emoji into blank boxes (#812). */}
            <h1 style={{ fontSize: "28px", fontWeight: 800, color: T.textPrimary }}>
              {tabMeta[activeTab].title}
            </h1>
            <p style={{ color: T.textSecondary, fontSize: "14px", marginTop: "4px" }}>
              {tabMeta[activeTab].description}
            </p>
          </div>
        </div>

        {confirmDialog}
        <Toast
          theme={T}
          toast={feedback && { tone: feedback.type, message: feedback.message }}
          onDismiss={() => setFeedback(null)}
        />

        {/* Content Layout */}
        <div className="flex flex-col lg:flex-row gap-8 lg:gap-10">
          {/* Sidebar Tabs */}
          <AdminSidebar
            activeTab={activeTab}
            handleTabChange={handleTabChange}
            setFeedback={setFeedback}
          />

          {/* Tab Content Panels */}
          <div className="flex-1 min-w-0">
            {/* PANEL: OVERVIEW */}
            {activeTab === "overview" && (
              <OverviewTab
                initialStats={initialStats}
                legacyStatus={legacyStatus}
                recoveryArmed={recoveryArmed}
                recoveryCodes={recoveryCodes}
                onOpenNotifications={() => handleTabChange("notifications")}
              />
            )}
            {activeTab === "signin" && <SignInSettingsTab />}

            {/* PANEL: USERS */}
            <KeepAliveTab active={activeTab === "users"}>
              <UsersTab
                initialUsers={initialUsers}
                sessionUserId={sessionUser?.id}
                confirm={confirm}
                setFeedback={setFeedback}
              />
            </KeepAliveTab>

            {/* PANEL: EVENTS */}
            <KeepAliveTab active={activeTab === "events"}>
              <EventsTab
                initialEvents={initialEvents}
                confirm={confirm}
                setFeedback={setFeedback}
              />
            </KeepAliveTab>

            {activeTab === "defaults" && (
              <DefaultsTab
                defaultLocale={config.default_locale}
                onSaved={(locale) => setConfig((prev) => ({ ...prev, default_locale: locale }))}
              />
            )}

            {/* PANEL: HOST SETTINGS */}
            <KeepAliveTab active={activeTab === "invites"}>
              <InvitesTab
                config={config}
                setConfig={setConfig}
                initialInviteCodes={initialInviteCodes}
                setFeedback={setFeedback}
              />
            </KeepAliveTab>

            {activeTab === "notifications" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
                {legacyClearMessage && (
                  <InlineAlert theme={T} tone="success" style={{ marginBottom: 0 }}>
                    {legacyClearMessage}
                  </InlineAlert>
                )}

                {legacyStatus?.hasAnyNotice && (
                  <LegacyTransportMigration
                    legacyStatus={legacyStatus}
                    onStatusChange={setLegacyStatus}
                    onRefreshStatus={refreshLegacyStatus}
                    onClearSuccess={setLegacyClearMessage}
                    defaultEmailRecipient={sessionUser?.email ?? ""}
                  />
                )}

                <NotificationsTab
                  config={config}
                  onConfigChange={(patch) => {
                    setConfig((prev) => ({ ...prev, ...patch }));
                    void refreshLegacyStatus();
                  }}
                  gatewayCards={
                    <>
                      <GatewaySettings
                        config={config}
                        changed={(patch) => {
                          setConfig((old) => ({ ...old, ...patch }));
                          void refreshLegacyStatus();
                        }}
                      />

                      <EmailTab config={config} email={email} />

                      <SmsTab
                        config={config}
                        setConfig={setConfig}
                        saveDelivery={saveDelivery}
                        action={deliveryAction}
                        setFeedback={setFeedback}
                      />
                    </>
                  }
                  personalCard={
                    <GatewaySettings
                      personal
                      config={config}
                      changed={(patch) => setConfig((old) => ({ ...old, ...patch }))}
                    />
                  }
                />
              </div>
            )}

            {/* PANEL: BACKUPS */}
            <KeepAliveTab active={activeTab === "backups"}>
              <BackupsTab
                initialConfig={initialBackupConfig}
                initialBackups={initialBackups}
                confirm={confirm}
                setFeedback={setFeedback}
              />
            </KeepAliveTab>

            {/* PANEL: THEME PRESETS */}
            <KeepAliveTab active={activeTab === "themes"}>
              <ThemesTab
                initialThemePresets={initialThemePresets}
                confirm={confirm}
                setFeedback={setFeedback}
              />
            </KeepAliveTab>

            {/* PANEL: DOCUMENTATION. Opening the tab changes the URL, which brings the guides. */}
            {activeTab === "docs" &&
              (guides ?? (
                <p role="status" style={{ color: T.textSecondary, fontSize: "14px" }}>
                  {tr("loadingList")}
                </p>
              ))}
          </div>
          {/* Sliding Drawer for Mobile/Tablet */}
          <AdminMobileDrawer
            isDrawerOpen={isDrawerOpen}
            setIsDrawerOpen={setIsDrawerOpen}
            activeTab={activeTab}
            handleTabChange={handleTabChange}
            setFeedback={setFeedback}
          />
        </div>
      </div>
    </AppShell>
  );
}
