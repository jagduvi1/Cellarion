/**
 * The tasting-profile prose a screen shows: the translated copy when the
 * server sent one, else the English.
 *
 * A page that asks in a language (utils/textLanguage) gets `aiProfile.localized`
 * ({ lang, description, … }) beside the English where there is a translation of
 * the text as it is now (backend services/wineTexts). A copy the server's own AI
 * wrote also has the flavours and the pairings, and a generatedAt: one that
 * differs from the profile's translates text that is no longer there, and the
 * English shows instead. A list the copy does not carry stays the profile's.
 *
 * @param {object|null|undefined} ap  the wine's aiProfile as the API sent it
 * @param {{ original?: boolean }} [opts]  the reader asked for the English
 * @returns {{ description: string|null, flavors: string[], foodPairings: string[], lang: string|null }}
 */
export function profileText(ap, { original = false } = {}) {
  const english = {
    description: ap?.description || null,
    flavors: Array.isArray(ap?.flavors) ? ap.flavors : [],
    foodPairings: Array.isArray(ap?.foodPairings) ? ap.foodPairings : [],
    lang: null,
  };
  const copy = original ? null : ap?.localized;
  if (!english.description || !copy || typeof copy.description !== 'string' || !copy.description) return english;
  if (copy.generatedAt && ap.generatedAt && String(copy.generatedAt) !== String(ap.generatedAt)) return english;
  return {
    description: copy.description,
    flavors: Array.isArray(copy.flavors) ? copy.flavors : english.flavors,
    foodPairings: Array.isArray(copy.foodPairings) ? copy.foodPairings : english.foodPairings,
    lang: typeof copy.lang === 'string' && copy.lang ? copy.lang : null,
  };
}
