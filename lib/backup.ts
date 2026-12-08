import fs from "fs";
import path from "path";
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

export async function listBackups(): Promise<BackupFile[]> {
  const backupsDir = getBackupsDir();
  if (!fs.existsSync(backupsDir)) {
    return [];
  }

  try {
    const files = fs.readdirSync(backupsDir);
    const backups: BackupFile[] = [];

    for (const file of files) {
      if (file.startsWith("backup_") && file.endsWith(".sql")) {
        const filePath = path.join(backupsDir, file);
        const stats = fs.statSync(filePath);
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
    console.error("[backup] Failed to list backups:", err);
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
  const filename = `backup_${timestamp}.sql`;
  const outputPath = path.join(backupsDir, filename);

  console.log("[backup] Starting PostgreSQL backup to %s...", filename);

  let dbUrl: URL;
  try {
    dbUrl = new URL(url);
  } catch {
    throw new Error("Invalid DATABASE_URL format for PostgreSQL backup.");
  }

  const host = dbUrl.hostname || "localhost";
  const port = dbUrl.port || "5432";
  const username = dbUrl.username || "postgres";
  const password = decodeURIComponent(dbUrl.password || "");
  const database = dbUrl.pathname.slice(1) || "rsvp-to-me";

  try {
    await execFileAsync(
      "pg_dump",
      ["-h", host, "-p", port, "-U", username, "-f", outputPath, database],
      {
        env: { ...process.env, PGPASSWORD: password },
        timeout: BACKUP_TIMEOUT_MS,
        killSignal: "SIGKILL",
      }
    );
    console.log(`[backup] PostgreSQL backup successful: ${filename}`);
  } catch (err) {
    console.error("[backup] pg_dump execution failed:", err);
    if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`pg_dump failed: ${msg}`);
  }

  try {
    await db.systemConfig.upsert({
      where: { key: "last_backup_time" },
      update: { value: new Date().toISOString() },
      create: { key: "last_backup_time", value: new Date().toISOString() },
    });
  } catch (err) {
    console.error("[backup] Failed to update last_backup_time in DB:", err);
  }

  await rotateBackups();
  return filename;
}

async function rotateBackups(): Promise<void> {
  const keepCount = await getBackupKeepCount();
  console.log("[backup] Rotating backups. Keeping last %d files...", keepCount);

  const list = (await listBackups()).filter((backup) => !backup.kind);
  if (list.length <= keepCount) return;

  const backupsDir = getBackupsDir();
  const toDelete = list.slice(keepCount);
  for (const item of toDelete) {
    const filePath = path.join(backupsDir, item.filename);
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        console.log("[backup] Deleted old backup file: %s", item.filename);
      }
    } catch (err) {
      console.error("[backup] Failed to delete old backup %s:", item.filename, err);
    }
  }
}

export async function deleteBackup(filename: string): Promise<boolean> {
  if (filename !== path.basename(filename) || filename.startsWith("pre-migration")) return false;
  const safeFilename = path.basename(filename);
  const filePath = path.join(getBackupsDir(), safeFilename);

  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      console.log("[backup] Manually deleted backup file: %s", safeFilename);
      return true;
    }
    return false;
  } catch (err) {
    console.error("[backup] Failed to delete backup file %s:", safeFilename, err);
    return false;
  }
}
