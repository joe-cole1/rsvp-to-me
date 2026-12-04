"use client";
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";

import { APP_SHELL_THEME as T } from "@/lib/theme";
import { appCardStyle } from "@/components/ui/AppPrimitives";
import { Field, Select } from "@/components/ui/Field";
import { InlineAlert } from "@/components/ui/Feedback";
import {
  INSTALLATION_LOCALE_KEY,
  isLocale,
  locales,
  menuLocales,
  resolveLocale,
  type Locale,
} from "@/i18n/config";
import { updateSystemConfig } from "@/app/actions/admin";

/** Installation-wide defaults. The default language saves as soon as it changes. */
export function DefaultsTab({
  defaultLocale,
  onSaved,
}: {
  defaultLocale: string | undefined;
  onSaved: (locale: Locale) => void;
}) {
  const tr = useTranslations("Ui.Admin");
  const [value, setValue] = useState<Locale>(resolveLocale(defaultLocale));
  const [status, setStatus] = useState<{ tone: "success" | "error"; message: string } | null>(null);
  const [pending, startTransition] = useTransition();

  function change(next: string) {
    if (!isLocale(next) || next === value) return;
    const previous = value;
    setValue(next);
    setStatus(null);
    startTransition(async () => {
      try {
        await updateSystemConfig(INSTALLATION_LOCALE_KEY, next);
        onSaved(next);
        setStatus({
          tone: "success",
          message: tr("defaultLanguageSaved", { language: locales[next].nativeName }),
        });
      } catch {
        // Restore the confirmed value and say what is still in effect.
        setValue(previous);
        setStatus({
          tone: "error",
          message: tr("defaultLanguageSaveFailed", { language: locales[previous].nativeName }),
        });
      }
    });
  }

  return (
    <div style={{ ...appCardStyle, padding: "24px" }}>
      <Field theme={T} label={tr("defaultLanguage")} hint={tr("defaultLanguageHint")}>
        <Select
          theme={T}
          value={value}
          disabled={pending}
          onChange={(e) => change(e.target.value)}
          style={{ width: "100%", maxWidth: "320px" }}
        >
          {menuLocales.map((locale) => (
            <option key={locale} value={locale} lang={locale}>
              {locales[locale].nativeName}
            </option>
          ))}
        </Select>
      </Field>
      {pending && (
        <InlineAlert theme={T} tone="info" style={{ marginBottom: 0 }}>
          {tr("saving")}
        </InlineAlert>
      )}
      {!pending && status && (
        <InlineAlert theme={T} tone={status.tone} style={{ marginBottom: 0 }}>
          {status.message}
        </InlineAlert>
      )}
    </div>
  );
}
