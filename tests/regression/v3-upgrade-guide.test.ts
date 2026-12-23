// v3.0.0 audit F-08, F-13: the guides gave commands and labels that do not exist.
//
// Root cause: consolidating the v3 migrations and renaming a button left the old
// names in the docs, and nothing compared the two. Links between the guides are
// checked too, because the corrections point at new headings.
import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import en from "@/messages/en-US.json";

const { RETIRED_V3 } = createRequire(import.meta.url)("../../scripts/v3-migrations.cjs") as {
  RETIRED_V3: Set<string>;
};
const guides = readdirSync("docs/admin").filter((name) => name.endsWith(".md"));
const read = (name: string) => readFileSync(`docs/admin/${name}`, "utf8");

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
  ]) {
    expect(headings(read(target)), `${target}#${anchor}`).toContain(anchor);
    expect(guides.some((name) => read(name).includes(`#${anchor})`))).toBe(true);
  }
});
