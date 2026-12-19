import "dotenv/config";
import { runCommand } from "../lib/recovery/operator";

process.exitCode = runCommand({
  interactive: Boolean(process.stdout.isTTY),
  uid: process.getuid?.(),
  // A root shell (container managers open one by default) adopts the owner of
  // the app's recovery storage. Drop supplementary groups first; there is no way back.
  become: (uid, gid) => {
    process.setgroups?.([gid]);
    process.setgid?.(gid);
    process.setuid?.(uid);
  },
  out: (line) => console.log(line),
  err: (line) => console.error(line),
});
