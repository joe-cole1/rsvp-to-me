"use client";

import { useTranslations } from "next-intl";
import type { ResolvedTheme } from "@/lib/theme";
import { isLocale, locales, menuLocales, type Locale } from "@/i18n/config";
import { Field, Select } from "@/components/ui/Field";
import { Section } from "./ui";

// The select's value for "follow the site default" (stored as null).
const SITE_DEFAULT = "";

/**
 * #962: the event's language, for guests who haven't chosen their own. It
 * saves on change through the page's settings save (status in the header).
 */
export function LanguagePanel({
  uiLocale,
  siteLocale,
  onChange,
  isPending,
  t,
}: {
  uiLocale: string | null;
  siteLocale: Locale;
  onChange: (uiLocale: Locale | null) => void;
  isPending: boolean;
  t: ResolvedTheme;
}) {
  const translate = useTranslations("Ui.Event.LanguagePanel");
  const selected = isLocale(uiLocale) ? uiLocale : null;
  const effective = selected ?? siteLocale;

  return (
    <Section title={translate("language")} t={t}>
      <Field
        theme={t}
        label={translate("eventLanguage")}
        hint={translate("eventLanguageHint", { language: locales[effective].nativeName })}
        style={{ marginBottom: 0 }}
      >
        <Select
          theme={t}
          value={selected ?? SITE_DEFAULT}
          disabled={isPending}
          onChange={(e) => {
            const next = e.target.value;
            onChange(isLocale(next) ? next : null);
          }}
          style={{ width: "100%", maxWidth: "320px" }}
        >
          <option value={SITE_DEFAULT}>
            {translate("siteDefault", { language: locales[siteLocale].nativeName })}
          </option>
          {menuLocales.map((locale) => (
            <option key={locale} value={locale} lang={locale}>
              {locales[locale].nativeName}
            </option>
          ))}
        </Select>
      </Field>
    </Section>
  );
}
