import type { QuestionnaireField } from "./QuestionnaireFieldInput";
import type { RsvpResponseStatus } from "./status";

export type RsvpEvent = {
  id: string;
  slug: string;
  title: string;
  startAt: Date;
  endAt: Date | null;
  timezone: string;
  locationName: string | null;
  plusOneAllowed: boolean;
  plusOneMax: number;
  plusOneNamesRequired: boolean;
  maybeEnabled: boolean;
  questionnaireEnabled: boolean;
  rsvpFields: QuestionnaireField[];
  polls?: { id: string; question: string }[];
  potluckItems?: { id: string; label: string }[];
};

export type ExistingRsvp = {
  id: string;
  editToken: string;
  guestName: string;
  status: RsvpResponseStatus;
  plusOneCount: number;
  note: string | null;
  plusOneGuests: { name: string; order: number }[];
  answers: { rsvpFieldId: string; value: string }[];
  /** Whether the RSVP row has an email or phone; the contact itself stays server-side. */
  hasContact: boolean;
  responded: boolean;
};

/** What the guest typed in step 1. */
export type RsvpDetails = {
  name: string;
  email: string;
  signal: string;
  phone: string;
  note: string;
  plusOneNames: string[];
};
