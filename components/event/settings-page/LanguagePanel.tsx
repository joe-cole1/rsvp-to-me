"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { ResolvedTheme } from "@/lib/theme";
import { isLocale, locales, type Locale } from "@/i18n/config";
import { Field, Select } from "@/components/ui/Field";
import { LocaleOptions } from "@/components/ui/LocaleOptions";
import { InlineAlert } from "@/components/ui/Feedback";
import { Section } from "./ui";
import type { TriggerSaveSettings } from "./types";

// The select's value for "follow the site default" (stored as null).
const SITE_DEFAULT = "";

/** The event language shown and, after a failed save, the one still in effect. */
export function useEventLanguage(
  saved: string | null,
  triggerSaveSettings: TriggerSaveSettings
): Pick<Parameters<typeof LanguagePanel>[0], "uiLocale" | "failure" | "onChange"> {
  const [uiLocale, setUiLocale] = useState(saved);
  // The last event language the server accepted; a failed save restores it.
  const confirmed = useRef(saved);
  // Set after a failed save: the language still in effect (null = site default).
  const [failure, setFailure] = useState<{ confirmed: string | null } | null>(null);

  return {
    uiLocale,
    failure,
    onChange: (next) => {
      const previous = confirmed.current;
      setUiLocale(next);
      setFailure(null);
      triggerSaveSettings(
        { uiLocale: next },
        {
          onSaved: () => {
            confirmed.current = next;
          },
          // Show what is still in effect, so the picker never claims an
          // unsaved language and choosing it again retries the save.
          onFailed: () => {
            setUiLocale(previous);
            setFailure({ confirmed: previous });
          },
        }
      );
    },
  };
}

/**
 * #962: the event's language, for guests who haven't chosen their own. It
 * saves on change through the page's settings save (status in the header). A
 * failed save restores the confirmed language and `failure` says which it is.
 */
export function LanguagePanel({
  uiLocale,
  siteLocale,
  onChange,
  isPending,
  failure = null,
  t,
}: {
  uiLocale: string | null;
  siteLocale: Locale;
  onChange: (uiLocale: Locale | null) => void;
  isPending: boolean;
  failure?: { confirmed: string | null } | null;
  t: ResolvedTheme;
}) {
  const translate = useTranslations("Ui.Event.LanguagePanel");
  const selected = isLocale(uiLocale) ? uiLocale : null;
  const effective = selected ?? siteLocale;
  const optionName = (locale: Locale | null) =>
    locale
      ? locales[locale].nativeName
      : translate("siteDefault", { language: locales[siteLocale].nativeName });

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
          <option value={SITE_DEFAULT}>{optionName(null)}</option>
          <LocaleOptions />
        </Select>
      </Field>
      {failure && (
        <InlineAlert theme={t} tone="error" style={{ marginTop: "12px", marginBottom: 0 }}>
          {translate("saveFailed", {
            language: optionName(isLocale(failure.confirmed) ? failure.confirmed : null),
          })}
        </InlineAlert>
      )}
    </Section>
  );
}
