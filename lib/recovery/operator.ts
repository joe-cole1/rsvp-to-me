import { logger, operatorNotice } from "../logger";
import {
  issueOperatorCode,
  lifetime,
  origin,
  prepareStorage,
  recoveryPath,
  RecoveryUnavailableError,
  storageOwner,
  type Env,
} from "./grant";

// The two ways an operator proves control of the installation. Both work on any
// hosting setup: an environment switch read at startup, or a shell in the app.
const minutes = lifetime / 60;
// Platform-specific steps live in the guide, not on the page or in startup logs.
export const recoveryGuide =
  "https://github.com/joe-cole1/rsvp-to-me/blob/main/docs/admin/admin.md#get-a-server-code-on-your-setup";
export function recoveryArmed(env: Env = process.env) {
  return env.ADMIN_RECOVERY === "true";
}
export function recoveryUrl(env: Env = process.env) {
  return origin(env) + recoveryPath;
}

// Called once by every application start (the paused upgrade listener and the
// Next.js server). It creates storage as the application user, so a later root
// shell can adopt that identity. With ADMIN_RECOVERY=true it also writes a code
// to the application's own logs, independent of LOG_LEVEL. It never throws.
export function startRecovery(env: Env = process.env, print = operatorNotice) {
  const armed = recoveryArmed(env);
  try {
    prepareStorage();
    if (!armed) return;
    const code = issueOperatorCode();
    print(
      `[admin-recovery] ADMIN_RECOVERY is on. One-time server code, valid for ${minutes} minutes: ${code}`
    );
    print(
      `[admin-recovery] Enter it at ${recoveryUrl(env)}. Restart the app for a new code. Remove ADMIN_RECOVERY once you can sign in again.`
    );
  } catch (err) {
    const reason = err instanceof RecoveryUnavailableError ? err.reason : "filesystem";
    logger.warn("admin.recovery.unavailable", { reason });
    if (armed)
      print(
        `[admin-recovery] ADMIN_RECOVERY is on, but the app cannot create recovery codes (${reason}). See ${recoveryGuide}`
      );
  }
}

const problems = {
  secret:
    "This shell does not have the app's settings (ENCRYPTION_KEY or SESSION_SECRET). Run the command inside the app container or with the app's environment.",
  ownership:
    "Recovery storage belongs to a different user. Recreate the app container, or restart the app after removing the rsvp-recovery folder from its temporary directory.",
  filesystem:
    "The app's temporary directory is not writable. Give the app a writable temporary directory, then restart it.",
};
export type CommandIO = {
  interactive: boolean;
  uid: number | undefined;
  become: (uid: number, gid: number) => void;
  out: (line: string) => void;
  err: (line: string) => void;
};
// The admin-recover command. It never creates storage: only the application
// does, so a code issued here is always readable by the server.
export function runCommand({ interactive, uid, become, out, err }: CommandIO) {
  if (!interactive) {
    err(
      "Run this in an interactive terminal (for example docker exec -it). Without one, set ADMIN_RECOVERY=true and restart the app to get a code in its logs. Never redirect the code to files."
    );
    return 1;
  }
  try {
    const owner = storageOwner();
    if (!owner) {
      err("Start the app first. It prepares recovery when it starts. Then run this again.");
      return 1;
    }
    if (uid !== undefined && uid !== owner.uid) {
      if (uid !== 0) {
        err(
          `Run this as the user that runs the app (uid ${owner.uid}). From a root shell it switches to that user automatically.`
        );
        return 1;
      }
      become(owner.uid, owner.gid);
    }
    const code = issueOperatorCode();
    out(`Open ${recoveryUrl()} and enter this private, single-use code within ${minutes} minutes:`);
    out(code);
    return 0;
  } catch (e) {
    err(
      e instanceof RecoveryUnavailableError
        ? problems[e.reason]
        : "Could not create a recovery code. Try again, or set ADMIN_RECOVERY=true and restart the app."
    );
    return 1;
  }
}
