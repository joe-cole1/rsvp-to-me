// #953 (QC audit #951, task 930b3812): questionnaire options did not follow the
// question type, and the type could change after guests had answered.
//
// Found: 2026-11-28, QC audit of v2.0 → v2.1.1 (M3, L7). updateRsvpField re-checked
// options only when the payload carried them, and Settings sends only
// `{ fieldType }` on a type change. Switching Terms → Dropdown kept the terms JSON,
// which guests then saw as a raw choice; a terms link stored on another type
// skipped the http(s) check when switched to Terms; plain-text terms were dropped;
// and a type change after answers made stored answers unreadable (an address read
// as text). Options are now derived from the type on every type or options change,
// and the type change is one conditional update that fails once an RSVP or
// questionnaire answer exists. PR #967 review: re-reading the stored options as
// the new type made Dropdown → Terms fail on the choice list, so only dropdown and
// checkbox carry options across a type change; every other switch starts empty.
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../integration/helpers/db";

const m = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: m.session }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { addRsvpField, updateRsvpField } from "@/app/actions/event/rsvpFields";

const LOCKED = "This question already has answers, so its type can't change.";

async function fixture() {
  const host = await db.user.create({ data: { email: "host@example.com", role: "HOST" } });
  const event = await db.event.create({
    data: {
      title: "Questionnaire",
      slug: "questionnaire-953",
      hostId: host.id,
      startAt: new Date("2099-01-01"),
      status: "PUBLISHED",
    },
  });
  m.session.mockResolvedValue({ userId: host.id, email: host.email });
  return event;
}

async function field(
  eventId: string,
  fieldType: "TEXT" | "SELECT" | "TERMS" | "ADDRESS",
  options: string | null = null
) {
  return db.rSVPField.create({
    data: { eventId, label: "Question", fieldType, required: false, options },
  });
}

async function stored(id: string) {
  return db.rSVPField.findUniqueOrThrow({
    where: { id },
    select: { fieldType: true, options: true },
  });
}

beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
});

describe("#953: options follow the question type", () => {
  it("drops terms config when a Terms question becomes a dropdown", async () => {
    const event = await fixture();
    const terms = await field(event.id, "TERMS", JSON.stringify({ text: "House rules" }));

    const result = await updateRsvpField(terms.id, { fieldType: "SELECT" });

    expect(result).toEqual({ success: true, options: null });
    expect(await stored(terms.id)).toEqual({ fieldType: "SELECT", options: null });
  });

  it("keeps cleaned choices between dropdown and checkbox", async () => {
    const event = await fixture();
    const select = await field(event.id, "SELECT", JSON.stringify(["Tea", " Coffee ", ""]));

    await updateRsvpField(select.id, { fieldType: "CHECKBOX" });

    expect(await stored(select.id)).toEqual({
      fieldType: "CHECKBOX",
      options: JSON.stringify(["Tea", "Coffee"]),
    });
  });

  it("clears options when a question becomes a type without them", async () => {
    const event = await fixture();
    const select = await field(event.id, "SELECT", JSON.stringify(["Tea"]));

    await updateRsvpField(select.id, { fieldType: "ADDRESS" });

    expect(await stored(select.id)).toEqual({ fieldType: "ADDRESS", options: null });
  });

  it("lets a dropdown with choices become Terms, without the choices", async () => {
    const event = await fixture();
    const select = await field(event.id, "SELECT", JSON.stringify(["Tea", "Coffee"]));

    const result = await updateRsvpField(select.id, { fieldType: "TERMS" });

    expect(result).toEqual({ success: true, options: null });
    expect(await stored(select.id)).toEqual({ fieldType: "TERMS", options: null });
  });

  it("never carries a stored link into Terms, and checks one sent with the change", async () => {
    const event = await fixture();
    const crafted = JSON.stringify({ text: "Rules", url: "javascript:alert(1)" });
    const text = await field(event.id, "TEXT", crafted);

    await expect(
      updateRsvpField(text.id, { fieldType: "TERMS", options: crafted })
    ).rejects.toThrow("Enter a valid http:// or https:// link.");
    expect(await stored(text.id)).toEqual({ fieldType: "TEXT", options: crafted });

    await updateRsvpField(text.id, { fieldType: "TERMS" });
    expect(await stored(text.id)).toEqual({ fieldType: "TERMS", options: null });
  });

  it("keeps plain-text terms as the terms text", async () => {
    const event = await fixture();

    const { id } = await addRsvpField(event.id, {
      label: "Waiver",
      fieldType: "TERMS",
      required: true,
      options: "  Be kind to the venue.  ",
      order: 0,
    });
    const terms = await field(event.id, "TERMS");
    await updateRsvpField(terms.id, { options: "No pets." });

    expect((await stored(id)).options).toBe(JSON.stringify({ text: "Be kind to the venue." }));
    expect((await stored(terms.id)).options).toBe(JSON.stringify({ text: "No pets." }));
  });

  it("leaves stored options alone on an unrelated edit", async () => {
    const event = await fixture();
    const legacy = JSON.stringify({ text: "Rules", url: "javascript:alert(1)" });
    const terms = await field(event.id, "TERMS", legacy);

    await updateRsvpField(terms.id, { label: "Renamed" });

    expect(await stored(terms.id)).toEqual({ fieldType: "TERMS", options: legacy });
  });
});

describe("#953: the type is locked once guests have answered", () => {
  it("refuses a type change after an RSVP answer", async () => {
    const event = await fixture();
    const address = await field(event.id, "ADDRESS");
    const rsvp = await db.rSVP.create({
      data: { eventId: event.id, guestName: "Ada", status: "GOING" },
    });
    await db.rSVPAnswer.create({
      data: {
        rsvpId: rsvp.id,
        rsvpFieldId: address.id,
        value: JSON.stringify({ line1: "1 Main St", city: "Town", postalCode: "12345" }),
      },
    });

    await expect(updateRsvpField(address.id, { fieldType: "TEXT" })).rejects.toThrow(LOCKED);
    expect(await stored(address.id)).toEqual({ fieldType: "ADDRESS", options: null });
  });

  it("refuses a type change after a standalone questionnaire answer", async () => {
    const event = await fixture();
    const select = await field(event.id, "SELECT", JSON.stringify(["Tea"]));
    const submission = await db.questionnaireSubmission.create({
      data: { eventId: event.id, respondentName: "Sam" },
    });
    await db.questionnaireAnswer.create({
      data: { submissionId: submission.id, rsvpFieldId: select.id, value: "Tea" },
    });

    await expect(updateRsvpField(select.id, { fieldType: "TEXT" })).rejects.toThrow(LOCKED);
    expect(await stored(select.id)).toEqual({
      fieldType: "SELECT",
      options: JSON.stringify(["Tea"]),
    });
  });

  it("still allows other edits, and re-saving the same type, after answers", async () => {
    const event = await fixture();
    const select = await field(event.id, "SELECT", JSON.stringify(["Tea"]));
    const submission = await db.questionnaireSubmission.create({
      data: { eventId: event.id, respondentName: "Sam" },
    });
    await db.questionnaireAnswer.create({
      data: { submissionId: submission.id, rsvpFieldId: select.id, value: "Tea" },
    });

    await updateRsvpField(select.id, {
      fieldType: "SELECT",
      label: "Drink",
      options: JSON.stringify(["Tea", "Juice"]),
    });

    expect(
      await db.rSVPField.findUniqueOrThrow({
        where: { id: select.id },
        select: { label: true, fieldType: true, options: true },
      })
    ).toEqual({ label: "Drink", fieldType: "SELECT", options: JSON.stringify(["Tea", "Juice"]) });
  });
});
