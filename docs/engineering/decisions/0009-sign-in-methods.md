# 0009. Sign-in methods, identity checks and recovery

Accepted for #996 · 01a269b4 · December 2026

## Decision

A SignInMethod belongs to one user. Its delivery record binds the service to one normalized destination, a bot identity when applicable, or an existing personal NotificationConnection and generation. Only one method per service can be active. Cross-service phone equality grants no authority. Email and SMS retain User mirrors for imports and invitations. The migration provisions unverified rows, marks known deleted users with deletedAt and discards existing sessions and authentication challenges. First proof sets activatedAt. Pending accounts may prove their own direct contact. Never copy notification or RSVP proof into a sign-in record.

The login registry in `lib/notifications/channels.ts` supplies the following decisions.

| Property         | Consumers                                                       |
| ---------------- | --------------------------------------------------------------- |
| loginCredential  | Code delivery, link issuance, confirmation and consumption      |
| selfStarting     | Direct identifier, registration, last-method and lockout checks |
| phoneBudgetGroup | Shared normalized phone quotas across accounts and services     |
| recipientTier    | Personal app admission and secret-bearing payload restrictions  |

SQL snapshots the allowed delivery shapes. Extend the database check and adapter tests with any registry change. Shared topics, webhooks and arbitrary URLs cannot receive credentials. Approved private device endpoints remain subject to role, provider and generation checks. No secret URL is copied into a challenge, session or export.

## Verification and recovery

- Every activated user needs a verified self-starting method. Offer a second method without requiring it. Personal apps can receive a code after identification but cannot start a login. Telegram chat IDs identify private chats on a particular site bot.
- Public service choices are site-wide. Keep source and target explicit. Create opaque flows even for unknown users, conceal private quota and delivery outcomes, and report public throttles. Queue delivery with Next.js after() once the recipient and language are resolved. A process restart can lose an unsent message. Resend starts a new proof. Never automatically switch channels.
- Store a random link digest and a keyed, purpose- and flow-separated code digest. Email and text share a 15-minute pair. A masked GET only asks for confirmation. A same-origin POST or a code can consume it once. Five failures retire the pair. Rolling failure history survives resends.
- Take the shared Telegram configuration lock, account profile lock and user row lock before mutation. Recheck session, identity and binding. Serialize failures by destination, bootstrap by installation, invitations by row and RSVP contacts by sorted event and contact keys. Configuration changes use the exclusive configuration lock. Deletion takes the account lock before cleanup.
- Verification, registration effects, conditional RSVP linking and session insertion share a transaction. Seal the cookie after commit. PostgreSQL supplies the current role and session validity. Login through the configured email is the sole initial administrator proof.
- Consume at most five guesses per challenge. Apply rolling failure caps of ten per ten minutes and thirty per day to the account and destination across purposes. Stop accepting codes after 100 consecutive account failures until successful independent proof. Resending never resets these budgets.
- A session records its method and authentication time. Within 15 minutes of proof, starting an edit needs no second existing-method challenge. This covers a typical recovery visit while limiting exposure from an unattended browser. Otherwise require IDENTITY_CHECK on a verified method. METHOD_CHANGE proves the new destination in the initiating session. Removing the current method requires proof through a survivor. Rotate the current session, revoke the others and invalidate pending proofs. Send generic notices to former and current verified routes independently of preferences.
- A matching verified change or login may claim an unowned RSVP. A later dashboard claim rechecks ownership, ambiguity and proof. Never disclose private event details or editing tokens to an unowned match.

This supersedes #996's original verification exception, channel-specific change purposes and primary-contact retention rule. WhatsApp authentication awaits a compatible Apprise authentication template. Notification expansion belongs to #1018.

## Phase 5B

#1017 adds discoverable passkeys and issuer/subject federated identities as method kinds with separate storage. Their proofs will use the same session provenance, recovery, export and readiness contracts. Provider email alone cannot link accounts. Telegram OIDC must prove the private chat mapping and current bot audience.
