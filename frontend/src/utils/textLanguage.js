// The language to ask the registry's texts about a wine in: a tasting note, the
// note under a drink window (backend services/wineTexts). They are written in
// English, and some have a translation.
//
// The instance src/i18n.js configures, as in utils/appLocale: importing that
// module here would pull its set-up into every test that mocks react-i18next.
import i18n from 'i18next';

/** `?lang=fr` (or `&lang=fr` with a joiner) for a reader in French; '' in English, which needs no asking. */
export function textLanguageQuery(joiner = '?') {
  const lang = String(i18n.language || 'en').split(/[-_]/)[0].toLowerCase();
  return lang && lang !== 'en' ? `${joiner}lang=${encodeURIComponent(lang)}` : '';
}
