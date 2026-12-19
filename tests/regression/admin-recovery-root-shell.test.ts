// Root cause: container managers such as Dockhand and Portainer open terminals
// as root. Run as root, the recovery command created root-owned storage that the
// app user could not read, so every code showed "Code invalid or expired" and
// later runs as the app user failed until the container was recreated. Only the
// app creates storage now, the command adopts its owner from a root shell, and
// unusable storage is reported instead of an expired code.
import { randomUUID } from "node:crypto";
import { chownSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readGrant, storageOwner } from "@/lib/recovery/grant";
import { runCommand, startRecovery, type CommandIO } from "@/lib/recovery/operator";
import { advance, view } from "@/lib/recovery/flow";
import { Wizard } from "@/lib/recovery/Wizard";
import english from "@/messages/en-US.json";

let temp = "";
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "rsvp-recovery-shell-"));
  vi.stubEnv("TMPDIR", temp);
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(temp, { recursive: true, force: true });
});

const storage = () => join(temp, readdirSync(temp)[0]);
function shell(uid: number, become = vi.fn<CommandIO["become"]>()) {
  const io = {
    interactive: true,
    uid,
    become,
    out: vi.fn<CommandIO["out"]>(),
    err: vi.fn<CommandIO["err"]>(),
  };
  return { io, status: runCommand(io) };
}

it("never creates storage from a shell before the app has prepared it", () => {
  const { io, status } = shell(0);
  expect(status).toBe(1);
  expect(io.become).not.toHaveBeenCalled();
  expect(io.out).not.toHaveBeenCalled();
  expect(io.err).toHaveBeenCalledOnce();
  expect(readdirSync(temp)).toEqual([]);
});

it("adopts the app user's identity from a root shell so the server accepts the code", () => {
  startRecovery({}, vi.fn());
  // Tests may run as root: then hand storage to a separate app account first.
  const real = process.getuid!();
  const app = real === 0 ? 10001 : real;
  if (real === 0) chownSync(storage(), app, app);
  const { gid } = statSync(storage());
  const getuid = vi.spyOn(process, "getuid");
  const become = vi.fn<CommandIO["become"]>((uid) => void getuid.mockReturnValue(uid));

  const { io, status } = shell(0, become);

  expect(status).toBe(0);
  expect(become).toHaveBeenCalledWith(app, gid);
  expect(readGrant(io.out.mock.calls.at(-1)![0])?.stage).toBe("operator");
  expect(statSync(storage()).uid).toBe(app);
});

it("tells another non-root user which account runs the app instead of switching", () => {
  startRecovery({}, vi.fn());
  const owner = storageOwner()!;
  const { io, status } = shell(owner.uid + 1);
  expect(status).toBe(1);
  expect(io.become).not.toHaveBeenCalled();
  expect(io.err.mock.calls[0][0]).toContain(String(owner.uid));
  expect(readdirSync(storage())).toEqual([]);
});

it("reports storage owned by another user instead of an expired code", async () => {
  startRecovery({}, vi.fn());
  vi.spyOn(process, "getuid").mockReturnValue(process.getuid!() + 1);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const operator = "x".repeat(24);

  expect(await advance(new URLSearchParams({ operator }), "", false)).toEqual({
    status: "storage",
    token: "",
  });
  expect(await view(operator, false)).toBeNull();
  expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toContainEqual(
    expect.objectContaining({
      message: "admin.recovery.unavailable",
      meta: { reason: "ownership" },
    })
  );
  const page = renderToStaticMarkup(
    await Wizard({ state: null, status: "storage", locale: "en-US", upgrade: false })
  );
  expect(page).toContain(english.Ui.Recovery.storage);
  expect(page).not.toContain(english.Ui.Recovery.expired);
});
