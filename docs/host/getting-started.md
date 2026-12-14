---
title: Getting Started as a Host
description: What RSVP to Me is, how to sign in, and the typical event workflow.
category: Getting Started
audience: host
order: 10
---

# Getting Started as a Host

**RSVP to Me** lets you create a beautiful event page, invite guests, collect RSVPs, and keep everyone in the loop — no spreadsheets, no group-text chaos. This guide gets you oriented; the rest of the guides cover each step in detail.

---

## Signing In

Choose a method you've set up on this site.

- **Passkey.** Choose **Use a passkey** or pick your saved passkey from your browser's suggestions. Follow the prompt on your device. You can cancel and use a different method.
- **Google, Telegram or your site's provider.** Choose the provider and sign in there. The site shows only the providers your administrator has enabled.
- **Email, text, Signal or Telegram code.** Choose the service beside the input and enter your email, phone number or private Telegram chat ID. Switching between SMS and Signal keeps the number you typed. Use the service you registered with, since the same number on a different service can belong to another account. WhatsApp is available for explicit notification opt-in and template invitations, not sign-in.

Enter the six-digit code within 15 minutes. For email or text you can also open the link, check the masked account and confirm **Sign in**. Using either credential retires the pair. Five incorrect attempts retire it too. An administrator welcome link fills in the address so you can request your own code.

If nothing arrives, check your address or number and the selected service. On the code screen, resend the code or choose **Send code another way** if available. For example, you can enter your email and ask for the code on a private app you previously verified. Everyone sees the same choices, even if they haven't set them up. Resending replaces the previous code and keeps the same limits. Never share a link or code.

Sessions last seven days. Sign out from your profile menu. Keep a [second way to sign in](faq.md#what-if-i-lose-access) in case you lose access to a device or provider.

### Signing up with a provider

If you're already signed in, signing in through a provider linked to another account switches you to that account. To connect a provider to your current account, start in Profile. Cancel to keep your current session. If you cancel on the final registration or linking screen, you'll need to start that request again.

You can create a host account with a provider even if it supplies no email or phone number. Enter your name and, if registration is closed, a host invite code. If your verified email or private Telegram chat matches an existing account, sign in to that account first and confirm that you want to link the provider.

Signing in with a provider or passkey does not verify an invitation address or sign you up for notifications. For a co-host invitation, verify the invited email and then accept the invitation. For an unlinked guest invitation, you may see **Claim a matching invitation** on the dashboard after verifying the matching contact.

---

## The Host Dashboard

New installations start without demo events or accounts. The server owner completes
`/setup` by verifying the configured administrator email; hosts then register using
an Admin Panel invite code unless the administrator enables open registration. An administrator can
enable sample data on a separate test instance for trying the event workflow.

After signing in, your **Dashboard** is home base. It shows:

- **Upcoming events you're hosting**
- **Past events you hosted** (for reference)
- **Events you're attending** (where you've RSVP'd Going or Maybe)
- **Pending approvals** — a heads-up when guests are waiting for you to approve their RSVP

Filter chips at the top (**Upcoming**, **Hosting**, **Open invite**, **Attended** and **All past
events**) show how many events each one holds. Chips with nothing in them are hidden, and on a
phone the row scrolls sideways.

---

## The Typical Workflow

Most events follow the same path:

1. **Create your event** — title, date, time, location. It goes live immediately. → [Creating Your Event](creating-an-event.md)
2. **Make it yours** — pick a theme, add a cover photo, edit details in place. → [Customizing Your Event Page](customizing-your-page.md)
3. **Set who can see it** — public, unlisted, or private. → [Visibility & Privacy](visibility-and-privacy.md)
4. **Invite your guests** — by email, text, or a shared link. → [Inviting Guests](inviting-guests.md)
5. **Manage responses** — approve guests, track headcount, read answers. → [Managing RSVPs](managing-rsvps.md)
6. **Keep everyone posted** — automatic reminders and your own update messages. → [Messaging Guests & Reminders](messaging-and-reminders.md)

Stuck on something? Start with the [Host FAQ & Troubleshooting](faq.md).

## Choosing Your Language

Use the language button (a 文A icon with the current language code, such as EN) beside your profile in the upper-right corner on any page, including sign-in. Signed-in choices are saved to your account and this browser; signed-out choices are saved only in this browser for one year. Your saved account preference wins at sign-in. An account without a saved choice adopts an explicitly selected browser language only after successful sign-in. Visitors who have not chosen a language see your event in [its language](customizing-your-page.md#event-language), and other pages in the site's default language, which your administrator sets (English unless they chose another).

English is the default for missing translations. German is available as **Deutsch**, Dutch as **Nederlands**, and Spanish as **Español** in the language menu. Your language changes the interface and default system messages, including email and SMS, without translating event titles, descriptions, guest notes, or other content people write. Dates still use the event's timezone. Email/SMS recipients without a saved language receive the event's language for messages about your event, otherwise the site's default language, while host-written messages and administrator template overrides stay as written. SMS invitations link directly to the event RSVP page.

Administrators can also see startup and secret-recovery snapshot metadata in the
Backups tab. Migration recovery files are managed on the server; ask your site
administrator for recovery help. Hosts and guests have no additional upgrade steps.
