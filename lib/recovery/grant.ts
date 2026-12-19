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
export type Env = Readonly<Record<string, string | undefined>>;
export function origin(env: Env = process.env) {
  // Dynamic lookup also works when the container was built without the site URL.
  return new URL(env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").origin;
}
export type Grant = {
  generation: string;
  expires: number;
  stage: "operator" | "choose" | "verify";
  upgrade?: boolean;
  tries: number;
  sends: number;
  proposal?: Proposal;
  proof?: string;
  // The administrator whose saved code opened this wizard. Unset for a server code.
  issuer?: string;
};
export function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

// Storage this process cannot use. Callers report it instead of an expired code.
export class RecoveryUnavailableError extends Error {
  constructor(readonly reason: "ownership" | "filesystem" | "secret") {
    super(reason);
    this.name = "RecoveryUnavailableError";
  }
}
function location() {
  let secret: string;
  try {
    secret = getConfigEncryptionSecret();
  } catch {
    throw new RecoveryUnavailableError("secret");
  }
  const id = createHmac("sha256", secret).update("admin-recovery-v1").digest("hex");
  return file(tmpdir(), "rsvp-recovery-" + id);
}
// Private to the application uid and installation. A new console invocation
// replaces any outstanding code or browser session. No bearer value on disk.
// Only the application creates it (prepareStorage at startup, or an issued
// code): a root shell inside the container must never own it.
function directory() {
  const dir = location();
  let stat;
  try {
    mkdirSync(dir, { mode: 0o700, recursive: true });
    stat = lstatSync(dir);
  } catch {
    throw new RecoveryUnavailableError("filesystem");
  }
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077)
    throw new RecoveryUnavailableError("ownership");
  return dir;
}
// The folder can look right on a full or read-only disk, so write what a session
// needs and remove it again. Callers rely on this before spending a saved code.
export function prepareStorage() {
  const probe = file(directory(), randomBytes(16).toString("hex") + ".probe");
  try {
    writeFileSync(probe, Buffer.alloc(16384, 1), { flag: "wx", mode: 0o600 });
  } catch {
    throw new RecoveryUnavailableError("filesystem");
  } finally {
    try {
      unlinkSync(probe);
    } catch {}
  }
}
// Who owns existing storage, without creating it. Lets the console command
// act as the application user from a root shell.
export function storageOwner(): { uid: number; gid: number } | null {
  const dir = location();
  let stat;
  try {
    stat = lstatSync(dir);
  } catch {
    return null;
  }
  if (!stat.isDirectory()) throw new RecoveryUnavailableError("ownership");
  return { uid: stat.uid, gid: stat.gid };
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
function issue(start: Pick<Grant, "stage" | "upgrade" | "issuer">, token: string) {
  const generation = randomBytes(16).toString("hex");
  writeFileSync(file(directory(), "generation"), generation, { mode: 0o600 });
  return store(
    { ...start, generation, tries: 0, sends: 0, expires: Date.now() + lifetime * 1000 },
    token
  );
}
export function issueOperatorCode() {
  return issue({ stage: "operator" }, randomBytes(18).toString("base64url"));
}
// A saved code was already spent in the database. This is the browser's cookie.
export function issueSavedSession(issuer: string) {
  return issue({ stage: "choose", upgrade: false, issuer }, randomBytes(32).toString("base64url"));
}
export function readGrant(token: string, consume = false): Grant | null {
  if (!/^[\w-]{24,64}$/.test(token)) return null;
  // Unusable storage is reported, never mistaken for an unknown or expired code.
  const dir = directory();
  try {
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
