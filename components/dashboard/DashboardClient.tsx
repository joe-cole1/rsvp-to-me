"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Plus, Search } from "lucide-react";
import { APP_SHELL_THEME as T } from "@/lib/theme";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { buttonStyle } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Choice";
import { Input } from "@/components/ui/Field";
import type { DashboardEvent, DashboardInvite, DashboardActivity } from "@/app/actions/event";
import { EventCard, type DashboardItem } from "./EventCard";
import { RecentActivity } from "./RecentActivity";

type EventFilter = "upcoming" | "hosting" | "invites" | "attended" | "past";

interface DashboardClientProps {
  initialEvents: DashboardEvent[];
  initialInvites: DashboardInvite[];
  recentActivities: DashboardActivity[];
  userName: string;
  userRole: "GUEST" | "HOST" | "ADMIN";
  openRegistration: boolean;
}

export function DashboardClient({
  initialEvents,
  initialInvites,
  recentActivities,
  userName,
  userRole,
  openRegistration,
}: DashboardClientProps) {
  const tr = useTranslations("Ui.Dashboard");

  const [activeFilter, setActiveFilter] = useState<EventFilter>("upcoming");
  const [searchQuery, setSearchQuery] = useState("");
  const [showSearchInput, setShowSearchInput] = useState(false);
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);

  const now = new Date();

  const hostedOrCohosted: DashboardItem[] = initialEvents.map((e) => ({ ...e, isInvite: false }));
  const guestInvites: DashboardItem[] = initialInvites.map((i) => ({ ...i, isInvite: true }));

  // Filter computations
  const upcomingItems = [
    ...hostedOrCohosted.filter((e) => new Date(e.startAt) >= now),
    ...guestInvites.filter((i) => new Date(i.startAt) >= now),
  ].sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime());

  const hostingItems = hostedOrCohosted.sort(
    (a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime()
  );

  const openInviteItems = guestInvites
    .filter((i) => new Date(i.startAt) >= now)
    .sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime());

  const attendedItems = guestInvites
    .filter(
      (i) =>
        new Date(i.startAt) < now && (i.userRsvpStatus === "GOING" || i.userRsvpStatus === "MAYBE")
    )
    .sort((a, b) => new Date(b.startAt).getTime() - new Date(a.startAt).getTime()); // newest past first

  const pastItems = [
    ...hostedOrCohosted.filter((e) => new Date(e.startAt) < now),
    ...guestInvites.filter((i) => new Date(i.startAt) < now),
  ].sort((a, b) => new Date(b.startAt).getTime() - new Date(a.startAt).getTime()); // newest past first

  // Select items based on active pill
  let displayedItems =
    activeFilter === "upcoming"
      ? upcomingItems
      : activeFilter === "hosting"
        ? hostingItems
        : activeFilter === "invites"
          ? openInviteItems
          : activeFilter === "attended"
            ? attendedItems
            : pastItems;

  // Apply search query
  if (searchQuery.trim() !== "") {
    displayedItems = displayedItems.filter((item) =>
      item.title.toLowerCase().includes(searchQuery.toLowerCase())
    );
  }

  // Counts for pills
  const counts = {
    upcoming: upcomingItems.length,
    hosting: hostingItems.length,
    invites: openInviteItems.length,
    attended: attendedItems.length,
    past: pastItems.length,
  };

  // Determine if Guest sees the + New Event card
  const showNewEventCard = userRole !== "GUEST" || openRegistration;

  // We only show + New Event card on active filters where new events belong
  const displayNewEventPlaceholder =
    showNewEventCard && (activeFilter === "upcoming" || activeFilter === "hosting");

  return (
    <div style={{ maxWidth: "1150px", margin: "0 auto", padding: "40px 24px 100px" }}>
      <style>{`
        @media (max-width: 640px) {
          .new-event-card { aspect-ratio: auto !important; padding: 20px 16px !important; }
        }
      `}</style>

      {/* 1. Header greeting */}
      <div style={{ marginBottom: "32px" }}>
        <h1
          style={{
            fontSize: "36px",
            fontWeight: 900,
            color: T.textPrimary,
            marginBottom: "8px",
            letterSpacing: "-0.03em",
          }}
        >
          {tr("welcome", { name: userName })}
        </h1>
        <p style={{ color: T.textSecondary, fontSize: "15px", margin: 0 }}>
          {counts.upcoming === 0 ? (
            <>
              {tr("noUpcomingEvents")}{" "}
              {showNewEventCard && (
                <Link
                  href={userRole === "GUEST" ? "/auth/register" : "/dashboard/events/new"}
                  style={{ color: T.accentText, fontWeight: 800, textDecoration: "none" }}
                >
                  {tr("hostOne")}
                </Link>
              )}
            </>
          ) : (
            tr("upcomingEventCount", { count: counts.upcoming })
          )}
        </p>
      </div>

      {/* 2. Filter chips: one row that scrolls sideways inside itself (design language,
          Filter chips). The 3px padding and matching negative margin keep focus rings
          unclipped. Chips with no results are hidden; Upcoming and the selected chip stay. */}
      <div
        style={{
          display: "flex",
          gap: "8px",
          alignItems: "center",
          overflowX: "auto",
          padding: "3px",
          margin: "-3px -3px 29px",
        }}
      >
        {/* Search Toggle Pill */}
        <Chip
          theme={T}
          selected={showSearchInput}
          aria-expanded={showSearchInput}
          onClick={() => {
            setShowSearchInput(!showSearchInput);
            if (showSearchInput) setSearchQuery("");
          }}
          style={{ flexShrink: 0 }}
        >
          <Search size={14} strokeWidth={2.5} aria-hidden="true" />
          {tr("search")}
        </Chip>

        {(
          [
            ["upcoming", tr("upcoming")],
            ...(userRole !== "GUEST" ? ([["hosting", tr("hosting")]] as const) : []),
            ["invites", tr("openInvite")],
            ["attended", tr("attended")],
            ["past", tr("allPastEvents")],
          ] as const
        )
          .filter(
            ([filter]) => filter === "upcoming" || filter === activeFilter || counts[filter] > 0
          )
          .map(([filter, label]) => (
            <PillTab
              key={filter}
              filter={filter}
              active={activeFilter}
              label={label}
              count={counts[filter]}
              onClick={setActiveFilter}
            />
          ))}
      </div>

      {/* Inline Search Input */}
      {showSearchInput && (
        <div style={{ marginBottom: "28px", animation: "slideDown 0.2s ease-out" }}>
          <Input
            theme={T}
            type="text"
            aria-label={tr("searchEventsByTitle")}
            placeholder={tr("searchEventsByTitle")}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            autoFocus
            style={{ maxWidth: "400px" }}
          />
        </div>
      )}

      {/* 3. Split view: Grid of events (left) + Recent activity (right) */}
      <div className="flex flex-col lg:flex-row gap-10" style={{ alignItems: "flex-start" }}>
        {/* Left Section: Event Cards Grid */}
        <div style={{ flex: 1, minWidth: 0, width: "100%" }}>
          {displayedItems.length === 0 && !displayNewEventPlaceholder ? (
            <div
              style={{
                textAlign: "center",
                padding: "60px 20px",
                ...appCardStyle,
              }}
            >
              <div aria-hidden="true" style={{ fontSize: "36px", marginBottom: "12px" }}>
                🎉
              </div>
              <h3
                style={{
                  fontSize: "16px",
                  fontWeight: 700,
                  color: T.textPrimary,
                  marginBottom: "6px",
                }}
              >
                {tr("noEventsFound")}
              </h3>
              <p style={{ color: T.textSecondary, fontSize: "14px", margin: 0 }}>
                {searchQuery
                  ? tr("tryADifferentSearchQuery")
                  : tr("whenYouHostOrGetInvitedTheyWillShow")}
              </p>
            </div>
          ) : (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))",
                gap: "24px",
              }}
            >
              {/* + New Event Card (if active and allowed) */}
              {displayNewEventPlaceholder && (
                // The Add look (dashed accentBorder, accentText), drawn as a grid tile.
                <Link
                  href={userRole === "GUEST" ? "/auth/register" : "/dashboard/events/new"}
                  className="rsvp-control rsvp-press new-event-card"
                  style={{
                    ...buttonStyle(T, { variant: "add" }),
                    aspectRatio: "4/3",
                    width: "100%",
                    borderRadius: "16px",
                    flexDirection: "column",
                    fontSize: "14px",
                    fontWeight: 800,
                  }}
                >
                  <Plus size={24} strokeWidth={2.5} aria-hidden="true" />
                  {tr("newEvent")}
                </Link>
              )}

              {/* Event Cards */}
              {displayedItems.map((item) => {
                // A co-host with an RSVP sees the event twice: as a host and as a guest.
                const key = `${item.isInvite ? "invite" : "host"}:${item.id}`;
                return (
                  <EventCard
                    key={key}
                    item={item}
                    menuOpen={openMenuKey === key}
                    onMenuOpenChange={(open) => setOpenMenuKey(open ? key : null)}
                  />
                );
              })}
            </div>
          )}
        </div>

        <RecentActivity activities={recentActivities} />
      </div>
    </div>
  );
}

function PillTab({
  filter,
  active,
  label,
  count,
  onClick,
}: {
  filter: EventFilter;
  active: EventFilter;
  label: string;
  count: number;
  onClick: (filter: EventFilter) => void;
}) {
  const isActive = active === filter;
  return (
    <Chip theme={T} selected={isActive} onClick={() => onClick(filter)} style={{ flexShrink: 0 }}>
      {/* The space keeps the accessible name "Upcoming 3", not "Upcoming3". */}
      {label} <span style={{ color: T.textSecondary }}>{count}</span>
    </Chip>
  );
}
