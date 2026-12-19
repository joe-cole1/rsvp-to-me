import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const { V3_UPGRADE } = createRequire(import.meta.url)("../../../scripts/v3-migrations.cjs");
const sql = readFileSync(`prisma/postgres-migrations/${V3_UPGRADE}/migration.sql`, "utf8");

// Focused fixtures supply only the tables used by a section. The #998 suites
// separately exercise the complete upgrade against the real v2.2.1 schema.
export function upgradeSection(start: string, next: string) {
  const from = sql.indexOf("-- " + start + "\n");
  const to = sql.indexOf("-- " + next + "\n", from);
  if (from < 0 || to < 0) throw new Error("Missing v3 upgrade section: " + start);
  return sql.slice(from, to);
}
