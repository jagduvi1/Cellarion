# Translating Cellarion

Cellarion's interface is community-translated. Thank you for helping!

## How it works

- UI strings live in `frontend/src/locales/<language>/translation.json` (one file per language, [i18next](https://www.i18next.com/) format).
- Four smaller sets live with the server, each its own Weblate component: **Server messages** (`backend/src/locales/<language>/server.json`, i18next format: texts the server writes for a member, such as notifications) and **Region names** (`backend/src/locales/<language>/regions.json`: the name of a wine region in your language, keyed by its English name; leave a name empty where your language uses the English one). The other two are the words on a wine's page: **Flavours** (`flavours.json`: "blackberry", "cedar") and **Food pairings** (`pairings.json`: "roast lamb"). They hold the words most wines use; a rarer one stays in English. French, German and Swedish began with a first version written with AI, so there the work is to correct.
- **English (`en`) is the source language** — it is maintained by the developers alongside the code. Every other language is a translation of it.
- Translations are contributed through **Weblate**, a web-based translation tool — no programming or Git knowledge needed:

  👉 **https://hosted.weblate.org/projects/cellarion/**

  Weblate shows each English string with context, tracks per-language completeness, and opens pull requests against this repo automatically.

  Weblate also offers **automatic suggestions** you correct rather than typing from scratch, and several are already available: Hosted Weblate enables Weblate Translation Memory, LibreTranslate and Apertium APy for every project. They appear in the *Automatic suggestions* panel under the translation box. Coverage varies by language pair, so a blank panel on one string doesn't mean the feature is off. AI engines (Anthropic, OpenAI, DeepL, Google) are *not* enabled — they bill the project owner's own API key per use, and this project is public.

**Please do not open pull requests that edit `translation.json`, `server.json`, `regions.json`, `flavours.json` or `pairings.json` files directly** (except for `en`, which is developer-maintained). Direct edits conflict with Weblate's two-way sync and will be closed with a friendly pointer here.

## Translation guidelines

1. **Keep placeholders exactly as they are.** Anything in double curly braces is replaced with a value at runtime and must survive translation untouched:
   - `"{{count}} bottles in {{cellar}}"` → `"{{count}} flaskor i {{cellar}}"` ✔
   - Renaming or dropping a placeholder shows the raw `{{...}}` text to users.
   - Some placeholders carry a format, e.g. `{{count, number}}` — keep the `, number` part too.

2. **Plural forms.** Keys ending in `_one` / `_other` are plural variants selected by `count`. Translate each form for your language's grammar — the `_one` form may drop the number entirely if that reads better (e.g. `"one bottle"`). Languages with more plural categories (e.g. Polish, Arabic) get additional forms (`_few`, `_many`, …) in Weblate automatically.

3. **Wine terminology.** Check the project glossary in Weblate before inventing a translation for domain terms (drink window, maturity, appellation, rack, vintage…). Consistency matters more than any single "best" word.

4. **Tone.** Informal but precise — address the user directly (Swedish: du-form). Cellarion is a hobbyist's tool, not enterprise software.

5. **Don't translate:** product names (Cellarion, CellarTracker, Vivino), technical identifiers, or the demo email addresses.

### Language guides and a worked example

A language can keep its own style guide in [`docs/translation/`](docs/translation/), named after its code, for the next translator to find: the style rules, the rules learned along the way, and the choices that were settled with the alternatives that were turned down. The terms themselves stay in the Weblate glossary, so there is one list to keep up to date. [`nb.md`](docs/translation/nb.md) is the Norwegian Bokmål guide.

Starting a language from scratch? [How Cellarion was translated into Norwegian Bokmål](docs/translation/how-bokmal-was-translated.md) has a checklist for a new language and the workflow behind the Bokmål translation, including how to use an AI assistant for drafts while reading every string yourself.

## How a new language gets shipped

1. Request the language in Weblate (or open a GitHub discussion) and start translating.
2. **Your language appears in the app as soon as there is something to see** — Weblate opens a pull request, and once that is merged the language shows up in Settings → Language on the next release, from about 10 % onwards. Until it is complete it is labelled with how far along it is, e.g. `Français (beta · 62 %)`, and untranslated text stays in English.
   Before that 10 %, preview your work by adding `?lng=<code>` to any page — `https://cellarion.app/?lng=fr` switches that browser to French even while it is empty. It is the fastest way to catch the things a string list hides: clipped buttons, the wrong register, a word that was right in one context and wrong in another.
3. Anyone can select a beta language deliberately, but nobody is switched into one automatically: browser-language detection only ever selects a finished language, and only finished languages are declared to search engines.
4. At **85 % of user-facing strings** the label and the restrictions drop off by themselves — no code change, no waiting for someone to add your language to a list.

### French and German: complete, translated by AI, not yet reviewed

French and German did not start from zero: their text was **written by AI** and checked against the current English with a fixed word list (wine terms, "vous" in French, "du" in German), so reviewing beats typing. They ship like any finished language (offered from the browser's language) and say **unreviewed** in Settings → Language until a speaker has read them. They are not declared to search engines yet: the pages crawlers read are English, so that waits for public pages in those languages.

What that means if you translate French or German: everything is already there, so your work is **reviewing, not filling in blanks**. In Weblate the queue you want is *unreviewed* strings, not *untranslated* ones — read what is there, fix what is wrong, and approve what is right. The search query is:

```
state:translated NOT state:approved
```

A future language bootstrapped in bulk without that check goes in `MACHINE_DRAFTED` in [`frontend/src/locales/coverage.js`](frontend/src/locales/coverage.js), which keeps it labelled beta at any percentage (the percentage only knows that a string is *filled*) until a maintainer removes it.

### "Unreviewed" is tracked separately from "beta"

A language can be complete and still unread, so those are two flags, not one:

| | label in Settings → Language | offered in the menu | auto-selected from the browser | declared via hreflang |
|---|---|---|---|---|
| `en` | English | yes | yes | yes |
| `sv` (human, completed by AI) | `Svenska (unreviewed)` | yes | **yes** | **yes** |
| `fr` / `de` (AI, complete) | `Français (unreviewed)` | yes | **yes** | no (crawlers read English pages) |

`UNREVIEWED` in [`coverage.js`](frontend/src/locales/coverage.js) is **label-only**: it never changes whether a language ships. Swedish is honest about its review state without losing the auto-detection and search visibility it has had since v1.88.0 — telling Swedish users nothing is wrong, but handing them an English UI to make a point about process would be. Fitness to ship stays governed by `beta`.

Drafted languages deliberately show no percentage. `beta · 100 %` reads as a contradiction; what is missing is a reader, not a string.

### What counts toward the percentage

The admin back-office (`admin*`, `moderationReports` — roughly 14 % of all strings) is **excluded from the calculation**. Translate everything a normal user can reach and you are at 100 %, whether or not you ever touch the admin panels. Those strings are still translatable and welcome — they just don't gate your language.

Coverage is counted in *units*, the same way Weblate counts them: a plural family is one unit however many forms your language needs, so languages with richer plural rules aren't penalised. The maths lives in `frontend/src/locales/coverage.js`; the number the app shows is computed at build time from the locale files themselves, so it is never stale.

## License

Your translations are licensed like Cellarion itself, under the [GNU Affero General Public License v3.0](LICENSE). By translating, you also agree that the statement in [COPYING.iOS](COPYING.iOS) covers them: they may be used in Cellarion's phone apps, and you will not object to their distribution through Apple's App Store as long as the license is followed in every other respect.

A translation made before January 2027 is covered by that statement only where its author has agreed to it.

## Notes for developers

- **Administering the Weblate project** (inviting reviewers, granting the Review role, what never to click, billing and trial state) is documented separately in [`docs/weblate-operations.md`](docs/weblate-operations.md).

- **Never delete "unused-looking" keys.** Many keys are referenced dynamically — e.g. `t(`support.status.${ticket.status}`)` resolves keys that no grep for the literal key will find. The locale test suite, not string search, is the authority.
- New user-facing strings go into `en/translation.json` in the same PR as the code. Don't machine-translate them into the other languages — leave that to Weblate, where translators see them as new work. (Bootstrapping a whole *new* language in one deliberate pass is the one exception, and it comes with a `MACHINE_DRAFTED` entry so nothing ships as reviewed that nobody has read.)
- Don't build sentences by concatenating strings or placing numbers next to `t()` calls — put the whole sentence in one key and interpolate (`{{count}}`, `{{name}}`). Word order differs across languages.
- Renaming a key discards its existing translations in every language. Reword the English value only when the *meaning* changes (Weblate then flags translations for review); avoid renaming keys casually.
- **Never end a key in `_one`, `_other`, `_zero`, `_two`, `_few` or `_many` unless it is a real plural.** Those suffixes mark CLDR plural families for i18next *and* Weblate — an enum key like `status_other` ("other" status) gets mistaken for an incomplete plural and Weblate scaffolds empty sibling forms. Nest enums instead (`bottles.statusLabels.other`), and give every real plural family both `_one` and `_other` in English (no bare base key as the singular).
- **Turning a bare key into a plural family? Convert it in every language in the same PR**, as a PR that drops a key removes it everywhere: the language's existing text goes into each form that language has (`_one`, `_many` and `_other` in French; `_one` and `_other` in German, Bokmål and Swedish). That moves a translation, it doesn't write one. Left bare, Weblate puts the text in the first form and leaves the others empty, and its next PR fails. The locale tests flag both a bare key and a missing form.
- **Nothing needs adding to a list when a language arrives.** `frontend/src/i18n.js` discovers locales from the directories themselves (`import.meta.glob`), and completeness comes from the `virtual:locale-coverage` module built by `frontend/vite-plugins/localeCoverage.js`. Dropping in `fr/translation.json` is the whole change.
- **The directory name is the language code**, and it is what the app addresses the locale by — `pt-BR` and `pt_BR` both work (exact match first, base subtag second), but prefer Weblate's BCP-47 hyphen style so `<html lang>` and `Intl.DisplayNames` get a valid tag without normalising.
- **When a language crosses 85 % it graduates automatically** — except for two hand-maintained gates: `MACHINE_DRAFTED` in `frontend/src/locales/coverage.js` (a bulk-drafted language stays beta until a human review pass clears it), and `CRAWLER_LANGUAGES` in `backend/src/config/languages.js`, which the crawler-rendered pages in `routes/og.js` use for `hreflang`. The backend image doesn't ship the locale files, so add the language there in the release that announces it.
- `frontend/src/locales/translation.test.js` enforces structural integrity (no keys en lacks, placeholder consistency, plural-family completeness, no empty strings — locales may lag en; untranslated keys fall back to English) and runs in CI on every PR.
