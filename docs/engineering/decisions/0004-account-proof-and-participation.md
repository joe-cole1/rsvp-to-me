# 0004: Account proof, revocation, and participation identity

Status: Accepted

Task: `01a1dc08`.

## Decision

PostgreSQL session rows and the current user role are authoritative on every
session read (Redis was retired in [ADR 0007](0007-postgresql-only-runtime.md)). Account
deletion revokes sessions and challenges within the locked cleanup transaction.
Scheduling deletion signs out existing sessions, but a new verified
sign-in during the grace period can still cancel deletion. A non-null User.deletedAt identifies a tombstone. Live accounts can have both primary mirrors empty.

Registration stores proposed names and host-invite references only in the
short-lived paired LOGIN challenge. Successful link or code consumption applies
the registration intent. Invite usage is checked and incremented under a row
lock at proof time. Existing host/admin profiles are not overwritten by another
registration request. Resending an unexpired challenge preserves its intent.

First-administrator setup (#877, task `23f88724`) is restricted to
`INITIAL_ADMIN_EMAIL` while no ADMIN other than SYSTEM exists. The setup form can
issue a LOGIN challenge without a host invite but cannot grant a role. Setup intent
survives resends and is rechecked under the shared PostgreSQL bootstrap lock after
proof, before changing name/role. Existing hosts retain their profile names.
A stale setup claim cannot bypass another administrator or changed configuration.
The setup form's site language (#962, task `f770eeb1`) is validated against the
locale registry, carried in the same intent, and written to the installation
default only by the transaction that makes the first administrator; ineligible,
stale or repeated proofs change nothing.
Normal LOGIN bootstrap uses the same lock and excludes SYSTEM. No setup marker or
seed establishes administrator authority.

Co-host invitation links are navigation only. The recipient signs in using the
normal short-lived proof and explicitly accepts using the invited account.
Acceptance consumes the invitation and assigns membership in one transaction.
It never creates a session or performs initial-administrator promotion.
Sign-out is a same-origin POST.

Votes and potluck claims use a server-resolved RSVP id for guests, or account id
for organizers. Display names remain presentation. Per-poll/item row locks
serialize vote replacement and capacity checks. A claim is removed by its exact
id after checking guest ownership or organizer authority.

Historical participation remains visible without inferred ownership. The
migration clears old vote account links because those were recorded alongside
arbitrary guest-token authority. Existing names, quantities and vote counts are
preserved; hosts can remove historical claims. No backfill guesses an RSVP from
a matching name.

Public RSVP contact verification (#792, task `01a1e8a5`) is separate from account
sign-in and notification connections. Every supplied email and phone must be
proved through an eight-digit, single-use, 15-minute code, whether or not an
invitation exists. Requests never disclose an existing RSVP or its credential.
Verification produces a temporary receipt, not a saved response; the guest
reviews and explicitly confirms afterward. The final event transaction checks
and consumes receipts once, rechecks event rules, and resolves invitations only
by their current proved event contacts. A matching account id or historical
invitation address does not grant authority. An existing invitation retains its
contacts; conflicting or already-answered records require the private edit link.
A proved contact's successful final submission may return that RSVP's edit link.
Contactless public submissions create independent new records. Existing private
edit links, signed SMS replies and organizer edits keep their own authorization.

## Consequences

Session reads require PostgreSQL availability and fail closed on errors
(see [ADR 0007](0007-postgresql-only-runtime.md) for the PostgreSQL-only runtime). Password unlock signatures
include the current password hash, invalidating old cookies on password change
and at this upgrade. Stored images use only validated upload paths; malformed
legacy image URLs render without an image and are never fetched for social
artwork. Downgrading participation identity requires restoring a compatible
backup; the old display-name uniqueness constraint cannot represent new
same-name votes.

## Phase 4 amendment (#995)

An SMS receipt cannot establish control of Signal on the same number. A new Signal RSVP stores an event contact without creating an SMS identity. Ongoing Signal delivery requires a separate verified event binding and the guest's preferences. The public RSVP receipt grants no ongoing proof or sign-in authority. Dashboard claims require active verified sign-in identities and a unique matching event contact. Existing token URLs continue to authorize the same guest operations.

## Phase 5 amendment

[ADR 0009](0009-sign-in-methods.md) supersedes the original #996 contact assumptions. LOGIN and session-bound destination proof may conditionally link unowned RSVPs. Sessions record the method and time of proof. Method edits renew the initiating session and revoke others. Only a matching email LOGIN can bootstrap. Co-host acceptance also checks active email verification.
