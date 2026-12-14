import { getRequestTranslator, getRequestLocale } from "@/i18n/server";
import { redirect } from "next/navigation";
import {
  getAdminStats,
  getAdminUsers,
  getAdminEvents,
  getInviteCodes,
  getSystemConfig,
  getBackupConfig,
  listBackupsAction,
  getThemePresets,
} from "@/app/actions/admin";
import { getLegacyNotificationStatusAction } from "@/app/actions/legacy-cleanup";
import AdminClient from "./AdminClient";
import { getSessionUser } from "@/lib/session-user";
import { loadDocs } from "@/lib/docs";

export async function generateMetadata() {
  const tr = await getRequestTranslator();
  return { title: tr("Ui.Admin.metadataTitle"), description: tr("Ui.Admin.metadataDescription") };
}

export default async function AdminPage() {
  const sessionUser = await getSessionUser();
  if (!sessionUser || sessionUser.role !== "ADMIN") redirect("/dashboard");

  const [
    stats,
    users,
    events,
    inviteCodes,
    systemConfig,
    backupConfig,
    backupsList,
    themePresets,
    legacyStatus,
    docs,
  ] = await Promise.all([
    getAdminStats(),
    getAdminUsers("", 1, { status: "ACTIVE" }),
    getAdminEvents(),
    getInviteCodes(),
    getSystemConfig(),
    getBackupConfig(),
    listBackupsAction(),
    getThemePresets(),
    getLegacyNotificationStatusAction(),
    loadDocs("admin", await getRequestLocale()),
  ]);

  return (
    <AdminClient
      initialStats={stats}
      initialUsers={users}
      initialEvents={events}
      initialInviteCodes={inviteCodes}
      initialConfig={systemConfig}
      initialBackupConfig={backupConfig}
      initialBackups={backupsList}
      initialThemePresets={themePresets}
      initialLegacyStatus={legacyStatus}
      initialDocs={docs}
      sessionUser={{
        id: sessionUser.id,
        name: sessionUser.name,
        email: sessionUser.email,
        role: sessionUser.role,
        avatarUrl: sessionUser.avatarUrl,
      }}
    />
  );
}
