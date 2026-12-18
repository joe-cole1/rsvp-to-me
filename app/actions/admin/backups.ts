"use server";

import { revalidatePath } from "next/cache";
import { getRequestTranslator } from "@/i18n/server";
import { assertAdmin } from "@/lib/auth-guards";
import { deleteBackup, getBackupKeepCount, listBackups, runBackup } from "@/lib/backup";
import { logBackupFailure } from "@/lib/backup-error";
import { db } from "@/lib/db";
import { logger, safeErrorFields } from "@/lib/logger";

export async function createBackupAction() {
  await assertAdmin();
  try {
    const filename = await runBackup();
    revalidatePath("/admin");
    return { success: true as const, filename };
  } catch (err) {
    logBackupFailure("manual", err);
    return { success: false as const };
  }
}

export async function listBackupsAction() {
  await assertAdmin();
  return listBackups();
}

export async function deleteBackupAction(filename: string) {
  await assertAdmin();
  try {
    const success = await deleteBackup(filename);
    revalidatePath("/admin");
    return { success };
  } catch (err) {
    logger.error("admin.backup_delete_failed", safeErrorFields(err));
    return { success: false as const };
  }
}

export async function getBackupConfig() {
  await assertAdmin();

  const configs = await db.systemConfig.findMany({
    where: {
      key: {
        in: ["backup_schedule", "backup_keep_count", "last_backup_time"],
      },
    },
  });

  const configMap: Record<string, string> = {};
  for (const c of configs) {
    configMap[c.key] = c.value;
  }

  return {
    backup_schedule: configMap["backup_schedule"] ?? process.env.BACKUP_SCHEDULE ?? "disabled",
    backup_keep_count:
      parseInt(configMap["backup_keep_count"] ?? "", 10) || (await getBackupKeepCount()),
    last_backup_time: configMap["last_backup_time"] ?? "",
  };
}

export async function updateBackupConfigAction(schedule: string, keepCount: number) {
  const tr = await getRequestTranslator();

  await assertAdmin();

  if (keepCount <= 0) {
    throw new Error(tr("Ui.Errors.Admin.backupRetentionCountMustBeAtLeast1"));
  }

  await db.$transaction([
    db.systemConfig.upsert({
      where: { key: "backup_schedule" },
      update: { value: schedule },
      create: { key: "backup_schedule", value: schedule },
    }),
    db.systemConfig.upsert({
      where: { key: "backup_keep_count" },
      update: { value: keepCount.toString() },
      create: { key: "backup_keep_count", value: keepCount.toString() },
    }),
  ]);

  revalidatePath("/admin");
  return { success: true };
}
