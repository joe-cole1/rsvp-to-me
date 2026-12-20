"use server";

import { revalidatePath } from "next/cache";
import type { Prisma } from "@/app/generated/prisma/client";
import { getRequestTranslator } from "@/i18n/server";
import { assertAdmin } from "@/lib/auth-guards";
import { db } from "@/lib/db";
import { areLibraryIconIdsKnown, getLibraryIconSummaries } from "@/lib/effect-catalog";
import { isLibraryIconIdShape } from "@/lib/effects";
import { isValidFontId } from "@/lib/fonts";
import {
  themePresetFields,
  validPresetPresentation,
  type ThemePresetFields,
} from "@/lib/theme-preset-presentation";

/**
 * Category, tile icon and default mixture must be well formed and in the local catalog.
 * Returns them as JSON the database can store.
 */
async function parsePresentation(
  value: unknown,
  message: string
): Promise<Prisma.InputJsonObject | undefined> {
  if (value === undefined) return undefined;
  if (
    !validPresetPresentation(value) ||
    !(await areLibraryIconIdsKnown([value.tileIconId, ...(value.effect?.effectIconIds ?? [])]))
  )
    throw new Error(message);
  const { category, tileIconId, effect } = value;
  return { category, tileIconId, effect: effect && { ...effect } };
}

export async function getThemePresets() {
  await assertAdmin();
  return db.themePreset.findMany({ orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] });
}

export async function createThemePreset(data: ThemePresetFields) {
  const tr = await getRequestTranslator();

  await assertAdmin();
  if (!isValidFontId(data.fontId)) throw new Error(tr("Ui.Errors.Admin.unknownFont"));
  const presentation = await parsePresentation(
    data.presentation,
    tr("Ui.Errors.Admin.invalidPresetPresentation")
  );
  const maxOrder = await db.themePreset.aggregate({ _max: { sortOrder: true } });
  const snapshot = { ...themePresetFields(data), presentation: presentation ?? null };
  const preset = await db.themePreset.create({
    data: {
      ...data,
      presentation,
      active: true,
      sortOrder: (maxOrder._max.sortOrder ?? -1) + 1,
      originalSnapshot: snapshot,
      defaultSnapshot: snapshot,
    },
  });
  revalidatePath("/admin");
  return preset;
}

export async function saveThemePresetDefault(id: string) {
  await assertAdmin();
  const preset = await db.themePreset.findUniqueOrThrow({ where: { id } });
  await db.themePreset.update({
    where: { id },
    data: { defaultSnapshot: themePresetFields(preset) },
  });
  revalidatePath("/admin");
}

export async function updateThemePreset(
  id: string,
  data: Partial<ThemePresetFields & { active: boolean; sortOrder: number }>
) {
  const tr = await getRequestTranslator();

  await assertAdmin();
  if ("fontId" in data && !isValidFontId(data.fontId))
    throw new Error(tr("Ui.Errors.Admin.unknownFont"));
  const presentation = await parsePresentation(
    data.presentation,
    tr("Ui.Errors.Admin.invalidPresetPresentation")
  );
  await db.themePreset.update({ where: { id }, data: { ...data, presentation } });
  revalidatePath("/admin");
  return { success: true };
}

export async function deleteThemePreset(id: string) {
  await assertAdmin();
  await db.themePreset.delete({ where: { id } });
  revalidatePath("/admin");
  return { success: true };
}

/** Labels for the admin preset editor: a tile icon plus up to three mixture icons. */
export async function getPresetIconSummaries(ids: string[]) {
  const tr = await getRequestTranslator();
  await assertAdmin();
  // Server-action input is untrusted at runtime, whatever its declared type.
  if (!Array.isArray(ids) || ids.length > 4 || !ids.every(isLibraryIconIdShape))
    throw new Error(tr("Ui.Errors.Admin.invalidPresetIcons"));
  return getLibraryIconSummaries(ids);
}
