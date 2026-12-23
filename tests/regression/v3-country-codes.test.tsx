// @vitest-environment jsdom
// Root cause (v3.0.0 audit F-07): numbers without a country code were accepted
// everywhere and then skipped silently when texting. Entry forms, the guest list
// and the result of a posted update must each say so.
import { NextIntlClientProvider } from "next-intl";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import de from "@/messages/de-DE.json";
import en from "@/messages/en-US.json";
import es from "@/messages/es-ES.json";
import nl from "@/messages/nl-NL.json";
import { InvitedRow } from "@/components/event/guest-list/InvitedRow";
import { GuestRow } from "@/components/event/guest-list/GuestRow";
import { NotificationDeliveryFeedback } from "@/components/event/event-page/NotificationDeliveryFeedback";
import { describeInvitationRows } from "@/lib/invitation-draft-rows";
import { parseInvitationPaste } from "@/lib/invitation-paste";
import { hasCountryCode } from "@/lib/phone";
import { AddRsvpSchema, AddWalkInSchema } from "@/lib/schemas";
import { testTheme } from "@/tests/components/helpers/theme";

vi.mock("next/image", () => ({ default: () => null }));
const languages = { "de-DE": de, "en-US": en, "es-ES": es, "nl-NL": nl };

it("accepts only + and a country code, with ordinary punctuation", () => {
  for (const good of ["+15551234567", "+1 (555) 123-4567", "+49 151 23456789"])
    expect(hasCountryCode(good)).toBe(true);
  for (const bad of ["5551234567", "15551234567", "0015551234567", "+0555123456", "+123", ""])
    expect(hasCountryCode(bad)).toBe(false);
});
it("requires the code on an RSVP but still lets the door look up an old number", () => {
  const phone = (guestPhone: string) =>
    AddRsvpSchema.shape.guestPhone.safeParse(guestPhone).success;
  expect([phone("555 123 4567"), phone("+1 555 123 4567"), phone("")]).toEqual([false, true, true]);
  expect(AddWalkInSchema.shape.guestPhone.safeParse("555 123 4567").success).toBe(true);
});
it("keeps pasted national numbers as rows the host can correct", () => {
  const pasted = parseInvitationPaste("Sam 555-123-4567\nAda +1 555 123 9999").rows;
  expect(pasted.map((row) => row.contact)).toEqual(["555-123-4567", "+1 555 123 9999"]);
  const rows = pasted.map((row, index) => ({ ...row, id: String(index) }));
  const kinds = (sms: boolean) =>
    describeInvitationRows(rows, { email: true, sms }).map(({ kind }) => kind);
  expect(kinds(true)).toEqual(["needsCountryCode", "ready"]);
  expect(kinds(false)).toEqual(["channelDisabled", "channelDisabled"]);
});
it.each(Object.keys(languages) as (keyof typeof languages)[])(
  "marks old numbers and explains skipped texts in %s",
  (locale) => {
    const { GuestListFilter: list } = languages[locale].Ui.Event;
    const guest = {
      guestName: "Ada",
      guestEmail: null,
      status: "GOING" as const,
      plusOneCount: 0,
      note: null,
      createdAt: "2026-07-14T18:00:00.000Z",
      answers: [],
      plusOneGuests: [],
      checkIn: null,
    };
    const row = { t: testTheme, timezone: "UTC", highlighted: false, removing: false };
    const invited = { guestName: "Sam", channel: "SMS" as const, sentAt: guest.createdAt };
    const phones = ["5550001111", "+15550001111"];
    render(
      <NextIntlClientProvider locale={locale} messages={languages[locale]} timeZone="UTC">
        {phones.map((phone) => (
          <div key={phone}>
            <GuestRow {...row} isHost rsvp={{ ...guest, id: phone, guestPhone: phone }} />
            <InvitedRow {...row} actions={null} guest={{ ...invited, id: phone, sentTo: phone }} />
          </div>
        ))}
        <NotificationDeliveryFeedback
          feedback={{
            status: "completed",
            summary: { accepted: 0, skipped: 2, failed: 0, uncertain: 0, needsCountryCode: 2 },
          }}
        />
      </NextIntlClientProvider>
    );
    // One guest row and one invited row; the numbers with a code have no label.
    expect(screen.getAllByText(list.needsCountryCode)).toHaveLength(2);
    expect(screen.getByRole("status").querySelectorAll("p")[1].textContent).toMatch(
      /^(Se omitieron )?2 /
    );
  }
);
