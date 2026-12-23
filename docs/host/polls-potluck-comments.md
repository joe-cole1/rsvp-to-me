---
title: Polls, Potluck & Comments
description: Gather input, coordinate what guests bring, and host the conversation.
category: Communication & Engagement
audience: host
order: 90
---

# Polls, Potluck & Comments

Three ways to make your event interactive. Enable and configure each from the event's **Settings**.

---

## Polls

Gather input from guests — vote on a date, the menu, the playlist:

- **Types:** single-choice or multi-choice.
- **Write-ins:** optionally let guests add their own options.
- **Anonymity:** show or hide voter names.
- **Locking:** lock a poll to freeze voting once you've decided.
- **Identity:** guests with the same display name have separate votes.
- **Require RSVP (Going or Maybe) to respond:** enabled by default so approved _Going_ and _Maybe_ guests can vote and suggest options. Hosts can turn this off per poll (such as a date-picking poll) so visitors can enter their name and vote before RSVPing, with their votes staying linked to their browser and automatically attaching if they RSVP later. On info-only events where **Collect RSVPs** is off, all polls are automatically open to visitors who have access to the event page.

Hidden voter names and write-in creator names are withheld from other guests in
the poll data sent to their browser. Poll names also follow guest-list privacy;
hosts retain access, and guests retain their own vote name. Vote totals and
options remain visible. Poll voting, vote retraction, and write-in activity are
withheld from viewers who cannot see the guest list.

The activity feed on the event page and on guests' dashboards follows each
poll's current setting. When you hide voter names, guests stop seeing that
poll's vote activity, including votes cast before you changed it; showing names
again brings it back. Write-ins on a poll with hidden voters appear without the
author's name. A guest who takes back a vote shows up under the name stored on
that vote, and only when a vote was actually removed. Poll activity from before
this change can't be traced to its poll, so other guests don't see who did it.
You and your co-hosts always see every entry.

Every poll, open or RSVP-only, requires a published event and access through
its privacy/password gate before a guest votes or suggests an option, even for
guests with an RSVP. When **Collect RSVPs** is off, old RSVP links cannot grant
poll access or bypass the protections for open responses. The same rule covers
potluck claims and comments.

### Removing your own votes and claims

A guest can always take back their own vote or release their own potluck claim,
even after you cancel the event, change its password or privacy, or turn off
**Collect RSVPs**. They only need to show the vote or claim is theirs: their
RSVP link, the account their RSVP is linked to, or (for open polls) the browser
they voted from. Nobody can remove someone else's vote or claim this way, and
nothing can be removed from a deleted event. Locked polls stay locked.

Open polls and anonymous comments/questionnaires on info-only events rely on
the installation's Turnstile CAPTCHA and trusted client-IP rate limits for abuse
resistance. Ask your administrator to configure both. Browser identity is not
proof of a unique person: clearing cookies or using another browser can create
a new anonymous identity. These responses are not tamper-proof, especially
without those protections. For stricter one-vote-per-guest integrity, keep
**Collect RSVPs** and **Require RSVP (Going or Maybe) to respond** enabled.

---

## Potluck

Coordinate who's bringing what (available on RSVP-enabled events; hidden when **Collect RSVPs** is off):

- **Quantity:** set a required amount for an item (e.g., 3 bottles of wine).
- **Visibility:** the potluck list and remaining quantities are visible on the event page before guests RSVP, with claimer names following the event's guest-list privacy setting.
- **Claim requirements:** claiming an item requires an approved **Going** RSVP — visitors who haven't RSVP'd _Going_ yet can follow the prompt on the potluck card to RSVP _Going_ and return straight to the list.
- **Multi-claim:** several guests can each claim part of an item until the total is met.
- **Claims:** guests claim or release their own items right on the event page.
  Guests with the same name have separate claims. Hosts can remove any specific
  claim. Quantities must be positive whole numbers; simultaneous claims cannot
  exceed the item's required amount.
- **Older claims:** claims made before participation identities were introduced
  remain visible and count toward the total. Ask the host to remove an older
  claim that has no personal removal control.

---

## Comments

A threaded comment board sits at the bottom of the event page:

- Guests and hosts can post and reply. On info-only events (**Collect RSVPs** off), any visitor who has access to the event page (including password-unlocked Private events) can comment and reply using their signed-in account or an entered display name. A signed-in commenter without a profile name appears with the part of their email address before the @, or as **Guest**. See [Names Guests See](visibility-and-privacy.md#names-guests-see).
- Hosts and co-hosts can remove any comment or reply using its **Remove comment**
  trash button. Confirm **Remove** to delete it and all replies underneath it;
  removing one reply keeps its parent and sibling replies. **Cancel** leaves it
  unchanged. If removal fails, an error appears beside that comment so you can
  try again. Administrators have the same moderation controls.
- A setting lets you show or hide comment timestamps.
