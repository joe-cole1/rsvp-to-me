import { claimInvite, availableClaims } from "@/app/actions/event/dashboard";
import { Button } from "@/components/ui/Button";
import { APP_SHELL_THEME } from "@/lib/theme";
import { getRequestTranslator } from "@/i18n/server";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getDashboardEvents, getDashboardActivity, getDashboardInvites } from "@/app/actions/event";
import { isOpenRegistrationActive } from "@/lib/auth";
import { DashboardClient } from "@/components/dashboard/DashboardClient";
import { getSessionUser } from "@/lib/session-user";

export async function generateMetadata(): Promise<Metadata> {
  const tr = await getRequestTranslator();
  return { title: tr("Ui.Dashboard.metadataTitle") };
}

export default async function DashboardPage() {
  const sessionUser = await getSessionUser();
  if (!sessionUser) redirect("/auth/sign-in");

  const claims = await availableClaims();
  const t = await getRequestTranslator();
  const events = await getDashboardEvents();
  const invites = await getDashboardInvites();
  const openRegistration = await isOpenRegistrationActive();
  const eventIds = [...events.map((e) => e.id), ...invites.map((i) => i.id)];
  const recentActivities = await getDashboardActivity(eventIds);
  const userName = sessionUser.name || sessionUser.email.split("@")[0] || "User";

  return (
    <>
      {claims.map((id) => (
        <form key={id} action={claimInvite.bind(null, id)}>
          <Button theme={APP_SHELL_THEME} type="submit">
            {t("Ui.Login.claim")}
          </Button>
        </form>
      ))}
      <DashboardClient
        initialEvents={events}
        initialInvites={invites}
        recentActivities={recentActivities}
        userName={userName}
        userRole={sessionUser.role}
        openRegistration={openRegistration}
      />
    </>
  );
}
