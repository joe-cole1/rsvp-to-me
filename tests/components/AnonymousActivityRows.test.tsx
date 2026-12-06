// @vitest-environment jsdom
// #980: anonymous poll write-ins reach both feeds with `actorName: null`.
// Each feed must show the row's detail without a name, a "null", or a crash.
import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import english from "@/messages/en-US.json";
import { resolveTheme } from "@/lib/theme";
import { CaptchaProvider } from "@/components/ui/CaptchaProvider";
import type { EventData } from "@/components/event/event-page/types";

vi.mock("@/app/actions/notifications", () => ({
  getNotificationManagement: vi.fn().mockResolvedValue({ success: false, error: "ok" }),
  saveNotificationPreferences: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock("@/app/actions/event", () => ({
  addComment: vi.fn(),
  deleteComment: vi.fn(),
  addEventUpdate: vi.fn(),
  deleteEventUpdate: vi.fn(),
  claimPotluckItem: vi.fn(),
  unclaimPotluckItem: vi.fn(),
  deleteActivityEvent: vi.fn(),
  castVote: vi.fn(),
  addPollOption: vi.fn(),
  submitQuestionnaireResponse: vi.fn(),
  saveEventField: vi.fn(),
  saveEventSettings: vi.fn(),
}));

import { EventPage } from "@/components/event/EventPage";
import { DashboardClient } from "@/components/dashboard/DashboardClient";

const theme = resolveTheme("DARK", "#7c3aed", "#1e40af", "#a855f7");
const createdAt = new Date();
const ANONYMOUS_DETAIL = 'added a new option "Tacos" to the poll';
const NAMED_DETAIL = 'voted for "Yes" in the poll "Lunch?"';

function Providers({ children }: { children: ReactNode }) {
  return (
    <NextIntlClientProvider locale="en-US" messages={english}>
      <CaptchaProvider siteKey={null}>{children}</CaptchaProvider>
    </NextIntlClientProvider>
  );
}

function makeEvent(): EventData {
  return {
    id: "evt-980",
    slug: "lunch",
    title: "Lunch",
    description: null,
    startAt: new Date("2030-08-15T18:00:00Z"),
    endAt: null,
    timezone: "America/New_York",
    locationType: "PHYSICAL",
    locationName: null,
    locationAddress: null,
    virtualUrl: null,
    rsvpEnabled: true,
    commentsEnabled: true,
    plusOneAllowed: false,
    plusOneMax: 0,
    plusOneNamesRequired: false,
    guestSharingEnabled: true,
    guestsCanInvite: false,
    approvalRequired: false,
    maybeEnabled: true,
    questionnaireEnabled: false,
    showTimestamps: true,
    guestListVis: "ALL",
    visibility: "PUBLIC",
    hostDisplayName: null,
    allowEditAfterDeadline: false,
    host: { id: "host-1", name: "Alex", email: "alex@test.local", avatarUrl: null },
    coHosts: [],
    theme: null,
    infoSections: [],
    rsvps: [],
    comments: [],
    rsvpFields: [],
    updates: [],
    potluckItems: [],
    rsvpDeadline: null,
    pendingRsvps: [],
    activityEvents: [
      {
        id: "a-anon",
        type: "poll_option_add",
        actorName: null,
        detail: ANONYMOUS_DETAIL,
        createdAt,
      },
      { id: "a-named", type: "poll_vote", actorName: "Sam", detail: NAMED_DETAIL, createdAt },
    ],
    polls: [],
  };
}

describe("#980 activity rows without an actor", () => {
  it("event page feed shows the detail alone, and keeps names on other rows", () => {
    render(<EventPage event={makeEvent()} isHost={false} theme={theme} />, { wrapper: Providers });
    const anonymous = screen.getByText(ANONYMOUS_DETAIL, { exact: false }).closest("div")!;
    expect(anonymous.textContent).not.toMatch(/null|undefined/);
    expect(within(anonymous).queryByText("Sam")).not.toBeInTheDocument();
    const named = screen.getByText(NAMED_DETAIL, { exact: false }).closest("div")!;
    expect(within(named).getByText("Sam")).toBeInTheDocument();
  });

  it("dashboard feed shows the detail under a generic avatar", () => {
    render(
      <DashboardClient
        initialEvents={[]}
        initialInvites={[]}
        recentActivities={[
          {
            id: "a-anon",
            eventId: "evt-980",
            type: "poll_option_add",
            actorName: null,
            detail: ANONYMOUS_DETAIL,
            createdAt,
            event: { title: "Lunch", slug: "lunch" },
          },
        ]}
        userName="Sam"
        userRole="GUEST"
        openRegistration={false}
      />,
      { wrapper: Providers }
    );
    const detail = screen.getByText(ANONYMOUS_DETAIL);
    const row = detail.parentElement!.parentElement!;
    expect(row.textContent).not.toMatch(/null|undefined/);
    // The avatar falls back to the initials of the generic "Someone" label.
    expect(within(row).getByText("SO")).toBeInTheDocument();
  });
});
