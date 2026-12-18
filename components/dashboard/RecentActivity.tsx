"use client";

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import {
  Activity,
  Calendar,
  Clock,
  Edit3,
  MapPin,
  MessageSquare,
  Sparkles,
  Trash2,
  UserCheck,
  Utensils,
} from "lucide-react";
import type { DashboardActivity } from "@/app/actions/event";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { Button } from "@/components/ui/Button";
import { Field, Select } from "@/components/ui/Field";
import { APP_SHELL, APP_SHELL_THEME as T } from "@/lib/theme";

const PAGE_SIZE = 10;

/** The activity types each filter keeps; null keeps every type. */
const TYPE_FILTERS = {
  all: null,
  rsvp: ["rsvp_new", "rsvp_update", "rsvp_delete"],
  potluck: ["potluck_claim", "potluck_unclaim"],
  comment: ["comment_new"],
  event: ["event_title", "event_description", "event_date", "event_location"],
};

// Colors come from the shell theme's accent and status set.
function activityMeta(type: string) {
  switch (type) {
    case "rsvp_new":
      return { Icon: UserCheck, color: T.accentText };
    case "rsvp_update":
      return { Icon: Edit3, color: T.status.info.text };
    case "rsvp_delete":
      return { Icon: Trash2, color: T.status.error.text };
    case "comment_new":
      return { Icon: MessageSquare, color: T.status.success.text };
    case "potluck_claim":
      return { Icon: Utensils, color: T.status.success.text };
    case "potluck_unclaim":
      return { Icon: Trash2, color: T.status.warning.text };
    case "event_title":
    case "event_description":
      return { Icon: Edit3, color: T.status.info.text };
    case "event_date":
      return { Icon: Calendar, color: T.status.info.text };
    case "event_location":
      return { Icon: MapPin, color: T.status.info.text };
    default:
      return { Icon: Activity, color: T.accentText };
  }
}

/** The dashboard sidebar: activity across the user's events, filtered and paged here. */
export function RecentActivity({ activities }: { activities: DashboardActivity[] }) {
  const tr = useTranslations("Ui.Dashboard");
  const locale = useLocale();
  const [page, setPage] = useState(1);
  const [typeFilter, setTypeFilter] = useState<keyof typeof TYPE_FILTERS>("all");
  const [eventFilter, setEventFilter] = useState("all");

  const relativeTime = (dateInput: Date | string) => {
    const date = new Date(dateInput);
    const diffSec = Math.floor((new Date().getTime() - date.getTime()) / 1000);
    const diffMin = Math.floor(diffSec / 60);
    const diffHr = Math.floor(diffMin / 60);

    if (diffSec < 60) return tr("justNow");
    if (diffMin < 60) return tr("minutesAgo", { count: diffMin });
    if (diffHr < 24) return tr("hoursAgo", { count: diffHr });
    if (Math.floor(diffHr / 24) === 1) return tr("yesterday");
    return date.toLocaleDateString(locale, { month: "short", day: "numeric" });
  };

  const dayLabel = (dateInput: Date | string) => {
    const day = new Date(dateInput);
    day.setHours(0, 0, 0, 0);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    if (day.getTime() === today.getTime()) return tr("today");
    if (day.getTime() === yesterday.getTime()) return tr("yesterday");
    return day.toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" });
  };

  const events = [
    ...new Map(
      activities.map((act) => [act.eventId, { id: act.eventId, title: act.event.title }])
    ).values(),
  ];
  const types = TYPE_FILTERS[typeFilter];
  const matching = activities.filter(
    (act) =>
      (eventFilter === "all" || act.eventId === eventFilter) && (!types || types.includes(act.type))
  );
  const totalPages = Math.ceil(matching.length / PAGE_SIZE);
  const currentPage = Math.min(page, Math.max(totalPages, 1));
  const grouped = new Map<string, DashboardActivity[]>();
  for (const act of matching.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)) {
    const day = dayLabel(act.createdAt);
    grouped.set(day, [...(grouped.get(day) ?? []), act]);
  }

  return (
    <div style={{ width: "100%", maxWidth: "340px", flexShrink: 0 }} className="dashboard-sidebar">
      <div
        style={{
          ...appCardStyle,
          padding: "24px",
          position: "sticky",
          top: "24px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "18px" }}>
          <Clock size={16} color={T.accent} aria-hidden="true" />
          <h3 style={{ fontSize: "15px", fontWeight: 800, color: T.textPrimary }}>
            {tr("recentActivity")}
          </h3>
        </div>
        {activities.length === 0 ? (
          <div
            style={{
              padding: "30px 10px",
              textAlign: "center",
              color: T.textSecondary,
              fontSize: "13px",
            }}
          >
            <Sparkles
              size={24}
              aria-hidden="true"
              style={{ display: "block", margin: "0 auto 8px", opacity: 0.5 }}
            />
            {tr("noActivityLoggedYetWhenGuestsRsvpOrComments")}
          </div>
        ) : (
          <>
            {/* Filters */}
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "8px",
                marginBottom: "20px",
              }}
            >
              <Field theme={T} label={tr("activityTypeLabel")} style={{ marginBottom: 0 }}>
                <Select
                  theme={T}
                  value={typeFilter}
                  onChange={(e) => {
                    setTypeFilter(e.target.value as keyof typeof TYPE_FILTERS);
                    setPage(1);
                  }}
                >
                  <option value="all">{tr("allActivityTypes")}</option>
                  <option value="rsvp">{tr("rsvpsOnly")}</option>
                  <option value="potluck">{tr("potluckSignUps")}</option>
                  <option value="comment">{tr("commentsOnly")}</option>
                  <option value="event">{tr("eventUpdates")}</option>
                </Select>
              </Field>

              <Field theme={T} label={tr("activityEventLabel")} style={{ marginBottom: 0 }}>
                <Select
                  theme={T}
                  value={eventFilter}
                  onChange={(e) => {
                    setEventFilter(e.target.value);
                    setPage(1);
                  }}
                >
                  <option value="all">{tr("allEvents")}</option>
                  {events.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.title}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>

            {matching.length === 0 ? (
              <div
                style={{
                  padding: "20px 10px",
                  textAlign: "center",
                  color: T.textSecondary,
                  fontSize: "13px",
                }}
              >
                {tr("noMatchingActivitiesFound")}
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                {[...grouped].map(([dateGroup, items]) => (
                  <div
                    key={dateGroup}
                    style={{ display: "flex", flexDirection: "column", gap: "10px" }}
                  >
                    <div
                      style={{
                        fontSize: "12px",
                        fontWeight: 700,
                        color: T.textSecondary,
                        borderBottom: `1px solid ${T.cardBorder}`,
                        paddingBottom: "4px",
                        marginTop: "4px",
                      }}
                    >
                      {dateGroup}
                    </div>
                    {items.map((act) => {
                      const { Icon, color } = activityMeta(act.type);
                      const actorDisplayName = act.actorName || tr("someone");
                      const actorInitials = actorDisplayName.slice(0, 2).toUpperCase();
                      return (
                        <div
                          key={act.id}
                          style={{ display: "flex", gap: "12px", alignItems: "flex-start" }}
                        >
                          {/* Premium Initials Avatar with overlay badge */}
                          <div
                            style={{
                              width: "32px",
                              height: "32px",
                              borderRadius: "50%",
                              background: T.avatarGradient,
                              color: T.accentFg,
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              fontWeight: 700,
                              fontSize: "12px",
                              flexShrink: 0,
                              position: "relative",
                              marginTop: "2px",
                              border: `1.5px solid ${APP_SHELL.cardBorder}`,
                            }}
                          >
                            {actorInitials}
                            {/* Mini type badge: the type's color on the dark shell */}
                            <div
                              aria-hidden="true"
                              style={{
                                position: "absolute",
                                bottom: "-3px",
                                right: "-3px",
                                width: "16px",
                                height: "16px",
                                borderRadius: "50%",
                                background: APP_SHELL.chromeSurface,
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                                border: `1px solid ${T.cardBorder}`,
                              }}
                            >
                              <Icon size={10} color={color} />
                            </div>
                          </div>

                          {/* Details */}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <p
                              style={{
                                color: T.textPrimary,
                                fontSize: "13px",
                                lineHeight: "1.4",
                                margin: 0,
                                wordBreak: "break-word",
                              }}
                            >
                              {act.detail}
                            </p>

                            {/* Link and Time */}
                            <div
                              style={{
                                display: "flex",
                                gap: "6px",
                                alignItems: "center",
                                marginTop: "4px",
                              }}
                            >
                              <Link
                                href={`/e/${act.event.slug}`}
                                style={{
                                  color: T.accentText,
                                  textDecoration: "none",
                                  fontSize: "12px",
                                  fontWeight: 600,
                                  whiteSpace: "nowrap",
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  maxWidth: "110px",
                                  display: "inline-block",
                                }}
                              >
                                {act.event.title}
                              </Link>
                              <span
                                aria-hidden="true"
                                style={{ color: T.textMuted, fontSize: "12px" }}
                              >
                                ·
                              </span>
                              <span style={{ color: T.textMuted, fontSize: "12px" }}>
                                {relativeTime(act.createdAt)}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}

            {/* Pagination */}
            {totalPages > 1 && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginTop: "20px",
                  paddingTop: "12px",
                  borderTop: `1px solid ${APP_SHELL.cardBorder}`,
                }}
              >
                <Button
                  theme={T}
                  variant="secondary"
                  size="sm"
                  onClick={() => setPage((prev) => Math.max(prev - 1, 1))}
                  disabled={currentPage === 1}
                >
                  {tr("prev")}
                </Button>
                <span style={{ color: T.textSecondary, fontSize: "12px" }}>
                  {tr("pageOfMessage", { value0: currentPage, value1: totalPages })}
                </span>
                <Button
                  theme={T}
                  variant="secondary"
                  size="sm"
                  onClick={() => setPage((prev) => Math.min(prev + 1, totalPages))}
                  disabled={currentPage === totalPages}
                >
                  {tr("next")}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
