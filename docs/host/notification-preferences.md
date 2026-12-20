---
title: Notification Preferences
description: Choose what you get and where, add contact addresses, and change one event's notifications.
category: Messaging
audience: host
order: 65
---

# Your Notification Preferences

Open **Profile** to manage notifications. These controls cover event updates and host messages,
reminders and nudges, RSVP confirmations and decisions, and host alerts.
Invitations and sign-in links are separate. **Event updates** controls both posted-update
notifications and messages sent from the host's message composer.

Every change saves as soon as you make it. A short message confirms each change;
if a save fails, the box returns to its saved state and the message explains why.
If the page says it is out of date, reload it: the site was updated since you
opened it.

## Notifications

The **Notifications** card is a table. Each row is a kind of message: **Event
updates**, **Reminders and nudges**, **RSVP confirmations and decisions** and
**Host alerts**. Each column is a channel the site offers, such as **Email**,
**Text**, **Telegram**, **Signal**, **WhatsApp** and **Personal apps**.

Check a box to get that message on that channel. Each message goes to every channel
you check. Uncheck every box in a row to stop that message.

How many messages arrive depends on whether the address is verified:

- Every checked channel whose address is **verified** gets its own copy.
- Checked channels whose address is **not verified** share one message. We try email
  first; if it can't be used, or the service definitively rejects it, we try text. If
  a service may already have accepted the message, we stop, so an unverified address
  never gets a surprise duplicate.

So if you check multiple channels and verify each of them, each verified channel
gets its own copy. If you verify none, you get one message, as before.

For a manual host message, the host also chooses which channels to send. You receive
only channels both you and the host selected; we never switch to an unselected channel.
Each selected and permitted channel is submitted separately, including contacts marked
**On file**. Uncheck every **Event updates** box to stop manual host messages and
posted-update notifications.

Only the channels this site offers appear. For example, if the site does not send
text messages, there is no **Text** column. If the administrator adds a service
later, its column returns with the choices you had.

On a phone, each row shows its description with one checkbox per channel
underneath.

## Contact methods

**Contact info** lists your verified addresses under each offered channel (**Email**,
**Text**, **Telegram**, **Signal**).

To add one, select **+ Add** at the top of the card. Choose the channel if more than
one is available, enter the destination and select **Send code**. For **Telegram**,
open the site bot link first and tap **Start** in a private chat, then enter your
positive numeric Telegram chat ID (group and channel IDs are rejected). Enter the
eight-digit code within 15 minutes; five attempts are allowed. Wait at least one
minute between requests. Telegram attempts count toward the request limit even
if Telegram cannot find the chat. **+ Add** offers only channels that don't have
an address yet. You can have one verified address per channel. To replace one,
remove it and add the new one.

If an administrator replaces the site's Telegram bot with a different bot, earlier
Telegram connections and event bindings are paused until you verify against the new
bot; rotating the token for the same bot keeps them active.

Verifying lets you reuse the address for events. It does not turn notifications on,
change how you sign in, or replace contacts on existing events.

The **−** button next to an address withdraws that verification. Any event using
the address shows it as **Paused** until you verify again. Removing an address never
unchecks anything in the table. Replacing or removing a sign-in email or text number withdraws matching notification verification. Event contacts stay unchanged. Signal and Telegram notification subscriptions stay independent.

Choose **Use for sign-in** to enroll separately. Within 15 minutes of sign-in, enter just the code sent to the new address. After that, confirm your identity first. Choose **Also send notifications here** to verify a new contact for notifications too. Your notification preferences still decide which messages you get. Changes keep this browser signed in, end other sessions and send a generic security notice to verified methods, including the former address. Security notices ignore notification preferences.

Eligible guests, hosts and administrators can use private personal apps for code delivery. A Pushover device removed later may cause Pushover to deliver to all your devices. Removing or replacing an app connection revokes its sign-in permission. WhatsApp uses approved utility templates when you opt in and never verifies identity or enables sign-in.

## Settings for one event

To change notifications for one event, open that event:

- **Guests** choose **Manage notifications for this event** on their RSVP.
- **Hosts and co-hosts** change their alerts in the event's settings.

An event page has the same table. If you're signed in, **Use my profile settings for
this event** is on at first and the table shows your profile's choices, grayed out.
Turn it off to change the boxes for this event only; it starts from your profile's
choices. Turn it back on to follow your profile again.

If a checked channel can't be used for the event (for example, there is no phone
number, or a contact is paused), the page says so under the table. **Contact info**
below it shows each contact for the event and whether it is **Verified**, **On
file**, **Paused** or **Not verified**.

Hosts and co-hosts change only their own alerts. In event settings, **Notify
organizers of new RSVPs** decides whether alerts exist for the event; **Your RSVP
alerts** below it decides how you receive them. Alerts use your account email or
phone, or an address you verified in your profile and chose with **Use … for this
event**.

## Guests without an account

Use **Manage notifications for this event** from your private RSVP screen or
confirmation. No account is required. Keep that link private: it carries your RSVP
edit authority. Preferences remain manageable after the RSVP deadline.

The page shows masked contacts for this RSVP only. **Change** verifies a new
address and replaces that contact for this event only. A signed-in guest can
instead choose a verified address from their profile. Profile changes never
silently redirect existing event messages. If you RSVP on the public page using
an email or phone number that was already invited, the private link goes to that
invited contact, not to the page.

If you turn confirmations off, keep the private edit link shown after your RSVP; an
email or text is not guaranteed.

## Reminder schedules

Hosts choose when reminders go out; each guest's own settings choose how. Switches
save immediately. A time that has already been sent shows **already sent or
skipped**, and a time that is already over shows **time has passed**; neither will
send. Turning a time off and back on never repeats it.

Schedules from before this upgrade keep their old channel limits, shown in a notice,
until a host chooses **Let each guest's settings decide**. Equal old email/SMS times
merge; different custom-hour times remain separate. Past-due occurrences are not
replayed during upgrade.

The scheduler attempts each occurrence once. A crash or preparation failure after
its claim can lose that occurrence. Hosts do not have a delivery history or
automatic retries. If email stops working, ask your site administrator to check
recent provider attempts. The diagnostics show broad outcomes and omit recipient
details. If email stopped after a provider change, ask your administrator to
verify the site's email settings in the admin dashboard.
**Accepted** means the provider acknowledged the message. Check the inbox or
device for delivery. Event updates and saved RSVP answers remain saved when
messaging fails.

## Choosing where messages go

Guests open **Manage notifications** from their own RSVP or private confirmation. Verify a destination for the event or explicitly link a verified profile connection. Select the message types you want there. Adding a profile connection alone does not redirect an existing RSVP. SMS and Signal require separate codes, even on the same phone. A Signal code on the public form verifies the response only. Save the private edit link and use the notification settings to enable ongoing Signal delivery.

## Personal apps for guests and organizers

All signed-in accounts (guests, hosts and administrators) can add reviewed personal endpoints in Profile if the administrator enables the service. Choose a service, use a label that contains no secret, send the eight-digit verification code and enter it within 15 minutes. You can have three pending requests and five active endpoints. Select each verified endpoint you want to use, and check **Personal apps** in the message table for any category you want to receive there (**Event updates**, **Reminders and nudges**, **RSVP confirmations and decisions**, or **Host alerts**). Linked guest RSVPs and event alerts follow your profile unless you turn off inheritance and make a per-event selection. Switching an event from profile inheritance to custom destinations carries over only currently usable (non-paused, available) profile selections; paused destinations cannot be newly selected or copied across scopes, though existing same-scope paused selections stay retained and resume automatically when the pause ends (destinations paused by delivery policy—such as a disabled service, a disallowed origin, or a server mismatch—do not send while paused, whereas cached server-availability checks only affect enrollment and new selections). On **Profile** you can clear a paused selection, including for a service the administrator turned off, while per-event custom saves preserve hidden disabled-service bindings so they resume once the service is enabled again. Unauthenticated RSVP links never expose your account's personal endpoints, and unanswered-invitation nudges only go to invited contacts.

Private personal destinations (Pushover, Pushbullet, personal Telegram, Bark, Prowl and Gotify) receive the full authorized notification details, including private RSVP links where eligible. Shared destinations (Discord, Slack, ntfy, Mattermost and Google Chat) receive only minimal notices: a private or password-protected event sends a generic notice and a dashboard link, and published public or unlisted events without a password include only the event title (plus response counts for host alerts) and a dashboard link—never guest details, update text, or private links. Anyone able to read a shared topic or workspace may see those notices. Choose a private destination for full details. If the administrator moves the service, remove the paused endpoint and verify it again.

When the notification server reports that a service is unavailable, you cannot add or newly select a destination for it. Existing destinations and same-scope selections stay saved.

### Add and test a personal destination

In Profile, select Add, choose a service and follow its setup link. Paste one supported webhook or Apprise URL without query options, or fill in the fields yourself. Check the fields, give it a label and enter the eight-digit code. Use your own Telegram bot for personal delivery. Anyone who knows a public ntfy topic can read it. Choose a long random topic and restrict access where possible.

Send test checks an active destination even when it is unchecked for events. Acceptance means the service accepted the request. Check your device to confirm receipt. The minus button removes a destination. Unlink sign-in first if required.

Personal notification titles follow the same privacy rules as their messages. A shared channel shows a public event name or the site name. How titles and severity appear depends on the service.

The destination list shows recent acceptance or reported failure and a failure count. After five reported failures in a row we try to email your verified account address once. Some messages may still arrive. An accepted request resets the count. Your export includes these timestamps and the count.

For Bark, ntfy, Gotify or Mattermost, use an approved HTTPS server shown during setup. Enter its exact hostname and port in the Apprise address. Removing approval pauses that destination. It stays selected and resumes if the server is approved again. Use a private Gotify application or Prowl account only you can read. For Google Chat paste the webhook URL that Google shows, or enter the space, key and token separately.
