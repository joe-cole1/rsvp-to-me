import { createHash, createHmac, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { encryptConfig, decryptConfigStrict, getConfigEncryptionSecret } from "../crypto";
import type { Proposal } from "./repair";

// Grants only exist at runtime, outside the application bundle. Avoid asking
// Turbopack to trace dynamic filesystem paths across local database volumes.
const { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } =
  process.getBuiltinModule("fs");
const { join: file } = process.getBuiltinModule("path");

export const recoveryPath = "/auth/recover";
export const cookieName = "rsvp-recovery";
export const lifetime = 15 * 60;
export type Grant = {
  generation: string;
  expires: number;
  stage: "operator" | "choose" | "verify";
  upgrade?: boolean;
  tries: number;
  sends: number;
  proposal?: Proposal;
  proof?: string;
};
export function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

// Private to the application uid and installation. A new console invocation
// replaces any outstanding code or browser session. No bearer value on disk.
function directory() {
  const id = createHmac("sha256", getConfigEncryptionSecret())
    .update("admin-recovery-v1")
    .digest("hex");
  const dir = file(tmpdir(), "rsvp-recovery-" + id);
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077)
    throw Error("Use the application user");
  return dir;
}
export function currentGeneration(generation: string) {
  return readFileSync(file(directory(), "generation"), "utf8") === generation;
}
function store(grant: Grant, token: string) {
  if (!currentGeneration(grant.generation)) throw Error("superseded");
  const dir = directory();
  const name = digest(token);
  const path = file(dir, name);
  writeFileSync(path, encryptConfig(JSON.stringify(grant)), { flag: "wx", mode: 0o600 });
  const pointer = file(dir, name + ".new");
  writeFileSync(pointer, name, { flag: "wx", mode: 0o600 });
  let previous;
  try {
    previous = readFileSync(file(dir, "active"), "utf8");
  } catch {}
  renameSync(pointer, file(dir, "active"));
  if (previous && /^[a-f0-9]{64}$/.test(previous)) {
    try {
      unlinkSync(file(dir, previous));
    } catch {}
  }
  return token;
}
export function issueOperatorCode() {
  const generation = randomBytes(16).toString("hex");
  writeFileSync(file(directory(), "generation"), generation, { mode: 0o600 });
  return store(
    { generation, stage: "operator", tries: 0, sends: 0, expires: Date.now() + lifetime * 1000 },
    randomBytes(18).toString("base64url")
  );
}
export function readGrant(token: string, consume = false): Grant | null {
  if (!/^[\w-]{24,64}$/.test(token)) return null;
  try {
    const dir = directory();
    const name = digest(token);
    if (readFileSync(file(dir, "active"), "utf8") !== name) return null;
    const path = file(dir, name);
    const sealed = readFileSync(path, "utf8");
    // Only one concurrent request can unlink this particular generation.
    if (consume) unlinkSync(path);
    const grant: Grant = JSON.parse(decryptConfigStrict(sealed));
    return grant.expires > Date.now() && currentGeneration(grant.generation) ? grant : null;
  } catch {
    return null;
  }
}
export function rotate(grant: Grant) {
  return store(grant, randomBytes(32).toString("base64url"));
}
