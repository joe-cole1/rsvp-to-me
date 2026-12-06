// Task ddb80766: GitHub's default Actions policy blocks pull_request_target on
// public repositories. The Dependabot auto-merge workflow used it, so every PR
// into main recorded a startup_failure run and Dependabot updates were never
// enrolled. No workflow may depend on that trigger.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const requireScript = createRequire(import.meta.url);
const { load } = requireScript("js-yaml") as { load: (source: string) => unknown };
const WORKFLOWS = ".github/workflows";

function triggers(file: string): string[] {
  const workflow = load(readFileSync(join(WORKFLOWS, file), "utf8")) as { on?: unknown };
  const on = workflow.on;
  if (typeof on === "string") return [on];
  if (Array.isArray(on)) return on.map(String);
  return on && typeof on === "object" ? Object.keys(on) : [];
}

describe("GitHub default pull_request_target policy", () => {
  const files = readdirSync(WORKFLOWS).filter((file) => /\.ya?ml$/.test(file));

  it("finds the repository workflows", () => {
    expect(files).toContain("dependabot-auto-merge.yml");
  });

  it.each(files)("%s does not use the blocked pull_request_target trigger", (file) => {
    expect(triggers(file)).not.toContain("pull_request_target");
  });
});
