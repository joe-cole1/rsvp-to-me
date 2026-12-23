// The upgrade file becomes immutable when v3.0.0 is published. From then on, add
// incremental migrations after it.
const V3_UPGRADE = "20261206120001_v3_0_0_upgrade";
const V3_FLOOR = "20261206120000_rsvp_linked_vote_claim_foreign_keys";
// Rejection list only. None of these development histories can be resumed.
const RETIRED_V3 = new Set([
  "20261206210000_postgresql_only_runtime",
  "20261208120000_rate_limit_cron_lock_timestamptz",
  "20261208160000_rsvp_contact_and_telegram_bot_id",
  "20261212120000_invite_channels",
  "20261212121000_notification_endpoints",
  "20261212130000_login_method_purposes",
  "20261212131000_account_sign_in_methods",
  "20261213090000_passkeys_and_federated_identities",
  "20261214090000_phase_5c_apprise_channels_whatsapp",
  "20261214180000_v3_upgrade_readiness_marker",
  "20261215120000_phase_7_legacy_drop",
  "20261219040000_personal_delivery_health",
  "20261219120000_admin_recovery_codes",
]);
module.exports = { V3_UPGRADE, V3_FLOOR, RETIRED_V3 };
