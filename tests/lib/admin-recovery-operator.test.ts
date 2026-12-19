// @vitest-environment jsdom
// The two setup-independent ways to get a server code: ADMIN_RECOVERY=true
// writes one to the app's logs at startup, or admin-recover runs in a shell.
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readGrant, storageOwner } from "@/lib/recovery/grant";
import {
  recoveryArmed,
  recoveryGuide,
  recoveryUrl,
  runCommand,
  startRecovery,
} from "@/lib/recovery/operator";
import { Wizard } from "@/lib/recovery/Wizard";
import { locales, type Locale } from "@/i18n/config";

let temp = "";
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "rsvp-recovery-operator-"));
  vi.stubEnv("TMPDIR", temp);
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(temp, { recursive: true, force: true });
});
function unavailableReasons(warn: { mock: { calls: unknown[][] } }) {
  return warn.mock.calls
    .map(([line]) => JSON.parse(String(line)))
    .filter((event) => event.message === "admin.recovery.unavailable")
    .map((event) => event.meta.reason);
}

describe("ADMIN_RECOVERY", () => {
  it("switches on only for the exact value true", () => {
    expect(recoveryArmed({ ADMIN_RECOVERY: "true" })).toBe(true);
    for (const value of ["false", "", "1", "TRUE", "yes", " true", undefined])
      expect(recoveryArmed({ ADMIN_RECOVERY: value })).toBe(false);
  });

  it("writes a single-use code and the site's recovery address to the app's logs", () => {
    const lines: string[] = [];
    const env = { ADMIN_RECOVERY: "true", NEXT_PUBLIC_APP_URL: "https://rsvp.example.test/x" };
    startRecovery(env, (line) => lines.push(line));

    expect(lines).toHaveLength(2);
    const code = lines[0].split(" ").at(-1)!;
    expect(readGrant(code)?.stage).toBe("operator");
    expect(recoveryUrl(env)).toBe("https://rsvp.example.test/auth/recover");
    expect(lines[1]).toContain(recoveryUrl(env));
    expect(lines.join("\n")).not.toContain("{");

    // Each start replaces the previous code.
    startRecovery(env, () => {});
    expect(readGrant(code)).toBeNull();
  });

  it("prepares storage without printing anything while switched off", () => {
    const print = vi.fn();
    startRecovery({}, print);
    expect(print).not.toHaveBeenCalled();
    expect(storageOwner()?.uid).toBe(process.getuid!());
  });

  it("logs unusable storage at startup and prints guidance only when switched on", () => {
    vi.stubEnv("ENCRYPTION_KEY", "");
    vi.stubEnv("SESSION_SECRET", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const quiet = vi.fn();
    startRecovery({}, quiet);
    expect(quiet).not.toHaveBeenCalled();
    const print = vi.fn();
    startRecovery({ ADMIN_RECOVERY: "true" }, print);
    expect(print).toHaveBeenCalledOnce();
    expect(print.mock.calls[0][0]).toContain(recoveryGuide);
    expect(unavailableReasons(warn)).toEqual(["secret", "secret"]);
    expect(readdirSync(temp)).toEqual([]);
  });
});

describe("admin-recover", () => {
  const io = (interactive: boolean) => ({
    interactive,
    uid: process.getuid?.(),
    become: vi.fn(),
    out: vi.fn(),
    err: vi.fn(),
  });

  it("refuses without a terminal and creates nothing", () => {
    startRecovery({}, () => {});
    const shell = io(false);
    expect(runCommand(shell)).toBe(1);
    expect(shell.err).toHaveBeenCalledOnce();
    expect(shell.out).not.toHaveBeenCalled();
    expect(readdirSync(join(temp, readdirSync(temp)[0]))).toEqual([]);
  });

  it("prints the recovery address and a code the server accepts", () => {
    startRecovery({}, () => {});
    const shell = io(true);
    expect(runCommand(shell)).toBe(0);
    expect(shell.become).not.toHaveBeenCalled();
    expect(shell.out.mock.calls[0][0]).toContain(recoveryUrl());
    expect(readGrant(shell.out.mock.calls[1][0])?.stage).toBe("operator");
  });

  it("explains a shell without the app's settings instead of failing", () => {
    vi.stubEnv("ENCRYPTION_KEY", "");
    vi.stubEnv("SESSION_SECRET", "");
    const shell = io(true);
    expect(runCommand(shell)).toBe(1);
    expect(shell.err).toHaveBeenCalledOnce();
    expect(readdirSync(temp)).toEqual([]);
  });
});

describe("first recovery step", () => {
  it.each(Object.keys(locales) as Locale[])(
    "offers both ways with literal values and a setup guide in %s",
    async (locale) => {
      document.body.innerHTML = renderToStaticMarkup(
        await Wizard({ state: null, locale, upgrade: true })
      );
      // Only these two literal values appear: platform commands live in the guide.
      const codes = [...document.querySelectorAll("code")].map((c) => c.textContent);
      expect(codes).toEqual(["ADMIN_RECOVERY=true", "admin-recover"]);
      expect(document.querySelector(`a[href="${recoveryGuide}"]`)?.textContent).toBeTruthy();
      expect(document.body.textContent).not.toContain("{code}");
    }
  );
});
