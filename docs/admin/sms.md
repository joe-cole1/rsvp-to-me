---
title: SMS Setup
description: Twilio integration, account setup, limits, and costs.
category: Configuration
audience: admin
order: 40
---

# SMS Setup Guide (Twilio)

SMS messaging in RSVP to Me is powered by Twilio and is entirely optional. This guide walks you through creating a Twilio account, acquiring a phone number, and connecting it to your installation.

---

## Table of Contents

1. [What SMS Enables](#what-sms-enables)
2. [What You Need](#what-you-need)
3. [Step 1 — Create a Twilio Account](#step-1--create-a-twilio-account)
4. [Step 2 — Get a Phone Number](#step-2--get-a-phone-number)
5. [Step 3 — Find Your Credentials](#step-3--find-your-credentials)
6. [Step 4 — Configure RSVP to Me](#step-4--configure-rsvp-to-me)
7. [Testing SMS](#testing-sms)
8. [Trial Account Limitations](#trial-account-limitations)
9. [Costs](#costs)
10. [Disabling SMS](#disabling-sms)
11. [Troubleshooting](#troubleshooting)

---

## What SMS Enables

Without SMS configured, the app works entirely through email. Hosts who simply want to collect guest phone numbers for their own records can still add a **Phone number** question under **Settings → Questionnaire** without configuring Twilio; those answers are host-only and are never verified by SMS or used for text notifications. With Twilio connected, you gain:

| Feature                         | Description                                                                                                      |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Magic Link Sign-In via Text** | Users can sign in by entering their phone number instead of email.                                               |
| **SMS Invitations**             | Send event invitations directly to guest phone numbers.                                                          |
| **RSVP Confirmations**          | Guests receive an automated text confirming their Going/Maybe status.                                            |
| **Host RSVP Alerts**            | Hosts receive a text when a guest RSVPs, including the guest's name, status, note, and a link to the guest list. |
| **Approval Notifications**      | Guests receive updates when their RSVPs are approved/declined.                                                   |
| **Event Update Blasts**         | Send immediate text notifications to all Going/Maybe guests.                                                     |
| **Automated Reminders**         | Schedule text reminders 7 days, 1 day, or N hours before the event.                                              |

Each recipient checks which channels each kind of message uses, in their Profile or private RSVP management page, with optional event exceptions. Every checked channel with a verified address gets its own copy; unverified addresses share one message, email first, then text. Each organizer controls their own alert preferences. Hosts choose whether to generate new-RSVP alerts and when to schedule reminders. See [Notification Preferences](../host/notification-preferences.md).

---

### Event-update notifications

Activity updates now reach phone-only RSVPs using the default **Both** preference.
An explicit **SMS** choice permits only SMS; it does not fall through to email
when a phone destination is absent. Guest SMS opt-outs and the site-wide SMS
switch are honored by this update path. Twilio configuration must include the
account SID, auth token, and sending phone number.

The host sees aggregate submission results after posting. A Twilio message
acknowledgement counts as **accepted for processing**, not delivered. Individual
rejections are reported as failures; ambiguous failures and timeouts are uncertain
and do not trigger another channel. The update remains posted. RSVP confirmations/decisions,
automatic reminders, organizer alerts and manual blasts also enforce recipient preferences.
Manual blasts use the **Event updates** preference, current event contacts and paused-contact
rules. The host's channel choice limits delivery; an SMS-only blast never falls back to email.
Counts distinguish provider acceptance, skipped contacts, failed submissions and uncertainty.
Authentication and initial invitations remain separate. See [Email Setup](email.md#event-update-delivery-results-335)
for the shared policy and limits.

## What You Need

- A Twilio account (a free trial is available).
- A credit card (to verify identity, even on free trial accounts).
- A Twilio phone number with SMS capabilities (~$1.15/month in the US).

---

## Step 1 — Create a Twilio Account

1. Go to [Twilio Signup](https://www.twilio.com/try-twilio).
2. Fill in your name, email, and choose a password.
3. Verify your email address by clicking the verification link sent to your inbox.
4. Verify your personal phone number by entering the verification code sent via SMS.
5. Answer the developer onboarding questions (any answers work; they just customize your dashboard view).

Your new trial account starts with approximately $15.00 in free credit.

---

## Step 2 — Get a Phone Number

Trial accounts include one free phone number. To purchase one:

1. Go to your [Twilio Console](https://console.twilio.com).
2. Look for the **Get a Twilio phone number** button on the home page, or navigate to **Phone Numbers** > **Manage** > **Buy a number** in the left sidebar.
3. Choose your country.
4. Under **Capabilities**, check the **SMS** box.
5. Click **Search** and select a number from the list.
6. Click **Buy** (it will use your free trial credit).
7. Note down the phone number in E.164 format.

### E.164 Phone Format

E.164 means: `+` country code + full phone number, with no spaces, dashes, or parentheses.

| Country        | Display Format   | E.164 Format    |
| -------------- | ---------------- | --------------- |
| USA / Canada   | `(555) 867-5309` | `+15558675309`  |
| United Kingdom | `07911 123456`   | `+447911123456` |
| Australia      | `0412 345 678`   | `+61412345678`  |

---

## Step 3 — Find Your Credentials

Your account keys are displayed on your Twilio Console home page under the **Account Info** section.

1. **Account SID**: A unique identifier starting with `AC` (e.g. `ACyour_account_sid_here`).
2. **Auth Token**: Click the eye icon (👁) to reveal your authentication token.
3. **Phone Number**: Your E.164 formatted Twilio phone number.

> **Warning:** Your Auth Token grants complete access to your Twilio account billing. Keep it private and never share it.

---

## Step 4 — Configure RSVP to Me

Add the three Twilio configuration variables to your `.env` file:

```env
TWILIO_ACCOUNT_SID="ACyour_account_sid_here"
TWILIO_AUTH_TOKEN="your_auth_token_here"
TWILIO_PHONE_NUMBER="+15558675309"
```

Restart your container to load the environment changes:

```bash
docker compose restart app
```

> You can also enter these credentials in the Admin Panel under **Admin → SMS** instead of (or in addition to) the `.env` file. Admin Panel values take precedence and apply without a restart.

---

## Enabling Reply-to-RSVP (Inbound SMS)

Guests who receive an invitation by text can reply **YES**, **NO**, or **MAYBE** to set their RSVP — no link required. For this to work, point your Twilio number's incoming-message webhook at your installation:

1. In the Twilio Console, go to **Phone Numbers → Manage → Active Numbers** and open your number.
2. Under **Messaging**, set **A message comes in** to **Webhook**, with the URL:
   ```
   https://yourdomain.com/api/webhooks/twilio
   ```
   Use the `HTTP POST` method.
3. Save. Incoming replies are validated against your Twilio Auth Token, matched to the guest's pending invitation by phone number, and applied to their RSVP.

Replies use the same server-side RSVP service as the web form. Event start,
deadline, Maybe and capacity rules apply before a response is saved. Existing
private RSVP links can use the post-deadline editing setting; a late decline
remains possible before the event starts. The first saved answer sends the usual
confirmation and organizer alert and records activity; later duplicate replies
do not send another first-response alert. Resent invitations for the same RSVP
count as one pending invitation.

Use full international numbers with the `+` country code for new SMS invitations.
Presentation spaces, dashes, parentheses and dots are ignored when matching.
For existing North American invitations, a sender such as `+15551234567` also
matches stored `15551234567` or `5551234567`. Other national formats have no
inferred country: use the international form. This compatibility does not merge
or rewrite account identities. An invitation only authorizes a reply or an edit
link when its current RSVP still has the matching phone and belongs to the same
event. Changed contacts and cross-event historical links are ignored.

Capacity serialization uses PostgreSQL advisory locks. A
database lock/transaction failure saves no response and sends no success
confirmation; the guest can retry after database service is restored.

> This step is only needed if you want guests to RSVP by replying to texts. Outbound SMS (confirmations, reminders, blasts) works without it.

> **Note:** The inbound webhook validates the signature against the **same** Twilio Auth Token used for outbound SMS — whether you set it in the Admin Panel (stored encrypted at rest) or in `.env`, with the Admin Panel value taking precedence. If you configured Twilio only in the Admin Panel, reply-to-RSVP works with no `TWILIO_AUTH_TOKEN` env var. If every inbound reply returns a signature error, confirm the token in **Admin → SMS** matches the one in your Twilio Console.

---

## Testing SMS

You can test your connection directly from the Admin Panel:

1. Log in to the application as an `ADMIN` user.
2. Navigate to `/admin` and select the **SMS** tab.
3. Click **Send Test SMS**.
4. Type your verified phone number (in E.164 format) and click Send.
5. Verify that the text message arrives.

If a test fails, check `sms.test_failed` and its HTTP status or network code.
For `sms.token_failed` or `sms.config_failed`, verify database access and
the fallback environment settings. `sms.unconfigured` means the SMS could
not be sent. Check Twilio's own messaging history for recipient-level details.

_Note: If using a trial account, you can only send test messages to verified caller IDs (see below)._

---

## Trial Account Limitations

Twilio trial accounts have two main restrictions:

### 1. Send Only to Verified Numbers

You can only send SMS messages to phone numbers that you have explicitly verified in your Twilio Console.

- To verify a number, go to **Phone Numbers** > **Verified Caller IDs** > [Add a Verified Caller ID](https://console.twilio.com/us1/account/verified-caller-ids/add).
- Enter the phone number and input the code Twilio sends to verify it.

### 2. Trial Account Watermark

All SMS messages sent from a trial account will begin with:
`Sent from your Twilio trial account - `

### Upgrading your Account

To remove both restrictions, click **Upgrade Project** at the top of the Twilio Console and add a credit card. Your remaining trial credit will carry over.

---

## Costs

Twilio bills on a per-message usage model.

- **US Phone Number Rent:** ~$1.15 per month.
- **Outbound SMS (US):** ~$0.0079 per message.
- **Outbound SMS (International):** Varies by country.

For an event with 30 guests receiving 2 text alerts, the estimated SMS cost is under $0.50.
For the latest pricing, see the [Twilio SMS Pricing Page](https://www.twilio.com/en-us/sms/pricing/us).

---

## Disabling SMS

To return to email-only mode, clear the three Twilio variables in your `.env` file:

```env
TWILIO_ACCOUNT_SID=""
TWILIO_AUTH_TOKEN=""
TWILIO_PHONE_NUMBER=""
```

Restart your container:

```bash
docker compose restart app
```

---

## Troubleshooting

### "Authentication Error" / Code 20003

Your `TWILIO_ACCOUNT_SID` or `TWILIO_AUTH_TOKEN` is incorrect. Recopy both values carefully from your Twilio Console.

### "Invalid From Phone Number" / Code 21606

The phone number set in `TWILIO_PHONE_NUMBER` is not formatted correctly, or is not owned by your Twilio account. Make sure it uses E.164 format and appears in your Active Numbers list.

### "Unverified Number" / Code 21608

You are trying to send a text to a guest's number on a trial account. You must verify their number in the Verified Caller IDs console first, or upgrade to a paid account.

### Messages are not arriving

- Check the Twilio Console **Monitor** > **Logs** > **Messaging** to check for delivery errors.
- Confirm that the recipient's phone number contains a country code in their Profile settings.
