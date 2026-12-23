// Root cause (v3.0.0 final QC, blocker 2): each screen built its own fallback for people
// without a profile name, and some fell back to the full address or a phone number. See
// `v3-public-names.integration.ts` for the paths that store and read these names.
import { describe, expect, it } from "vitest";
import { serializeGuestRsvp, stripHostOnlyEventData } from "@/lib/guestList";
import { maskContactName, publicName } from "@/lib/public-name";

describe("publicName", () => {
  it.each([
    ["a profile name", { name: " Ada Lovelace ", email: "a@example.test" }, "Ada Lovelace"],
    ["an address only", { name: null, email: "ada@example.test" }, "ada"],
    ["a blank name", { name: "  ", email: "ada@example.test" }, "ada"],
    ["a phone number where an address belongs", { email: "+1 (555) 010-4444" }, "Guest"],
    ["an address that starts with a number", { email: "15550104444@example.test" }, "Guest"],
    ["an address typed as the name", { name: "ada@example.test", email: "x@y.test" }, "ada"],
    ["a number typed as the name", { name: "555 010 4444", email: "ada@example.test" }, "ada"],
    ["nothing", { name: null, email: null }, "Guest"],
    ["nobody", null, "Guest"],
  ])("handles %s", (_label, person, shown) => {
    expect(publicName(person, "Guest")).toBe(shown);
  });

  it("leaves names alone that only contain a contact or a few digits", () => {
    for (const name of ["Ada (ada@example.test)", "Table 12", "Ada 2", "Zoë @ work"])
      expect(maskContactName(name, "Guest")).toBe(name);
  });
});

describe("names stored as a contact", () => {
  const contact = "+15550104444";
  const poll = (hideVoters: boolean) => ({
    hideVoters,
    options: [
      {
        creatorName: contact as string | null,
        votes: [
          { voterName: contact, isMine: true },
          { voterName: "Ada", isMine: false },
        ],
      },
    ],
  });
  const event = {
    guestListVis: "ALL",
    host: { name: null, email: contact },
    coHosts: [],
    rsvps: [{ guestName: contact, note: `call ${contact}` }],
    invitedGuests: [{ id: "i", guestName: contact }],
    invitedCount: 1,
    comments: [{ guestName: contact, replies: [{ guestName: "a@example.test" }] }],
    potluckItems: [{ claims: [{ guestName: contact, isMine: true }] }],
    polls: [poll(false), poll(true)],
  };
  const guest = { isHost: false, isLoggedInGuest: true, hasValidToken: false };

  it("are masked in every list a guest receives, but not in what people wrote", () => {
    const shown = stripHostOnlyEventData(event, guest);
    expect(shown).toMatchObject({
      host: { name: null, email: null },
      rsvps: [{ guestName: "Guest", note: `call ${contact}` }],
      invitedGuests: [{ guestName: "Guest" }],
      comments: [{ guestName: "Guest", replies: [{ guestName: "a" }] }],
      potluckItems: [{ claims: [{ guestName: "Guest" }] }],
    });
    expect(shown.polls[0].options[0]).toEqual({
      creatorName: "Guest",
      votes: [
        { voterName: "Guest", isMine: true },
        { voterName: "Ada", isMine: false },
      ],
    });
    // A withheld name stays empty instead of becoming "Guest".
    expect(shown.polls[1].options[0]).toEqual({
      creatorName: null,
      votes: [
        { voterName: "Guest", isMine: true },
        { voterName: "", isMine: false },
      ],
    });
  });

  it("stay complete for hosts", () => {
    const shown = stripHostOnlyEventData(event, { ...guest, isHost: true });
    expect(shown).toEqual(event);
    const row = {
      id: "r",
      guestName: contact,
      guestEmail: null,
      guestPhone: contact,
      status: "GOING" as const,
      plusOneCount: 0,
      note: null,
      createdAt: new Date(0),
      answers: [],
      plusOneGuests: [],
      user: null,
    };
    expect(serializeGuestRsvp(row, true).guestName).toBe(contact);
    expect(serializeGuestRsvp(row, false).guestName).toBe("Guest");
  });
});
