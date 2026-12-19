---
title: Host FAQ & Troubleshooting
description: Common host questions, plus managing your profile and account.
category: Help
audience: host
order: 110
---

# Host FAQ & Troubleshooting

Quick answers to the things hosts run into most.

---

## What changes for hosts in v3.0.0?

- **Sign in again once.** Old sessions, links and codes expire during the upgrade. Request a fresh link or code and verify any other imported contacts in Profile.
- **Choose how to sign in.** Depending on site settings, you can add passkeys, OpenID Connect, or codes delivered through Signal, Telegram or personal push.
- **Manage host alerts in one place.** One event switch controls host alerts. Each recipient chooses how to receive notifications.
- **Check WhatsApp invitations before retrying.** Sites can enable paid Meta utility templates except on passwordless private events. If delivery is unconfirmed, check with the guest first to avoid a duplicate message and charge.
- **Use the RSVP link in texts.** Guests can no longer reply YES, NO or MAYBE by SMS.

## What changes for hosts in v2.2.1?

- **Who can take part:** calendar downloads, votes, write-ins, potluck claims
  and comments follow the same access rules as your event page. See
  [Polls, Potluck & Comments](polls-potluck-comments.md).
- **Anonymous polls:** the activity feed no longer shows guests who voted on a
  poll that hides voters, and write-ins there show without a name. You still
  see every entry. See [Visibility & Privacy](visibility-and-privacy.md).
- **Account RSVP ownership:** signing in and opening your dashboard only link
  or show unowned RSVPs, so changing your email address or phone number never
  lets another account claim or view your existing RSVPs.

## What changes for hosts in v2.2.0?

- **Event language:** choose **Event Settings → Language** to set the language
  of an event's pages and of every message about it, for guests who haven't
  chosen their own. New events start in your saved language; existing events
  follow the site default. Text you wrote isn't translated. See
  [Event Language](customizing-your-page.md#event-language).
- **Questionnaire edits:** a question's options always match its type, and its
  type is locked once guests have answered it. See
  [Custom Questionnaires](managing-rsvps.md#custom-questionnaires).
- **Deleting RSVPs:** deleting or declining an RSVP also removes its poll votes
  and potluck claims, so they no longer count or hold potluck items. On an
  info-only event you can delete the RSVPs left from before, one at a time or
  with **Delete dormant RSVPs** in **Settings → RSVP options**. See
  [Info-only events](managing-rsvps.md#info-only-events-no-rsvps).
- **Poll privacy:** voter names a poll hides are no longer sent to the page at
  all, and poll activity follows your guest-list privacy setting. See
  [Polls, Potluck & Comments](polls-potluck-comments.md).
- **Settings that fail to save:** if an immediately saved setting can't be
  saved, it returns to the value still in effect and shows why under the
  control. Host and co-host display names save when you leave the field or
  press Enter.
- **Download my data:** download a JSON copy of your own account data from
  your profile. See [Downloading your data](#downloading-your-data).

Existing event links, RSVP edit links, and sign-ins keep working across the
upgrade after a brief restart.

## What changes for hosts in v2.1.1?

- **Info-only events:** turn off **Collect RSVPs** when creating an event or
  under **Settings → RSVP options** to run a flyer-style page with event
  details, info sections, polls, custom questions, and comments without RSVPs,
  guest lists, invitations, potluck, or reminders. Existing RSVPs and
  invitations are kept if you turn RSVPs back on later. See
  [Creating Your Event](creating-an-event.md) and
  [Managing RSVPs](managing-rsvps.md).
- **Questionnaire templates, contact/terms fields, and Going-only filter:** add
  **Phone number**, **Mailing address**, and **Terms / waiver** questions, start
  from six one-click quick-add templates, add optional descriptions, and mark
  individual questions **Going only**. See [Managing RSVPs](managing-rsvps.md).
- **Potluck and open polls:** guests see the potluck list and remaining
  quantities before RSVPing (claiming still requires an approved **Going**
  RSVP), and you can turn off **Require RSVP to respond** on individual polls so
  visitors can vote before RSVPing. See
  [Polls, Potluck & Comments](polls-potluck-comments.md).
- **Event header:** the dark background scrim behind the hero has been removed
  for a cleaner cover presentation. See
  [Customizing Your Page](customizing-your-page.md).

Existing event links, RSVP edit links, and sign-ins keep working across the
upgrade after a brief restart.

## What changes for hosts in v2.0.0?

- **Guests verify their contact details:** a guest who gives an email address
  or phone number on your public RSVP form enters a code sent to it before the
  RSVP is saved. Guests who leave both blank, and guests answering from their
  invitation link, are not asked. See [Managing RSVPs](managing-rsvps.md).
- **Event passwords:** everyone who unlocked a password-protected event enters
  the password once more after the upgrade. You can now remove a password from
  **Display options**.
- **Event URLs:** existing links keep working. New Unlisted and Private events
  get a random six-character URL, and you can edit or regenerate a URL in
  **Display options**. Renaming a URL breaks links you already shared, so send
  the new one. See [Visibility & Privacy](visibility-and-privacy.md).
- **Notification preferences:** under **Profile**, you and your guests choose
  which messages arrive by email or text. Your messages to guests follow their
  choices. See [Notification Preferences](notification-preferences.md).
- **Signing in:** the sign-in email or text also has a 6-digit code you can
  type instead of opening the link. Sign out from the menu under your avatar.
- **Co-hosts** accept an invitation by signing in with the invited email address
  and choosing **Accept invitation**.
- **Polls and potluck:** guests who share a display name now have separate votes
  and claims. Earlier vote counts and claims are kept, but guests choose again
  to mark their own vote.
- **Themes:** background effects can mix up to three icons with their own
  amount, size, speed and movement, and new occasion presets come with default
  effects. See [Customizing Your Page](customizing-your-page.md).
- **Uploads:** each account can store up to 100 MiB of covers and avatars.
  Remove unused images to free space.

Your administrator restarts the site during the upgrade, which may take longer
than usual. If sign-in, an RSVP, a code or an email or text fails afterwards,
share the time and affected event with your administrator.

## What changes for hosts in v1.5.0?

- **Languages:** use the 文A button beside your profile to switch between
  English, Deutsch, Español, and Nederlands. Emails and texts follow each
  person's saved language.
- **Inviting:** **Invite → Invite people** lets you type, paste a list, or
  import a spreadsheet, then review everyone before sending. People who
  already responded are only invited again if you tick them.
- **Guest RSVP display:** under **Settings → Display options** one table sets
  what guests see for Going, Maybe, Can't make it, and Invited. Names can be
  shown, collapsed, or hidden, and the count can be exact, 3+, or hidden, even
  when names are hidden. Existing events look the same; new events start with
  the "Can't make it" list collapsed and its count hidden, and Invited always
  starts hidden.

Event links, RSVP edit links, and sign-ins keep working, and you don't need to
recreate events or resend invitations. Your administrator may briefly restart
the site during the upgrade. If sign-in, an RSVP, an upload, or an email/text
fails afterwards, share the time and affected event with your administrator.

## A guest lost their RSVP edit link

Each guest's edit link is unique and arrives in their confirmation email. If they can't find it, ask them to RSVP again with the same email — RSVP to Me recognizes the existing response and updates it rather than creating a duplicate, and a fresh confirmation (with the link) is sent.

## A guest can't see the event

- **Private event:** only invited guests and hosts can view it. Make sure they were invited.
- **Password-protected:** they need the password you set (shared separately from the link).
- Confirm you've shared the correct event link. A link to an event that doesn't exist, or
  that was cancelled or deleted, shows a "We couldn't find that page" screen with a way home.

## A guest didn't get an email or text

- The channel may be disabled on your site (your admin controls whether email/SMS are enabled).
- The guest may have turned that channel off in their own notification preferences.
- For SMS specifically, trial messaging accounts can only reach pre-verified numbers — check with your administrator.

## Guests see my event, or get its messages, in another language

Guests who chose a language keep it. Everyone else gets the event's language from **Event Settings → Language**, or the site default if the event is set to **Site default**. Text you wrote isn't translated. See [Event Language](customizing-your-page.md#event-language).

## "The event is full"

You've hit the **capacity** limit for Going guests. Raise the capacity in the event's Settings to let more people in. See [Managing RSVPs](managing-rsvps.md).

## How do I cancel an event?

Open the event's **Settings** and mark it cancelled. This closes RSVPs and shows guests the event is no longer happening.

## How do I delete an event?

Open the event's **Settings**, scroll to the **Danger Zone** at the bottom of the main settings page, and click **Delete Event**. You will be prompted to type `DELETE` to confirm. Once deleted, the event and all guest data are permanently and irreversibly removed.

Deletion also removes pending co-host invitations, theme settings, custom RSVP
fields and reminder settings. Its cover file is deleted when no other event or
profile uses it. After account deletion, covers of retained past events stay
available, while unused uploads and your former profile image are removed
unless another retained event or profile still uses that image.

## Will guests be notified if I change the event?

Editing details doesn't automatically message guests. To tell them about a change, send an update blast — see [Messaging Guests & Reminders](messaging-and-reminders.md).

---

## Your Profile & Account

Manage your profile at `/profile`:

- **Details:** edit your display name and upload a profile picture.
- **Sign-in methods:** see which method you're using and when you last used each passkey or provider. Choose **Rename** or **Remove** for a passkey, or **Disconnect** for a provider.
- **Contact methods:** verify a new email address or number with a code, manage personal app endpoints, or opt in to WhatsApp utility-template notifications. After your first sign-in following an upgrade, verify any other imported contact here before using it to sign in.
- **Notification preferences:** turn email or SMS notifications on or off, and (when both are available) choose whether you'd like to be reached by **Email**, **SMS**, or **Both**.
- **Your data:** download a copy of your account data (see below).

### How do I add a passkey?

Choose **Create a passkey** when offered after sign-in or open **Sign-in methods** in Profile. **Not now** dismisses this invitation for future visits. You can still add a passkey in Profile later. Follow the prompts on your device to save a passkey. Give each one a recognizable name, such as “Home laptop”. Your fingerprint, face or PIN stays on your device.

### Can I connect another provider?

In **Sign-in methods**, choose **Connect** for the provider and sign in there. You can disconnect it later without deleting your account at the provider. Manage notification addresses separately under **Contact methods**.

If your administrator changes the site's provider, your old connection may appear as **Previous sign-in provider** and **Unavailable**. Sign in another way, choose **Connect** for the new provider and confirm the replacement. The old connection stays on file if you cancel or the new sign-in fails.

### What if I lose access?

**Administrator recovery** on the sign-in page works only for existing administrators. It needs a recovery code saved in advance or access to the server. If you see an upgrade pause, try again after the site administrator restores access. Hosts without a working sign-in method should contact the site administrator.

Keep a second way to sign in that you can use without the first device. A private app that receives codes only after you enter another identifier cannot serve as your only method.

Sign in with a remaining method, then remove the lost one in Profile. You must keep at least one usable method. To remove the one you signed in with, first prove another. If your last identity check was more than 15 minutes ago, the site asks you to verify again before changing methods. Adding or removing a method keeps you signed in on this browser and ends other sessions.

### Downloading your data

Under **Your data** on your profile page, select **Download my data** to save a
JSON file with your profile, RSVPs and answers, poll votes, potluck claims,
comments, co-host roles and the details of events you host. It doesn't include
your guests' names, contact details or answers. You can download it up to five
times an hour. The file includes passkey names and dates. It cannot restore a
passkey or sign you into a provider. If you plan to delete your account, download it first.

### Deleting your account

You can request account deletion from your profile settings. You'll be asked to deal with any upcoming published events first. Past events are preserved (your guests' RSVP and comment history stays intact), and your personal details are removed. Your RSVPs to other people's events are deleted, together with every poll vote and potluck claim you made, so your name no longer appears on them and those potluck items become available again.

Once requested, your account is scheduled for deletion in 30 days and you will be signed out. If you log back in within this 30-day window, you can cancel the deletion request directly from your profile settings page.
