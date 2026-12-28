/**
 * Which English texts about wines have no translation in a language yet, and the
 * one way a translation comes in (services/wineTexts keeps it).
 *
 * Two write them. On cellarion.app the curation routine does, through the MCP
 * tools list_texts_to_translate and save_text_translations, for the wines that
 * members with that language have in their cellars: no AI call is made by the
 * server. On an install with a language set in SuperAdmin → AI its own AI does
 * (services/wineTextJob), for every text it has.
 */
const WineDefinition = require('../models/WineDefinition');
const WineVintageProfile = require('../models/WineVintageProfile');
const WineTextTranslation = require('../models/WineTextTranslation');
const { signatureOf, saveTranslation } = require('./wineTexts');
const { freshLocalized } = require('../utils/profileLanguage');
const { stripHtml } = require('../utils/sanitize');
const { NOT_IN_CELLAR_STATUSES } = require('../config/constants');
const { BRIDGE_REGISTRY_NOTE } = require('./userData/shared');

const BATCH = 500;
/** A window note that is written by hand: not the fixed line on a window copied over the Registry Bridge. */
const OWN_NOTE = { $type: 'string', $nin: ['', BRIDGE_REGISTRY_NOTE] };
const keyOf = (wineId, kind, vintage, source) => `${wineId}|${kind}|${vintage}|${source}`;

/**
 * The texts with no translation in `lang`, the tasting notes first.
 * @param {string} lang
 * @param {{ pairs?: Map<string, Set<string>> }} [opts]  only these wines, and of the
 *   window notes only these vintages (wantedBy); left out, every text there is
 * @returns {Promise<Array<{ wineId: string, kind: 'profile'|'window', vintage: string, english: string, source: string }>>}
 */
async function textsWithout(lang, { pairs } = {}) {
  const ids = pairs ? [...pairs.keys()] : null;
  if (ids && !ids.length) return [];
  const ofWines = ids ? { wineDefinition: { $in: ids } } : {};
  const have = new Set();
  for await (const row of WineTextTranslation.find({ lang, ...ofWines }).select('wineDefinition kind vintage source').lean().cursor({ batchSize: BATCH })) {
    have.add(keyOf(row.wineDefinition, row.kind, row.vintage, row.source));
  }
  const out = [];
  const add = (wineId, kind, vintage, english) => {
    const source = signatureOf(english);
    if (source && !have.has(keyOf(wineId, kind, vintage, source))) out.push({ wineId: String(wineId), kind, vintage, english: english.trim(), source });
  };
  const wines = WineDefinition.find({ ...(ids && { _id: { $in: ids } }), nonWine: { $ne: true }, 'aiProfile.description': { $type: 'string', $ne: '' } })
    .select('aiProfile.description aiProfile.heldAt aiProfile.generatedAt aiProfile.localized').lean().cursor({ batchSize: BATCH });
  for await (const { _id, aiProfile } of wines) {
    // Held back, or with a copy the server's own AI wrote beside it: nothing is missing.
    if (!aiProfile.heldAt && !freshLocalized(aiProfile, lang)) add(_id, 'profile', '', aiProfile.description);
  }
  const windows = WineVintageProfile.find({ status: 'reviewed', sommNotes: OWN_NOTE, ...ofWines })
    .select('wineDefinition vintage sommNotes').lean().cursor({ batchSize: BATCH });
  for await (const row of windows) {
    if (!pairs || pairs.get(String(row.wineDefinition))?.has(row.vintage)) add(row.wineDefinition, 'window', row.vintage, row.sommNotes);
  }
  return out;
}

/**
 * The wines, and their vintages, that members with this language have in a cellar
 * they own or share: Map of wine id → Set of vintages. Counts only: who has what
 * does not leave this function.
 */
async function wantedBy(lang) {
  const User = require('../models/User');
  const Cellar = require('../models/Cellar');
  const Bottle = require('../models/Bottle');
  const readers = await User.distinct('_id', { 'preferences.language': { $regex: `^${lang}(-|$)`, $options: 'i' }, isDemo: { $ne: true } });
  const cellars = await Cellar.distinct('_id', { deletedAt: null, $or: [{ user: { $in: readers } }, { 'members.user': { $in: readers } }] });
  const rows = await Bottle.aggregate([
    { $match: { cellar: { $in: cellars }, status: { $nin: NOT_IN_CELLAR_STATUSES }, wineDefinition: { $ne: null } } },
    { $group: { _id: { wine: '$wineDefinition', vintage: '$vintage' } } },
  ]);
  const pairs = new Map();
  for (const { _id } of rows) {
    const wine = String(_id.wine);
    if (!pairs.has(wine)) pairs.set(wine, new Set());
    pairs.get(wine).add(_id.vintage || 'NV');
  }
  return pairs;
}

const YEAR = /\b(?:1[89]|20)\d\d\b/g;
/** The year in a translation, also with an ending on it, as in the German "2021er". */
const hasYear = (text, year) => new RegExp(`(?<!\\d)${year}(?!\\d)`).test(text);
/**
 * Why a translation cannot be what the English says, or null. It cannot tell a good
 * translation from a poor one: it finds an answer that is none, one that lost a
 * year, and one that says something the English does not, such as a link.
 */
function problemWith(english, text) {
  if (typeof text !== 'string' || !text.trim()) return 'empty';
  if (text.length > 3 * english.length + 80) return 'much longer than the English';
  if (/https?:|www\.|[<>]/i.test(text) && !/https?:|www\.|[<>]/i.test(english)) return 'has a link or markup the English does not have';
  if ((english.match(YEAR) || []).some((year) => !hasYear(text, year))) return 'a year of the English is missing';
  return null;
}

/** The English text as it stands now, or null. */
async function englishOf({ wineId, kind, vintage }) {
  if (kind === 'window') return (await WineVintageProfile.findOne({ wineDefinition: wineId, vintage, status: 'reviewed' }).select('sommNotes').lean())?.sommNotes || null;
  const ap = (await WineDefinition.findById(wineId).select('aiProfile.description aiProfile.heldAt').lean())?.aiProfile;
  return ap && !ap.heldAt ? ap.description || null : null;
}

/**
 * Keep translations that were made of the texts of textsWithout().
 * @param {string} lang
 * @param {Array<{ wineId, kind, vintage?, source, text }>} items  `source` as the list gave it
 * @returns {Promise<{ saved: number, refused: Array<{ index: number, why: string }> }>}
 */
async function keepTranslations(lang, items) {
  const refused = [];
  let saved = 0;
  for (const [index, item] of items.entries()) {
    const vintage = item.kind === 'window' ? item.vintage || '' : '';
    const english = await englishOf({ ...item, vintage });
    // Read again here: the text may have changed since it was given out.
    if (!english || signatureOf(english) !== item.source) { refused.push({ index, why: 'the English text is not that one any more' }); continue; }
    const text = stripHtml(String(item.text ?? '')).trim();
    const why = problemWith(english, text);
    if (why) { refused.push({ index, why }); continue; }
    await saveTranslation({ wineId: item.wineId, kind: item.kind, vintage, lang, english, text });
    saved++;
  }
  return { saved, refused };
}

module.exports = { textsWithout, wantedBy, keepTranslations, problemWith };
