// Dashboard query result types. Exported types cannot live in a "use server"
// file (only async functions may be exported there), so they sit in this plain
// module and are re-exported from the ./index barrel.

import type { PublicActivity } from "@/lib/guestList";

export type DashboardEvent = {
  id: string;
  slug: string;
  title: string;
  startAt: Date;
  timezone: string;
  status: string;
  rsvpEnabled?: boolean;
  theme: {
    gradientFrom: string;
    gradientTo: string;
    accentColor: string;
    coverImageUrl: string | null;
  } | null;
  going: number;
  maybe: number;
  pending: number;
  isCohost: boolean;
  host?: { name: string | null; email: string | null; avatarUrl: string | null } | null;
  coHosts?: { id: string; name: string | null; email: string | null; avatarUrl: string | null }[];
  commentCount: number;
  rsvpDeadline: Date | null;
  hostDisplayName: string | null;
};

export type DashboardInvite = {
  id: string;
  slug: string;
  title: string;
  startAt: Date;
  timezone: string;
  status: string;
  rsvpEnabled?: boolean;
  theme: {
    gradientFrom: string;
    gradientTo: string;
    accentColor: string;
    coverImageUrl: string | null;
  } | null;
  going: number;
  maybe: number;
  pending: number;
  isCohost: boolean;
  host: { name: string | null; email: string | null; avatarUrl: string | null } | null;
  coHosts?: { id: string; name: string | null; email: string | null; avatarUrl: string | null }[];
  commentCount: number;
  userRsvpStatus: string;
  userRsvpEditToken: string;
  rsvpDeadline: Date | null;
  hostDisplayName: string | null;
};

/**
 * #980: the public activity fields (`lib/guestList.ts#PublicActivity`), the
 * event id the dashboard groups and filters by, and the event's title and slug.
 */
export type DashboardActivity = PublicActivity & {
  eventId: string;
  event: {
    title: string;
    slug: string;
  };
};
