import { logSafe, logger, safeErrorFields, type CronJob } from "./logger";
import { logBackupFailure } from "./backup-error";
import cron from "node-cron";
import { processReminders } from "./reminders";
import { runBackup } from "./backup";
import { db } from "./db";
import { runWithCronLock } from "./cron-lock";
import { pruneDeliveryDiagnostics } from "./delivery-diagnostics";
import { performScheduledUserDeletion } from "./account-deletion";
import { cleanupRateLimits } from "./rateLimit";
import { purgeNotificationChallenges } from "./notifications/lifecycle";
import { cleanupOrphanedUploads } from "./uploads";

async function runWithLock(
  jobName: CronJob,
  lockDurationSeconds: number,
  fn: () => Promise<void>
): Promise<void> {
  await runWithCronLock(jobName, lockDurationSeconds, fn);
}

async function processExpiredDeletions() {
  await runWithLock("process_expired_deletions", 600, async () => {
    const now = new Date();
    const pending = await db.user.findMany({
      where: { deletedAt: null, deletionScheduledAt: { lte: now, not: null } },
      select: { id: true },
    });

    if (pending.length === 0) return;
    logger.info("scheduler.deletions", { count: pending.length });

    for (const user of pending) {
      const result = await performScheduledUserDeletion(user.id, now);
      if (result.status === "skipped") {
        if (result.reason === "upcoming_events") {
          logger.warn("scheduler.deletion_skipped", {
            upcoming: result.upcoming,
            reason: "upcoming_events",
          });
        } else {
          logger.info("scheduler.deletion_skipped", { reason: "not_due" });
        }
        continue;
      }

      logger.info("scheduler.deleted");
    }
  });
}

async function processRateLimitCleanup() {
  await runWithLock("process_rate_limit_cleanup", 600, async () => {
    logger.info("scheduler.cleanup");
    await cleanupRateLimits();
    await purgeNotificationChallenges();
    await cleanupOrphanedUploads();
  });
}

async function processDiagnosticsCleanup() {
  await runWithLock("prune_delivery_diagnostics", 600, async () => {
    await pruneDeliveryDiagnostics();
  });
}

const activeTasks: ReturnType<typeof cron.schedule>[] = [];
let currentBackupSchedule = "";
let backupTask: ReturnType<typeof cron.schedule> | null = null;

export function stopInProcessCron() {
  for (const task of activeTasks) {
    task.stop();
  }
  activeTasks.length = 0;
  if (backupTask) {
    backupTask.stop();
    backupTask = null;
  }
  logger.info("scheduler.stopped");
}

async function syncBackupJob() {
  let schedule = process.env.BACKUP_SCHEDULE || "";

  try {
    const config = await db.systemConfig.findUnique({
      where: { key: "backup_schedule" },
    });
    if (config?.value) {
      schedule = config.value.trim();
    }
  } catch {
    // Fail silently (e.g. during initial DB schema load)
  }

  if (schedule !== currentBackupSchedule) {
    if (backupTask) {
      backupTask.stop();
      backupTask = null;
    }

    currentBackupSchedule = schedule;

    if (schedule && schedule !== "disabled" && schedule !== "false") {
      if (cron.validate(schedule)) {
        backupTask = cron.schedule(schedule, () => {
          runWithLock("run_backup", 600, async () => {
            try {
              await runBackup();
            } catch (error) {
              void import("./notifications/system-alerts")
                .then((m) => m.dispatchSystemAlert("backup"))
                .catch(logSafe("systemAlerts"));
              throw error;
            }
          }).catch((err) => logBackupFailure("scheduled", err));
        });
        logger.info("scheduler.backup_scheduled");
      } else {
        logger.error("scheduler.backup_invalid");
      }
    } else {
      logger.info("scheduler.backup_disabled");
    }
  }
}

function runJob(job: CronJob, phase: "startup" | "scheduled", task: () => Promise<void>) {
  return task().catch((error) => {
    logger.error("scheduler.job_failed", { job, phase, ...safeErrorFields(error) });
  });
}

export async function startInProcessCron() {
  const jobs = [
    ["process_reminders", "*/15 * * * *", processReminders],
    ["process_expired_deletions", "0 0 * * *", processExpiredDeletions],
    ["process_rate_limit_cleanup", "0 1 * * *", processRateLimitCleanup],
    ["prune_delivery_diagnostics", "0 * * * *", processDiagnosticsCleanup],
  ] as const;
  for (const [job, pattern, task] of jobs) {
    void runJob(job, "startup", task);
    activeTasks.push(
      cron.schedule(pattern, () => {
        void runJob(job, "scheduled", task);
      })
    );
  }
  await runJob("sync_backup", "startup", syncBackupJob);
  activeTasks.push(
    cron.schedule("*/5 * * * *", () => {
      void runJob("sync_backup", "scheduled", syncBackupJob);
      void runJob("probe_apprise", "scheduled", async () => {
        const { probeSystemAlerts } = await import("./notifications/system-alerts");
        await probeSystemAlerts();
      });
    })
  );
}
