# 0009. Sign-in methods, identity checks and recovery

Accepted for #996 · 01a269b4 · December 2026

## Decision

A SignInMethod belongs to one user. Its delivery record binds the service to one normalized destination, a bot identity when applicable, or an existing personal NotificationConnection and generation. Only one delivery method per service can be active. Cross-service phone equality grants no authority. Email and SMS retain User mirrors for imports and invitations. The Phase 5 migration provisions unverified rows, marks known deleted users with deletedAt and discards existing sessions and authentication challenges. First proof sets activatedAt. Pending accounts may prove their own direct contact. Never copy notification or RSVP proof into a sign-in record.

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

This supersedes #996's original verification exception, channel-specific change purposes and primary-contact retention rule. WhatsApp authentication awaits a compatible Apprise authentication template. Notification expansion belongs to #1018. Under #997 (Phase 6), direct Twilio SMS and Cloudflare Email Worker authentication routes are retired; account sign-in routes stay synchronized with `lib/delivery-policy.cjs` and pre-migration readiness enforces admin continuity on surviving non-retired transports.

## Phase 5B · #1017 · 01a26d37

**One method per credential.** Keep `Session.methodId` as the record of the exact proof used. Each passkey or federated identity has its own `SignInMethod` and child record. The forward migration limits the one-per-service index to delivery methods and preserves existing proofs and sessions. The first successful proof on an imported account closes direct sign-in through any other unverified contact. The owner can verify those contacts while signed in.

**Passkeys.** Use discoverable WebAuthn credentials with preferred user verification, an opaque per-account handle and a globally unique credential ID. Derive the relying-party ID from the configured canonical hostname and check the full origin. A synced credential can report an unexpected counter. Record the anomaly without locking the account on that signal alone. Require recent account proof for enrollment.

**OpenID Connect.** Use server-side authorization code exchange with S256 PKCE, state, nonce and signed ID token verification. Identify the account by the exact issuer and subject pair. Bind Telegram to the installed bot audience and verify the private chat separately. Apple stays unavailable pending evidence that the provider enforces S256. A private custom provider requires an explicit deployment trust decision.

**Provider trust and availability.** Require same-origin HTTPS endpoints for custom issuers and use `client_secret_basic` for exchange. Restrict public providers to port 443. Allow private addresses only for the exact configured origin and keep TLS verification. Cache validated discovery per process and configuration revision for five minutes. Test connections bypass this cache. Bound anonymous provider starts and passkey requests across the installation as well as per caller.

**Registration and linking.** Allow provider-only accounts under the usual host registration rules. A matching verified email or private chat on the same Telegram bot requires independent proof of the existing account and explicit linking. Leave contact mirrors untouched. A provider claim or passkey grants no invitation, RSVP, notification or bootstrap authority.

**Account switching.** A signed-in provider login switches to the account that owns the proven identity. It cannot attach that identity to the current account. Cancelling leaves the active session intact. Cancelling the completion form discards the pending transaction. Preserve a previous custom issuer's identity until the user disconnects it or explicitly approves a replacement and proves the new identity.

**Transactions and recovery.** Bind each single-use `AuthTransaction` to its purpose, browser and, for signed-in edits, initiating session. Passkey challenges expire after five minutes and provider authorizations after ten. Recheck account and configuration state before completion. A passkey for the current domain or an enabled provider matching the stored identity can satisfy a last-method check. Use the same eligibility rules for previews and changes under the configuration lock. Reject stale confirmations and retire only affected proofs. A valid configuration cannot guarantee external availability.
