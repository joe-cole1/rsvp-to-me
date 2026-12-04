---
title: Languages and Translation Contributions
description: Personal language settings, notification languages, and contributing translations.
category: Configuration
audience: admin
order: 45
---

# Languages and Translation Contributions

## Choosing Your Language

Use the language button (a 文A icon with the current language code, such as EN) in the upper-right header, immediately beside your profile, on any page, including sign-in and event access screens. A selection keeps the current URL and entered form values.

When signed in, the setting is saved to your account and this browser. When signed out, it is saved only in this browser's cookie. The browser preference lasts one year. A saved account preference takes priority over the browser preference. Without either, an event's pages use the [event's language](#event-language) and other pages use the [site default language](#site-default-language). After a successful sign-in, an account without a saved preference adopts the browser's explicit choice. Requesting a sign-in link or submitting a guest RSVP never changes another account's language.

English is the built-in default. German is available as **Deutsch**, Spanish as **Español**, and Dutch as **Nederlands** in the language menu, which lists English first and the other languages alphabetically by native name. A long menu scrolls and opens at the current language. Unsupported or removed language selections fall back to the site default language, then English. There is no automatic selection from browser language headers. Event titles, descriptions, questions, guest names, notes, and other user-written content stay exactly as written. Dates use the viewer's language and the event's timezone.

Event-update notification counts and the processing, acceptance, and uncertainty feedback use the host's current interface language, including Dutch.

## Site Default Language

Administrators choose the language for people who have not chosen one in **Admin Panel → Defaults → Default language**. It lists the same languages as the header menu and saves as soon as it changes. The first administrator can also pick it as **Site language** on the `/setup` page; that choice is saved only after the setup email is verified and the account becomes the first administrator.

The language for a page is chosen in this order:

1. The signed-in account's saved language.
2. The browser's selected language.
3. On an event's pages, the [event's language](#event-language), if it has one.
4. The site default language.
5. English.

The site default also applies to emails and texts for recipients without a saved language, unless the message is about an event that has its own language. Changing it never changes anyone's saved or browser choice, and accounts without a saved language follow later changes. If the stored value is missing or no longer supported, English is used. The setting is stored as the `default_locale` row of `SystemConfig`, so database backups include it; it has no environment variable.

## Event Language

Hosts and co-hosts choose an event's language in **Event Settings → Language**. The first option, **Site default**, names the current site default language and keeps following it if an administrator changes it. A new event starts in the creating host's saved account language, or on Site default if the host has none. Events created before this setting existed use Site default.

For visitors who have not chosen a language, the event's language is used on the event's pages: the event page, RSVP and guest-list pages, the guest notification settings page, event settings, and social preview images. It is also used for every email and text about the event — invitations, RSVP confirmations and approvals, reminders, updates, host alerts, co-host invitations, contact verification for the event's guests, and text-message RSVP replies about that one event — for recipients without a saved language. A guest's RSVP confirmation still uses the language of the browser the guest submitted from, if the guest chose one there.

The site header and menus stay in the site default language (or the visitor's choice) on event pages, so leaving an event never leaves its language behind. Changing an event's language applies to messages sent afterwards. The address of a cancelled or nonexistent event always shows the site default language, so its setting is never revealed. The setting is stored in the event's `uiLocale` column (empty means Site default) and is included in account data exports.

## Email and SMS Languages

Default system emails and text messages use the recipient's saved account language. Recipients without a saved language receive the [event's language](#event-language) for messages about an event that has one, and otherwise the [site default language](#site-default-language), which is English unless an administrator chose another. A sign-in message can use the requesting browser's selected language if the recipient has no saved language; it does not save that choice before verified sign-in. A guest's RSVP confirmation can likewise use the language of the browser the guest submitted from, without saving it. Replies sent by text message have no browser, so they use the saved language, then the event's language when the reply is about one event, then the site default. Profile contact-verification messages use the signed-in user's current language: saved, then browser, then site default. Verification codes for notification contacts, on a user's notification settings or a guest's notification settings for one RSVP, follow the person asking for the code: their saved language, then the browser's selected language, then the event's language for a guest, then the site default. Administrator previews and test messages use the administrator's selected language.

Host-written messages and administrator email template overrides stay verbatim in every language. Existing placeholder substitution still applies to custom templates. Incoming SMS commands remain `YES`, `NO`, and `MAYBE` in every language.

Reminders retain the existing event/type completion markers and sender-result behavior. If one language batch fails after another was accepted, a retry may repeat an accepted batch. Localization does not provide exactly-once delivery.

## Adding a Language

Translations are reviewed through normal pull requests. There is no runtime translation upload or external translation service.

1. Choose a BCP 47 locale ID, such as `fr-FR`.
2. Add `messages/<locale>.json`. Follow the nested keys in `messages/en-US.json`. A registered language must translate every key: the catalog tests fail on a missing or unknown key. At runtime, a key that is somehow missing still falls back to English.
3. Register the ID in `messages/locales.json` with its `nativeName`, `dir` (`ltr` or `rtl`), and `flag` path. Add the flag SVG under `public/` and use its locally hosted URL. The registry drives the selector and supported-language validation; adding a language needs no component or database schema change. The order of entries in the file does not matter: the menu always lists English first, then the rest alphabetically by `nativeName`.
4. Use ICU messages. Preserve parameter and rich-text tag names exactly. Preserve message meaning, use complete sentences and ICU plurals, and include the required `other` branch. Do not translate stable enum values, route paths, environment variables, or commands. In ICU text, escape a literal apostrophe before ICU syntax with another apostrophe.
5. Optionally add complete help articles as described below.
6. Run `npm test -- tests/lib/i18n* tests/lib/docs.test.ts tests/lib/docs-localization.test.tsx`, then `npm run test:components -- tests/components/DocsPanel.test.tsx`. The full repository preflight is still required for the integrated change.

Email, SMS, and reminder namespaces are used only on the server. Only the selected UI catalog is passed to the browser. Every language in `messages/locales.json` ships a complete catalog, so a change that adds English copy must add the same keys to each registered language.

## Translating Help Articles

English articles in `docs/admin/` and `docs/host/` define the canonical filenames, order, and audience. Add a translated article at `docs/locales/<locale>/<audience>/<same-slug>.md`. Translate its title, description, category, and complete body. If an article is not ready, leave it absent so the whole English article appears instead. Fallback content retains its actual language and text direction.

Every translated heading must end with the corresponding English heading's existing anchor, for example `## Inloggen {#signing-in}`. The renderer hides that marker and keeps the canonical ID. Do not enable raw HTML. Keep Markdown link targets and image targets unchanged; translated links must also work when their destination falls back to English. Preserve code blocks, environment-variable names, commands, URLs, and user-written examples. Run the documentation tests to check canonical headings, crosslinks, bundled images, and article fallback.

The production Dockerfile copies the complete `docs/` tree, including locale overlays. New languages do not need a Dockerfile edit.
