"use server";

import { revalidatePath } from "next/cache";
import {
  EMAIL_TEMPLATE_META,
  getEmailTemplateMeta,
  TEMPLATE_IDS,
  type TemplateId,
} from "@/emails/registry";
import { getRequestLocale, getRequestTranslator } from "@/i18n/server";
import { assertAdmin } from "@/lib/auth-guards";
import { db } from "@/lib/db";

function parseTemplateId(
  id: string,
  tr: Awaited<ReturnType<typeof getRequestTranslator>>
): TemplateId {
  if (!TEMPLATE_IDS.includes(id as TemplateId)) {
    throw new Error(tr("Ui.Errors.Admin.unknownEmailTemplate"));
  }
  return id as TemplateId;
}

/**
 * The theme an admin preview or test send uses. `sample` is a base theme id
 * (its defaults) or a theme preset id; undefined means a non-event email,
 * which uses the app-shell theme. An unknown sample falls back to DARK.
 */
async function emailThemeForPreview(sample?: string) {
  const { appShellEmailTheme, resolveEmailTheme } = await import("@/lib/email-theme");
  const { BASE_THEMES } = await import("@/lib/theme");
  if (sample === undefined) return appShellEmailTheme();
  const baseTheme = BASE_THEMES.find((b) => b.id === sample);
  if (baseTheme) {
    return resolveEmailTheme({
      baseTheme: baseTheme.id,
      gradientFrom: baseTheme.defaultGradientFrom,
      gradientTo: baseTheme.defaultGradientTo,
      accentColor: baseTheme.defaultAccent,
    });
  }
  const preset =
    typeof sample === "string" && sample.length <= 64
      ? await db.themePreset.findUnique({
          where: { id: sample },
          select: {
            base: true,
            gradientFrom: true,
            gradientTo: true,
            accentColor: true,
            fontId: true,
          },
        })
      : null;
  if (!preset) return resolveEmailTheme();
  return resolveEmailTheme({
    baseTheme: preset.base,
    gradientFrom: preset.gradientFrom,
    gradientTo: preset.gradientTo,
    accentColor: preset.accentColor,
    fontId: preset.fontId,
  });
}

export async function getEmailTemplatesAdmin() {
  await assertAdmin();
  const { getEmailTemplateSettings } = await import("@/lib/email-settings");
  const localizedMeta = getEmailTemplateMeta(await getRequestTranslator());
  const [templates, samplePresets] = await Promise.all([
    Promise.all(
      TEMPLATE_IDS.map(async (id) => ({
        meta: localizedMeta[id],
        overrides: await getEmailTemplateSettings(id),
      }))
    ),
    // The presets hosts can pick, for the preview's sample-theme list.
    db.themePreset.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: { id: true, name: true, emoji: true },
    }),
  ]);
  return { templates, samplePresets };
}

export async function saveEmailTemplateAction(id: string, overrides: unknown) {
  const tr = await getRequestTranslator();

  await assertAdmin();
  const templateId = parseTemplateId(id, await getRequestTranslator());
  const { templateOverridesSchema, templateConfigKey } = await import("@/lib/email-settings");
  const parsed = templateOverridesSchema.safeParse(overrides);
  if (!parsed.success) {
    return { success: false as const, error: tr("Ui.Errors.Admin.invalidTemplateSettings") };
  }
  // Persist only real overrides; empty strings mean "use the default".
  const cleaned = Object.fromEntries(
    Object.entries(parsed.data).filter(([, v]) => v !== undefined && v !== "")
  );
  const key = templateConfigKey(templateId);
  if (Object.keys(cleaned).length === 0) {
    await db.systemConfig.deleteMany({ where: { key } });
  } else {
    const value = JSON.stringify(cleaned);
    await db.systemConfig.upsert({ where: { key }, update: { value }, create: { key, value } });
  }
  revalidatePath("/admin");
  return { success: true as const };
}

export async function resetEmailTemplateAction(id: string) {
  await assertAdmin();
  const templateId = parseTemplateId(id, await getRequestTranslator());
  const { templateConfigKey } = await import("@/lib/email-settings");
  await db.systemConfig.deleteMany({ where: { key: templateConfigKey(templateId) } });
  revalidatePath("/admin");
  return { success: true as const };
}

/** Clear every email-template override at once, restoring all shipped defaults. */
export async function resetAllEmailTemplatesAction() {
  await assertAdmin();
  const { count } = await db.systemConfig.deleteMany({
    where: { key: { startsWith: "email_template_" } },
  });
  revalidatePath("/admin");
  return { success: true as const, cleared: count };
}

/** Live preview for the admin editor — renders unsaved state with sample data. */
export async function previewEmailTemplateAction(
  id: string,
  overrides: unknown,
  sampleTheme?: string
) {
  await assertAdmin();
  const templateId = parseTemplateId(id, await getRequestTranslator());
  const { templateOverridesSchema } = await import("@/lib/email-settings");
  const parsed = templateOverridesSchema.safeParse(overrides ?? {});
  const { buildSampleEmail } = await import("@/emails/registry");
  const { renderEmail } = await import("@/emails/render");
  const meta = EMAIL_TEMPLATE_META[templateId];
  const theme = meta.eventScoped
    ? await emailThemeForPreview(sampleTheme ?? "DARK")
    : await emailThemeForPreview();
  const { subject, element } = await buildSampleEmail(
    templateId,
    theme,
    parsed.success ? parsed.data : {},
    await getRequestLocale()
  );
  const { html } = await renderEmail(element);
  return { subject, html };
}

/** Send a sample of any template to the signed-in admin's email. */
export async function sendEmailTemplateTestAction(id: string, sampleTheme?: string) {
  const tr = await getRequestTranslator();

  const session = await assertAdmin();
  if (!session.email) {
    throw new Error(tr("Ui.Errors.Admin.adminEmailIsRequiredToSendATestEmail"));
  }
  const templateId = parseTemplateId(id, await getRequestTranslator());
  const { rateLimit } = await import("@/lib/rateLimit");
  const limit = await rateLimit(`admin-email-test:${session.userId}`, 10, 3600);
  if (!limit.success) {
    return { success: false as const, error: tr("Ui.Errors.Admin.tooManyTestEmailsTryAgainLater") };
  }
  const { getEmailTemplateSettings } = await import("@/lib/email-settings");
  const { buildSampleEmail } = await import("@/emails/registry");
  const { renderEmail } = await import("@/emails/render");
  const { sendRenderedEmail } = await import("@/lib/email");
  const meta = EMAIL_TEMPLATE_META[templateId];
  const theme = meta.eventScoped
    ? await emailThemeForPreview(sampleTheme ?? "DARK")
    : await emailThemeForPreview();
  const overrides = await getEmailTemplateSettings(templateId);
  const { subject, element } = await buildSampleEmail(
    templateId,
    theme,
    overrides,
    await getRequestLocale()
  );
  const { html, text } = await renderEmail(element);
  // Send the real subject (no prefix) so the test matches exactly what a
  // recipient would receive; it goes only to the admin's own inbox.
  await sendRenderedEmail({ to: session.email, subject, html, text }, "admin_test");
  return { success: true as const, sentTo: session.email };
}
