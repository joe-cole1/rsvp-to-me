import { describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { computeKeptPackages, pruneNodeModules } =
  require("../../scripts/prune-runtime-tools.cjs") as {
    computeKeptPackages: (lock: unknown, roots?: string[]) => Set<string>;
    pruneNodeModules: (
      repoRoot?: string,
      roots?: string[]
    ) => {
      keptCount: number;
      removedPackages: number;
    };
  };

describe("prune-runtime-tools", () => {
  it("keeps transitive dependencies and optionalDependencies while ignoring peerDependencies, dev packages, and Next", () => {
    const lock = {
      packages: {
        "": { name: "app" },
        "node_modules/prisma": {
          dependencies: { "@prisma/engines": "1.0.0" },
          peerDependencies: { typescript: ">=5.0.0", next: "^16.0.0" },
        },
        "node_modules/@prisma/engines": {
          dependencies: { "helper-dep": "1.0.0" },
          optionalDependencies: { "@img/sharp-linuxmusl-x64": "1.0.0" },
        },
        "node_modules/@prisma/engines/node_modules/helper-dep": {
          dependencies: { "hoisted-leaf": "1.0.0" },
        },
        "node_modules/hoisted-leaf": {},
        "node_modules/@img/sharp-linuxmusl-x64": {},
        "node_modules/typescript": {},
        "node_modules/next": { dependencies: { "@next/env": "16.0.0" } },
        "node_modules/@next/env": {},
        "node_modules/lucide-react": {},
        "node_modules/dev-only-pkg": { dev: true },
      },
    };

    const kept = computeKeptPackages(lock, ["prisma", "dev-only-pkg", "next"]);
    expect([...kept].sort()).toEqual([
      "@img/sharp-linuxmusl-x64",
      "@prisma/engines",
      "hoisted-leaf",
      "prisma",
    ]);
  });

  it("prunes non-tool directories, empty scopes, dangling bins, and .bin/next", () => {
    const root = mkdtempSync(join(tmpdir(), "rsvp-prune-tools-"));
    try {
      const nm = join(root, "node_modules");
      mkdirSync(join(nm, "prisma", "build"), { recursive: true });
      mkdirSync(join(nm, "tsx", "dist"), { recursive: true });
      mkdirSync(join(nm, "next", "dist", "bin"), { recursive: true });
      mkdirSync(join(nm, "@radix-ui", "themes"), { recursive: true });
      mkdirSync(join(nm, ".bin"), { recursive: true });

      writeFileSync(join(nm, "prisma", "build", "index.js"), "");
      writeFileSync(join(nm, "tsx", "dist", "cli.mjs"), "");
      writeFileSync(join(nm, "next", "dist", "bin", "next"), "");
      symlinkSync("../prisma/build/index.js", join(nm, ".bin", "prisma"));
      symlinkSync("../tsx/dist/cli.mjs", join(nm, ".bin", "tsx"));
      symlinkSync("../next/dist/bin/next", join(nm, ".bin", "next"));
      symlinkSync("../@radix-ui/themes/cli.js", join(nm, ".bin", "radix"));

      writeFileSync(
        join(root, "package-lock.json"),
        JSON.stringify({
          packages: {
            "node_modules/prisma": {},
            "node_modules/tsx": {},
            "node_modules/next": {},
            "node_modules/@radix-ui/themes": {},
          },
        })
      );

      const result = pruneNodeModules(root, ["prisma", "tsx"]);
      expect(result).toEqual({ keptCount: 2, removedPackages: 2 });
      expect(existsSync(join(nm, "prisma"))).toBe(true);
      expect(existsSync(join(nm, "tsx"))).toBe(true);
      expect(existsSync(join(nm, "next"))).toBe(false);
      expect(existsSync(join(nm, "@radix-ui"))).toBe(false);
      expect(existsSync(join(nm, ".bin", "prisma"))).toBe(true);
      expect(existsSync(join(nm, ".bin", "tsx"))).toBe(true);
      expect(existsSync(join(nm, ".bin", "next"))).toBe(false);
      expect(existsSync(join(nm, ".bin", "radix"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps CLI and standalone recovery dependencies while excluding Next and build tools", () => {
    const repoRoot = join(__dirname, "..", "..");
    const lock = JSON.parse(readFileSync(join(repoRoot, "package-lock.json"), "utf8")) as unknown;
    const kept = computeKeptPackages(lock);

    for (const required of [
      "prisma",
      "@prisma/engines",
      "@prisma/client",
      "@prisma/adapter-pg",
      "tsx",
      "esbuild",
      "lucide-react",
      "react",
      "react-dom",
      "nodemailer",
      "dotenv",
      "pg",
      "bcryptjs",
      "sharp",
      "iron-session",
      "zod",
    ]) {
      expect(kept.has(required), `${required} must be kept`).toBe(true);
    }

    for (const excluded of ["next", "typescript", "vitest", "eslint", "@playwright/test"]) {
      expect(kept.has(excluded), `${excluded} must be excluded`).toBe(false);
    }
    expect([...kept].some((name) => name.startsWith("@next/"))).toBe(false);
  });
});
