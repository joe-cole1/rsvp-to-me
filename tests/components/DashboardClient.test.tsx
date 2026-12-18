import { fireEvent, render, screen, within } from "./render";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { DashboardClient } from "@/components/dashboard/DashboardClient";
import type { DashboardActivity, DashboardEvent } from "@/app/actions/event";

const event = (id: string): DashboardEvent => ({
  id,
  slug: id,
  title: `Event ${id}`,
  startAt: new Date("2099-01-01T18:00:00Z"),
  timezone: "UTC",
  status: "PUBLISHED",
  rsvpEnabled: true,
  theme: null,
  going: 2,
  maybe: 0,
  pending: 0,
  isCohost: false,
  host: { name: "Hank", email: null, avatarUrl: null },
  coHosts: [],
  commentCount: 0,
  rsvpDeadline: null,
  hostDisplayName: null,
});
const activity = (n: number, type: string, eventId = "a"): DashboardActivity => ({
  id: `activity-${n}`,
  eventId,
  type,
  actorName: "Sam",
  detail: `detail ${n}`,
  createdAt: new Date(Date.now() - n * 1000),
  event: { title: `Event ${eventId}`, slug: eventId },
});

const open = (activities: DashboardActivity[] = []) =>
  render(
    <DashboardClient
      initialEvents={[event("a"), event("b")]}
      initialInvites={[{ ...event("c"), userRsvpStatus: "GOING", userRsvpEditToken: "token-c" }]}
      recentActivities={activities}
      userName="Sam"
      userRole="HOST"
      openRegistration
    />
  );
const menu = (id: string) => screen.getByRole("button", { name: new RegExp(`Event ${id}`) });

describe("dashboard event card menu", () => {
  it("opens one menu at a time and closes it on a click outside", async () => {
    open();
    menu("a").focus();
    await userEvent.keyboard("{Enter}");
    expect(menu("a")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/e/a/settings");

    menu("c").focus();
    await userEvent.keyboard("{Enter}");
    expect(menu("a")).toHaveAttribute("aria-expanded", "false");
    const edit = screen.getByRole("link", { name: "Edit RSVP" });
    expect(edit).toHaveAttribute("href", "/e/c/rsvp?token=token-c");

    fireEvent.mouseDown(edit);
    expect(menu("c")).toHaveAttribute("aria-expanded", "true");
    fireEvent.mouseDown(document.body);
    expect(menu("c")).toHaveAttribute("aria-expanded", "false");
  });
});

describe("dashboard recent activity", () => {
  it("pages ten at a time and returns to the first page when a filter changes", async () => {
    open([
      ...Array.from({ length: 12 }, (_, n) => activity(n, "rsvp_new")),
      activity(12, "potluck_claim", "b"),
    ]);
    expect(screen.getAllByText(/^detail /)).toHaveLength(10);
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getAllByText(/^detail /).map((row) => row.textContent)).toEqual([
      "detail 10",
      "detail 11",
      "detail 12",
    ]);

    const [types, events] = screen.getAllByRole("combobox");
    await userEvent.selectOptions(types, "rsvp");
    expect(screen.getAllByText(/^detail /)).toHaveLength(10);
    expect(screen.getByText("detail 0")).toBeInTheDocument();

    await userEvent.selectOptions(types, "all");
    expect(
      within(events)
        .getAllByRole("option")
        .map((o) => o.textContent)
    ).toEqual(["All Events", "Event a", "Event b"]);
    await userEvent.selectOptions(events, "b");
    expect(screen.getAllByText(/^detail /).map((row) => row.textContent)).toEqual(["detail 12"]);
    await userEvent.selectOptions(types, "comment");
    expect(screen.queryByText(/^detail /)).not.toBeInTheDocument();
  });
});
