/**
 * Public taxonomy routes — no auth required (the one exception, /grape-names,
 * says so on the route).
 * Powers the public /regions/:slug, /countries/:slug, /grapes/:slug,
 * and /wines/type/:type discovery pages.
 *
 * All endpoints are rate-limited and return paginated wine lists
 * with the minimum data needed for the public page (no personal info).
 */

const express = require('express');
const rateLimit = require('express-rate-limit');
const Country = require('../models/Country');
const Region = require('../models/Region');
const Grape = require('../models/Grape');
const Classification = require('../models/Classification');
const { loadTaxonomy } = require('../services/classificationOps');
const SweetnessTerm = require('../models/SweetnessTerm');
const { loadTerms } = require('../services/sweetnessOps');
const WineDefinition = require('../models/WineDefinition');
const { parsePagination } = require('../utils/pagination');
const { baseLanguage, localizedName } = require('../utils/localizedName');
const { intlCountryName } = require('../utils/intlCountryName');
const { namesFromFiles } = require('../utils/nameFiles');
const { rateLimitKey } = require('../utils/clientIp');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const WINE_TYPES = ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified'];
const { MIN_WINES } = require('../config/taxonomyPages'); // gate: don't render pages with fewer wines

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  // Key on the real client, as every other per-IP limiter does. Without it
  // the key would be req.ip — the Cloudflare edge on the hosted instance — so
  // every visitor arriving through the same edge would share ONE 60-request
  // bucket, and this router also serves /display-names, which the logged-in
  // app loads.
  keyGenerator: rateLimitKey,
});
router.use(limiter);

// Server-side cache for the list endpoints. They aggregate wine counts over
// the whole registry and only change on admin taxonomy/wine edits; clients
// already get Cache-Control max-age=3600, this stops each cold client from
// re-running the aggregation.
const listCache = new Map(); // key -> { at, body }
const LIST_CACHE_TTL_MS = 10 * 60 * 1000;

// The display-name maps, one per language asked for, kept apart from the
// list bodies: the language comes from the query string, so how many keys
// there are is the caller's to choose. At the cap the map starts over, as
// the stats overview cache does; the app ships a handful of languages, and
// starting over here never drops the list aggregations.
const displayNamesCache = new Map(); // lang -> { at, body }
const DISPLAY_NAMES_MAX_LANGUAGES = 32;

const fresh = (entry) => (entry && Date.now() - entry.at < LIST_CACHE_TTL_MS ? entry.body : null);

function getCachedList(key) {
  return fresh(listCache.get(key));
}

/**
 * Count wines per value of `field` in one aggregation (vs one countDocuments
 * per taxon). Canaries are not counted, the same as the detail pages' totals:
 * a count that included them would give away how many each taxon holds, and
 * list a taxon that only reaches MIN_WINES through canaries but 404s.
 */
async function countWinesBy(field, { unwind = false } = {}) {
  const pipeline = unwind
    ? [
        { $match: { nonWine: { $ne: true }, pendingIdentity: { $ne: true }, canary: { $ne: true } } },
        // $setUnion dedups the array first: a wine counts once however many
        // times the grape appears in its array; a bare $unwind would count
        // every occurrence.
        { $project: { values: { $setUnion: [`$${field}`, []] } } },
        { $unwind: '$values' },
        { $group: { _id: '$values', count: { $sum: 1 } } },
      ]
    : [
        { $match: { [field]: { $ne: null }, nonWine: { $ne: true }, pendingIdentity: { $ne: true }, canary: { $ne: true } } },
        { $group: { _id: `$${field}`, count: { $sum: 1 } } },
      ];
  const rows = await WineDefinition.aggregate(pipeline);
  return new Map(rows.map(r => [String(r._id), r.count]));
}

/**
 * Drop the cached list bodies. Called by the admin taxonomy routes after any
 * mutation so renames/deletions don't keep serving on the public lists for
 * the full cache TTL.
 */
function clearTaxonomyListCache() {
  listCache.clear();
  displayNamesCache.clear();
}

// Shared wine projection for public lists
const WINE_PROJECTION = 'name producer slug type colour appellation region country image communityRating';

// Registry lockdown: these four listings are the one unauthenticated surface
// that pages through the registry. Large pages with an unbounded offset would
// enumerate every wine in a single limiter window; nobody legitimate reads
// page 400 of a country. 48 a page, 2,000 deep, `total` still returned so the
// client can show it.
const WINE_PAGE = { limit: 24, maxLimit: 48, maxOffset: 2000 };
// Canaries sit in the DEEP pages only — a customer browsing the first
// screens never meets one, a walker paging to the end does. `total` always
// excludes them so the visible page count is honest.
const CANARY_DEPTH = 480;
const winesFilter = (base, offset) => (offset < CANARY_DEPTH ? { ...base, canary: { $ne: true } } : base);

// ── Display names ────────────────────────────────────────────────────────────

/**
 * GET /api/taxonomy/display-names?lang=fr
 *
 * Every country and region that HAS a name in this language, as two lookup
 * maps. Deliberately not folded into the existing endpoints: taxonomy names
 * are rendered in ~30 places across the app, most of which never call a
 * taxonomy route at all — they receive a populated `region` on a wine or a
 * bottle. Serving one small map the client resolves against localises all of
 * them at once, and leaves every query, projection and cache in the codebase
 * untouched. A surface nobody has adopted keeps showing English, which is
 * exactly what it shows today.
 *
 * Keyed twice on purpose. `byId` is exact and is what a populated taxonomy
 * object resolves through; `byName` catches the denormalised places that hold
 * only the canonical string. Region names can in principle repeat across
 * countries, so byName is a display convenience — byId is the authority.
 *
 * Only translated entries are included, so an untranslated language returns
 * empty maps and costs the client nothing. A country with an ISO code and no
 * stored name in this language gets ICU's name for it, so every language the
 * app ships has country names without anyone typing them in. A region with
 * no stored name takes the one in src/locales/<lang>/regions.json, the file
 * translators edit in Weblate.
 */
router.get('/display-names', async (req, res) => {
  try {
    const lang = baseLanguage(req.query.lang);
    // English IS the canonical name — there is nothing to override, and
    // answering with an empty body keeps the client's code path identical.
    if (!lang || lang === 'en') {
      res.set('Cache-Control', 'public, max-age=3600');
      return res.json({ lang: lang || null, byId: {}, byName: {}, total: 0 });
    }

    const cached = fresh(displayNamesCache.get(lang));
    res.set('Cache-Control', 'public, max-age=3600');
    if (cached) return res.json(cached);

    // The whole map, not a `translations.${lang}` projection: how a dotted Map
    // path reshapes under .lean() is a detail worth not depending on, and the
    // maps hold one short string per shipped language. The FILTER is dotted
    // (queries on Map paths are well defined) so only translated docs are read.
    const field = `translations.${lang}`;
    const translated = { [field]: { $exists: true, $ne: '' } };
    // Countries are also read when they have an ISO code: one without a
    // stored name in this language takes it from ICU (utils/intlCountryName).
    // There are a few dozen countries, so this stays a small read.
    // Region names also come from src/locales/<lang>/regions.json, which
    // translators edit in Weblate (utils/nameFiles). Only the regions named
    // there are read for it.
    const regionFile = namesFromFiles('regions', lang);
    const inFile = Object.keys(regionFile);
    const [countries, regions] = await Promise.all([
      Country.find({ $or: [translated, { code: { $exists: true, $ne: '' } }] }).select('name code translations').lean(),
      Region.find(inFile.length ? { $or: [translated, { name: { $in: inFile } }] } : translated)
        .select('name translations').lean(),
    ]);

    const byId = {};
    const byName = {};
    const withName = (doc, fromIntl) => {
      // A stored translation goes first: localizedName returns the canonical
      // name when there is none, and only then is ICU or the file asked.
      const stored = localizedName(doc, lang);
      return stored !== doc.name ? stored : (fromIntl && fromIntl(doc, lang)) || stored;
    };
    const named = [
      ...countries.map((doc) => [doc, withName(doc, intlCountryName)]),
      ...regions.map((doc) => [doc, withName(doc, (region) => regionFile[region.name])]),
    ];
    for (const [doc, value] of named) {
      // localizedName falls back to the canonical name, so an equal value means
      // "not actually translated" and has no business in an override map.
      if (!value || value === doc.name) continue;
      byId[String(doc._id)] = value;
      if (doc.name) byName[doc.name] = value;
    }

    const body = { lang, byId, byName, total: Object.keys(byId).length };
    if (displayNamesCache.size >= DISPLAY_NAMES_MAX_LANGUAGES) displayNamesCache.clear();
    displayNamesCache.set(lang, { at: Date.now(), body });
    res.json(body);
  } catch (err) {
    console.error('[taxonomy] display-names error:', err);
    res.status(500).json({ error: 'Failed to fetch display names' });
  }
});

// ── Countries ────────────────────────────────────────────────────────────────

// GET /api/taxonomy/countries — list all countries that have ≥MIN_WINES wines
router.get('/countries', async (req, res) => {
  try {
    res.set('Cache-Control', 'public, max-age=3600');
    const cached = getCachedList('countries');
    if (cached) return res.json(cached);

    const [countries, countByCountry] = await Promise.all([
      Country.find({ slug: { $exists: true, $ne: null } })
        .select('name slug code description')
        .sort({ name: 1 })
        .lean(),
      countWinesBy('country'),
    ]);

    const result = [];
    for (const c of countries) {
      const count = countByCountry.get(String(c._id)) || 0;
      if (count >= MIN_WINES) result.push({ ...c, wineCount: count });
    }

    const body = { countries: result, total: result.length };
    listCache.set('countries', { at: Date.now(), body });
    res.json(body);
  } catch (err) {
    console.error('[taxonomy] countries list error:', err);
    res.status(500).json({ error: 'Failed to fetch countries' });
  }
});

// GET /api/taxonomy/countries/:slug
router.get('/countries/:slug', async (req, res) => {
  try {
    const country = await Country.findOne({ slug: String(req.params.slug).toLowerCase() })
      .select('name slug code description')
      .lean();
    if (!country) return res.status(404).json({ error: 'Country not found' });

    const { limit, offset } = parsePagination(req.query, WINE_PAGE);
    const base = { country: country._id, nonWine: { $ne: true }, pendingIdentity: { $ne: true } };

    const [wines, total, regions] = await Promise.all([
      WineDefinition.find(winesFilter(base, offset))
        .select(WINE_PROJECTION)
        .populate('region', 'name slug')
        .populate('country', 'name slug')
        .sort({ name: 1 })
        .skip(offset)
        .limit(limit)
        .lean(),
      WineDefinition.countDocuments({ ...base, canary: { $ne: true } }),
      Region.find({ country: country._id, slug: { $exists: true } })
        .select('name slug description')
        .sort({ name: 1 })
        .lean()
    ]);

    if (total < MIN_WINES) return res.status(404).json({ error: 'Country not found' });

    res.set('Cache-Control', 'public, max-age=3600');
    res.json({ country, regions, wines, total, offset, limit });
  } catch (err) {
    console.error('[taxonomy] country detail error:', err);
    res.status(500).json({ error: 'Failed to fetch country' });
  }
});

// ── Regions ──────────────────────────────────────────────────────────────────

// GET /api/taxonomy/regions — list all regions with ≥MIN_WINES wines
router.get('/regions', async (req, res) => {
  try {
    res.set('Cache-Control', 'public, max-age=3600');
    const cached = getCachedList('regions');
    if (cached) return res.json(cached);

    const [regions, countByRegion] = await Promise.all([
      Region.find({ slug: { $exists: true, $ne: null } })
        .select('name slug description country')
        .populate('country', 'name slug')
        .sort({ name: 1 })
        .lean(),
      countWinesBy('region'),
    ]);

    const result = [];
    for (const r of regions) {
      const count = countByRegion.get(String(r._id)) || 0;
      if (count >= MIN_WINES) result.push({ ...r, wineCount: count });
    }

    const body = { regions: result, total: result.length };
    listCache.set('regions', { at: Date.now(), body });
    res.json(body);
  } catch (err) {
    console.error('[taxonomy] regions list error:', err);
    res.status(500).json({ error: 'Failed to fetch regions' });
  }
});

// GET /api/taxonomy/regions/:slug
router.get('/regions/:slug', async (req, res) => {
  try {
    const region = await Region.findOne({ slug: String(req.params.slug).toLowerCase() })
      .select('name slug description classification styles typicalGrapes permittedGrapes country')
      .populate('country', 'name slug')
      .populate('typicalGrapes', 'name slug color')
      .lean();
    if (!region) return res.status(404).json({ error: 'Region not found' });

    const { limit, offset } = parsePagination(req.query, WINE_PAGE);
    const base = { region: region._id, nonWine: { $ne: true }, pendingIdentity: { $ne: true } };

    const [wines, total] = await Promise.all([
      WineDefinition.find(winesFilter(base, offset))
        .select(WINE_PROJECTION)
        .populate('region', 'name slug')
        .populate('country', 'name slug')
        .populate('grapes', 'name slug')
        .sort({ name: 1 })
        .skip(offset)
        .limit(limit)
        .lean(),
      WineDefinition.countDocuments({ ...base, canary: { $ne: true } })
    ]);

    if (total < MIN_WINES) return res.status(404).json({ error: 'Region not found' });

    res.set('Cache-Control', 'public, max-age=3600');
    res.json({ region, wines, total, offset, limit });
  } catch (err) {
    console.error('[taxonomy] region detail error:', err);
    res.status(500).json({ error: 'Failed to fetch region' });
  }
});

// ── Grapes ───────────────────────────────────────────────────────────────────

// GET /api/taxonomy/grapes — list all grapes with ≥MIN_WINES wines
router.get('/grapes', async (req, res) => {
  try {
    res.set('Cache-Control', 'public, max-age=3600');
    const cached = getCachedList('grapes');
    if (cached) return res.json(cached);

    const [grapes, countByGrape] = await Promise.all([
      Grape.find({ slug: { $exists: true, $ne: null } })
        .select('name slug color description')
        .sort({ name: 1 })
        .lean(),
      countWinesBy('grapes', { unwind: true }),
    ]);

    const result = [];
    for (const g of grapes) {
      const count = countByGrape.get(String(g._id)) || 0;
      if (count >= MIN_WINES) result.push({ ...g, wineCount: count });
    }

    const body = { grapes: result, total: result.length };
    listCache.set('grapes', { at: Date.now(), body });
    res.json(body);
  } catch (err) {
    console.error('[taxonomy] grapes list error:', err);
    res.status(500).json({ error: 'Failed to fetch grapes' });
  }
});

/**
 * GET /api/taxonomy/grape-names — the whole grape vocabulary, for the grape
 * picker on the bottle page's "suggest a fix" form (a comma-separated text box
 * is no way to enter varieties).
 *
 * Unlike /grapes above this is NOT gated on MIN_WINES: a correction has to be
 * able to name a rare variety, which is exactly the one no public page exists
 * for. Synonyms ride along so typing "Shiraz" or "Tinta Roriz" finds the
 * canonical variety the registry stores, and wineCount lets the client rank a
 * short query sensibly. No ids: a correction carries names, resolved again at
 * approval.
 *
 * Left out: a user-minted variety nobody has reviewed and no wine uses — the
 * same "needs a human" rule the admin taxonomy screen applies. That is where
 * the typos and the junk sit, and a picker must not offer them back.
 *
 * Signed-in only. The vocabulary is not a secret, but the one caller is a form
 * that only signed-in users can open, and this router's other lists are what
 * a crawler walks.
 */
router.get('/grape-names', requireAuth, async (req, res) => {
  // Set on the two success paths only: stamped up front, a 500 went out
  // cacheable for an hour too, and the picker's "Try again" would have been
  // answered from the browser's cache.
  const cacheable = () => res.set('Cache-Control', 'private, max-age=3600');
  try {
    const cached = getCachedList('grape-names');
    if (cached) { cacheable(); return res.json(cached); }

    const [grapes, countByGrape] = await Promise.all([
      Grape.find({})
        .select('name color synonyms createdByUser reviewedAt')
        .sort({ name: 1 })
        .lean(),
      countWinesBy('grapes', { unwind: true }),
    ]);

    const result = [];
    for (const g of grapes) {
      const wineCount = countByGrape.get(String(g._id)) || 0;
      if (g.createdByUser && !g.reviewedAt && wineCount === 0) continue;
      result.push({ name: g.name, color: g.color || null, synonyms: g.synonyms || [], wineCount });
    }

    const body = { grapes: result };
    listCache.set('grape-names', { at: Date.now(), body });
    cacheable();
    res.json(body);
  } catch (err) {
    console.error('[taxonomy] grape names error:', err);
    res.status(500).json({ error: 'Failed to fetch grape names' });
  }
});

// ── Classifications ─────────────────────────────────────────────────────────

/**
 * GET /api/taxonomy/classifications — the classification taxonomy for the
 * pickers (the admin wine form, a member's draft form): every quality tier
 * with its kind, system, country and accepted spellings, plus how many wines
 * carry it. A user-minted row nobody reviewed and no wine uses is left out,
 * as for grape names. Rows come from the write rule's own in-memory copy, so
 * a row an admin just added is offered at once; the counts are cached.
 * Signed-in only, like grape-names.
 */
router.get('/classifications', requireAuth, async (req, res) => {
  const cacheable = () => res.set('Cache-Control', 'private, max-age=30');
  try {
    const tax = await loadTaxonomy();
    let counts = getCachedList('classification-counts');
    if (!counts) {
      counts = await countWinesBy('classifications', { unwind: true });
      listCache.set('classification-counts', { at: Date.now(), body: counts });
    }
    const countryIds = [...new Set(tax.rows.map((c) => c.country && String(c.country._id || c.country)).filter(Boolean))];
    const countries = countryIds.length
      ? new Map((await Country.find({ _id: { $in: countryIds } }).select('name').lean()).map((c) => [String(c._id), c.name]))
      : new Map();
    const classifications = [];
    for (const c of tax.rows) {
      const wineCount = counts.get(String(c._id)) || 0;
      if (c.createdByUser && !c.reviewedAt && wineCount === 0) continue;
      const countryId = c.country ? String(c.country._id || c.country) : null;
      classifications.push({
        _id: c._id, name: c.name, kind: c.kind, system: c.system || null,
        country: countryId ? { _id: countryId, name: countries.get(countryId) || null } : null,
        synonyms: c.synonyms || [], wineCount,
      });
    }
    classifications.sort((a, b) => a.name.localeCompare(b.name));
    cacheable();
    res.json({ classifications, kinds: Classification.KINDS });
  } catch (err) {
    console.error('[taxonomy] classifications list error:', err);
    res.status(500).json({ error: 'Failed to fetch classifications' });
  }
});

// ── Sweetness terms ─────────────────────────────────────────────────────────

/**
 * GET /api/taxonomy/sweetness-terms[?scale=still|sparkling] — the label
 * sweetness terms for the pickers: every term with
 * its scale, band, system, country, the regulated flag and accepted spellings,
 * plus how many wines carry it. A user-minted row nobody reviewed and no wine
 * uses is left out, as for classifications. Rows come from the in-memory copy
 * (services/sweetnessOps), so a row an admin just added is offered at once;
 * the counts are cached. Signed-in only, like classifications.
 */
router.get('/sweetness-terms', requireAuth, async (req, res) => {
  const cacheable = () => res.set('Cache-Control', 'private, max-age=30');
  try {
    const scale = typeof req.query.scale === 'string' && SweetnessTerm.SCALES.includes(req.query.scale) ? req.query.scale : null;
    const terms = await loadTerms();
    let counts = getCachedList('sweetness-term-counts');
    if (!counts) {
      counts = await countWinesBy('labelSweetness');
      listCache.set('sweetness-term-counts', { at: Date.now(), body: counts });
    }
    const countryIds = [...new Set(terms.rows.map((r) => r.country && String(r.country._id || r.country)).filter(Boolean))];
    const countries = countryIds.length
      ? new Map((await Country.find({ _id: { $in: countryIds } }).select('name').lean()).map((c) => [String(c._id), c.name]))
      : new Map();
    const out = [];
    for (const r of terms.rows) {
      if (scale && r.scale !== scale) continue;
      const wineCount = counts.get(String(r._id)) || 0;
      if (r.createdByUser && !r.reviewedAt && wineCount === 0) continue;
      const countryId = r.country ? String(r.country._id || r.country) : null;
      out.push({
        _id: r._id, name: r.name, scale: r.scale, band: r.band, system: r.system || null, regulated: r.regulated !== false,
        country: countryId ? { _id: countryId, name: countries.get(countryId) || null } : null,
        synonyms: r.synonyms || [], wineCount,
      });
    }
    out.sort((a, b) => a.scale.localeCompare(b.scale) || a.name.localeCompare(b.name));
    cacheable();
    res.json({ terms: out, scales: SweetnessTerm.SCALES, bands: SweetnessTerm.BANDS });
  } catch (err) {
    console.error('[taxonomy] sweetness terms list error:', err);
    res.status(500).json({ error: 'Failed to fetch sweetness terms' });
  }
});

// GET /api/taxonomy/grapes/:slug
router.get('/grapes/:slug', async (req, res) => {
  try {
    const grape = await Grape.findOne({ slug: String(req.params.slug).toLowerCase() })
      .select('name slug color origin characteristics agingPotential synonyms description')
      .lean();
    if (!grape) return res.status(404).json({ error: 'Grape not found' });

    const { limit, offset } = parsePagination(req.query, WINE_PAGE);
    const base = { grapes: grape._id, nonWine: { $ne: true }, pendingIdentity: { $ne: true } };

    const [wines, total] = await Promise.all([
      WineDefinition.find(winesFilter(base, offset))
        .select(WINE_PROJECTION)
        .populate('region', 'name slug')
        .populate('country', 'name slug')
        .sort({ name: 1 })
        .skip(offset)
        .limit(limit)
        .lean(),
      WineDefinition.countDocuments({ ...base, canary: { $ne: true } })
    ]);

    if (total < MIN_WINES) return res.status(404).json({ error: 'Grape not found' });

    res.set('Cache-Control', 'public, max-age=3600');
    res.json({ grape, wines, total, offset, limit });
  } catch (err) {
    console.error('[taxonomy] grape detail error:', err);
    res.status(500).json({ error: 'Failed to fetch grape' });
  }
});

// ── Wine types ────────────────────────────────────────────────────────────────

// GET /api/taxonomy/wine-types/:type
router.get('/wine-types/:type', async (req, res) => {
  try {
    const type = String(req.params.type).toLowerCase();
    if (!WINE_TYPES.includes(type)) return res.status(404).json({ error: 'Unknown wine type' });

    const { limit, offset } = parsePagination(req.query, WINE_PAGE);
    const base = { type, nonWine: { $ne: true }, pendingIdentity: { $ne: true } };

    const [wines, total] = await Promise.all([
      WineDefinition.find(winesFilter(base, offset))
        .select(WINE_PROJECTION)
        .populate('region', 'name slug')
        .populate('country', 'name slug')
        .sort({ name: 1 })
        .skip(offset)
        .limit(limit)
        .lean(),
      WineDefinition.countDocuments({ ...base, canary: { $ne: true } })
    ]);

    res.set('Cache-Control', 'public, max-age=3600');
    res.json({ type, wines, total, offset, limit });
  } catch (err) {
    console.error('[taxonomy] wine-type error:', err);
    res.status(500).json({ error: 'Failed to fetch wines by type' });
  }
});

module.exports = router;
module.exports.clearTaxonomyListCache = clearTaxonomyListCache;
// Shared with sitemap.js — one aggregation instead of one countDocuments per taxon.
module.exports.countWinesBy = countWinesBy;
