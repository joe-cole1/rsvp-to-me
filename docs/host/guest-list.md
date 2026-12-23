---
title: Your Guest List
description: Filters, guest-list visibility, showing names, and CSV export.
category: Guests & RSVPs
audience: host
order: 70
---

# Your Guest List

The guest list (at `/e/[slug]/guests`) is where you see who's coming and manage everyone in one place.

The **Guests** card on your event page is always visible to you and your co-hosts, even before the
first RSVP arrives. Use **View all →** to open the full guest list, or use the settings cog to jump
directly to RSVP settings.

## Guest Management Preview

![Wine Night guest management with attendance totals, filters, CSV export, walk-in, and guest check-in controls](../../public/docs/images/guest-management.png)

Track responses and arrivals, check in guests, add walk-ins, and export the guest list from one view.

---

## Filters

Filter the list by status to focus on what matters:

- **All** — everyone associated with the event, including invited guests who have not responded
- **Going**, **Maybe**, **Can't make it**
- **Invited** — invited but not yet responded
- **Pending Approval** — pending your approve/decline

Hosts and co-hosts can also search by guest name, email, phone, named plus-one, or host-only questionnaire answers (such as collected phone numbers and mailing addresses), and filter the list to **Arrived** or **Not arrived** parties.

**Needs country code** marks a phone number saved without `+` and a country code. Texts to it are
skipped. The guest stays on the list and you can still edit or check them in. They can add the
full number from the notification settings behind their private RSVP link. Inviting the full
number instead adds a second guest, so remove the old entry afterwards.

---

## Event Check-In and Walk-Ins

Every RSVP record has a **Check in** button, including guests who have not replied, answered
**Can't make it**, or are awaiting approval. This lets the host accept walk-ins and last-minute
changes of plan at the door without changing the guest's RSVP first. A check-in covers the primary
guest and every plus-one on that RSVP. The attendance summary updates immediately with both party
progress and total people arrived. Use **Undo check-in** and confirm inline if you tapped the wrong
party; checking the party in again records a new arrival time.

Use **+ Add walk-in** when someone arrives without an RSVP. Enter their name, total party size, and
optionally an enabled email or SMS contact. The host-only action creates an approved Going RSVP and
checks the party in without sending a message. If the contact matches an existing RSVP, that party
is checked in instead of creating a duplicate.

A new phone number needs its country code. To find a guest already on the list, enter the number
they were saved with.

Unanswered invitees also have a **Resend invite** action. Before sending, Resend checks the
guest's current record the same way **Invite guests** reviews a list: it sends only if the guest
still has not replied and still has the name shown on their card. If the guest replied, their
event name changed, or another record started sharing their contact after you opened the list,
nothing is sent, and the list tells you what to do instead:

- **Already responded** — the guest's record has a reply, even if their card still shows them as
  unanswered. Refreshing won't change that. To send the invitation again anyway, choose
  **Invite → Invite people**, add their contact, and tick them under **Already responded** when
  you review.
- **Changed since the list loaded** — for example, their name changed. Refresh the guest list and
  try again.
- **More than one guest matches** — resolve the conflicting guest records first.

The same check runs again at the moment of sending, so a change that lands in between is also
caught.

Resending retains the guest's current event RSVP name and the normal delivery validation,
CAPTCHA check, rate limits, and activity history. The destination must match the RSVP's current
email or phone; historical delivery records do not authorize sending a private edit link to an old
contact. Conflicting records must be resolved before sending.

If an older invitation record is no longer connected to an RSVP, you can remove that invitation
history without removing a guest's RSVP. An unlinked invitation can also reconnect when a guest
responds with the matching email or phone.

Removing an RSVP, a guest or an invitation, and declining a request awaiting approval, first opens
a short confirmation that says what will happen. Choose the action to go ahead, or **Cancel** (or
press Escape) to leave everything as it was. Declining tells the guest and removes the request.
Removing or declining an RSVP also removes the poll votes and potluck claims made with it, so
those votes stop counting and those potluck items become available again.

When editing an RSVP, hosts and co-hosts can correct the primary guest's name. The correction
applies only to this event and does not change the guest's account profile or other events.

Check-in changes appear immediately on the device making them. Other open host devices see the
latest attendance after refreshing.

---

## Who Can See the Guest List

Choose how much guests can see in Settings:

- **Everyone can see** — any visitor can view the list.
- **Going guests only** — visible to your guests (anyone who has RSVP'd or opened their personal invite link) and to you and your co-hosts. Anonymous visitors who just have the link can't see it.
- **Host only** — hidden from guests; visible to you and your co-hosts.

This setting is enforced on the server, not just hidden in the page — with **Going guests only** or **Host only**, the restricted list is never sent to a browser that shouldn't see it, including on the dedicated guest-list page at `/e/[slug]/guests`.

RSVP activity follows the same privacy setting. New, changed, deleted, and invited-guest activity
entries can include a guest's name or RSVP note, so the server omits those entire entries whenever
the viewer cannot see the guest list. Check-in, undo, and walk-in activity remains organizer-only
regardless of the guest-list setting.

If your event is **Private** or password-protected, the guest list is gated the same way as the event page — a visitor who hasn't been let in can't reach it, regardless of the setting above.

**Guests' personal details stay private.** Even when the list is visible to guests, contact information (email, phone) and the per-guest edit links are shown **only to you and your co-hosts**. Guests see names and RSVP status, never each other's contact details or private questionnaire answers. For what guests see of hosts and commenters, read [Names Guests See](visibility-and-privacy.md#names-guests-see).

---

## Guest RSVP display

Open **Settings → Display options → Guest RSVP display**, directly below
**Guest list visibility**. One table has a row for each response (Going, Maybe,
Can't make it, and Invited) with two menus: **Names** and **Count**. The two are
independent, so a row can show its count without any names.

**These settings affect guests only. Hosts and co-hosts always see complete lists
and exact counts on the event page and in guest management.**

| Menu  | Choice    | What guests see                                                                                                                                 |
| ----- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Names | Shown     | Names appear when the page opens.                                                                                                               |
| Names | Collapsed | Names stay hidden until a guest taps the heading. On the full guest list, selecting that response filter reveals them; All starts without them. |
| Names | Hidden    | No names for that response. If its count is on, guests see only the heading and number, such as "Going · 5".                                    |
| Count | Exact     | The actual number appears beside the response.                                                                                                  |
| Count | 3+        | Shows 1 or 2, then 3+ for three or more. Screen readers read it as "3 or more".                                                                 |
| Count | Hidden    | The response appears without a number.                                                                                                          |

Under the table, **What guests see** previews your choices with example names
and updates as soon as you change a menu.

A row with both menus on **Hidden** disappears from guest-facing lists. Summary
totals and filter badges follow the same choices; the combined response total
shows only when Going, Maybe, and Can't make it all use **Exact**. Invited never
adds to that total. Guest names can still be counted when a list is shown: these
are presentation choices, not additional access rules.

For new events, Going and Maybe start shown with exact counts, Can't make it
starts collapsed with no count, and Invited starts hidden. Events that hid a
response's names before this table existed keep that response's count hidden
too, so nothing guests see changes until you change it.

### Showing invited guests

**Invited** means guests you added who haven't replied yet. Once they reply,
they move to Going, Maybe, or Can't make it. Invited is hidden from guests by
default. Turning on its names lets your guests see who else was invited before
those people have replied, so turn it on only when that's what you want.

Guests only ever receive invited guests' names, never their email, phone, or
personal links. When the Invited row is hidden, invited guests aren't sent to
guests' browsers at all; with only its count on, guests receive just the number
(no more than 3 when it's 3+). Your own **Invited** tab on the guest list is
unchanged.

**Guest list visibility** still decides who may access the list. When it is
**Host only**, guest display controls are disabled and retain their saved choices
for later. Changing display settings does not change any RSVP, available RSVP
buttons, capacity calculation, notification, check-in record, or CSV export.
Opening a collapsed list never submits or changes a guest's RSVP.

---

## CSV Export

Download your guest list as a spreadsheet for check-in lists, name tags, or your own records.
Each download reads the latest stored RSVP records. The export includes every RSVP
record, regardless of the filters currently shown in the guest list, with these columns:

**Name, Email, Phone, Status, Plus Ones, Approved, event-local RSVP Date, event-local Check-In
Time, one column per questionnaire field, RSVP Date (UTC), and Check-In Time (UTC).**

Questionnaire columns follow the configured order, formatting **Terms / waiver** answers as **Agreed** and expanding **Mailing address** questions into six columns (`Street`, `Line 2`, `City`, `State / Region`, `Postal Code`, `Country`) for easy mail merges. Missing answers and check-ins are blank, and
duplicate question labels are numbered so spreadsheet headers stay unique.

> Co-hosts and admins can download the export too.
