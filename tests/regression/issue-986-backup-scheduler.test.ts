// #986/#999 root cause: pg_dump errors were printed at two boundaries and
// cron callbacks exposed arbitrary database errors, filenames and schedules.
import { format } from "node:util";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  callbacks: new Map<string, () => void>(),
  exec: vi.fn(),
  read: vi.fn(),
  unlink: vi.fn(),
  timestamp: vi.fn(),
  reminders: vi.fn(),
  deletions: vi.fn(),
  cleanup: vi.fn(),
  prune: vi.fn(),
  setting: vi.fn(),
  schedule: vi.fn(),
  validate: vi.fn(),
  stop: vi.fn(),
  release: vi.fn(),
  probe: vi.fn(),
  alert: vi.fn(),
}));
vi.mock("fs", () => ({
  default: {
    existsSync: () => true,
    readdirSync: m.read,
    unlinkSync: m.unlink,
    openSync: () => 42,
    closeSync: vi.fn(),
    chmodSync: vi.fn(),
    renameSync: vi.fn(),
    lstatSync: () => ({ isFile: () => true, size: 1, mtime: new Date() }),
  },
}));
vi.mock("child_process", () => ({ execFile: m.exec }));
vi.mock("../../scripts/pre-migration-backups.cjs", () => ({ listPreMigrationBackups: () => [] }));
vi.mock("@/lib/db", () => ({
  db: {
    $queryRaw: async () => [{}],
    $executeRaw: m.release,
    user: { findMany: m.deletions },
    systemConfig: { findUnique: m.setting, upsert: m.timestamp },
  },
}));
vi.mock("node-cron", () => ({ default: { schedule: m.schedule, validate: m.validate } }));
vi.mock("@/lib/reminders", () => ({ processReminders: m.reminders }));
vi.mock("@/lib/rateLimit", () => ({ cleanupRateLimits: m.cleanup }));
vi.mock("@/lib/delivery-diagnostics", () => ({ pruneDeliveryDiagnostics: m.prune }));
vi.mock("@/lib/notifications/lifecycle", () => ({ purgeNotificationChallenges: vi.fn() }));
vi.mock("@/lib/uploads", () => ({ cleanupOrphanedUploads: vi.fn() }));
// The scheduler imports this module on demand. Unmocked, its probe failed against
// the fake database whenever that import happened to finish before the assertion.
vi.mock("@/lib/notifications/system-alerts", () => ({
  probeSystemAlerts: m.probe,
  dispatchSystemAlert: m.alert,
}));
vi.mock("@/lib/account-deletion", () => ({
  performScheduledUserDeletion: vi.fn().mockResolvedValue({ status: "deleted" }),
}));
const secret = "PRIVATE_CANARY";
const pattern = "15 2 * * *";
const error = () =>
  Object.assign(new Error("person@example.test +15550123456 " + secret), {
    code: "EACCES",
    cmd: "pg_dump " + secret,
    stderr: secret,
    meta: { phone: secret },
  });
const fail = () => {
  throw error();
};
const records: string[] = [];
const entries = () => records.map((s) => JSON.parse(s));
beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  records.length = 0;
  m.callbacks.clear();
  vi.stubEnv("DATABASE_URL", "postgres://test@localhost/" + secret);
  vi.stubEnv("BACKUP_SCHEDULE", pattern);
  vi.stubEnv("BACKUP_KEEP_COUNT", "1");
  m.exec.mockImplementation((_program, _args, _opts, cb) => cb(null, "", ""));
  m.read.mockReturnValue([]);
  m.timestamp.mockResolvedValue(null);
  m.setting.mockResolvedValue(null);
  m.validate.mockReturnValue(true);
  m.schedule.mockImplementation((key, cb) => {
    m.callbacks.set(key, cb);
    return { stop: m.stop };
  });
  m.reminders.mockResolvedValue(undefined);
  m.deletions.mockResolvedValue([]);
  m.release.mockResolvedValue(1);
  m.probe.mockResolvedValue(undefined);
  m.alert.mockResolvedValue(undefined);
  for (const name of ["debug", "info", "log", "error", "warn"] as const)
    vi.spyOn(console, name).mockImplementation((...args) => {
      records.push(format(...args));
    });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  expect(records.join("\n")).not.toMatch(
    /PRIVATE_CANARY|person@example|15550123456|backup_.*\.sql|logging.invalid_event/
  );
});
it("preserves one scheduled subprocess failure when partial-file cleanup also fails", async () => {
  m.exec.mockImplementation((_program, _args, _opts, cb) =>
    cb(Object.assign(error(), { code: 3 }), secret, secret)
  );
  m.unlink.mockImplementation(fail);
  const { startInProcessCron } = await import("@/lib/cron-scheduler");
  await startInProcessCron();
  m.callbacks.get(pattern)!();
  await vi.waitFor(() => expect(entries().some((e) => e.message === "backup.failed")).toBe(true));
  expect(entries().filter((e) => e.level === "error")).toMatchObject([
    { message: "backup.cleanup_failed", meta: { code: "EACCES" } },
    { message: "backup.failed", meta: { phase: "scheduled", exitCode: 3, reason: "pg_dump" } },
  ]);
});
it("preserves list, timestamp, rotation and delete fallback semantics", async () => {
  const { listBackups, runBackup, deleteBackup } = await import("@/lib/backup");
  m.read.mockImplementationOnce(fail);
  expect(await listBackups()).toEqual([]);
  m.timestamp.mockRejectedValueOnce(error());
  m.read.mockReturnValue(["backup_" + secret + ".sql", "backup_second.sql"]);
  m.unlink.mockImplementation(fail);
  expect(await runBackup()).toMatch(/\.sql$/);
  expect(await deleteBackup("backup_" + secret + ".sql")).toBe(false);
  expect(
    entries()
      .filter((e) => e.level === "error")
      .map((e) => e.message)
  ).toEqual([
    "backup.list_failed",
    "backup.timestamp_failed",
    "backup.rotation_failed",
    "backup.delete_failed",
  ]);
});
it("identifies each startup and scheduled job without leaking a database error", async () => {
  for (const mock of [m.reminders, m.deletions, m.cleanup, m.prune, m.probe])
    mock.mockRejectedValue(error());
  m.validate.mockImplementation(fail);
  const { startInProcessCron } = await import("@/lib/cron-scheduler");
  await startInProcessCron();
  m.setting.mockResolvedValue({ value: secret });
  for (const callback of m.callbacks.values()) callback();
  await vi.waitFor(() =>
    expect(entries().filter((e) => e.message === "scheduler.job_failed")).toHaveLength(11)
  );
  for (const phase of ["startup", "scheduled"]) {
    expect(
      entries()
        .filter((e) => e.meta?.phase === phase)
        .map((e) => e.meta.job)
        .sort()
    ).toEqual([
      // Apprise health is only sampled on the five-minute schedule.
      ...(phase === "scheduled" ? ["probe_apprise"] : []),
      "process_expired_deletions",
      "process_rate_limit_cleanup",
      "process_reminders",
      "prune_delivery_diagnostics",
      "sync_backup",
    ]);
  }
});
it("records invalid patterns without printing them", async () => {
  m.validate.mockReturnValue(false);
  vi.stubEnv("BACKUP_SCHEDULE", secret);
  const { startInProcessCron } = await import("@/lib/cron-scheduler");
  await startInProcessCron();
  expect(entries().filter((e) => e.message === "scheduler.backup_invalid")).toHaveLength(1);
});
it.each(["start", "stop"] as const)("protects instrumentation %s failures", async (phase) => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("NEXT_PHASE", "");
  const callbacks = new Map<string, () => void>();
  const { register } = await import("../../instrumentation");
  vi.spyOn(process, "once").mockImplementation(((event: string, cb: () => void) => {
    callbacks.set(event, cb);
    return process;
  }) as typeof process.once);
  if (phase === "start") m.schedule.mockImplementation(fail);
  else m.stop.mockImplementation(fail);
  await register();
  if (phase === "stop") callbacks.get("SIGTERM")!();
  expect(entries().filter((e) => e.level === "error")).toMatchObject([
    { message: "scheduler." + phase + "_failed", meta: { code: "EACCES" } },
  ]);
});
