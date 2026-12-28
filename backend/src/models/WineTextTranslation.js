const mongoose = require('mongoose');
const { AI_TEXT_LANGUAGES } = require('../utils/profileLanguage');

/**
 * One English text of the registry in one other language: a wine's tasting note
 * (`profile`: WineDefinition.aiProfile.description) or the note under a drink
 * window (`window`: WineVintageProfile.sommNotes, one for each vintage).
 *
 * The English stays where it is and stays what counts: search, matching, the
 * curation tools, MCP, the token API and the Registry Bridge read that alone.
 * A translation is kept apart so that writing one never touches the wine, and
 * so that no reader of the wine can pass one on without asking for it.
 *
 * `source` says which English text it is a translation of. A text that has
 * changed since has no translation until a new one is written (services/wineTexts,
 * the only place that reads or writes these rows).
 *
 * Texts about wines only: no row says who wrote it or for whom.
 */
const KINDS = ['profile', 'window'];

const wineTextTranslationSchema = new mongoose.Schema({
  wineDefinition: { type: mongoose.Schema.Types.ObjectId, ref: 'WineDefinition', required: true },
  kind: { type: String, enum: KINDS, required: true },
  // The vintage of a window note, as on its WineVintageProfile; '' for a tasting note.
  vintage: { type: String, trim: true, default: '', required() { return this.kind === 'window'; } },
  lang: { type: String, enum: Object.keys(AI_TEXT_LANGUAGES), required: true },
  // The signature of the English text this translates (services/wineTexts.signatureOf).
  source: { type: String, required: true },
  text: { type: String, required: true, trim: true, maxlength: [3000, 'Translation too long'] },
}, { timestamps: true });

wineTextTranslationSchema.index({ wineDefinition: 1, kind: 1, vintage: 1, lang: 1 }, { unique: true });

module.exports = mongoose.model('WineTextTranslation', wineTextTranslationSchema);
module.exports.KINDS = KINDS;
