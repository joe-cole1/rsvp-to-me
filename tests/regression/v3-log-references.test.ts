// v3.0.0 audit F-10: logs no longer said where something failed.
//
// Root cause: #1015 stopped logging stack lines because they can carry personal
// data, and dropped the file and line with them. New pages were also missing from
// the list of known routes, so their failures were logged as "unknown".
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger, safeErrorFields } from "@/lib/logger";
import { logRequestError } from "@/lib/request-logging";

const root = process.cwd();
const canary = "PRIVATE_CANARY";
const withStack = (...rows: string[]) =>
  Object.assign(new Error(canary), { stack: ["Error: " + canary, ...rows].join("\n") });
let output: string[];
beforeEach(() => {
  output = [];
  vi.spyOn(console, "error").mockImplementation((line: string) => void output.push(line));
});
afterEach(() => vi.restoreAllMocks());
const meta = () => JSON.parse(output[0]).meta as { frames?: string[]; route?: string };

describe("code references", () => {
  it("logs file, line and column of app code, and nothing else from the stack", () => {
    const error = withStack(
      `    at ${canary} (${root}/lib/db.ts:3:7)`,
      `    at async Promise.all (index 1)`,
      `    at ${root}/node_modules/zod/index.js:1:1`,
      `    at process.processTicksAndRejections (node:internal/process/task_queues:104:5)`,
      `    at async ${canary} (file://${root}/scripts/migrate-db.js:12:3)`,
      `    at async ${root}/lib/logger.ts:5:1`,
      `    at Foo.${canary} [as x] (${root}/app/(app)/admin/page.tsx:2:9)`,
      `    at ${root}/lib/db.ts:3:7`
    );
    logger.error("sms.config_failed", safeErrorFields(error));
    expect(meta()).toEqual({
      error: "Error",
      frames: [
        "lib/db.ts:3:7",
        "scripts/migrate-db.js:12:3",
        "lib/logger.ts:5:1",
        "app/(app)/admin/page.tsx:2:9",
      ],
    });
    expect(output[0]).not.toContain(canary);
  });

  it("reads the bundle names of a release build", () => {
    const app = fs.mkdtempSync(path.join(tmpdir(), "rsvp-log-"));
    const chunk = ".next/server/chunks/ssr/[root-of-the-server]__1hqq1rxl-a._.js";
    fs.mkdirSync(path.join(app, path.dirname(chunk)), { recursive: true });
    fs.writeFileSync(path.join(app, chunk), "x".repeat(5000));
    vi.spyOn(process, "cwd").mockReturnValue(app);
    try {
      const error = withStack(`    at async i (${app}/${chunk}:1:838)`);
      expect(safeErrorFields(error).frames).toEqual([`${chunk}:1:838`]);
    } finally {
      fs.rmSync(app, { recursive: true });
    }
  });

  it.each([
    ["a name that is not a file", `${root}/lib/${canary}.ts:1:1`],
    ["an address as a file", `${root}/lib/pat.guest@example.test.ts:1:1`],
    ["a phone number as a position", `${root}/lib/db.ts:5550100:1`],
    ["a number too long for a position", `${root}/lib/db.ts:15550100199:1`],
    ["a path outside the app", "/etc/hostname:1:1"],
    ["a path that climbs out", `${root}/lib/../../../../etc/hostname.js:1:1`],
    ["private files next to the code", `${root}/package.json:1:1`],
    ["a directory", `${root}/lib:1:1`],
    ["text around a real file", `${canary} ${root}/lib/db.ts:1:1 ${canary}`],
  ])("drops %s", (_name, position) => {
    for (const row of [`    at ${position}`, `    at f (${position})`]) {
      const fields = safeErrorFields(withStack(row));
      expect(fields.frames).toBeUndefined();
      expect(JSON.stringify(fields)).not.toMatch(/CANARY|example\.test|5550100/);
    }
  });

  it("checks references again when they are written", () => {
    logger.error("sms.config_failed", { error: "Error", frames: [`lib/${canary}.ts:1:1`] });
    expect(JSON.parse(output[0]).message).toBe("logging.invalid_event");
    expect(output[0]).not.toContain(canary);
  });

  it("survives unreadable stacks and keeps at most five", () => {
    const hostile = new Error(canary);
    Object.defineProperty(hostile, "stack", {
      get() {
        throw new Error(canary);
      },
    });
    expect(safeErrorFields(hostile)).toEqual({ error: "unknown" });
    const rows = Array.from({ length: 9 }, (_, i) => `    at ${root}/lib/db.ts:${i + 1}:1`);
    expect(safeErrorFields(withStack(...rows)).frames).toHaveLength(5);
  });
});

it("names every page and route of the app", () => {
  const files = fs
    .readdirSync(path.join(root, "app"), { recursive: true, encoding: "utf8" })
    .filter((file) =>
      /(?:^|\/)(?:page\.tsx|route\.ts|(?:opengraph|twitter)-image\.tsx?)$/.test(file)
    );
  expect(files.length).toBeGreaterThan(25);
  for (const file of files) {
    const route =
      "/" +
      file
        .replace(/(?:^|\/)(?:page\.tsx|route\.ts)$/, "")
        .replace(/\.tsx?$/, "")
        .split("/")
        .filter((part) => part && !/^\(.*\)$/.test(part))
        .join("/");
    output = [];
    logRequestError(
      new Error(canary),
      { method: "GET", headers: {} },
      { routePath: route, routeType: "render" }
    );
    expect(meta().route, "add this route to lib/logger.ts").toBe(route);
  }
});
