#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- Plain Node CLI, matching the other CJS scripts. */
// Prunes prod-deps node_modules down to the exact lockfile transitive closure
// required by runtime/operator CLI tools (prisma, tsx, startup/smoke scripts)
// before overlaying Next.js standalone output (#990).
const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_ROOTS = [
  "prisma",
  "tsx",
  // The pre-migration recovery server renders the shared form without Next.js.
  "react",
  "react-dom",
  "lucide-react",
  "nodemailer",
  "dotenv",
  "pg",
  "@prisma/adapter-pg",
  "@prisma/client",
  "bcryptjs",
  "sharp",
  "iron-session",
  // The unbundled migration and seed entry points use the structured logger via db/crypto.
  "zod",
];

function isExcludedPackage(packageName) {
  return packageName === "next" || packageName.startsWith("@next/");
}

function packageNameFromKey(packageKey) {
  const parts = packageKey.split("node_modules/");
  return parts[parts.length - 1] || "";
}

function resolveDependencyKey(packages, fromKey, depName) {
  if (isExcludedPackage(depName)) return null;
  let cursor = fromKey;
  while (cursor) {
    const candidate = `${cursor}/node_modules/${depName}`;
    const entry = packages[candidate];
    if (entry && entry.dev !== true) return candidate;
    const idx = cursor.lastIndexOf("/node_modules/");
    cursor = idx === -1 ? "" : cursor.slice(0, idx);
  }
  const topCandidate = `node_modules/${depName}`;
  const topEntry = packages[topCandidate];
  return topEntry && topEntry.dev !== true ? topCandidate : null;
}

/**
 * Computes the set of top-level package names (e.g. "prisma", "@prisma/engines")
 * in `lock.packages` reachable from `roots` through production dependencies,
 * optionalDependencies, and already-non-dev peerDependencies.
 */
function computeKeptPackages(lock, roots = DEFAULT_ROOTS) {
  const packages = lock?.packages ?? {};
  const visitedKeys = new Set();
  const queue = [];

  for (const root of roots) {
    if (isExcludedPackage(root)) continue;
    const key = `node_modules/${root}`;
    const entry = packages[key];
    if (entry && entry.dev !== true && !visitedKeys.has(key)) {
      visitedKeys.add(key);
      queue.push(key);
    }
  }

  while (queue.length > 0) {
    const currentKey = queue.shift();
    const entry = packages[currentKey];
    if (!entry) continue;

    const depMaps = [entry.dependencies, entry.optionalDependencies];
    for (const map of depMaps) {
      if (!map) continue;
      for (const depName of Object.keys(map)) {
        const resolvedKey = resolveDependencyKey(packages, currentKey, depName);
        if (resolvedKey && !visitedKeys.has(resolvedKey)) {
          visitedKeys.add(resolvedKey);
          queue.push(resolvedKey);
        }
      }
    }
  }

  const keptTopLevel = new Set();
  for (const key of visitedKeys) {
    const topMatch = /^node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(key);
    if (topMatch && !isExcludedPackage(topMatch[1])) {
      keptTopLevel.add(topMatch[1]);
    }
    const leafName = packageNameFromKey(key);
    if (leafName && !isExcludedPackage(leafName) && key === `node_modules/${leafName}`) {
      keptTopLevel.add(leafName);
    }
  }

  return keptTopLevel;
}

function pruneNodeModules(repoRoot = process.cwd(), roots = DEFAULT_ROOTS) {
  const lockPath = path.join(repoRoot, "package-lock.json");
  const nodeModulesDir = path.join(repoRoot, "node_modules");
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  const kept = computeKeptPackages(lock, roots);

  let removedPackages = 0;
  for (const entry of fs.readdirSync(nodeModulesDir, { withFileTypes: true })) {
    if (entry.name === ".bin" || entry.name.startsWith(".")) continue;
    if (entry.name.startsWith("@")) {
      const scopeDir = path.join(nodeModulesDir, entry.name);
      if (!entry.isDirectory()) continue;
      for (const scoped of fs.readdirSync(scopeDir, { withFileTypes: true })) {
        const fullName = `${entry.name}/${scoped.name}`;
        if (!kept.has(fullName)) {
          fs.rmSync(path.join(scopeDir, scoped.name), { recursive: true, force: true });
          removedPackages++;
        }
      }
      if (fs.readdirSync(scopeDir).length === 0) {
        fs.rmSync(scopeDir, { recursive: true, force: true });
      }
    } else if (!kept.has(entry.name)) {
      fs.rmSync(path.join(nodeModulesDir, entry.name), { recursive: true, force: true });
      removedPackages++;
    }
  }

  const binDir = path.join(nodeModulesDir, ".bin");
  if (fs.existsSync(binDir)) {
    for (const binEntry of fs.readdirSync(binDir)) {
      const binPath = path.join(binDir, binEntry);
      if (binEntry === "next") {
        fs.rmSync(binPath, { force: true });
        continue;
      }
      try {
        // realpathSync fails if the symlink target was pruned.
        fs.realpathSync(binPath);
      } catch {
        fs.rmSync(binPath, { force: true });
      }
    }
  }

  return { keptCount: kept.size, removedPackages };
}

module.exports = {
  DEFAULT_ROOTS,
  computeKeptPackages,
  pruneNodeModules,
};

if (require.main === module) {
  const result = pruneNodeModules();
  console.log(
    `[prune-runtime-tools] Kept ${result.keptCount} tool packages, removed ${result.removedPackages} non-tool packages.`
  );
}
