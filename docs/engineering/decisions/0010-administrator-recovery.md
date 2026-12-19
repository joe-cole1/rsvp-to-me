# 0010. Administrator recovery

Extends ADRs 0008 and 0009. An installation operator with access to the application account can already change the database and deployment. Accept that authority explicitly for recovery of an existing administrator when normal proofs are lost. Possession of an email address alone never grants recovery.

A private interactive command provisions a short-lived, installation-local capability. Exchange it once for an HttpOnly, same-site recovery cookie. Rotate on each submission, cap guesses and sends, and keep proposed settings encrypted on the server. Use a single application replica during recovery. No recovery action issues a normal session, creates an account or changes roles.

Require receipt at the proposed address through the exact route. Recheck administrator status, normalized destination ownership and configuration under locks before writing. Revoke affected proofs and sessions, log a pseudonymous audit event, then require normal sign-in. Keep other methods and contacts intact.

Only a missing administrator route after all other readiness checks pass starts the isolated HTTP listener. Never expose Next.js or background jobs against the older schema. The operator must back up first. After confirmation rerun readiness before migrations. The standalone diagnostic remains read-only. Future recovery actions must define their own eligibility, proof, invalidation and commit checks.
