# 0006: Site and event default languages

Status: Accepted

Related issue: #962. Task: `f770eeb1`.

## Decision

A person's own choice of language always wins. Below it, an event can set the
language for its pages and messages, and below that the administrator sets the
installation default. English is the last fallback.

For a page request the order is: the account's saved language, then the
browser's language cookie, then the language of the event page requested, then
the installation default, then English. For a message the order is: the
recipient's saved language, then (for a guest's own RSVP confirmation and
profile contact verification only) the language of the browser that made the
request, then the event's language for any message about an event, then the
installation default, then English. Unsupported or unreadable stored values are
ignored at every step.

The installation default is the `SystemConfig` row `default_locale`
(`i18n/installation.ts`), set in Admin → Defaults or during first-administrator
setup. The setup choice travels in the LOGIN challenge intent and is saved only
when that verification promotes the first administrator, under the same lock.

An event's language is `Event.uiLocale` (null follows the installation default),
set in the event's Settings → Language by its host or co-hosts through the
allow-listed settings save. A new event starts with its host's saved language,
or null. Existing events are not changed. The value is never copied into guest
accounts, so a recipient keeps following later changes.

`proxy.ts` names the event a page request is for in the `x-event-slug` request
header and removes any client-supplied value, so server components, server
actions, metadata and event images all use the event's language without passing
it through each call. `getRequestEventLocale` ignores missing and cancelled
events, which answer "not found", so their setting is never revealed. API routes
are not proxied; a forged header there could at most choose the language of an
event that already answers publicly, and no API route reads it.

The root layout (`getSiteRequestLocale`) never uses an event's language, because
Next.js keeps the root layout across client-side navigation and it would keep
an event's language after the visitor leaves the event. The event segment's
layout supplies its own message catalog and `lang`/`dir` to the event pages.

## Consequences

On an event page whose language differs from the visitor's site language, the
global header stays in the site language while the event's pages use the
event's. A visitor who picks a language from the header menu sees everything in
that language.

Host-written content (titles, descriptions, custom email text) is never
translated. Changing an event's language changes only messages sent afterwards.

Rolling back removes the setting from the interface; the stored column and the
`default_locale` row are ignored by older versions and can stay in place.
