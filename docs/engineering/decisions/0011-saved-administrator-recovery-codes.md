# 0011. Administrator recovery codes saved in advance

Accepted for #1050 · 55a714ec · December 2026

Amends [ADR 0010](0010-administrator-recovery.md). Server control remains the first trust anchor. This adds a second one for operators who cannot reach the server when they need to recover.

## Decision

A saved code replaces the server code and nothing else. The wizard, mailbox proof, confirmation and final checks stay the same. A code never issues a normal session, creates an account or changes roles. The holder chooses the account and the mailbox, so **a saved code is an administrator credential**. The mailbox step does not protect against a stolen one.

- **Ownership.** Codes belong to one administrator. Installation-wide codes would keep working for someone who lost the role. A code may repair any existing administrator, as a server code can.
- **Paused upgrade.** Not supported. Codes first ship in v3.0.0, so a site waiting for that upgrade cannot have any. The normal route passes the checker into `lib/recovery/flow.ts`. The paused listener passes none, and its page never mentions saved codes.
- **Form.** Five codes of 140 random bits in a 32-symbol alphabet without I, L, O and U. One repair ends the owner's set, so a larger set adds exposure without use. The count is not configurable.
- **Storage.** Only HMAC-SHA256 values, keyed from `ENCRYPTION_KEY` (or `SESSION_SECRET` when it is unset). Random codes of this size need no slow hash. The key is not in the database, so a dump holds nothing to guess against. Account exports omit the codes.
- **Checking.** Hash the input once and compare it with every active hash in constant time. Then take the owner's account lock, recheck the role and update the row only if it is still unused. Write and remove a test file in recovery storage first, so a missing, full or read-only temporary directory does not spend a code.
- **Creation.** Profile, for administrators, after a fresh identity check. Show the codes once. They stay inactive until the administrator confirms they are saved, and the previous set works until then. Confirming the active set again succeeds without changing anything, so a retry settles a lost response. Until then the page keeps the codes visible and never claims that they don't work.
- **Limits.** The wizard's existing site-wide limit applies. With `TRUSTED_IP_HEADER` set, each client also gets ten saved-code attempts per 15 minutes, counted before the shared limit.
- **Visibility.** Log pseudonymous creation and use events. Notify every administrator at use and again after the repair, because delivery is often broken at first. Notices are best effort, so Admin → Overview also shows a use for 30 days. Keep used rows for 90 days, even when the owner's account is deleted, so that deletion can't hide a use.

## What ends a code

| Event                                                  | Effect                                                 |
| ------------------------------------------------------ | ------------------------------------------------------ |
| A newer set is confirmed                               | The owner's unused codes are deleted                   |
| The owner loses the role, or deletion is scheduled     | Deleted. They stay dead if the role or account returns |
| The owner loses the role after using a code            | The final commit is refused                            |
| The owner's account is repaired through recovery       | Their remaining codes are deleted                      |
| The key that protects stored credentials changes       | No stored hash matches                                 |
| The database is restored from a dump or moved that way | No stored row matches this installation                |

Each row carries a keyed fingerprint of the PostgreSQL system identifier, the database OID and the table OID. Restoring a dump recreates the table, which changes the fingerprint and ends every code in the dump, including spent ones. A volume snapshot or a data-only restore keeps these identifiers. Spent codes can then work again, so operators must create a new set after any restore.

## Consequences

A stolen printout allows administrator takeover. Notices, Overview and replacement limit that risk without removing it. Moving the database to another server ends the codes. The wizard keeps its state on one replica, so a site with several replicas can spend a code and lose the wizard. Operators of such sites should plan on a server code.
