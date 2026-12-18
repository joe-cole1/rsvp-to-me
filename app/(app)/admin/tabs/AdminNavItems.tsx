"use client";
import type { CSSProperties } from "react";
import { useTranslations } from "next-intl";
import { APP_SHELL_THEME } from "@/lib/theme";
import { NavItem } from "@/components/ui/NavItem";
import { ADMIN_TABS, type TabId } from "./types";

/** Every tab's title and description: the page banner, sidebar and mobile drawer share them. */
export function useAdminTabMeta(): Record<TabId, { title: string; description: string }> {
  const tr = useTranslations("Ui.Admin");
  const signIn = useTranslations("Ui.ProviderSettings");
  return {
    overview: {
      title: tr("overview2"),
      description: tr("aSnapshotOfUsersEventsAndRsvpsAcrossYour"),
    },
    users: {
      title: tr("userManagement"),
      description: tr("viewSearchAndManageAllRegisteredUsersAdjustRoles"),
    },
    events: {
      title: tr("eventModeration"),
      description: tr("reviewAndModerateActiveEventsDeleteEventsThatViolate"),
    },
    defaults: {
      title: tr("defaults"),
      description: tr("defaultsDescription"),
    },
    invites: {
      title: tr("hostSettings"),
      description: tr("controlHowNewHostsAccessThePlatformViaInvite"),
    },
    signin: { title: signIn("title"), description: signIn("description") },
    notifications: {
      title: tr("notificationsSettings"),
      description: tr("Notifications.appriseDescription"),
    },
    themes: {
      title: tr("themePresets2"),
      description: tr("manageThePresetThemesHostsCanPickFromIn"),
    },
    backups: {
      title: tr("databaseBackups"),
      description: tr("scheduleAutomatedBackupsAndManageYourDatabaseSnapshotHistory"),
    },
    docs: {
      title: tr("documentation"),
      description: tr("setupConfigurationAndOperationsGuidesForSelfHostingRsvp"),
    },
  };
}

export function AdminNavItems({
  activeTab,
  onSelect,
  itemStyle,
}: {
  activeTab: TabId;
  onSelect: (id: TabId) => void;
  itemStyle?: CSSProperties;
}) {
  const meta = useAdminTabMeta();
  return ADMIN_TABS.map((id) => (
    <NavItem
      key={id}
      theme={APP_SHELL_THEME}
      active={activeTab === id}
      onClick={() => onSelect(id)}
      style={itemStyle}
    >
      {meta[id].title}
    </NavItem>
  ));
}
