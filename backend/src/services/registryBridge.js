/**
 * Registry Bridge — the SELF-HOSTED side's domain logic (docs/registry-bridge.md).
 *
 * A self-hosted install with REGISTRY_BRIDGE_KEY set can, one wine at a time:
 *   - show registry identities next to its own add-bottle search results
 *     (registrySearch), and
 *   - ADOPT one of them: copy identity, tasting profile, drink windows and
 *     published values into its own database as a normal local wine, marked
 *     with `registryId` + `createdVia: 'bridge'` (adoptWine);
 *   - keep its copies fresh with one change check a week (refreshHeld);
 *   - forward the corrections, values and wine requests its users file to
 *     the hosted queues (forward*), and finish a forwarded request here once
 *     it is answered there (syncForwardedRequests, hourly).
 *
 * The registry never arrives as a whole: every function here works on wines
 * the install's own users chose. Transport lives in registryBridgeClient.js
 * and never throws; this module returns { ok, code } results the routes map
 * to statuses, so a hosted-side outage degrades to local-only.
 */
const WineDefinition = require('../models/WineDefinition');
const { assignClassification } = require('./classificationOps');
const WineVintageProfile = require('../models/WineVintageProfile');
const RegistryDataKey = require('../models/RegistryDataKey');
const RegistryDataValue = require('../models/RegistryDataValue');
const client = require('./registryBridgeClient');
const { registryCopyFilter } = require('./registryCopy');
const { generateWineKey, appendSweetnessTerm } = require('../utils/normalize');
const { resolveTerm, scaleForType, SCALES } = require('./sweetnessOps');
const { assignSweetnessStyle } = require('./sweetnessWrite');
const { TYPES: VALUE_TYPES } = require('../utils/personalDataTypes');
// Loaded on first use, not at require time: the intake routes that forward
// contributions require this module, and findOrCreateWine / search pull in
// Meilisearch's ESM client, which route suites that never touch the registry
// do not (and should not have to) mock.
const taxonomy = () => require('./findOrCreateWine');
const searchService = () => require('./search');

const POPULATE = ['country', 'region', 'grapes'];
const WINE_TYPES = ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified'];
const { WINE_COLOURS, stateColour } = require('../utils/wineColour');
const PROFILE_FIELDS = ['body', 'tannin', 'acidity', 'sweetness', 'flavors', 'foodPairings', 'description', 'servingTempMin', 'servingTempMax', 'needsAir', 'source', 'generatedAt', 'verifiedAt'];
const REGISTRY_NOTE = 'From the shared registry (cellarion.app)';
const isId = (v) => /^[a-f0-9]{24}$/i.test(String(v || ''));
// The registry's slug for its wine, kept only in the shape the registry makes
// (utils/normalize slugify: lowercase ASCII words joined by hyphens), else
// null. It becomes part of a URL on the copy's public page
// (services/registryCopy.registryPageUrl).
const REGISTRY_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const registrySlugOf = (w) => (typeof w.slug === 'string' && w.slug.length <= 200 && REGISTRY_SLUG.test(w.slug) ? w.slug : null);

// Weekly refresh switch. REGISTRY_BRIDGE_REFRESH in the install's .env wins
// ("off" | "weekly"); otherwise the admin toggle on the Settings card
// (SiteConfig 'registryBridge'.refresh); otherwise weekly. Read per run, so
// the toggle needs no restart; the env value does, like every env value.
const REFRESH_MODES = ['weekly', 'off'];
const SITE_CONFIG_KEY = 'registryBridge';
const siteConfigModel = () => require('../models/SiteConfig');

function refreshEnvMode() {
  const raw = String(process.env.REGISTRY_BRIDGE_REFRESH || '').trim().toLowerCase();
  if (!raw) return null;
  if (['off', 'false', '0', 'no', 'never', 'none'].includes(raw)) return 'off';
  if (raw === 'weekly' || raw === 'on' || raw === 'true' || raw === '1') return 'weekly';
  // Anything else is a typo. Treating it as "weekly" would also lock the admin
  // toggle with env_override (refresh on, no way to turn it off), so warn and
  // fall through to the Settings switch instead.
  console.warn(`[bridge] REGISTRY_BRIDGE_REFRESH="${raw}" is not "weekly" or "off" — ignoring it; the Settings switch decides.`);
  return null;
}

/**
 * The install's own bridge state: the change-check watermark and the last run.
 * Persisted so a restart — which is the last step of connecting — does not
 * erase the only record of what the refresh did.
 */
async function bridgeState() {
  try {
    const doc = await siteConfigModel().findOne({ key: SITE_CONFIG_KEY }).lean();
    return doc?.value || {};
  } catch {
    return {};
  }
}

async function saveBridgeState(patch) {
  try {
    const current = await bridgeState();
    const { updateSiteConfig } = require('../utils/siteConfig');
    await updateSiteConfig(SITE_CONFIG_KEY, { ...current, ...patch }, null);
  } catch (err) {
    console.warn('[bridge] could not persist the refresh state:', err.message);
  }
}

/** Remember a run that did nothing, so the card can say why. */
function recordRefresh(summary) {
  lastRefresh = summary;
  saveBridgeState({ lastRefresh: summary }).catch(() => {});
  return summary;
}

/** { mode: 'weekly' | 'off', source: 'env' | 'settings' | 'default' } */
async function refreshMode() {
  const env = refreshEnvMode();
  if (env) return { mode: env, source: 'env' };
  try {
    const doc = await siteConfigModel().findOne({ key: SITE_CONFIG_KEY }).lean();
    const stored = doc?.value?.refresh;
    if (REFRESH_MODES.includes(stored)) return { mode: stored, source: 'settings' };
  } catch (err) {
    console.warn('[bridge] could not read the refresh setting, assuming weekly:', err.message);
  }
  return { mode: 'weekly', source: 'default' };
}

/** The admin toggle. Refused with env_override while the .env decides. */
async function setRefreshMode(mode, userId) {
  if (!REFRESH_MODES.includes(mode)) return { ok: false, code: 'invalid' };
  const env = refreshEnvMode();
  if (env) return { ok: false, code: 'env_override', mode: env, source: 'env' };
  const { updateSiteConfig } = require('../utils/siteConfig');
  // Merge: the same document holds the change-check watermark and the last
  // run, and a wholesale write would erase them.
  const current = await bridgeState();
  await updateSiteConfig(SITE_CONFIG_KEY, { ...current, refresh: mode }, userId);
  return { ok: true, mode, source: 'settings' };
}

// Local changes win. A window or value row the bridge wrote carries
// REGISTRY_NOTE and is stamped with the same instant as the wine's
// registrySyncedAt; a row written by someone on this install, or one whose
// stamp no longer MATCHES that instant, is theirs and is never overwritten by
// an adoption or a refresh. A seeded placeholder (no dates, no note) is not an
// edit, so the registry still fills it.
//
// The comparison is symmetric on purpose. "Was this row touched AFTER the last
// sync" is not enough for these rows: the wine's sync stamp advances on every
// refresh, including runs that skip the row, so an edit would survive one
// refresh and the next would silently revert it. Matching stamps cannot drift:
// only the bridge writes them together.
const EDIT_SLACK_MS = 5000;
const WINDOW_FIELDS = ['earlyFrom', 'earlyUntil', 'peakFrom', 'peakUntil', 'lateFrom', 'lateUntil'];

function touchedAfterSync(at, syncedAt) {
  if (!at || !syncedAt) return false;
  return new Date(at).getTime() > new Date(syncedAt).getTime() + EDIT_SLACK_MS;
}

/** True when `at` is the very instant the bridge last wrote this wine. */
function stampedByBridge(at, syncedAt) {
  if (!at || !syncedAt) return false;
  return Math.abs(new Date(at).getTime() - new Date(syncedAt).getTime()) <= EDIT_SLACK_MS;
}

function windowEditedLocally(row, syncedAt) {
  if (!row) return false;
  if (row.sommNotes !== REGISTRY_NOTE) {
    return row.status === 'reviewed' || WINDOW_FIELDS.some((f) => row[f] !== null && row[f] !== undefined);
  }
  // A bridge row with no stamp at all (anonymised by an account erasure) is
  // the bridge's again, not a local edit frozen forever.
  if (!row.setAt) return false;
  return !stampedByBridge(row.setAt, syncedAt);
}

function valueEditedLocally(row, syncedAt) {
  if (!row) return false;
  if (row.reason !== REGISTRY_NOTE) return true;
  if (!row.decidedAt) return false;
  return !stampedByBridge(row.decidedAt, syncedAt);
}

let lastRefresh = null;

const isEnabled = () => client.isEnabled();

/** The profile fields a registry wine carries, or null when it has none. */
function profileFrom(p) {
  if (!p || typeof p !== 'object') return null;
  const out = {};
  for (const f of PROFILE_FIELDS) if (p[f] !== undefined && p[f] !== null) out[f] = p[f];
  if (!out.description && !out.body) return null;
  out.source = p.source === 'curator' ? 'curator' : 'ai';
  return out;
}

/** Registry strings → this install's taxonomy rows (minted locally when missing). */
async function resolveTaxonomy(w, userId) {
  const { findOrCreateCountry, findOrCreateRegion, findOrCreateGrapes, regionForAppellation } = taxonomy();
  let country = null;
  let region = null;
  if (w.country) {
    try { country = await findOrCreateCountry(w.country, userId); } catch { country = null; }
  }
  if (country && w.appellation) region = await regionForAppellation(w.appellation, country._id);
  if (!region && country && w.region) region = await findOrCreateRegion(w.region, country._id, userId);
  const grapes = Array.isArray(w.grapes) && w.grapes.length ? await findOrCreateGrapes(w.grapes, userId) : [];
  return { country, region, grapes, sweetness: await resolveRegistrySweetness(w) };
}

/**
 * The registry's label sweetness (protocol v2), resolved against THIS
 * install's term table by WORD and scale — never by id, ids differ per server.
 * Only when the registry SAYS something (the key is present): an older
 * registry sends none, and that must not clear a term held here. `row` is the
 * local term; `word` without a row is a term this table lacks.
 */
async function resolveRegistrySweetness(w) {
  if (!w || !Object.prototype.hasOwnProperty.call(w, 'labelSweetness')) return null;
  const sent = w.labelSweetness;
  const word = sent && typeof sent === 'object' ? (typeof sent.name === 'string' ? sent.name.trim() : null)
    : (typeof sent === 'string' ? sent.trim() : null);
  if (!word) return { stated: true, word: null, row: null };
  const scale = sent && typeof sent === 'object' && SCALES.includes(sent.scale) ? sent.scale : scaleForType(w.type);
  const row = await resolveTerm(word, { scale });
  return { stated: true, word, row };
}

/**
 * The term fields for a copy, from resolveRegistrySweetness. A word this
 * server's table lacks is never minted from the wire (terms are curated): it
 * stays where every reader still finds it — in the name, as the label reads —
 * and the row is marked for a curator (sweetnessReview unknown_term).
 */
function sweetnessFields(w, s) {
  if (!s || !s.stated) return {};
  if (!s.word) return { labelSweetness: null };
  if (s.row) return { labelSweetness: s.row._id };
  return {
    labelSweetness: null,
    name: appendSweetnessTerm(w.name, s.word),
    sweetnessReview: { reason: 'unknown_term', detail: `The registry states "${s.word}", a sweetness term this server's table does not have`, since: new Date() },
  };
}

/**
 * The registry's sweetness style (protocol v2) onto a copy, through the write
 * rule (services/sweetnessWrite assignSweetnessStyle, lenient). Only when the
 * registry SAYS something — the key present, the colour rule — so an older
 * registry never clears a style held here. The term is matched by WORD on this
 * table (a 24-hex "word" is an id from another server and is ignored) and
 * never minted from the wire; a style the copy holds yields only to a stronger
 * source. A null clears it only where `mayClear` (a new copy; on a refresh,
 * a copy whose last change was the previous sync). Kept out of identityFields:
 * the style is not identity. Never fails the adoption or the refresh: the rule
 * and the model check the source and the link alike, and anything the rule
 * throws leaves the style as it was. Returns the rule's verdict, or null.
 */
async function applyRegistryStyle(wine, w, { mayClear }) {
  if (!w || !Object.prototype.hasOwnProperty.call(w, 'sweetnessStyle')) return null;
  const s = w.sweetnessStyle;
  try {
    if (s === null) return mayClear ? await assignSweetnessStyle(wine, { term: null }) : null;
    if (!s || typeof s !== 'object' || typeof s.name !== 'string' || !s.name.trim() || /^[0-9a-f]{24}$/i.test(s.name.trim())) return null;
    return await assignSweetnessStyle(wine, { term: s.name, source: s.source, url: s.sourceUrl });
  } catch (err) {
    console.warn('[bridge] sweetness style not applied:', err.message);
    return null;
  }
}

// The sweetness style is select: false on the model; a copy the style is
// applied to is loaded with it. On a query only (a test may hand a value).
const withStyle = (q) => (q && typeof q.select === 'function' ? q.select('+sweetnessStyle') : q);

/** The word the dedup key carries for a copy: the resolved term's, else none (the name keeps an unknown word). */
const sweetnessKeyWord = (tax) => (tax && tax.sweetness && tax.sweetness.row ? tax.sweetness.row.name : null);

// A picture from the registry is a URL into the hosted site, never bytes: an
// inline data: image, or anything else that is not an http(s) link, is left
// out (a wine record never stores its picture inline).
const remoteImage = (v) => (typeof v === 'string' && /^https?:\/\//i.test(v) ? v : null);

/** The registry's classification for the write rule: its rows by name when it sends them, else its string. */
function classificationInput(w) {
  const names = Array.isArray(w.classifications)
    ? w.classifications.map((c) => (c && typeof c === 'object' ? c.name : c)).filter((n) => typeof n === 'string' && n)
    : [];
  return names.length ? { classifications: names } : { classification: w.classification };
}

/** Whether classificationInput(w) names any classification at all. */
function hasClassification(input) {
  return !!((input.classifications && input.classifications.length) || input.classification);
}

function identityFields(w, tax) {
  return {
    name: w.name,
    producer: w.producer || null,
    appellation: w.appellation || null,
    classification: w.classification || null,
    ...(WINE_TYPES.includes(w.type) ? { type: w.type } : {}),
    // Only when the registry SAYS something about colour: an older registry
    // sends no key at all, and that must not clear a colour held here.
    ...(w && Object.prototype.hasOwnProperty.call(w, 'colour')
      ? { colour: WINE_COLOURS.includes(w.colour) ? w.colour : null }
      : {}),
    ...(tax.country ? { country: tax.country._id } : {}),
    region: tax.region ? tax.region._id : null,
    grapes: tax.grapes,
    // A URL into the hosted site, never bytes; the card renderer accepts it.
    image: remoteImage(w.image),
    imageCredit: remoteImage(w.image) ? (w.imageCredit || null) : null,
    lwin: w.lwin || null,
    // Last, so an unknown word's name-with-the-word wins over the bare name above.
    ...sweetnessFields(w, tax.sweetness),
  };
}

/** Reviewed windows from the registry replace whatever the copy had. */
async function applyWindows(wineId, windows, userId, now, syncedAt = null) {
  for (const win of windows || []) {
    if (!win || win.vintage === undefined || win.vintage === null) continue;
    const existing = await WineVintageProfile.findOne({ wineDefinition: wineId, vintage: String(win.vintage) });
    if (windowEditedLocally(existing, syncedAt)) continue;
    const phase = (p) => ({ from: p?.from ?? null, until: p?.until ?? null });
    const early = phase(win.early); const peak = phase(win.peak); const late = phase(win.late);
    await WineVintageProfile.findOneAndUpdate(
      { wineDefinition: wineId, vintage: String(win.vintage) },
      {
        $set: {
          relative: !!win.relative,
          earlyFrom: early.from, earlyUntil: early.until,
          peakFrom: peak.from, peakUntil: peak.until,
          lateFrom: late.from, lateUntil: late.until,
          status: 'reviewed', setBy: userId, setAt: now, sommNotes: REGISTRY_NOTE,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  }
}

/** Published values: the key is matched by name locally (minted accepted when missing). */
async function applyValues(wineId, values, userId, now, syncedAt = null) {
  for (const f of values || []) {
    const name = f?.key?.name;
    if (!name) continue;
    const nameKey = String(name).trim().toLowerCase();
    // The unique nameKey index spans PROPOSED keys too, so a local member's
    // proposal of this name already claims it: look both up, never create a
    // second one. The registry has accepted the key, which is what the
    // proposer asked for, so a local proposal is promoted. Its own type and
    // unit stay: the proposer's definition is not overwritten.
    const live = { nameKey, status: { $in: ['proposed', 'accepted'] } };
    let key = await RegistryDataKey.findOne(live);
    let vocabChanged = false;
    if (key && key.status === 'proposed') {
      const sentType = VALUE_TYPES.includes(f.key.type) ? f.key.type : 'text';
      if (key.type !== sentType || (key.unit || null) !== (f.key.unit || null)) {
        console.warn(`[bridge] key "${key.name}" promoted with its local definition (${key.type}${key.unit ? ` ${key.unit}` : ''}); the registry sends ${sentType}${f.key.unit ? ` ${f.key.unit}` : ''}`);
      }
      key.status = 'accepted';
      key.decidedBy = userId;
      key.decidedAt = now;
      // The note joins the proposer's own rationale only when it fits the
      // field's 1000-character limit; a longer text stays as written rather
      // than failing validation and breaking the adoption.
      const noted = [key.rationale, `${REGISTRY_NOTE}: accepted there.`].filter(Boolean).join('\n');
      if (noted.length <= 1000) key.rationale = noted;
      await key.save();
      vocabChanged = true;
    } else if (!key) {
      try {
        key = await RegistryDataKey.create({
          name: String(name).trim(),
          type: VALUE_TYPES.includes(f.key.type) ? f.key.type : 'text',
          unit: f.key.unit || null,
          enumOptions: Array.isArray(f.key.enumOptions) ? f.key.enumOptions.slice(0, 20) : undefined,
          rationale: `${REGISTRY_NOTE}: accepted there, copied here with the first wine that carries it.`,
          status: 'accepted', proposedBy: userId, decidedBy: userId, decidedAt: now,
        });
        vocabChanged = true;
      } catch (err) {
        // Another write claimed the name between the read and the create.
        if (err?.code !== 11000) throw err;
        key = await RegistryDataKey.findOne(live);
        if (!key) throw err;
      }
    }
    // The accepted-key vocabulary is cached for a minute; a key that just
    // joined it must be readable at once (get_wine_public_data, analytics).
    if (vocabChanged) require('./registryDataOps').invalidateVocabCache();
    const publish = async (vintage, value) => {
      if (value === undefined || value === null) return;
      const existing = await RegistryDataValue.findOne({ wineDefinition: wineId, key: key._id, vintage, status: 'published' });
      if (valueEditedLocally(existing, syncedAt)) return;
      await RegistryDataValue.findOneAndUpdate(
        { wineDefinition: wineId, key: key._id, vintage, status: 'published' },
        { $set: { value, suggestedBy: userId, decidedBy: userId, decidedAt: now, reason: REGISTRY_NOTE } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
    };
    await publish(null, f.wineValue !== undefined && f.wineValue !== null ? f.wineValue : f.value);
    for (const o of f.overrides || []) if (o && o.vintage) await publish(String(o.vintage), o.value);
  }
}

function indexLocally(wineId) {
  try { Promise.resolve(searchService().indexWine(wineId)).catch(() => {}); } catch { /* local index is best-effort */ }
}

/**
 * Copy a registry wine into this install. Returns { ok, wine, created } or
 * { ok: false, code } with code ∈ disabled | invalid | not_found | unavailable
 * | conflict (a local row with this identity is already linked to a
 * DIFFERENT registry wine — never re-pointed; a person merges or corrects).
 * A local wine typed before the bridge existed, with the same dedup key, is
 * LINKED rather than duplicated: blanks are filled, a locally curated
 * profile is kept.
 */
async function adoptWine(registryId, userId) {
  if (!isEnabled()) return { ok: false, code: 'disabled' };
  if (!isId(registryId)) return { ok: false, code: 'invalid' };
  const held = await WineDefinition.findOne({ registryId: { $eq: String(registryId) } }).populate(POPULATE);
  if (held) return { ok: true, wine: held, created: false };

  const w = await client.fetchWine(registryId);
  if (!w) return { ok: false, code: 'unavailable' };
  if (w.removed) return { ok: false, code: 'not_found' };

  const now = new Date();
  const tax = await resolveTaxonomy(w, userId);
  // The identity as it will be STORED — a word this table lacks rides in the
  // name — so the key is built from the stored name, never the bare wire name
  // (a later plain add exact-matches at stage one, where no guard runs).
  const fields = identityFields(w, tax);
  const normalizedKey = generateWineKey(fields.name, w.producer || '', w.appellation || '', { sweetness: sweetnessKeyWord(tax) });
  // The exact key first. Then — a copy made before the Bridge carried terms,
  // or typed by hand, may hold the word IN ITS NAME with no term — the
  // display-name key, so that row is linked, not twinned.
  let wine = await withStyle(WineDefinition.findOne({ normalizedKey }));
  if (!wine && tax.sweetness && tax.sweetness.word) {
    const shown = generateWineKey(appendSweetnessTerm(w.name, tax.sweetness.word), w.producer || '', w.appellation || '');
    if (shown !== normalizedKey) wine = await withStyle(WineDefinition.findOne({ normalizedKey: shown }));
  }
  // A row already linked to a DIFFERENT registry wine is never re-pointed:
  // two registry identities on one local row is a merge question for a person.
  if (wine && wine.registryId && String(wine.registryId) !== String(w.id)) return { ok: false, code: 'conflict' };
  // Captured before the assignment below: rows a previous adoption wrote carry
  // the OLD stamp, and comparing them against the new one would read them as
  // local edits and freeze them.
  const prevSync = wine?.registrySyncedAt || null;
  const profile = profileFrom(w.profile);
  if (wine) {
    wine.registryId = String(w.id);
    wine.registrySlug = registrySlugOf(w);
    wine.registrySyncedAt = now;
    if (!wine.image && remoteImage(w.image)) { wine.image = remoteImage(w.image); wine.imageCredit = w.imageCredit || null; }
    const locallyCurated = wine.aiProfile && wine.aiProfile.source === 'curator' && wine.aiProfile.description;
    if (profile && !locallyCurated) wine.aiProfile = profile;
    // Kept for good, not for one cycle: the refresh reads the mark.
    if (locallyCurated) wine.aiProfile.heldLocally = true;
    // A row typed here keeps its own style unless the registry's is stronger.
    await applyRegistryStyle(wine, w, { mayClear: false });
    await wine.save();
  } else {
    wine = new WineDefinition({
      ...fields,
      normalizedKey,
      createdBy: userId,
      createdVia: 'bridge',
      registryId: String(w.id),
      registrySlug: registrySlugOf(w),
      registrySyncedAt: now,
      ...(profile ? { aiProfile: profile } : {}),
    });
    // The write rule (services/classificationOps), lenient: the registry's
    // rows by name, else its string — a tier this install's taxonomy lacks
    // stays as the string.
    await assignClassification(wine, classificationInput(w));
    // The registry's colour is authoritative when it sends one — null included.
    // Without the mark, the model hook inferred rosé for a new "… Rosé" copy the
    // registry holds as uncoloured, and the next refresh cleared it again.
    // An older registry sends no key: the hook infers.
    if (Object.prototype.hasOwnProperty.call(w, 'colour')) stateColour(wine, wine.colour);
    await applyRegistryStyle(wine, w, { mayClear: true });
    try {
      await wine.save();
    } catch (err) {
      if (err && err.code === 11000) {
        // Minted concurrently under the same key: take that row instead —
        // unless it is linked to ANOTHER registry wine, the same rule as above.
        wine = await withStyle(WineDefinition.findOne({ normalizedKey }));
        if (!wine) throw err;
        if (wine.registryId && String(wine.registryId) !== String(w.id)) return { ok: false, code: 'conflict' };
        if (!wine.registryId) {
          wine.registryId = String(w.id); wine.registrySlug = registrySlugOf(w); wine.registrySyncedAt = now;
          // The row the other writer minted keeps a style of its own unless
          // the registry's is stronger, as a linked local row does above.
          await applyRegistryStyle(wine, w, { mayClear: false });
          await wine.save();
        }
      } else {
        throw err;
      }
    }
  }
  await applyWindows(wine._id, w.windows, userId, now, prevSync);
  await applyValues(wine._id, w.values, userId, now, prevSync);
  indexLocally(wine._id);
  await wine.populate(POPULATE);
  return { ok: true, wine, created: !held };
}

/**
 * Link a wine created HERE to the registry wine its contribution became
 * (services/registryContributionOps, once the registry approved it), instead
 * of copying that wine beside it: the row gets the registry id, then takes
 * the registry's reviewed identity, profile, windows and values as a refresh
 * would. Its bottles never move. What it set itself survives as on any copy:
 * a drink window or value edited here, and a tasting profile curated here
 * (marked heldLocally, so later refreshes keep it too), and descriptive
 * fields the registry wine lacks (classification, LWIN, colour, region,
 * grapes), as for any wine made here (applyRegistryUpdate).
 * { ok: true, wine } | { ok: false, code } — duplicate (another row here
 * already holds that registry wine: heldId; merging is a person's call),
 * conflict (this row is linked to a different registry wine), gone (the row
 * was deleted), not_found (the registry wine is gone), unavailable, disabled.
 */
async function linkContributedWine(wineId, registryId) {
  if (!isEnabled()) return { ok: false, code: 'disabled' };
  if (!isId(wineId) || !isId(registryId)) return { ok: false, code: 'invalid' };
  const held = await WineDefinition.findOne({ registryId: { $eq: String(registryId) } }).select('_id').lean();
  if (held && String(held._id) !== String(wineId)) return { ok: false, code: 'duplicate', heldId: held._id };
  const wine = await WineDefinition.findOne({ _id: { $eq: String(wineId) } });
  if (!wine) return { ok: false, code: 'gone' };
  if (wine.registryId && String(wine.registryId) !== String(registryId)) return { ok: false, code: 'conflict' };
  const finish = () => WineDefinition.updateOne({ _id: wine._id }, { $unset: { registryContribution: 1 } });
  const w = await client.fetchWine(registryId);
  if (!w) return { ok: false, code: 'unavailable' };
  if (w.removed) return { ok: false, code: 'not_found' };
  // Already a synced copy of this registry wine: an adoption by the same
  // identity got there first, or a link of ours stamped the wine and then
  // failed on its windows or values. Refreshed like any copy, so its rows
  // keep the bridge's own stamps (re-linking would null the stamp and freeze
  // them) and what was missing arrives.
  if (wine.registryId && wine.registrySyncedAt) {
    await applyRegistryUpdate(wine, w);
    await finish();
    return { ok: true, wine: await WineDefinition.findById(wine._id) };
  }
  const ap = wine.aiProfile;
  if (ap && ap.source === 'curator' && ap.description) wine.aiProfile.heldLocally = true;
  wine.registryId = String(w.id);
  // No sync stamp: applyRegistryUpdate then reads the row as untouched and
  // replaces the identity with the one the registry approved.
  wine.registrySyncedAt = null;
  await wine.save();
  // The contribution state goes only once the link is complete: when the
  // update below fails, the wine is still 'sent' with this registry id and
  // no stamp, and the next sync runs the link again from here.
  await applyRegistryUpdate(wine, w);
  await finish();
  return { ok: true, wine: await WineDefinition.findById(wine._id) };
}

/**
 * Registry identities for an add-bottle query, minus the ones this install
 * already holds (those are in the local results). Never throws.
 */
async function registrySearch(q, { limit = 10 } = {}) {
  if (!isEnabled()) return [];
  const found = await client.search(q);
  if (!found.length) return [];
  const held = await WineDefinition.find({ registryId: { $in: found.map((w) => w.id) } }).select('registryId').lean();
  const heldIds = new Set(held.map((h) => h.registryId));
  return found.filter((w) => !heldIds.has(w.id)).slice(0, limit).map((w) => ({ ...w, registryId: w.id, source: 'registry' }));
}

/** One changed wine → the local copy, keeping local identity edits. */
async function applyRegistryUpdate(local, w) {
  const wine = await withStyle(WineDefinition.findById(local._id));
  if (!wine) return false;
  const prevSync = wine.registrySyncedAt || null;
  const untouchedLocally = !wine.registrySyncedAt || !wine.updatedAt || wine.updatedAt.getTime() <= wine.registrySyncedAt.getTime() + EDIT_SLACK_MS;
  const profile = profileFrom(w.profile);
  // A profile a person on this install curated after the last sync stays.
  const ap = wine.aiProfile;
  // heldLocally: a profile curated here before the wine was ever linked
  // (adoptWine, linkContributedWine), so no sync stamp can show it is local.
  const curatedHere = !!(ap && ap.source === 'curator'
    && (ap.heldLocally || touchedAfterSync(ap.verifiedAt, prevSync) || touchedAfterSync(ap.generatedAt, prevSync)));
  if (untouchedLocally) {
    const tax = await resolveTaxonomy(w, wine.createdBy);
    const fields = identityFields(w, tax);
    // Never trade a picture for nothing: a wine the registry has no image for
    // must not blank one this install already shows.
    if (!fields.image && wine.image) { delete fields.image; delete fields.imageCredit; }
    // A wine MADE here and linked to the registry (a contribution, or a
    // local row an adoption matched) keeps what it holds and the registry
    // wine lacks, at the link and at every refresh, until the registry has a
    // value of its own. A pure copy (createdVia 'bridge') follows the registry
    // as it is. The identity itself (name, producer, appellation, sweetness
    // term) always follows the registry.
    const keepLocalExtras = wine.createdVia !== 'bridge';
    const keepClassification = keepLocalExtras && !hasClassification(classificationInput(w))
      && (wine.classification || (wine.classifications && wine.classifications.length));
    if (keepLocalExtras) {
      // lwin is { lwin7 }: an object without the code is no code.
      const empty = (k, v) => (k === 'lwin' ? !(v && v.lwin7) : v == null || v === '');
      // A region belongs to its country: kept only while the country stays.
      const countryMoves = fields.country && wine.country && String(fields.country) !== String(wine.country);
      for (const k of ['lwin', 'region', 'colour', 'classification']) {
        if (k === 'region' && countryMoves) continue;
        if (empty(k, fields[k]) && !empty(k, wine[k])) delete fields[k];
      }
      if ((!fields.grapes || !fields.grapes.length) && wine.grapes && wine.grapes.length) delete fields.grapes;
    }
    // The review marker's age is when the question FIRST arose: a refresh that
    // meets the same kind of question keeps `since` and refreshes the detail
    // (a different unknown word is still one unresolved word).
    const prevReview = wine.sweetnessReview;
    Object.assign(wine, fields);
    if (fields.sweetnessReview && prevReview && prevReview.reason === fields.sweetnessReview.reason && prevReview.since) {
      wine.sweetnessReview = { ...fields.sweetnessReview, since: prevReview.since };
    }
    // Same as adopt: a colour the registry states is stored as stated.
    if (Object.prototype.hasOwnProperty.call(fields, 'colour')) stateColour(wine, fields.colour);
    // From the STORED name (an unknown word rides in it), as adoptWine keys.
    wine.normalizedKey = generateWineKey(fields.name, w.producer || '', w.appellation || '', { sweetness: sweetnessKeyWord(tax) });
    if (!keepClassification) await assignClassification(wine, classificationInput(w));
  } else if (!wine.image && remoteImage(w.image)) {
    wine.image = remoteImage(w.image); wine.imageCredit = w.imageCredit || null;
  }
  // Descriptive, so applied on an edited copy too: the rule keeps a style
  // held here unless the registry's source is stronger; only a copy whose
  // last change was the previous sync follows the registry to "none".
  await applyRegistryStyle(wine, w, { mayClear: untouchedLocally });
  if (profile && !curatedHere) wine.aiProfile = profile;
  // The stamp is taken HERE, immediately before the save, and reused for the
  // rows below. Using the run's start time meant `updatedAt` (stamped by the
  // pre-save hook at the real save moment) ran ahead of registrySyncedAt on
  // every wine past the first few seconds of a run, so the next run read the
  // copy as locally edited and froze its identity forever.
  const stamp = new Date();
  wine.registrySyncedAt = stamp;
  // Not identity: the registry's address follows the registry even on a copy
  // edited here (a rename there moves its page).
  wine.registrySlug = registrySlugOf(w);
  try {
    await wine.save();
  } catch (err) {
    if (err && err.code === 11000) {
      // The registry's identity now collides with another local row: keep
      // the copy's old identity, take the rest.
      const fresh = await withStyle(WineDefinition.findById(local._id));
      if (!fresh) return false;
      if (profile && !curatedHere) fresh.aiProfile = profile;
      // The style is not identity: it arrives even when the identity cannot.
      await applyRegistryStyle(fresh, w, { mayClear: untouchedLocally });
      fresh.registrySyncedAt = stamp;
      fresh.registrySlug = registrySlugOf(w);
      await fresh.save();
    } else {
      throw err;
    }
  }
  await applyWindows(wine._id, w.windows, wine.createdBy, stamp, prevSync);
  await applyValues(wine._id, w.values, wine.createdBy, stamp, prevSync);
  indexLocally(wine._id);
  return true;
}

/**
 * Weekly: one change check for every registry id this install holds, then
 * re-fetch the changed ones; wines the registry reports removed are marked
 * and left alone from then on. Returns a summary the status route shows.
 *
 * `since` is an INSTALL-level watermark kept in site config, not the oldest
 * per-wine sync date. Deriving it per wine meant the watermark never advanced
 * — every wine the registry had touched since the oldest adoption came back
 * changed, every week, until the daily fetch quota ran out, and the wines past
 * that point were never updated at all.
 */
async function refreshHeld({ now = new Date() } = {}) {
  if (!isEnabled()) return recordRefresh({ at: now, skipped: 'disabled' });
  const mode = await refreshMode();
  if (mode.mode === 'off') return recordRefresh({ at: now, skipped: 'refresh_off', source: mode.source });
  const rows = await WineDefinition.find(registryCopyFilter())
    .select('_id registryId registrySyncedAt updatedAt createdBy').lean();
  if (!rows.length) return recordRefresh({ at: now, checked: 0, changed: 0, updated: 0, removed: 0, failures: 0, failed: false });

  const state = await bridgeState();
  const since = state.checkedAt ? new Date(state.checkedAt) : new Date(0);
  const r = await client.changes(rows.map((x) => x.registryId), since);
  const byRegistry = new Map(rows.map((x) => [x.registryId, x]));
  let updated = 0; let removed = 0; let failures = 0; let skipped = 0;

  for (const c of r.changed) {
    const local = byRegistry.get(c.id);
    if (!local) continue;
    // Already have this version: the watermark is install-wide, so a wine
    // synced after the registry last touched it needs no fetch.
    if (local.registrySyncedAt && c.updatedAt && new Date(local.registrySyncedAt) >= new Date(c.updatedAt)) { skipped++; continue; }
    try {
      const w = await client.fetchWine(c.id);
      // null = quota, backoff, timeout or a transport error. Counted, not
      // silently swallowed: a run that updated nothing must not read as a
      // clean run on the Settings card.
      if (!w) { failures++; continue; }
      if (w.removed) continue;
      if (await applyRegistryUpdate(local, w)) updated++;
    } catch (err) {
      // One bad wine must not end the run at the same point every week.
      failures++;
      console.warn(`[bridge] refresh: wine ${c.id} failed — ${err.message}`);
    }
  }

  for (const id of r.removed) {
    const local = byRegistry.get(id);
    if (!local) continue;
    await WineDefinition.updateOne({ _id: local._id }, { $set: { registryRemovedAt: now } });
    removed++;
  }

  // Advance the watermark only when the check itself was complete and nothing
  // was left unfetched; otherwise the next run must ask from the same point.
  const complete = !r.failed && failures === 0;
  const checkedAt = complete ? (r.checkedAt ? new Date(r.checkedAt) : now) : (state.checkedAt ? new Date(state.checkedAt) : null);
  const summary = {
    at: now, checked: r.checked, changed: r.changed.length, updated, removed, skipped, failures,
    failed: !!r.failed || failures > 0,
    watermark: checkedAt,
  };
  await saveBridgeState({ checkedAt, lastRefresh: summary });
  console.log(`[bridge] refresh: ${r.checked} checked, ${updated} updated, ${skipped} already current, ${removed} removed, ${failures} failed${r.failed ? ' (a chunk failed — quota or network)' : ''}`);
  lastRefresh = summary;
  return summary;
}

/** A local correction on an adopted wine → the hosted proposal queue. */
async function forwardCorrection(wine, { fields, reason, evidenceUrl }) {
  if (!isEnabled() || !wine?.registryId) return null;
  return client.forwardCorrection({ wineId: wine.registryId, fields, reason, evidenceUrl });
}

/** A local value suggestion on an adopted wine → the hosted review queue. */
async function forwardValueFor(wineId, { keyId, keyName, value, reason, evidenceUrl, vintage }) {
  if (!isEnabled() || !isId(wineId)) return null;
  // Ids come from the route params/body: validated above and pinned with $eq
  // so nothing but a plain string ever reaches the filter.
  const wine = await WineDefinition.findOne({ _id: { $eq: String(wineId) } }).select('registryId').lean();
  if (!wine?.registryId) return null;
  let name = typeof keyName === 'string' ? keyName : null;
  if (!name && isId(keyId)) {
    const key = await RegistryDataKey.findOne({ _id: { $eq: String(keyId) } }).select('name').lean();
    name = key?.name;
  }
  if (!name) return null;
  return client.forwardValue({ wineId: wine.registryId, keyName: name, value, reason, evidenceUrl, vintage });
}

// An inline photo travels with a forwarded request up to the cap a request
// has on either side (services/accountOps MAX_IMAGE_REF_LENGTH): the label
// is what lets a curator on cellarion.app identify the wine.
const INLINE_REQUEST_IMAGE = /^data:image\/(?:png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/;
const INLINE_REQUEST_IMAGE_MAX = 500000;
const REQUEST_IMAGE_EDGE = 1200;

/**
 * The inline photo as it leaves the install: re-encoded, so nothing but the
 * pixels goes to cellarion.app — a photo posted straight to the API is stored
 * here as sent, EXIF (camera, GPS) included, and sharp drops all metadata.
 * Upright, at most REQUEST_IMAGE_EDGE px, WebP with its transparency. Null
 * when it cannot be decoded or still does not fit: the request goes without.
 */
async function cleanRequestImage(dataUrl) {
  return encodeRequestImage(Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
}

/**
 * Image bytes as they may leave the install: the same re-encode as
 * cleanRequestImage, from a buffer. Also used for the wine picture a
 * contribution carries (services/registryContributionOps). Null when the
 * bytes cannot be decoded or do not fit.
 */
async function encodeRequestImage(input) {
  try {
    const sharp = require('sharp');
    const { MAX_PIXELS } = require('./imageSanitizer');
    const out = await sharp(input, { limitInputPixels: MAX_PIXELS })
      .rotate()
      .resize({ width: REQUEST_IMAGE_EDGE, height: REQUEST_IMAGE_EDGE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    const url = `data:image/webp;base64,${out.toString('base64')}`;
    return url.length <= INLINE_REQUEST_IMAGE_MAX ? url : null;
  } catch {
    return null;
  }
}

/**
 * A request photo as it may travel: a link as it is, an inline image within
 * the cap re-encoded (cleanRequestImage), anything else not at all.
 */
async function outgoingRequestImage(image) {
  const img = image ? String(image) : '';
  if (/^https?:\/\//i.test(img)) return img;
  if (img.length <= INLINE_REQUEST_IMAGE_MAX && INLINE_REQUEST_IMAGE.test(img)) return cleanRequestImage(img);
  return null;
}

/** A local wine request (a wine nobody has) → the hosted intake. */
async function forwardRequest({ wineName, sourceUrl, sourceUrls, image, backImage, follow = false }) {
  if (!isEnabled()) return null;
  let payload = { wineName, sourceUrl };
  // follow: this install keeps the registry's id and finishes the request
  // itself (syncForwardedRequests), so cellarion.app need not notify the key
  // owner as well. Only forwardAndTrackRequest may say so.
  if (follow) payload.follow = true;
  // The extra links only when there are any: a registry from before
  // them ignores the field, and the first link rides as sourceUrl regardless.
  const links = Array.isArray(sourceUrls) ? sourceUrls.filter((u) => typeof u === 'string' && u) : [];
  if (links.length > 1) payload.sourceUrls = links;
  const front = await outgoingRequestImage(image);
  if (front) payload.image = front;
  const back = await outgoingRequestImage(backImage);
  if (back) payload.backImage = back;
  let r = await client.forwardRequest(payload);
  // A registry that refuses the body as too large (one from before the back
  // label, or without the limit for this route) still gets the request: first
  // without the back label, then without any photo. A new object each time —
  // the one already sent is never changed under the client.
  if (r && !r.ok && r.status === 413 && payload.backImage) {
    const { backImage: _back, ...withoutBack } = payload;
    payload = withoutBack;
    r = await client.forwardRequest(payload);
  }
  if (r && !r.ok && r.status === 413 && payload.image) {
    const { image: _dropped, ...withoutImage } = payload;
    r = await client.forwardRequest(withoutImage);
  }
  return r;
}

/**
 * Forward a request just saved here and remember the id the registry gave it,
 * so syncForwardedRequests can finish it when it is answered on cellarion.app.
 * Fire-and-forget from the route; never throws.
 */
async function forwardAndTrackRequest(wineRequest) {
  try {
    const r = await forwardRequest({
      wineName: wineRequest.wineName, sourceUrl: wineRequest.sourceUrl, sourceUrls: wineRequest.sourceUrls,
      image: wineRequest.image, backImage: wineRequest.backImage, follow: true,
    });
    const remoteId = r && r.ok && r.body && r.body.request && r.body.request.id;
    if (remoteId && isId(remoteId)) {
      const WineRequest = require('../models/WineRequest');
      await WineRequest.updateOne({ _id: wineRequest._id }, { $set: { registryRequestId: String(remoteId) } });
    }
    return r;
  } catch (err) {
    console.warn('[bridge] request forward failed:', err.message);
    return null;
  }
}

const REQUEST_SYNC_MAX = 50;

/**
 * Finish the requests this install forwarded once cellarion.app has answered
 * them. Before this, an approved request stayed "pending" here for good while
 * the registry already held the wine. A resolved one: its wine is copied
 * (adoptWine) and the request completes against it exactly as an admin
 * resolve here would (services/wineRequestOps — the requester is notified, and
 * any bottles an import left waiting on it move onto the wine). A declined one
 * completes as declined with the registry's reason. Still pending there:
 * nothing happens. Run hourly by the scheduler; oldest-checked first, so a
 * large backlog rotates.
 */
async function syncForwardedRequests({ now = new Date(), adopt = adoptWine } = {}) {
  if (!isEnabled()) return { skipped: 'disabled' };
  const WineRequest = require('../models/WineRequest');
  const { completeRequestResolve, completeRequestReject } = require('./wineRequestOps');
  const { logAudit } = require('./audit');
  // Not the photos: up to 50 × 2 × 500 KB of base64 per run that nothing here
  // reads (a save writes only the fields it changed, so leaving them out is safe).
  const pending = await WineRequest.find({ status: 'pending', requestType: 'new_wine', registryRequestId: { $type: 'string' } })
    .select('-image -backImage')
    .sort({ registryCheckedAt: 1, createdAt: 1 }).limit(REQUEST_SYNC_MAX);
  if (!pending.length) return { checked: 0, resolved: 0, rejected: 0, failures: 0 };

  const answers = await client.requestStatuses(pending.map((r) => r.registryRequestId));
  if (answers === null) return { checked: 0, resolved: 0, rejected: 0, failures: 0, failed: true };
  const byId = new Map(answers.map((a) => [String(a.id), a]));
  let resolved = 0; let rejected = 0; let failures = 0;
  // Every request that is not finished goes to the back of the queue —
  // failed ones too, so a few that always fail never crowd out the rest.
  const stamp = (local) => WineRequest.updateOne({ _id: local._id }, { $set: { registryCheckedAt: now } })
    .catch((err) => console.warn(`[bridge] request sync: stamp ${local._id} failed — ${err.message}`));

  for (const local of pending) {
    const a = byId.get(local.registryRequestId);
    try {
      if (a && a.status === 'resolved' && a.wine && isId(a.wine.id)) {
        const adopted = await adopt(a.wine.id, local.user);
        if (!adopted.ok) { failures++; await stamp(local); continue; }
        // Null: an admin here decided it meanwhile — theirs stands.
        const done = await completeRequestResolve(local, adopted.wine, { resolvedBy: null, adminNotes: a.notes || '' });
        if (!done) continue;
        logAudit(null, 'wineRequest.resolve',
          { type: 'wineRequest', id: local._id },
          { via: 'bridge', registryRequestId: local.registryRequestId, linkedWineId: String(adopted.wine._id) });
        resolved++;
        continue;
      }
      if (a && a.status === 'rejected') {
        const done = await completeRequestReject(local, { resolvedBy: null, adminNotes: a.notes || 'Declined by the shared registry on cellarion.app.' });
        if (!done) continue;
        logAudit(null, 'wineRequest.reject',
          { type: 'wineRequest', id: local._id },
          { via: 'bridge', registryRequestId: local.registryRequestId });
        rejected++;
        continue;
      }
      // Still pending there, or not known to the registry as ours: ask again later.
      await stamp(local);
    } catch (err) {
      // One bad request must not end the run at the same point every hour.
      failures++;
      console.warn(`[bridge] request sync: ${local._id} failed — ${err.message}`);
      await stamp(local);
    }
  }
  if (resolved || rejected || failures) {
    console.log(`[bridge] request sync: ${pending.length} checked, ${resolved} resolved, ${rejected} declined, ${failures} failed`);
  }
  return { checked: pending.length, resolved, rejected, failures };
}

/** What the self-hosted Settings card shows. */
async function status() {
  const transport = client.transportState();
  if (!transport.enabled) return { ...transport, held: 0, removed: 0, lastRefresh: null, me: null };
  const [held, removed, me, refresh, state] = await Promise.all([
    WineDefinition.countDocuments(registryCopyFilter()),
    WineDefinition.countDocuments({ registryRemovedAt: { $ne: null } }),
    client.me(),
    refreshMode(),
    bridgeState(),
  ]);
  // In-memory first (this process), else the persisted record of the last run.
  return { ...transport, held, removed, lastRefresh: lastRefresh || state.lastRefresh || null, refresh, me };
}

function _reset() { lastRefresh = null; }

module.exports = {
  isEnabled, adoptWine, registrySearch, refreshHeld, forwardCorrection, forwardValueFor, forwardRequest, status,
  forwardAndTrackRequest, syncForwardedRequests, linkContributedWine, encodeRequestImage,
  refreshMode, setRefreshMode, REGISTRY_NOTE, _reset,
};
