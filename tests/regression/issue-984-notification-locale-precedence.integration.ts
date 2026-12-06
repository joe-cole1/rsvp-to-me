// #984 (QC audit #977, task 782f0fbb): no test covered notification language
// precedence with a non-English language at each level.
//
// Root cause: most notification tests ran with Prisma doubles that made the site
// and event language lookups fail, so every message fell back to English, which
// the English assertions accepted. Nothing showed that a recipient's own
// language beats the event's, the event's beats the site default, and the site
// default beats English.
//
// These tests resolve real recipients on PostgreSQL, with a different
// non-English language at each level.
import { beforeEach, describe, expect, it } from "vitest";
import { db, truncateAll } from "../integration/helpers/db";
import { INSTALLATION_LOCALE_KEY } from "@/i18n/config";
import { recipientSelect, resolveRecipients } from "@/lib/notifications/resolve";

async function event(slug: string, uiLocale: string | null) {
  const host = await db.user.upsert({
    where: { email: "host@example.com" },
    update: {},
    create: { email: "host@example.com", role: "HOST" },
  });
  return db.event.create({
    data: { title: slug, slug, hostId: host.id, startAt: new Date("2099-01-01"), uiLocale },
  });
}

async function guest(eventId: string, preferredLocale: string | null) {
  const user = preferredLocale
    ? await db.user.create({
        data: { email: `guest-${Math.random()}@example.com`, preferredLocale },
      })
    : null;
  return db.rSVP.create({
    data: {
      eventId,
      guestName: "Guest",
      guestEmail: `rsvp-${Math.random()}@example.com`,
      status: "GOING",
      userId: user?.id ?? null,
    },
    select: recipientSelect,
  });
}

async function localesFor(rows: Awaited<ReturnType<typeof guest>>[]) {
  const recipients = await resolveRecipients("reminders", rows, undefined, false);
  return recipients.map((recipient) => recipient.locale);
}

beforeEach(async () => {
  await truncateAll();
});

describe("#984 notification language precedence", () => {
  it("uses the account's language, then the event's, then the site default", async () => {
    await db.systemConfig.create({ data: { key: INSTALLATION_LOCALE_KEY, value: "de-DE" } });
    const spanish = await event("fiesta", "es-ES");
    const siteDefault = await event("party", null);

    const rows = [
      await guest(spanish.id, "nl-NL"), // Their own language wins.
      await guest(spanish.id, null), // No account language: the event's.
      await guest(siteDefault.id, null), // Neither: the site default.
    ];

    expect(await localesFor(rows)).toEqual(["nl-NL", "es-ES", "de-DE"]);
  });

  it("uses English only when no level names a language", async () => {
    const plain = await event("plain", null);

    expect(await localesFor([await guest(plain.id, null)])).toEqual(["en-US"]);
  });

  it("ignores an unsupported language at any level", async () => {
    await db.systemConfig.create({ data: { key: INSTALLATION_LOCALE_KEY, value: "es-ES" } });
    const odd = await event("odd", "xx-XX");

    expect(await localesFor([await guest(odd.id, "zz-ZZ")])).toEqual(["es-ES"]);
  });
});
