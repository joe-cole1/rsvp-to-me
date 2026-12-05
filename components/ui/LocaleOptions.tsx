import { locales, menuLocales } from "@/i18n/config";

/**
 * The `<option>`s of a language `Select`: every language the site can show, in
 * the registry's menu order, by its native name and marked with its own `lang`
 * (design language: Language choice).
 */
export function LocaleOptions() {
  return menuLocales.map((locale) => (
    <option key={locale} value={locale} lang={locale}>
      {locales[locale].nativeName}
    </option>
  ));
}
