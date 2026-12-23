---
title: Managing RSVPs
description: Statuses, approval, capacity, plus-ones, questionnaires, and edit links.
category: Guests & RSVPs
audience: host
order: 60
---

# Managing RSVPs

Everything about how guests respond — and how you control it — lives in your event's **Settings** and on the [guest list](guest-list.md).

On the guest-facing event page, the RSVP card stays at the bottom of the screen while responses are open, then docks into its normal place as the guest reaches it. After responding, the card becomes a small Going, Maybe, Can't make it, or Awaiting approval summary with an edit link when changes are allowed. It stops floating once the response window closes or the event starts.

---

## Completing the RSVP form

Guests see visible labels for their name and optional contact details. If a name,
required companion name or questionnaire answer is missing, or an email address is
invalid, submitting announces the problem and moves focus to the first field that
needs attention. The response is saved only after those fields are complete. Server
errors, such as an event reaching capacity, are also announced.

If a guest enters an email or phone on the public form, they verify each contact
with an eight-digit code before saving. The same steps apply to new and invited
guests. Codes expire after 15 minutes; resends require a one-minute wait and are
rate-limited. After verification, guests return to the completed form to review
and explicitly confirm. Verification alone saves no response and sends no **New
RSVP** alert.

A verified contact can answer its existing invitation, keeping that invitation's
contact details. An already-answered or conflicting guest record requires its
private edit link or help from the host. Typing someone else's contact cannot
answer their invitation or reveal their private link. Guests using their
invitation link keep the existing flow.
Guests who leave both contacts blank can still create a new RSVP and save its
private edit link.

If verification delivery is unavailable, guests can retry later, use their
original invitation link, or contact the host. A contactless submission creates a
separate RSVP; it does not answer an existing invitation.

Keyboard users can use **Skip to content** at the top of each page to bypass navigation.

## Info-Only Events (No RSVPs)

Under **Settings → RSVP options**, turn off **Collect RSVPs** to run your event as an info-only flyer page. While RSVPs are off:

- The RSVP card, guest list, invitations, check-ins, potluck, message blasts, and automatic reminders are hidden and disabled.
- Any existing RSVPs or invitations stay saved in the database and reappear if you turn **Collect RSVPs** back on later (turning it off when responses exist asks for confirmation first).
- Custom questions, polls, comments, info sections, and host updates remain available on the event page.

To erase those saved RSVPs instead of keeping them, use **Delete dormant RSVPs** under **Collect RSVPs**. It appears only while RSVPs are off and some remain. After you confirm, it permanently removes each guest's RSVP with their contact details, answers to your questions, plus-ones, check-ins, and the poll votes and potluck claims made with that RSVP, so those potluck items become available again. Invitations are kept. This can't be undone, and turning **Collect RSVPs** back on won't bring the deleted RSVPs back.

## RSVP Statuses

Guests respond **Going**, **Maybe**, or **No**. You can turn off the **Maybe** option per event if you only want a yes/no.

The guest's Going confirmation uses a green circled checkmark beside its status label.

---

## Approval

Turn on **Require host approval for each RSVP** when you want to vet responses. New RSVPs then wait in a **pending** state until you **Approve** or **Decline** them from the guest list, and the guest is notified of your decision. (A pending guest's response is still recorded — they're just not approved yet.)

An RSVP can appear in the event's activity feed, with the guest's name, answer and note, before you approve it. Who sees it follows your guest-list setting. If that matters for your event, choose **Host only** for the guest list.

---

## Capacity Limits

Set a maximum number of approved primary **Going** RSVPs. Plus-ones do not consume
additional capacity slots. Guest submissions check and save under a database lock,
so simultaneous guests cannot claim the same final slot.
Hosts and co-hosts can still override guest limits when managing the guest list.
Once that limit is reached:

- Additional guests can no longer mark themselves **Going** — they'll see the event is at capacity.
- Guests can still respond **Maybe** or **No**.
- To make room, raise the capacity in Settings.

---

## Plus-Ones

- Allow or disallow plus-ones.
- Set a maximum plus-one count per guest.
- Optionally require names for plus-ones.

Plus-ones are stored on the main guest's Going RSVP. They aren't separate accounts
and don't have their own contact details. The server enforces whether plus-ones
are allowed, the configured maximum, and required names. Choosing Maybe or No
clears the companion count and names.

---

## RSVP Deadlines & Editing Gates

You can set an optional **RSVP deadline** on your event under **Settings → RSVP options**.

- **Before the deadline:** Guests can RSVP and edit their RSVP at any time.
- **After the deadline:**
  - New guests are prevented from RSVPing, and they will see a "RSVPs Closed" notice.
  - Existing guests cannot edit their RSVP from their unique edit link unless the **Allow editing RSVPs after deadline** option is enabled in settings. If disabled, their edit links will be hidden/gated.
  - A direct submission through an existing private edit link can still decline
    before the event starts, even when other post-deadline edits are disabled.
  - Hosts and co-hosts are exempt from these deadline restrictions and can manage RSVPs at any time.

The event's scheduled start is a final guest cutoff. Once `startAt` is reached, guests cannot submit
a new RSVP or change an existing one, even when post-deadline editing is enabled. A guest opening
their private edit link sees a read-only summary and instructions to contact the host. Hosts,
co-hosts, and admins can continue editing responses at any time. If the event is rescheduled into the
future, guest RSVP access automatically reopens under the normal deadline rules.

---

## Custom Questionnaires

Add your own questions to the RSVP form (dietary needs, mailing addresses, phone numbers, emergency contacts, or event terms — whatever you need):

- **Quick-add templates:** Start with one click from built-in templates for **Mailing address**, **Phone number**, **Dietary restrictions**, **Emergency contact** (with a prefilled privacy explanation for guests), **Accessibility**, and **Terms / waiver**, then customize any label, blurb, or requirement before saving.
- **Field types:** **Short text**, **Long text**, **Multiple choice**, **Checkboxes**, **Phone number** (works even when SMS notifications are off, and never sends text alerts or verification codes), **Mailing address** (structured street, optional apt/suite, city, optional state/region, postal/ZIP code, and optional country), and **Terms / waiver** (scrollable text box and/or external `http(s)` link with an agreement checkbox).
- **Changing a question's type:** You can switch a question to another type until someone answers it. After that its type is locked, so existing answers keep their meaning; add a new question instead. Choices carry over when you switch between **Multiple choice** and **Checkboxes**. Any other switch starts the question's settings empty, so after switching to **Terms / waiver**, add its text or link.
- **Helper text & Going-only questions:** Add an optional helper blurb under any question, mark questions as **Required**, or check **Going guests only** so guests replying **Maybe** or **Can't make it** skip them (switching away from Going clears Going-only answers).
- **Reordering:** drag questions to set their order on the form.

Answers appear only to hosts and co-hosts with each guest and are included in the [CSV export](guest-list.md) (with mailing addresses expanded into separate columns for mail merges). On info-only events where RSVPs are turned off, visitors answer these questions directly in a card on the event page, and hosts view responses or download the questionnaire CSV from **Settings → Questionnaire**.

---

## Guest Edit Links

Guests don't need an account to change their RSVP. Every invitation and confirmation includes a
private link unique to that guest; clicking it lets them update their status or answers until the
event starts. If a guest loses their link, see the [FAQ](faq.md).

An invited guest's first answer through their invitation link counts as their RSVP: they see the
usual "You're in!" confirmation, get a confirmation email or text at the contact you invited, and
you get a **New RSVP** alert (see [Messaging Guests & Reminders](messaging-and-reminders.md)).

After responding, a guest whose RSVP has an email or phone is told they can change it from the
link in their invitation or confirmation. Only a guest who RSVPs without any contact is asked to
copy and save their edit link. When you edit such a guest's RSVP from the guest list, the
confirmation shows **This guest's edit link** so you can copy it and send it to them yourself.

Guests can also correct their name through their private edit link while editing is allowed.
Hosts and co-hosts can correct the name when editing the RSVP from the guest list. These changes
update the guest's name for this event only; they do not rename an account or affect other events.

---

## Anti-Abuse

When the site administrator enables bot protection, every new or edited RSVP must pass an
interaction-only security check before it is saved. The same protection applies when a host or
co-host edits an RSVP or records a walk-in, because organizer accounts can also be abused. Most
legitimate users see no prompt. Separate protected tasks can remain in progress at the same time;
for example, an image upload does not block an RSVP or comment from passing its own check.

New RSVP submissions are rate-limited for each supplied email address and phone number,
both overall and per event, before any confirmation email or text is sent. When the site
administrator configures a trusted proxy IP header, additional per-IP limits help stop
abuse across different contacts. Without that configuration, unrelated guests do not share
one site-wide IP quota. Contactless RSVPs depend on the IP tier or enabled bot protection.

Password-protected events also limit password attempts. Without trusted proxy configuration,
guests share a cap of 10 attempts per event per 10 minutes. If guests on different networks
are unexpectedly sharing a limit, ask your site administrator to review
[`TRUSTED_IP_HEADER`](../admin/configuration.md#trusted_ip_header). Blocked retries do not
extend the rate-limit window; wait for it to expire before trying again.
