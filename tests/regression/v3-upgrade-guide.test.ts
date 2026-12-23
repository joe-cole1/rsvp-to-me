// v3.0.0 audit F-08, F-13: the guides gave commands and labels that do not exist.
//
// Root cause: consolidating the v3 migrations and renaming a button left the old
// names in the docs, and nothing compared the two. Links between the guides are
// checked too, because the corrections point at new headings.
//
// v3.0.0 QC: the guide said that an interrupted upgrade leaves nothing behind, that a
// refused upgrade needs only the old image, and gave a backup command that the ordinary
// user may not run. Root cause: nobody had run the commands, and nothing compared the
// guide with what the readiness check prints.
import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import en from "@/messages/en-US.json";
import readiness from "@/scripts/check-v3-readiness.cjs";

const { RETIRED_V3, V3_UPGRADE } = createRequire(import.meta.url)(
  "../../scripts/v3-migrations.cjs"
) as { RETIRED_V3: Set<string>; V3_UPGRADE: string };
const guides = readdirSync("docs/admin").filter((name) => name.endsWith(".md"));
const read = (name: string) => readFileSync(`docs/admin/${name}`, "utf8");

/** The text under a heading, up to the next heading of the same or a higher level. */
function section(title: string, name = "upgrading.md") {
  const lines = read(name).split("\n");
  const start = lines.findIndex((line) => /^#+ /.test(line) && line.replace(/^#+ /, "") === title);
  expect(start, title).toBeGreaterThan(-1);
  const level = lines[start].indexOf(" ");
  const length = lines
    .slice(start + 1)
    .findIndex((line) => /^#+ /.test(line) && line.indexOf(" ") <= level);
  return lines.slice(start, length < 0 ? undefined : start + 1 + length).join("\n");
}
/** Asserts that every text occurs, in this order. */
function inOrder(text: string, parts: string[]) {
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(part, from);
    expect(at, part).toBeGreaterThan(-1);
    from = at + part.length;
  }
}

it("never names a migration that is not in the image", () => {
  for (const name of guides)
    for (const retired of RETIRED_V3) expect(read(name), name).not.toContain(retired);
});

it("names the backup button as the screen does", () => {
  expect(JSON.stringify(en)).toContain('"createBackupNow":"Create Backup Now"');
  for (const name of guides) expect(read(name), name).not.toContain("Back Up Now");
  expect(read("upgrading.md")).toContain("Create Backup Now");
});

it("links the upgrade steps to headings that exist", () => {
  const headings = (text: string) =>
    new Set(
      [...text.matchAll(/^#+ (.+)$/gm)].map(([, title]) =>
        title
          .toLowerCase()
          .replace(/[^\p{L}\p{N} _-]/gu, "")
          .replaceAll(" ", "-")
      )
    );
  for (const [target, anchor] of [
    ["notifications.md", "start-the-sidecar-without-a-command-line"],
    ["notifications.md", "phone-numbers-without-a-country-code"],
    ["configuration.md", "smtp-settings"],
    ["upgrading.md", "if-a-migration-fails"],
    ["upgrading.md", "if-the-v3-upgrade-is-unfinished"],
    ["upgrading.md", "check-before-any-downtime"],
    ["upgrading.md", "check-before-upgrading-with-a-container-manager"],
    ["upgrading.md", "method-1-pg_dump-via-the-postgres-container-recommended"],
    ["upgrading.md", "rolling-back-v300-to-v221"],
  ]) {
    expect(headings(read(target)), `${target}#${anchor}`).toContain(anchor);
    expect(guides.some((name) => read(name).includes(`#${anchor})`))).toBe(true);
  }
});

it("explains an unfinished upgrade in the words of the readiness check", () => {
  const text = section("If the v3 upgrade is unfinished");
  const states = Object.entries(readiness.V3_UNFINISHED);
  expect(states.map(([state]) => state)).toEqual(["running", "complete", "absent", "unclear"]);
  inOrder(
    text,
    states.map(([, { says }]) => `**"${says}"**`)
  );
  for (const [state, { says, advice }] of states) {
    const guide = text.split(`**"${says}"**`)[1].split(/^\*\*/m)[0];
    const expected = { complete: "--applied", absent: "--rolled-back" }[state];
    for (const option of ["--applied", "--rolled-back"]) {
      const command = `prisma migrate resolve ${option} ${V3_UPGRADE}`;
      expect(guide.includes(command), `guide: ${state} ${option}`).toBe(option === expected);
      expect(advice.join("\n").includes(command), `script: ${state} ${option}`).toBe(
        option === expected
      );
    }
  }
  expect(text).toContain("Never run `--applied` unless the check printed it");
  expect(read("upgrading.md")).not.toContain("leaves none of it behind");
});

it("backs up outside the app's folders and never over an earlier backup", () => {
  // ./data/backups belongs to the app's own user, so an ordinary shell can't write there.
  for (const name of guides) expect(read(name), name).not.toMatch(/>\s*\.\/data\/backups\//);
  const text = section("Method 1: pg_dump via the Postgres Container (recommended)");
  const [files, , data] = [...text.matchAll(/```bash\n([\s\S]*?)```/g)].map((block) =>
    block[1].trim().split("\n")
  );
  for (const block of [files, data]) {
    expect(block[0].trim()).toMatch(/^mkdir "\$HOME\/rsvp-backup-v2\.2\.1[^"]*" &&$/);
    for (const line of block.slice(0, -1)) expect(line).toMatch(/&&$/);
  }
  expect(data.join("\n")).toContain("cp postgres:/tmp/rsvp-backup.sql");
});

it("puts the upgrade steps in an order that works", () => {
  const upgrade = section("Performing the Upgrade");
  inOrder(upgrade, [
    "### Check before any downtime",
    "rsvp-to-me:2.2.1",
    "-f v3-check.yml run --rm --no-deps app node scripts/check-v3-readiness.cjs",
    "### Prepare the deployment",
    "(#method-1-pg_dump-via-the-postgres-container-recommended)",
    "replace the old file",
    "rsvp-to-me:3.0.0",
    "OPEN_REGISTRATION",
    "### Check the candidate before it can write",
    "docker-compose.release.yml run --rm --no-deps app node scripts/check-v3-readiness.cjs",
    "### Recreate the stack",
    "docker-compose.release.yml up -d --remove-orphans",
  ]);
  const manager = section("Upgrade with a container manager");
  inOrder(manager, ["rsvp-to-me:2.2.1", "v3-check:", "#### Upgrade the stack"]);
  // v2.2.1 does not start without Redis, so the old image alone is not enough.
  for (const text of [section("Check the candidate before it can write"), manager]) {
    for (const needed of ["REDIS_URL", "REDIS_PASSWORD", ":2.2.1", "do not start v2.2.1"])
      expect(text).toContain(needed);
  }
  const release = section("v3.0.0 release");
  expect(release).toContain("**Pin v2.2.1 until you are ready.**");
  expect(release).toContain("**`OPEN_REGISTRATION` is now read from `.env`.**");
});

it("gives complete commands for going back to v2.2.1", () => {
  const text = section("Rolling back v3.0.0 to v2.2.1");
  inOrder(text, [
    "stop app",
    "RENAME TO rsvp_db_v3",
    "CREATE DATABASE rsvp_db",
    "ON_ERROR_STOP=1 -d rsvp_db -f",
    "app:/app/data/uploads/",
    ".env",
    "Do not leave `latest`",
    "up -d --remove-orphans",
    "DROP DATABASE rsvp_db_v3",
  ]);
});

it("names buttons and tabs in the upgrade guide as the screens do", () => {
  const labels = JSON.stringify(en);
  for (const label of [
    "Database backups",
    "Create Backup Now",
    "Email Setup",
    "Send test email",
    "Verify replacement",
    "Clear legacy settings",
    "Clear keys",
  ]) {
    expect(labels, label).toContain(`"${label}"`);
    expect(read("upgrading.md"), label).toContain(label);
  }
  expect(read("upgrading.md")).not.toMatch(/System Configuration|Admin → Backups|→ \*\*Backups/);
});
