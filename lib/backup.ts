import { logger, safeErrorFields } from "./logger";
import { BackupError } from "./backup-error";
import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { execFile } from "child_process";
import { promisify } from "util";
import { db } from "./db";
import { listPreMigrationBackups } from "../scripts/pre-migration-backups.cjs";

const execFileAsync = promisify(execFile);
export const BACKUP_TIMEOUT_MS = 540_000;

function getBackupsDir(): string {
  return path.join(process.cwd(), "data", "backups");
}

export interface BackupFile {
  filename: string;
  sizeBytes: number;
  createdAt: Date;
  kind?: "schema" | "recovery";
}

export async function getBackupKeepCount(): Promise<number> {
  try {
    const config = await db.systemConfig.findUnique({
      where: { key: "backup_keep_count" },
    });
    if (config?.value) {
      const parsed = parseInt(config.value, 10);
      if (!isNaN(parsed) && parsed > 0) return parsed;
    }
  } catch {}

  const envVal = parseInt(process.env.BACKUP_KEEP_COUNT || "7", 10);
  return isNaN(envVal) || envVal <= 0 ? 7 : envVal;
}

export function isOrdinaryBackupFilename(filename: string): boolean {
  return (
    filename === path.basename(filename) &&
    /^backup_[A-Za-z0-9][A-Za-z0-9._-]*\.sql$/.test(filename) &&
    !filename.includes("..") &&
    !filename.includes(".partial")
  );
}

export async function listBackups(): Promise<BackupFile[]> {
  const backupsDir = getBackupsDir();
  if (!fs.existsSync(backupsDir)) {
    return [];
  }

  try {
    const files = fs.readdirSync(backupsDir);
    const backups: BackupFile[] = [];

    for (const file of files) {
      if (isOrdinaryBackupFilename(file)) {
        const filePath = path.join(backupsDir, file);
        const stats = fs.lstatSync(filePath);
        if (!stats.isFile()) continue;
        backups.push({
          filename: file,
          sizeBytes: stats.size,
          createdAt: stats.mtime,
        });
      }
    }

    // Metadata only: these snapshots may contain legacy plaintext secrets.
    // The download/delete routes remain restricted to the parent directory.
    for (const snapshot of listPreMigrationBackups()) {
      backups.push({
        ...snapshot,
        kind: snapshot.kind === "schema" ? "schema" : "recovery",
        filename: `pre-migration/${snapshot.filename}`,
      });
    }
    return backups.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  } catch (err) {
    logger.error("backup.list_failed", safeErrorFields(err));
    return [];
  }
}

export async function runBackup(): Promise<string> {
  const backupsDir = getBackupsDir();
  if (!fs.existsSync(backupsDir)) {
    fs.mkdirSync(backupsDir, { recursive: true });
  }

  const url = (process.env.DATABASE_URL ?? "").trim();
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = `backup_${timestamp}_${randomUUID()}.sql`;
  const outputPath = path.join(backupsDir, filename);
  const partialPath = `${outputPath}.partial`;

  logger.info("backup.started");

  let dbUrl: URL;
  let username: string;
  let database: string;
  let password: string;
  try {
    dbUrl = new URL(url);
    username = decodeURIComponent(dbUrl.username || "") || "postgres";
    database = decodeURIComponent(dbUrl.pathname.slice(1) || "") || "rsvp-to-me";
    password = decodeURIComponent(dbUrl.password || "");
  } catch (error) {
    throw new BackupError("configuration", error);
  }

  const host = dbUrl.hostname || "localhost";
  const port = dbUrl.port || "5432";

  let createdPartial = false;
  try {
    // Pre-create plaintext SQL dumps exclusively with mode 0600 before pg_dump writes.
    fs.closeSync(fs.openSync(partialPath, "wx", 0o600));
    createdPartial = true;
    await execFileAsync(
      "pg_dump",
      ["-h", host, "-p", port, "-U", username, "-f", partialPath, database],
      {
        env: { ...process.env, PGPASSWORD: password },
        timeout: BACKUP_TIMEOUT_MS,
        killSignal: "SIGKILL",
      }
    );
    fs.chmodSync(partialPath, 0o600);
    fs.renameSync(partialPath, outputPath);
    logger.info("backup.completed");
  } catch (err) {
    try {
      if (createdPartial && fs.existsSync(partialPath)) fs.unlinkSync(partialPath);
    } catch (cleanupError) {
      logger.error("backup.cleanup_failed", safeErrorFields(cleanupError));
    }
    throw new BackupError("pg_dump", err);
  }

  try {
    await db.systemConfig.upsert({
      where: { key: "last_backup_time" },
      update: { value: new Date().toISOString() },
      create: { key: "last_backup_time", value: new Date().toISOString() },
    });
  } catch (err) {
    logger.error("backup.timestamp_failed", safeErrorFields(err));
  }

  await rotateBackups();
  return filename;
}

async function rotateBackups(): Promise<void> {
  const keepCount = await getBackupKeepCount();
  logger.info("backup.rotating", { keepCount });

  const list = (await listBackups()).filter((backup) => !backup.kind);
  if (list.length <= keepCount) return;

  const backupsDir = getBackupsDir();
  const toDelete = list.slice(keepCount);
  for (const item of toDelete) {
    const filePath = path.join(backupsDir, item.filename);
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        logger.info("backup.rotated");
      }
    } catch (err) {
      logger.error("backup.rotation_failed", safeErrorFields(err));
    }
  }
}

export async function deleteBackup(filename: string): Promise<boolean> {
  if (!isOrdinaryBackupFilename(filename)) return false;
  const safeFilename = path.basename(filename);
  const filePath = path.join(getBackupsDir(), safeFilename);

  try {
    if (fs.lstatSync(filePath, { throwIfNoEntry: false })?.isFile()) {
      fs.unlinkSync(filePath);
      logger.info("backup.deleted");
      return true;
    }
    return false;
  } catch (err) {
    logger.error("backup.delete_failed", safeErrorFields(err));
    return false;
  }
}
