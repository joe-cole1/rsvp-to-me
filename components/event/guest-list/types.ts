export type CheckIn = { checkedInAt: string; checkedInBy: string | null };

export type Rsvp = {
  id: string;
  guestName: string;
  guestEmail: string | null;
  guestPhone: string | null;
  status: "GOING" | "MAYBE" | "NO" | "INVITED";
  plusOneCount: number;
  note: string | null;
  createdAt: string;
  answers: { label: string; value: string; fieldType?: string }[];
  plusOneGuests: string[];
  user?: { avatarUrl: string | null } | null;
  checkIn: CheckIn | null;
};

export type InvitedGuest = {
  id: string;
  rsvpId?: string;
  sentTo: string;
  channel: "EMAIL" | "SMS";
  sentAt: string;
  guestName?: string;
  plusOneCount?: number;
  checkIn?: CheckIn | null;
};

/** Server actions return dates; the list holds the ISO strings the route serialized. */
export const toCheckIn = (row: { checkedInAt: Date; checkedInBy: string | null }): CheckIn => ({
  checkedInAt: new Date(row.checkedInAt).toISOString(),
  checkedInBy: row.checkedInBy,
});
