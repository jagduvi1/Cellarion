const mongoose = require('mongoose');
const placeSchema = require('./placeSchema');
const { slugify, normalizeString } = require('../utils/normalize');
const { placeOf } = require('../utils/regionPlace');

const regionSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Region name is required'],
    trim: true
  },
  normalizedName: {
    type: String,
    required: true,
    lowercase: true
  },
  // Display names in the reader's language. The canonical `name` above stays
  // English and authoritative — search, dedup, exports and the registry key are
  // all built on it — and these are layered on top for display only, so an
  // untranslated region simply reads as its `name` (utils/localizedName).
  // An import file may write "Allemagne" or "Moselle": the import ACCEPTS the
  // owner's language on the way in, and this gives it back.
  translations: {
    type: Map,
    of: String,
    default: undefined,
  },
  country: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Country',
    required: [true, 'Country is required'],
    index: true
  },
  // Where it lies on the map. A region without a safe place has none.
  place: { type: placeSchema, default: undefined },
  // An admin set the place, or took it away: the checked list leaves it alone then.
  placeByHand: { type: Boolean, default: undefined },
  parentRegion: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Region',
    default: null
  },
  hierarchy: {
    type: [String],
    default: []
  },
  classification: {
    type: String,
    trim: true,
    default: null
  },
  styles: {
    type: [String],
    default: []
  },
  agingRules: {
    legalMinMonths: { type: Number, default: null },
    notes: { type: String, default: null }
  },
  prestigeLevel: {
    type: String,
    trim: true,
    default: null
  },
  typicalGrapes: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Grape'
  }],
  permittedGrapes: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Grape'
  }],
  // Alternate names for the same region ("Piemonte" for Piedmont, "Douro
  // Valley" for Douro). Mirrors the Grape synonym design: findOrCreateRegion
  // matches these so a merged duplicate can't be re-minted by label scan.
  synonyms: {
    type: [String],
    default: []
  },
  normalizedSynonyms: {
    type: [String],
    default: [],
    index: true
  },
  // WHERE THIS DOCUMENT CAME FROM — a permanent fact, never cleared.
  //
  // True when a user write minted it (label scan, add-bottle, import) rather
  // than a curator. Self-minting lets any comma-free non-country string become
  // taxonomy silently. Recording the mint makes it VISIBLE instead of blocking
  // it — a user adding a bottle is never held up by taxonomy review.
  //
  // Named for the origin it records, not for an action: a "pending review"
  // flag set on every mint and cleared only by an approve click turns into a
  // to-do list where nearly every row is in normal use, which nobody reads —
  // and the real defect (one region split across several documents) hides in
  // it, each piece flagged on its own.
  //
  // Whether a human has LOOKED is a separate fact, in a separate field.
  createdByUser: { type: Boolean, default: false, index: true },
  // When an admin actually reviewed this document, and who. Null means nobody
  // has — which is the honest state for the great majority, and is not by
  // itself a problem: a region carrying dozens of wines has been proven real by
  // use in a way an approval click adds nothing to. See needsHumanReview in
  // services/taxonomyUsage.js for what actually earns a curator's attention.
  reviewedAt: { type: Date, default: null },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  // Public-facing URL slug and curator description for /regions/:slug pages.
  slug: { type: String, trim: true, lowercase: true, unique: true, sparse: true, index: true },
  description: { type: String, trim: true, default: '' },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

// Compound index to prevent duplicate regions in same country
regionSchema.index({ country: 1, normalizedName: 1 }, { unique: true });

// Keep normalizedSynonyms in lockstep with synonyms (admin edits and the
// taxonomy merge service both go through .save()).
regionSchema.pre('save', function(next) {
  if (this.isModified('synonyms') || this.isNew) {
    this.normalizedSynonyms = (this.synonyms || [])
      .map(s => normalizeString(s))
      .filter(Boolean);
  }
  next();
});

// Auto-generate slug for new regions. Never overwrite an existing slug.
regionSchema.pre('save', async function(next) {
  if (this.slug || !this.isNew) return next();
  const base = slugify(this.name);
  if (!base) return next();
  let candidate = base;
  for (let i = 2; i < 100; i++) {
    const hit = await this.constructor.findOne({ slug: candidate }).select('_id').lean();
    if (!hit) break;
    candidate = `${base}-${i}`;
  }
  this.slug = candidate;
  next();
});

// A new region gets its place from the checked list (utils/regionPlace). The rows that are
// there get theirs on the start of the server (services/regionPlaceBackfill).
regionSchema.pre('save', async function() {
  if (!this.isNew || this.place || !mongoose.models.Country) return;
  const country = await mongoose.models.Country.findById(this.country).select('code').lean();
  this.place = placeOf(country?.code, [this.name, ...(this.synonyms || [])]) || undefined;
});

module.exports = mongoose.model('Region', regionSchema);
