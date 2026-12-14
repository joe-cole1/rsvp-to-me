# 0002: Configuration secret encryption and migration

Status: Accepted

Related issues: #328 (SEC-8 / M-5a), #339 (SEC-44)

## Context

Configuration credentials used AES-256-GCM with random IVs but a fixed scrypt
salt. The reader also accepted plaintext and some malformed encrypted values.
Removing compatibility without converting existing settings would break email,
SMS, and inbound Twilio signature verification on existing installations.

## Decision

Write `v2:salt:iv:tag:ciphertext` with independent 16-byte salts, 12-byte IVs,
and authenticated format context. Keep the existing ENCRYPTION_KEY selection
and SESSION_SECRET fallback. Normal application reads accept only authenticated
v2 values; legacy handling lives exclusively in the migration module.

Before serving requests, migrate the four known secret SystemConfig settings.
Serialize migration and administrator writes with a transaction-level table
lock. Validate all inputs, require a successful pre-conversion pg_dump when
values change, update credentials, and write the completion marker in one
transaction. Completed installations reject subsequently introduced legacy
values. Blank settings and unrelated rows are unchanged; no schema migration
is needed. Check mode changes neither settings nor the marker.

Keep a deliberate rollback command that encrypts credentials in the old format
and removes the marker in one backed-up transaction. It never restores the
whole database. Operators stop every app instance before downgrade or an
upgrade across this format boundary.

## Consequences

The default container upgrade requires no manual migration command. Failures
block startup with redacted, actionable logs and roll back secret conversion;
already completed schema migrations are separate. Secrets and original key
material are never logged. Existing plaintext containing colons is ambiguous
and requires repair through the previous application before conversion.

Source/custom deployments must have pg_dump available if credentials need
conversion. Backup failure blocks secret conversion even though the existing
schema backup remains best-effort. A successful conversion can create an
additional startup backup. Old application versions cannot read v2 values;
run the selective rollback using the newer image before downgrading. Preserve
the original encryption key and protect backups, which can contain legacy
plaintext. This work does not provide key rotation or phone-number encryption.

## Backup retention follow-up (#851)

Publish completed dumps atomically from private partial files. Startup keeps
seven schema snapshots and seven recovery snapshots independently. Conversion
and selective rollback write recovery snapshots; pre-existing unclassified dumps
belong to that pool. Only a successful replacement permits rotation. Routine
schema backups never displace conversion recovery points. Operators must copy
long-term recovery points to protected storage before their pool rotates them.
Admin lists expose metadata only; sensitive snapshot download/deletion stays a
server operation. Failed secret backups still block conversion before writes.

## v2.0.0 rollback boundary (#917 / #927)

The credential downgrade (`db:secrets --rollback`) rewrites only the four saved `SystemConfig` credentials and removes the secret-conversion marker. It is **not** a safe version downgrade path from v2.0.0 to v1.5.0 because v2.0.0's participation-identity schema migration (`20261115000000_participation_identity`) drops the legacy name-based vote uniqueness constraint, and v1.5.0 deletes every same-name vote when one guest retracts a vote. The only supported rollback from v2.0.0 to v1.5.0 is restoring the pre-upgrade database backup per [docs/admin/upgrading.md](../../admin/upgrading.md) ("Rolling back v2.0.0 to v1.5.0").

## Phase 4 amendment (#995)

The four `apprise_*_url` gateway secrets (email, SMS, Signal and WhatsApp) join the encrypted configuration registry. The API server address is public configuration. The authenticated ciphertext binds the secret to the normalized server and channel. Personal connection ciphertext includes the owner, provider and normalized server and lives only on the connection. A Telegram bot has a separate server association. Moving a secret to a new server requires explicit reconfiguration. Back up the encryption key separately from the database.

## Phase 6 amendment (#997)

Direct Cloudflare Email Worker (`cloudflare_worker_api_secret`) and direct Twilio (`twilio_auth_token`) transports are retired, while their keys remain in `CONFIG_SECRET_KEYS` under existing startup migration, backup, and integrity rules until an administrator runs explicit post-test cleanup (`clearLegacyNotificationConfigAction`). Legacy credentials that cannot be decrypted with `ENCRYPTION_KEY` / `SESSION_SECRET` still block startup recovery as before; ordinary saves never strip them implicitly.
