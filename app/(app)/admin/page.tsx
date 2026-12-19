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
import { recoveryArmed } from "@/lib/recovery/operator";
import { savedCodeStatus } from "@/lib/recovery/saved-codes";
import DocsPanel from "@/components/docs/DocsPanel";

export async function generateMetadata() {
  const tr = await getRequestTranslator();
  return { title: tr("Ui.Admin.metadataTitle"), description: tr("Ui.Admin.metadataDescription") };
}

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const sessionUser = await getSessionUser();
  if (!sessionUser || sessionUser.role !== "ADMIN") redirect("/dashboard");
  // The guides are large: render them only while their tab is open. Every tab change
  // updates ?tab= and so re-runs this page, with the administrator check above.
  const docsOpen = [(await searchParams).tab].flat()[0] === "docs";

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
    recoveryCodes,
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
    docsOpen ? loadDocs("admin", await getRequestLocale()) : null,
    savedCodeStatus(sessionUser.id),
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
      recoveryArmed={recoveryArmed()}
      recoveryCodes={recoveryCodes}
      documentation={docs && <DocsPanel docs={docs} />}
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
