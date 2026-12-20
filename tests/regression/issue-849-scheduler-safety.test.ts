vi.mock("@/lib/uploads", () => ({ cleanupOrphanedUploads: vi.fn().mockResolvedValue(undefined) }));
// #849 root causes: stale lock owners deleted replacement locks; deletion logs
// retained erased contact details; instrumentation exited before Next.js drained.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  stop: vi.fn(),
  queryRaw: vi.fn(),
  executeRaw: vi.fn(),
  deleted: vi.fn(),
  user: vi.fn(),
  prune: vi.fn(),
  callbacks: new Map<string, () => void | Promise<void>>(),
}));
vi.mock("node-cron", () => ({
  default: {
    validate: () => true,
    schedule: (pattern: string, cb: () => void) => {
      m.callbacks.set(pattern, cb);
      return { stop: m.stop };
    },
  },
}));
vi.mock("@/lib/reminders", () => ({ processReminders: async () => {} }));
vi.mock("@/lib/backup", () => ({ runBackup: async () => {} }));
vi.mock("@/lib/rateLimit", () => ({ cleanupRateLimits: async () => {} }));
vi.mock("@/lib/delivery-diagnostics", () => ({ pruneDeliveryDiagnostics: m.prune }));
vi.mock("@/lib/notifications/lifecycle", () => ({ purgeNotificationChallenges: async () => {} }));
vi.mock("@/lib/account-deletion", () => ({ performScheduledUserDeletion: m.deleted }));
vi.mock("@/lib/db", () => ({
  db: {
    $queryRaw: m.queryRaw,
    $executeRaw: m.executeRaw,
    user: { findMany: m.user },
    event: { count: async () => 0 },
    systemConfig: { findUnique: async () => null },
  },
}));
beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  m.callbacks.clear();
  m.queryRaw.mockResolvedValue([{ jobName: "mock" }]);
  m.executeRaw.mockResolvedValue(1);
  m.prune.mockResolvedValue(0);
  m.user.mockResolvedValue([]);
  m.deleted.mockResolvedValue({ status: "deleted" });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
describe("#849 scheduler safety", () => {
  it("uses a distinct token and an ownership-checked delete for stale PostgreSQL owners", async () => {
    const { acquireCronLock, releaseCronLock } = await import("@/lib/cron-lock");
    m.queryRaw.mockResolvedValue([{ jobName: "job" }]);
    m.executeRaw.mockResolvedValue(0);
    const oldToken = await acquireCronLock("job", 1);
    const newToken = await acquireCronLock("job", 1);
    expect(oldToken).not.toBeNull();
    expect(newToken).not.toBeNull();
    expect(oldToken).not.toBe(newToken);
    await expect(releaseCronLock("job", oldToken!)).resolves.toBe(false);
    expect(m.executeRaw).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining('WHERE "jobName" =')]),
      "job",
      oldToken
    );
  });
  it("logs account deletion without retaining name or email", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    m.user.mockResolvedValue([
      { id: "erased-user", email: "erased@example.test", name: "Erased Person" },
    ]);
    const { startInProcessCron, stopInProcessCron } = await import("@/lib/cron-scheduler");
    await startInProcessCron();
    await vi.waitFor(() => expect(m.deleted).toHaveBeenCalledWith("erased-user", expect.any(Date)));
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/erased@example|Erased Person|erased-user/);
    expect(m.user).toHaveBeenCalledWith(expect.objectContaining({ select: { id: true } }));
    expect(m.queryRaw).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining('INSERT INTO "CronLock"')]),
      "process_expired_deletions",
      600,
      expect.any(String)
    );
    stopInProcessCron();
  });
  it("stops cron on SIGTERM without calling process.exit", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PHASE", "");
    const listeners = new Map<string, () => void>();
    vi.spyOn(process, "once").mockImplementation(((event: string, cb: () => void) => {
      listeners.set(event, cb);
      return process;
    }) as typeof process.once);
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("premature exit");
    });
    const { register } = await import("@/instrumentation");
    await register();
    listeners.get("SIGTERM")!();
    expect(m.stop).toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });
  it("makes swallowed failures visible without raw error text", async () => {
    vi.stubEnv("LOG_LEVEL", "info");
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { logSafe } = await import("@/lib/logger");
    expect(logSafe("guestRSVP")(new Error("erased@example.test private-token"))).toBeNull();
    expect(warning).toHaveBeenCalled();
    const output = JSON.stringify(warning.mock.calls);
    expect(output).toContain("warn");
    expect(output).not.toMatch(/erased@example|private-token/);
  });
});
