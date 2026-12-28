/**
 * The tasting-profile prose a screen shows: the translated copy when the
 * server sent one, else the English.
 *
 * A page that asks in a language (utils/textLanguage) gets `aiProfile.localized`
 * ({ lang, description, flavors, foodPairings }) beside the English, each of the
 * three only where there is one (backend services/wineTexts); the others stay the
 * profile's. A copy the server's own AI wrote has a generatedAt too: one that
 * differs from the profile's translates text that is no longer there, and the
 * English shows instead.
 *
 * @param {object|null|undefined} ap  the wine's aiProfile as the API sent it
 * @param {{ original?: boolean }} [opts]  the reader asked for the English
 * @returns {{ description: string|null, flavors: string[], foodPairings: string[], lang: string|null }}
 *   `lang` is the language of the description; null for the English
 */
export function profileText(ap, { original = false } = {}) {
  const english = {
    description: ap?.description || null,
    flavors: Array.isArray(ap?.flavors) ? ap.flavors : [],
    foodPairings: Array.isArray(ap?.foodPairings) ? ap.foodPairings : [],
    lang: null,
  };
  const copy = original ? null : ap?.localized;
  if (!english.description || !copy) return english;
  if (copy.generatedAt && ap.generatedAt && String(copy.generatedAt) !== String(ap.generatedAt)) return english;
  const translated = typeof copy.description === 'string' && copy.description !== '';
  return {
    description: translated ? copy.description : english.description,
    flavors: Array.isArray(copy.flavors) ? copy.flavors : english.flavors,
    foodPairings: Array.isArray(copy.foodPairings) ? copy.foodPairings : english.foodPairings,
    lang: translated && typeof copy.lang === 'string' && copy.lang ? copy.lang : null,
  };
}
