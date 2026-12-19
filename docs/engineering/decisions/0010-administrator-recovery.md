# 0010. Administrator recovery

Extends ADRs 0008 and 0009. [ADR 0011](0011-saved-administrator-recovery-codes.md) adds codes saved in advance as a second way to start. An installation operator with access to the application account can already change the database and deployment. Accept that authority explicitly for recovery of an existing administrator when normal proofs are lost. Possession of an email address alone never grants recovery.

A server code provisions a short-lived, installation-local capability. Exchange it once for an HttpOnly, same-site recovery cookie. Rotate on each submission, cap guesses and sends, and keep proposed settings encrypted on the server. Use a single application replica during recovery. No recovery action issues a normal session, creates an account or changes roles.

Require receipt at the proposed address through the exact route. Recheck administrator status, normalized destination ownership and configuration under locks before writing. Revoke affected proofs and sessions, log a pseudonymous audit event, then require normal sign-in. Keep other methods and contacts intact.

Only a missing administrator route after all other readiness checks pass starts the isolated HTTP listener. Never expose Next.js or background jobs against the older schema. The operator must back up first. After confirmation rerun readiness before migrations. The standalone diagnostic remains read-only. Future recovery actions must define their own eligibility, proof, invalidation and commit checks.

Operators get the code in either of two setup-independent ways. The `admin-recover` command runs in any shell inside the application container. Setting `ADMIN_RECOVERY=true` makes every application start write a code to the application's own logs. Changing the deployment's environment needs the same authority as holding its encryption key. This deliberately accepts that anyone who can read those logs while the switch is on can use the code. Operators whose logs reach other people use the command instead. The application never writes a code to its logs unless the operator sets the switch. Admin → Overview reminds administrators to remove it. Visitors cannot trigger a code.

Only the application creates recovery storage, at startup or when it issues a code. Container terminals open as root, so the command adopts the storage owner's identity from a root shell and refuses for any other user. Unusable storage is reported as unavailable, never as an expired code.
