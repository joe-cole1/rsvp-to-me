import { getEditorIconSummaries } from "@/lib/editor-icon-summaries";
import { getInstallationLocale } from "@/i18n/installation";
import { getRequestTranslator } from "@/i18n/server";
import { notFound, redirect } from "next/navigation";
import type { Metadata } from "next";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/session-user";
import { SettingsPage } from "@/components/event/SettingsPage";
import { getActiveThemePresets } from "@/app/actions/event";
import { getChannelConfig } from "@/lib/config";
import { CUSTOM_EFFECT_ID } from "@/lib/effects";

/**
 * The event, the organizers who may edit it, and everything the editor shows. Keep
 * this one read, so a co-host removed meanwhile never receives newer answers.
 */
function getSettingsEvent(slug: string) {
  return db.event.findUnique({
    where: { slug },
    include: {
      theme: true,
      host: { select: { id: true, name: true, email: true } },
      coHosts: {
        include: { user: { select: { id: true, name: true, email: true } } },
        orderBy: { id: "asc" },
      },
      coHostInvitations: {
        select: { id: true, email: true, expiresAt: true },
        orderBy: { createdAt: "asc" },
      },
      rsvpFields: {
        orderBy: { order: "asc" },
        include: { _count: { select: { answers: true, questionnaireAnswers: true } } },
      },
      questionnaireSubmissions: {
        orderBy: { createdAt: "asc" },
        include: { answers: { select: { rsvpFieldId: true, value: true } } },
      },
      rsvps: {
        where: { responded: true, answers: { some: {} } },
        orderBy: { updatedAt: "asc" },
        select: {
          id: true,
          guestName: true,
          updatedAt: true,
          answers: { select: { rsvpFieldId: true, value: true } },
        },
      },
      _count: {
        select: { rsvps: true, invitations: true },
      },
      potluckItems: {
        include: {
          claims: { orderBy: { createdAt: "asc" } },
        },
        orderBy: { createdAt: "asc" },
      },
      polls: {
        orderBy: { createdAt: "asc" },
        include: {
          options: {
            orderBy: { createdAt: "asc" },
            include: {
              votes: {
                select: {
                  id: true,
                  voterName: true,
                  createdAt: true,
                },
              },
            },
          },
        },
      },
    },
  });
}

function isSettingsOrganizer(
  event: { hostId: string; coHosts: { userId: string }[] },
  sessionUser: { id: string; role: string } | null
) {
  if (!sessionUser) return false;
  return (
    event.hostId === sessionUser.id ||
    event.coHosts.some((ch) => ch.userId === sessionUser.id) ||
    sessionUser.role === "ADMIN"
  );
}

export async function generateMetadata(props: PageProps<"/e/[slug]/settings">): Promise<Metadata> {
  const { slug } = await props.params;
  const [sessionUser, event] = await Promise.all([
    getSessionUser(),
    db.event.findUnique({
      where: { slug },
      select: { title: true, hostId: true, status: true, coHosts: { select: { userId: true } } },
    }),
  ]);
  if (!event || !isSettingsOrganizer(event, sessionUser)) return {};
  const translate = await getRequestTranslator();
  return { title: translate("Ui.Event.SettingsRoute.metadata", { title: event.title }) };
}

export default async function EventSettingsRoute(props: PageProps<"/e/[slug]/settings">) {
  const { slug } = await props.params;

  const sessionUser = await getSessionUser();
  if (!sessionUser) redirect(`/auth/sign-in?next=/e/${slug}/settings`);

  const event = await getSettingsEvent(slug);

  if (!event) notFound();

  // Owners, co-hosts and moderating admins. The stored role decides — never a URL flag —
  // matching the settings actions' assertHost/assertHostOrCohost guards. Admins get the
  // co-host view: owner-only controls (danger zone, co-host management) stay hidden.
  const isOwner = event.hostId === sessionUser.id;
  const isCohost = event.coHosts.some((ch) => ch.userId === sessionUser.id);
  const isAdminModerating = sessionUser.role === "ADMIN" && !isOwner && !isCohost;
  if (!isOwner && !isCohost && !isAdminModerating) {
    if (event.status === "DRAFT") notFound();
    redirect(`/e/${slug}`);
  }

  // #825: seed labels for only the stored mixture's icons (never the catalog).
  const storedIconIds =
    event.theme?.effectId === CUSTOM_EFFECT_ID ? (event.theme.effectIconIds ?? []) : [];
  const [themePresets, channelConfig, siteLocale] = await Promise.all([
    getActiveThemePresets(),
    getChannelConfig(),
    getInstallationLocale(),
  ]);

  // Preset default mixtures load into the editor, so their labels are seeded too.
  const initialLibraryIcons = await getEditorIconSummaries(storedIconIds, themePresets);

  const {
    passwordHash,
    _count: counts,
    rsvps,
    questionnaireSubmissions,
    rsvpFields,
    ...eventForEditor
  } = event;
  const questionnaireResponses = [
    ...questionnaireSubmissions.map((sub) => ({
      id: `sub:${sub.id}`,
      respondentName: sub.respondentName,
      submittedAt: sub.updatedAt.toISOString(),
      source: "standalone" as const,
      answers: Object.fromEntries(sub.answers.map((a) => [a.rsvpFieldId, a.value])),
    })),
    ...rsvps.map((r) => ({
      id: `rsvp:${r.id}`,
      respondentName: r.guestName,
      submittedAt: r.updatedAt.toISOString(),
      source: "rsvp" as const,
      answers: Object.fromEntries(r.answers.map((a) => [a.rsvpFieldId, a.value])),
    })),
  ];

  const settingsEvent = {
    ...eventForEditor,
    hasPassword: Boolean(passwordHash),
    // #953: a question's type is locked once anyone has answered it.
    rsvpFields: rsvpFields.map(({ _count, ...field }) => ({
      ...field,
      hasAnswers: _count.answers + _count.questionnaireAnswers > 0,
    })),
    existingRsvpCount: counts.rsvps + counts.invitations,
    // #954: the event's RSVPs, dormant while Collect RSVPs is off; the panel
    // offers to erase them only then (the switch may change on this page).
    dormantRsvpCount: counts.rsvps,
    questionnaireResponses,
  };

  return (
    <SettingsPage
      event={settingsEvent as Parameters<typeof SettingsPage>[0]["event"]}
      isOwner={isOwner}
      adminModerating={isAdminModerating}
      themePresets={themePresets}
      sessionUser={sessionUser}
      channelConfig={channelConfig}
      initialLibraryIcons={initialLibraryIcons}
      siteLocale={siteLocale}
    />
  );
}
