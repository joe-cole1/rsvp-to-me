#!/usr/bin/env bash
set -euo pipefail
# Only the disposable local preflight/CI service. Never reset an operator database.
if [[ ! "$DATABASE_URL" =~ ^postgresql://postgres:postgres@(localhost|127\.0\.0\.1):[0-9]+/rsvp_test$ ]]; then
  echo 'Expected the isolated rsvp_test database.' >&2
  exit 1
fi
export RSVP_PARITY_SHADOW_URL="${DATABASE_URL%/*}/rsvp_parity_shadow"
node --input-type=module <<'JS'
import pg from 'pg';
const client = new pg.Client({connectionString:process.env.DATABASE_URL});
await client.connect();
try {
  await client.query("CREATE DATABASE rsvp_parity_shadow");
} finally { await client.end(); }
JS
npx prisma migrate diff --from-migrations prisma/postgres-migrations --to-schema prisma/schema.prisma --exit-code
