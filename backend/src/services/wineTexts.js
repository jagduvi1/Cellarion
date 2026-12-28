/**
 * The registry's English texts in the reader's language: a wine's tasting note
 * and the note under a drink window (models/WineTextTranslation).
 *
 * Read by the member screens that show them, each through its own route: the
 * bottle page, the vintage page, the wine page and the drink-window lookup.
 * They ask with `?lang=`; a reader in English does not, and gets the English
 * alone. So does an API token, whatever it asks.
 */
const crypto = require('crypto');
const WineTextTranslation = require('../models/WineTextTranslation');
const { logger } = require('./audit');
const { normalizeAiTextLanguage, displayProfile, freshLocalized, withoutLocalized } = require('../utils/profileLanguage');

/** Which English text a translation belongs to: the same for the same words, whatever space stands around them. */
function signatureOf(english) {
  const text = typeof english === 'string' ? english.trim() : '';
  return text ? crypto.createHash('sha256').update(text).digest('hex').slice(0, 32) : null;
}

/** The language a request asks for (`?lang=fr`): a code a text can be translated into, or '' for the English. */
function askedLanguage(req) {
  const asked = req.query?.lang;
  return req.apiToken || typeof asked !== 'string' ? '' : normalizeAiTextLanguage(asked.split('-')[0]);
}

/**
 * The translation of one English text, or null: none in this language, or of a
 * text that has changed since. A failure is logged and reads as none, because
 * the English is always there to show.
 */
async function translationOf({ wineId, kind, vintage = '', lang, english }) {
  const source = signatureOf(english);
  if (!lang || !source || !wineId) return null;
  try {
    const row = await WineTextTranslation.findOne({ wineDefinition: wineId, kind, vintage, lang, source }).select('text').lean();
    return row ? row.text : null;
  } catch (err) {
    logger.warn({ err, wineId: String(wineId), kind, lang }, 'Wine text translation could not be read');
    return null;
  }
}

/**
 * The tasting profile as this reader's screen receives it: the English, and
 * beside it `localized` ({ lang, description, … }) where there is one in their
 * language. A copy the server's own AI wrote (utils/profileLanguage) goes first,
 * because it has the flavours and the pairings too.
 *
 * @param {object|null} shown   the profile the route is about to send
 * @param {object} opts
 * @param {object} opts.wineId
 * @param {string} opts.lang    from askedLanguage()
 * @param {object} [opts.stored=shown]    the stored profile `shown` was built from
 * @param {boolean} [opts.proseOnly=false]  the anonymous tier: the description only
 */
async function profileForReader(shown, { wineId, lang, stored = shown, proseOnly = false }) {
  if (!shown || typeof shown !== 'object') return shown;
  if (freshLocalized(stored, lang)) return displayProfile(shown, { stored, proseOnly, lang });
  const english = withoutLocalized(shown);
  const description = await translationOf({ wineId, kind: 'profile', lang, english: shown.description });
  return description ? { ...english, localized: { lang, description } } : english;
}

/**
 * The drink window as this reader's screen receives it, with `localized`
 * ({ lang, sommNotes }) beside the English note where there is one.
 */
async function windowForReader(profile, { lang }) {
  if (!profile || !lang || profile.status !== 'reviewed') return profile;
  const sommNotes = await translationOf({ wineId: profile.wineDefinition?._id || profile.wineDefinition, kind: 'window', vintage: profile.vintage, lang, english: profile.sommNotes });
  if (!sommNotes) return profile;
  return { ...(typeof profile.toObject === 'function' ? profile.toObject() : profile), localized: { lang, sommNotes } };
}

/**
 * Keep a translation of the English text as it is now, in place of an older one.
 * → the stored row, or null where there is no English text to translate.
 */
async function saveTranslation({ wineId, kind, vintage = '', lang, english, text }) {
  const source = signatureOf(english);
  if (!source) return null;
  // An upsert does not ask for the required fields it was not given.
  if (kind === 'window' && !vintage) throw new Error('The note of a drink window needs its vintage');
  return WineTextTranslation.findOneAndUpdate(
    { wineDefinition: wineId, kind, vintage, lang },
    { $set: { source, text } },
    { upsert: true, returnDocument: 'after', runValidators: true, setDefaultsOnInsert: true },
  ).lean();
}

/** The wine is leaving the registry, or its texts go to another record: nothing is left to translate. */
const forgetTextsOf = (wineId) => WineTextTranslation.deleteMany({ wineDefinition: wineId });

module.exports = { signatureOf, askedLanguage, translationOf, profileForReader, windowForReader, saveTranslation, forgetTextsOf };
