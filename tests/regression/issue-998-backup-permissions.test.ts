// Root cause (#998): lib/backup.ts passed an uncreated output path directly to
// pg_dump, leaving plaintext SQL backup files subject to the process umask instead
// of reserving mode 0600 exclusively beforehand and renaming atomically.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  execFile: vi.fn(),
  upsert: vi.fn(),
}));

vi.mock("child_process", () => ({
  execFile: mocks.execFile,
  default: { execFile: mocks.execFile },
}));
vi.mock("@/lib/db", () => ({
  db: { systemConfig: { upsert: mocks.upsert } },
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  safeErrorFields: () => ({}),
}));

import { runBackup } from "@/lib/backup";

describe("lib/backup.ts 0600 backup file permissions (#998)", () => {
  let tmpDir: string;

  beforeEach(() => {
    vi.clearAllMocks();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rsvp-backup-perm-"));
    vi.spyOn(process, "cwd").mockReturnValue(tmpDir);
    vi.stubEnv("DATABASE_URL", "postgresql://postgres:postgres@127.0.0.1:5432/rsvp_test");
    mocks.upsert.mockResolvedValue({});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("pre-creates partial dump with mode 0600 and atomically renames to .sql", async () => {
    mocks.execFile.mockImplementation(
      (
        _cmd: string,
        args: string[],
        _opts: unknown,
        cb: (err: Error | null, stdout: string, stderr: string) => void
      ) => {
        const fIdx = args.indexOf("-f");
        const partialPath = args[fIdx + 1];
        expect(partialPath.endsWith(".partial")).toBe(true);
        const preStat = fs.statSync(partialPath);
        expect(preStat.mode & 0o777).toBe(0o600);
        fs.writeFileSync(partialPath, "-- pg_dump output\n");
        cb(null, "", "");
      }
    );

    const filename = await runBackup();
    const backupsDir = path.join(tmpDir, "data", "backups");
    const finalPath = path.join(backupsDir, filename);
    expect(fs.existsSync(`${finalPath}.partial`)).toBe(false);
    expect(fs.existsSync(finalPath)).toBe(true);
    expect(fs.statSync(finalPath).mode & 0o777).toBe(0o600);
  });

  it("cleans up .partial file when pg_dump fails", async () => {
    mocks.execFile.mockImplementation(
      (
        _cmd: string,
        _args: string[],
        _opts: unknown,
        cb: (err: Error | null, stdout: string, stderr: string) => void
      ) => {
        cb(new Error("pg_dump failed"), "", "");
      }
    );

    await expect(runBackup()).rejects.toThrow();
    const backupsDir = path.join(tmpDir, "data", "backups");
    expect(fs.readdirSync(backupsDir)).toEqual([]);
  });

  it("generates collision-resistant names under a fixed clock and preserves existing backups on failure", async () => {
    vi.useFakeTimers();
    try {
      const fixedNow = new Date("2026-12-16T01:02:03.456Z");
      vi.setSystemTime(fixedNow);

      const backupsDir = path.join(tmpDir, "data", "backups");
      fs.mkdirSync(backupsDir, { recursive: true });
      const fixedStamp = fixedNow.toISOString().replace(/[:.]/g, "-");
      const existingFilename = `backup_${fixedStamp}_existing.sql`;
      const existingPath = path.join(backupsDir, existingFilename);
      fs.writeFileSync(existingPath, "-- existing completed backup\n", { mode: 0o600 });

      mocks.execFile.mockImplementation(
        (
          _cmd: string,
          args: string[],
          _opts: unknown,
          cb: (err: Error | null, stdout: string, stderr: string) => void
        ) => {
          const partialPath = args[args.indexOf("-f") + 1];
          fs.writeFileSync(partialPath, "-- dump content\n");
          cb(null, "", "");
        }
      );

      const first = await runBackup();
      const second = await runBackup();
      expect(first).not.toBe(second);
      expect(first).toMatch(new RegExp(`^backup_${fixedStamp}_[0-9a-f-]{36}\\.sql$`));
      expect(second).toMatch(new RegExp(`^backup_${fixedStamp}_[0-9a-f-]{36}\\.sql$`));

      mocks.execFile.mockImplementationOnce(
        (
          _cmd: string,
          _args: string[],
          _opts: unknown,
          cb: (err: Error | null, stdout: string, stderr: string) => void
        ) => {
          cb(new Error("pg_dump failed"), "", "");
        }
      );

      await expect(runBackup()).rejects.toThrow();
      expect(fs.readFileSync(existingPath, "utf8")).toBe("-- existing completed backup\n");
      expect(fs.readFileSync(path.join(backupsDir, first), "utf8")).toBe("-- dump content\n");
      expect(fs.readFileSync(path.join(backupsDir, second), "utf8")).toBe("-- dump content\n");
      expect(fs.readdirSync(backupsDir).filter((name) => name.endsWith(".partial"))).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
