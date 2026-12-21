// #1056: Editing an applied migration silently leaves existing databases behind.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, it } from "vitest";
const { V3_FLOOR, V3_UPGRADE } = createRequire(import.meta.url)("../../scripts/v3-migrations.cjs");
const root = "prisma/postgres-migrations";
const history = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
function digest(names: string[]) {
  const hash = createHash("sha256");
  for (const name of names) {
    hash.update(name + "\0");
    hash.update(readFileSync(root + "/" + name + (name.endsWith(".toml") ? "" : "/migration.sql")));
  }
  return hash.digest("hex");
}
it("preserves the v2.2.1 history and deploys the immutable upgrade immediately after it", () => {
  const i = history.indexOf(V3_FLOOR);
  expect(i).toBeGreaterThanOrEqual(0);
  expect(history[i + 1]).toBe(V3_UPGRADE);
  expect(digest([...history.slice(0, i + 1), "migration_lock.toml"])).toBe(
    "eed23d851135d430a4cdfe63d88dfef207f00360f2d0127c9ea24d8ff2312bfd"
  );
  expect(digest([V3_UPGRADE])).toBe(
    "e25060f9eb56938af8051f376d7bc629d825164ca6bdfa3ad09cc97ecaebdab2"
  );
});
