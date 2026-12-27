/**
 * The languages of an add-on's page: those the add-on speaks, and those its builder wrote
 * its texts in. The list is the twin of the backend's config/addOnLanguages.
 */
import { baseCode } from './locales';

export const ADD_ON_LANGUAGES = ['en', 'de', 'es', 'et', 'fr', 'nb', 'nl', 'pt', 'sv'];

/** The builder's sentence and longer text for a reader of `uiLanguage`: in that language where it was written, else the main ones. */
export function wordsFor(addOn, uiLanguage) {
  const own = addOn.texts?.find((text) => text.language === baseCode(uiLanguage));
  return { purpose: own?.purpose || addOn.purpose, about: own?.about || addOn.about };
}
