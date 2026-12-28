/**
 * Tastings — the ONE implementation behind REST /api/tastings and the MCP
 * tasting tools for what the host does: create a tasting, change its
 * settings, arrange its flight, start it, reveal wines, close it, delete it.
 *
 * Who is in a tasting is services/tastingPeopleOps, scores and notes are
 * services/tastingEntryOps, the wines the tasters bring themselves are
 * services/tastingBringOps, a glass from a faulty bottle is
 * services/tastingFaulty, what one takes over from another and which group it
 * belongs to services/tastingGroupOps, and what each person may see of it is
 * services/tastingView.
 *
 * Every function takes { req, via } first (req.user is the member acting,
 * `via` names the surface in the audit row) and returns { tasting } — the
 * stored document, lean — or { error: { status, message, code, body } }. The
 * result says whether anything changed, here and in the other tasting services:
 * the trail of an assistant's actions holds only what did (mcp/tastingTrail).
 * Where one thing is asked for and was so already, that is refused or said with
 * `already: true`; where it can be several, what changed is named or counted
 * (`changed`, `saved` and `cleared`, `revealed`, `added`, `invited`), and an
 * empty list or a zero means that nothing did.
 */
const crypto = require('crypto');
const mongoose = require('mongoose');
const Tasting = require('../models/Tasting');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const WineDefinition = require('../models/WineDefinition');
const WineRequest = require('../models/WineRequest');
const { getCellarRole } = require('../utils/cellarAccess');
const { isValidId, parseAndValidateVintage, scalarOf } = require('../utils/validation');
const { plainText } = require('../utils/plainText');
const { findVisibleWine } = require('./wineVisibility');
const { logAudit, logger } = require('./audit');
const { tallyFor } = require('./tastingTally');
const { headToHead, bestValue } = require('./tastingStats');
const { notifyInvited, notifyResults } = require('./tastingNotify');
const { parseGuessFields, parseAnswer } = require('./tastingGuess');
const { guessTable } = require('./tastingGuessTable');
const { levelsAsked, parseGridFields, referenceFrom, parseReference, countLevels } = require('./tastingGrid');
const { flavourRecord } = require('./tastingFlavours');
const { fitRevealStep, nextFlight, wholeFlights, openFlights } = require('./tastingRanking');
const { rowsByWine, takenOutOfRow } = require('./tastingLineup');
const { isPublished } = require('./tastingWriteup');
const { forgetWriteupReports } = require('./tastingWriteupReports');
const { vocabulary } = require('./tastingVocabulary');
const { seedFrom, reserveSend } = require('./tastingGroupOps');
const {
  MODES, STATUSES, KEY_HOLDERS, keyHoldersFor, needsHelper, SCALES, METHODS, isRanked, REVEAL_STEPS, FLAVOUR_MODES, asksForFlavours, LIMITS, asksForPrice, showsPrices, letterAt, byLetter,
} = require('../config/tastings');
const { LEVEL_AXES, LEVEL_FIELDS } = require('../config/profileLevels');
const { isHostsOwn, knownBottles, withoutBottles, tellsMore, broughtUnderLess, guestLeft } = require('./tastingBringers');
const { fillSeats, waitingIn, moreSeats, seatedBy, lineAsRead, lineMoved, afterTheLine } = require('./tastingSeats');
const {
  REFUSE, invalid, loadForHost, rowById, sameValue, changesIn, auditDetail, wineByLetter, mintPickKey,
} = require('./tastingShared');

const audit = (req, action, tasting, detail) => logAudit(req, action, { type: 'tasting', id: tasting._id }, detail);
const sameId = (a, b) => String(a) === String(b);
// What MongoDB answers where a unique index says no.
const DUPLICATE_KEY = 11000;

// ── Settings ────────────────────────────────────────────────────────────────

const TEXT_FIELDS = [['place', LIMITS.place], ['theme', LIMITS.theme]];
const ENUM_FIELDS = [['mode', MODES], ['keyHolder', KEY_HOLDERS], ['method', METHODS], ['scale', SCALES], ['revealStep', REVEAL_STEPS], ['flavourMode', FLAVOUR_MODES]];

/** The settings a body names, checked. → { settings } | { error }. */
function parseSettings(body = {}, { creating = false } = {}) {
  const settings = {};
  if (creating || body.name !== undefined) {
    const name = typeof body.name === 'string' ? plainText(body.name, LIMITS.name) : '';
    if (name === null) return invalid(`Tasting name too long (max ${LIMITS.name} characters)`);
    if (!name) return invalid('A tasting needs a name');
    settings.name = name;
  }
  for (const [key, max] of TEXT_FIELDS) {
    if (body[key] === undefined) continue;
    if (body[key] !== null && typeof body[key] !== 'string') return invalid(`${key} must be text`);
    const text = body[key] === null ? '' : plainText(body[key], max);
    if (text === null) return invalid(`${key} too long (max ${max} characters)`);
    settings[key] = text;
  }
  if (body.date !== undefined) {
    if (body.date === null || body.date === '') {
      settings.date = null;
    } else {
      const date = typeof body.date === 'string' ? new Date(body.date) : null;
      if (!date || Number.isNaN(date.getTime())) return invalid('date must be a date, such as 2027-01-15 or 2027-01-15T19:00:00Z');
      settings.date = date;
    }
  }
  for (const [key, allowed] of ENUM_FIELDS) {
    if (body[key] === undefined) continue;
    if (!allowed.includes(body[key])) return invalid(`${key} must be one of: ${allowed.join(', ')}`);
    settings[key] = body[key];
  }
  for (const key of ['ownScale', 'showPrices', 'drill']) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== 'boolean') return invalid(`${key} must be true or false`);
    settings[key] = body[key];
  }
  if (body.bring !== undefined) {
    if (typeof body.bring !== 'boolean') return invalid('bring must be true or false');
    settings.bring = body.bring;
  }
  if (body.guessFields !== undefined) {
    const parsed = parseGuessFields(body.guessFields);
    if (parsed.error) return invalid(parsed.error);
    settings.guessFields = parsed.guessFields;
  }
  if (body.gridFields !== undefined) {
    const parsed = parseGridFields(body.gridFields);
    if (parsed.error) return invalid(parsed.error);
    settings.gridFields = parsed.gridFields;
  }
  if (body.currency !== undefined) {
    if (body.currency !== null && !(typeof body.currency === 'string' && /^[A-Za-z]{3}$/.test(body.currency))) {
      return invalid('currency must be a three-letter code, such as EUR');
    }
    settings.currency = body.currency ? body.currency.toUpperCase() : null;
  }
  if (body.seats !== undefined) {
    const none = body.seats === null || body.seats === '';
    if (!none && !(Number.isInteger(body.seats) && body.seats >= 1 && body.seats <= LIMITS.tasters)) {
      return invalid(`seats must be a whole number from 1 to ${LIMITS.tasters}, or null for no limit`);
    }
    settings.seats = none ? null : body.seats;
  }
  return { settings };
}

/**
 * "Which wine of the line-up is this?" can only be asked where the tasters
 * know the line-up. Asked for elsewhere it is an error; left over when the
 * mode changes it is dropped.
 */
function fitGuessFields(settings, current = {}) {
  const mode = settings.mode ?? current.mode ?? 'open';
  const fields = settings.guessFields ?? current.guessFields ?? [];
  if (mode === 'semi_blind' || !fields.some((f) => f.field === 'wine')) return {};
  if (settings.guessFields !== undefined) return invalid('The guess field "wine" needs a semi_blind tasting: the tasters pick from the line-up.');
  return { guessFields: fields.filter((f) => f.field !== 'wine') };
}

/**
 * One field at a time needs fields to go through. Asked for without any it is
 * an error; left over when the last one is taken away it is turned off.
 * → { drill? } to save along | { error }
 */
function fitDrill(settings, current = {}) {
  const fields = settings.gridFields ?? current.gridFields ?? [];
  if (fields.length || !(settings.drill ?? current.drill)) return {};
  if (settings.drill) return invalid('drill needs at least one of gridFields: it goes through them one at a time.');
  return { drill: false };
}

/**
 * The key holder has to fit the mode and whether each taster brings a bottle
 * (config/tastings keyHoldersFor). Settings sent without one get the first
 * that fits, unless the one there is still does.
 */
function fitKeyHolder(settings, current = {}) {
  const mode = settings.mode ?? current.mode ?? 'open';
  const bring = settings.bring ?? current.bring ?? false;
  const allowed = keyHoldersFor(mode, bring);
  const wanted = settings.keyHolder ?? current.keyHolder;
  if (allowed.includes(wanted)) return { keyHolder: wanted };
  if (settings.keyHolder !== undefined) {
    return invalid(`keyHolder for a ${mode} tasting${bring ? ' each taster brings a bottle to' : ''} must be one of: ${allowed.join(', ')}`);
  }
  return { keyHolder: allowed[0] };
}

/**
 * Prices that are shown are in some currency: a price is stored in the
 * tasting's, and without one the tasters read a bare number and nothing can be
 * compared. So is what the evening cost (services/tastingCost). Where the
 * settings would leave a tasting that has either without one it takes the
 * host's own (User.preferences.currency).
 * → { currency } | {}
 */
async function fitCurrency(settings, userId, current = {}) {
  if (settings.showPrices === undefined && settings.currency === undefined) return {};
  const needsOne = (settings.showPrices ?? current.showPrices) || current.cost?.total;
  const has = settings.currency === undefined ? current.currency : settings.currency;
  if (!needsOne || has) return {};
  const User = require('../models/User');
  const user = await User.findById(userId).select('preferences.currency').lean();
  return { currency: user?.preferences?.currency || 'USD' };
}

// ── Wines ───────────────────────────────────────────────────────────────────

function parseFlight(raw) {
  if (raw === undefined || raw === null) return { flight: 1 };
  if (!Number.isInteger(raw) || raw < 1 || raw > LIMITS.flights) {
    return invalid(`flight must be a whole number from 1 to ${LIMITS.flights}`);
  }
  return { flight: raw };
}

// A tasting's vintage is what the label says, or nothing: an empty one stays
// empty (parseAndValidateVintage reads a blank as NV, which a bottle needs
// and a flight does not).
function parseVintage(raw) {
  if (raw === undefined || raw === null) return { vintage: '' };
  // Text or a number, as a year is sent; a body value of any other kind is no vintage.
  const sent = scalarOf(raw);
  if (sent === undefined) return invalid('vintage must be a year, "NV" or "Unknown"');
  if (String(sent).trim() === '') return { vintage: '' };
  const parsed = parseAndValidateVintage(sent);
  return parsed.ok ? { vintage: parsed.value } : invalid(parsed.error);
}

function labelText(raw, what) {
  if (raw === undefined || raw === null) return { text: '' };
  if (typeof raw !== 'string') return invalid(`${what} must be text`);
  const text = plainText(raw, LIMITS.labelText);
  if (text === null) return invalid(`${what} too long (max ${LIMITS.labelText} characters)`);
  return { text };
}

/**
 * Turn what a host asked to add into wine rows. Each input is one of
 *   { bottleId }                    a bottle in a cellar the member can see
 *   { wineId, vintage? }            a registry wine, no bottle involved
 *   { name, producer?, vintage? }   a wine typed in, for one the registry lacks
 * each with an optional flight. A bottle or wine the member cannot see, and a
 * bottle already in the flight, is skipped with its reason; malformed input
 * is an error. Every row comes with its own pick key. A bottle brings its
 * price along only out of the member's own cellar: what the owner of a shared
 * one paid is not the member's to tell a table, and nobody asks the owner. A
 * guest has no account to see a cellar with: `req.user` is null, and a row is
 * added by nobody (services/tastingBringOps lets a guest type a wine and
 * nothing else).
 * → { wines, skipped: [{ index, reason }] } | { error }
 */
async function resolveWineInputs(req, inputs, bottlesInFlight = []) {
  if (!Array.isArray(inputs) || !inputs.length) return invalid('wines must be a list with at least one wine');
  if (inputs.length > LIMITS.wines) return REFUSE.winesFull();

  const parsed = [];
  for (const input of inputs) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid('Each wine must be an object');
    const flight = parseFlight(input.flight);
    if (flight.error) return flight;
    if (input.bottleId !== undefined) {
      if (!isValidId(input.bottleId)) return invalid('bottleId must be a valid bottle id');
      parsed.push({ kind: 'bottle', id: input.bottleId.toLowerCase(), flight: flight.flight });
    } else if (input.wineId !== undefined) {
      if (!isValidId(input.wineId)) return invalid('wineId must be a valid wine id');
      const vintage = parseVintage(input.vintage);
      if (vintage.error) return vintage;
      parsed.push({ kind: 'wine', id: input.wineId.toLowerCase(), flight: flight.flight, vintage: vintage.vintage });
    } else {
      const name = labelText(input.name, 'name');
      if (name.error) return name;
      if (!name.text) return invalid('A wine needs a bottleId, a wineId or a name');
      const producer = labelText(input.producer, 'producer');
      if (producer.error) return producer;
      const vintage = parseVintage(input.vintage);
      if (vintage.error) return vintage;
      parsed.push({ kind: 'typed', flight: flight.flight, label: { name: name.text, producer: producer.text, vintage: vintage.vintage } });
    }
  }

  // Bottles in one read, with the cellars that say whether the member may see them.
  const bottleIds = parsed.filter((p) => p.kind === 'bottle').map((p) => p.id);
  const bottles = bottleIds.length
    ? await Bottle.find({ _id: { $in: bottleIds } }).select('cellar vintage wineDefinition pendingWineRequest price currency').lean()
    : [];
  const cellars = bottles.length
    ? await Cellar.find({ _id: { $in: [...new Set(bottles.map((b) => String(b.cellar)))] }, deletedAt: null }).select('user members').lean()
    : [];
  const roleIn = new Map(cellars.map((c) => [String(c._id), getCellarRole(c, req.user.id)]));
  const bottleById = new Map(bottles.filter((b) => roleIn.get(String(b.cellar))).map((b) => [String(b._id), b]));

  const [bottleWines, requests] = await Promise.all([
    WineDefinition.find({ _id: { $in: [...bottleById.values()].map((b) => b.wineDefinition).filter(Boolean) } })
      .select(ANSWER_FIELDS).populate(ANSWER_POPULATE).lean(),
    WineRequest.find({ _id: { $in: [...bottleById.values()].map((b) => b.pendingWineRequest).filter(Boolean) } })
      .select('wineName producer').lean(),
  ]);
  const addedBy = req.user ? req.user.id : null;
  const wineById = new Map(bottleWines.map((w) => [String(w._id), w]));
  const requestById = new Map(requests.map((r) => [String(r._id), r]));

  const taken = new Set(bottlesInFlight.map(String));
  const wines = [];
  const skipped = [];
  for (const [index, p] of parsed.entries()) {
    if (p.kind === 'typed') {
      wines.push({
        flight: p.flight, addedBy, label: { ...p.label, type: null },
        answer: answerFrom(null, { producer: p.label.producer, vintage: p.label.vintage }),
      });
    } else if (p.kind === 'wine') {
      // noDrafts: a private draft cannot be shown to a table of other people.
      const wine = await findVisibleWine(p.id, {
        userId: req.user.id, roles: req.user.roles, noDrafts: true, select: ANSWER_FIELDS, populate: ANSWER_POPULATE, lean: true,
      });
      if (!wine) { skipped.push({ index, reason: 'not_found' }); continue; }
      wines.push({
        flight: p.flight, addedBy, wineDefinition: wine._id,
        label: { name: wine.name || '', producer: wine.producer || '', vintage: p.vintage, type: wine.type || null },
        answer: answerFrom(wine, { vintage: p.vintage }),
      });
    } else {
      const bottle = bottleById.get(p.id);
      if (!bottle) { skipped.push({ index, reason: 'not_found' }); continue; }
      if (taken.has(p.id)) { skipped.push({ index, reason: 'already_in_flight' }); continue; }
      taken.add(p.id);
      const wine = bottle.wineDefinition ? wineById.get(String(bottle.wineDefinition)) : null;
      const request = bottle.pendingWineRequest ? requestById.get(String(bottle.pendingWineRequest)) : null;
      wines.push({
        flight: p.flight, addedBy, bottle: bottle._id, wineDefinition: wine ? wine._id : null,
        label: {
          name: (wine ? wine.name : request?.wineName) || '',
          producer: (wine ? wine.producer : request?.producer) || '',
          vintage: bottle.vintage || '',
          type: wine?.type || null,
        },
        answer: answerFrom(wine, {
          producer: request?.producer,
          vintage: bottle.vintage,
          ...(roleIn.get(String(bottle.cellar)) === 'owner' ? { price: bottle.price, currency: bottle.currency } : {}),
        }),
      });
    }
  }
  return { wines: wines.map((wine) => ({ ...wine, pick: mintPickKey() })), skipped };
}

// What a registry wine says a wine is, for the guessing (models/Tasting
// answerSchema), and what its profile says of its levels, whether or not the
// tasting has a grid: the host may turn one on after the wines are in. `more`
// adds what the registry does not hold: the vintage, and the price of the
// bottle that is poured, in the currency it was bought in (a price guess is
// judged in the tasting's: services/tastingGuess).
const PROFILE_FIELDS = ['description', 'source', ...LEVEL_AXES, ...LEVEL_FIELDS].map((field) => `aiProfile.${field}`);
const ANSWER_FIELDS = ['name producer type country region appellation grapes', ...PROFILE_FIELDS].join(' ');
const ANSWER_POPULATE = [{ path: 'country', select: 'name' }, { path: 'region', select: 'name country' }, { path: 'grapes', select: 'name' }];
function answerFrom(wine, more = {}) {
  const w = wine || {};
  return {
    country: w.country && w.country.name ? { id: w.country._id, name: w.country.name } : null,
    region: w.region && w.region.name ? { id: w.region._id, name: w.region.name, country: w.region.country || null } : null,
    appellation: w.appellation || '',
    grapes: (w.grapes || []).filter((g) => g && g.name).map((g) => ({ id: g._id, name: g.name })),
    producer: w.producer || more.producer || '',
    vintage: more.vintage && more.vintage !== 'Unknown' ? more.vintage : '',
    price: typeof more.price === 'number' && more.price > 0 ? more.price : null,
    currency: typeof more.price === 'number' && more.price > 0 ? more.currency || null : null,
    structure: referenceFrom(w.aiProfile),
  };
}

function shuffled(items) {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// How many letters a tasting has dealt: its counter. A document that holds
// no counter is read by the letters on its wines.
const lettersDealtIn = (tasting) => tasting.lettersDealt ?? tasting.wines.filter((w) => w.letter).length;

/**
 * The letter each wine gets: flight after flight, so the glasses of the
 * first flight are A, B, C … and the next flight goes on from there. Inside
 * a flight the letters are dealt at random, except in an open tasting, where
 * the flight order is the pouring order. `from` is how many letters have
 * been dealt before (the tasting's lettersDealt): a letter is dealt once, so
 * the wines taken out since count too. → Map(wine id → letter)
 */
function dealLetters(wines, mode, from = 0) {
  const flights = [...new Set(wines.map((w) => w.flight))].sort((a, b) => a - b);
  const letters = new Map();
  let next = from;
  for (const flight of flights) {
    const inFlight = wines.filter((w) => w.flight === flight);
    for (const wine of (mode === 'open' ? inFlight : shuffled(inFlight))) {
      letters.set(String(wine._id), letterAt(next++));
    }
  }
  return letters;
}

/**
 * The wines in the flights they are poured in: the ones the host arranged,
 * except where each taster brings a bottle and nobody holds the key. There the
 * host knows whose bottle a row is, and a flight with one of them in it would
 * say whose glass that is. So the places the host gave the others' bottles are
 * dealt among those bottles: as many in each flight, and nobody knows whose.
 */
function dealFlights(tasting, host) {
  if (tasting.keyHolder !== 'bringers') return tasting.wines;
  const others = tasting.wines.filter((w) => !isHostsOwn(tasting, w, host));
  const places = shuffled(others.map((w) => w.flight));
  const dealt = new Map(others.map((w, i) => [String(w._id), places[i]]));
  return tasting.wines.map((w) => ({ ...w, flight: dealt.get(String(w._id)) ?? w.flight }));
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

/**
 * The settings a new tasting gets: the ones copied from another tasting
 * (tastingGroupOps.seedFrom), over them the ones `body` names, and what has to
 * fit those. A copied setting that does not fit gives way without a word, one
 * that was asked for is refused. → { settings } | { error }
 */
async function settingsFor(body, seed, userId) {
  const copied = parseSettings(seed.copied || {});
  if (copied.error) return copied;
  const unnamed = body.name === undefined || body.name === null || (typeof body.name === 'string' && !body.name.trim());
  const named = seed.name && unnamed ? { ...body, name: seed.name } : body;
  const parsed = parseSettings(named, { creating: true });
  if (parsed.error) return parsed;
  const settings = { ...copied.settings, ...parsed.settings };
  for (const fit of [fitKeyHolder, fitGuessFields, fitRevealStep, fitDrill]) {
    const fitted = fit(parsed.settings, copied.settings);
    if (fitted.error) return fitted;
    Object.assign(settings, fitted);
  }
  return { settings: { ...settings, ...await fitCurrency(settings, userId) } };
}

// The key a form sends along with a start: random text, made when the form opens.
const REQUEST_KEY = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * Create a tasting hosted by the member, optionally with its first wines.
 *
 * With `group`, a group they are in, it is that group's next evening: every
 * other member who has joined is invited, it runs like the group's newest
 * tasting where `body` says nothing else, and without a name it is called after
 * the group. `copyFrom` names another tasting to take the settings from; alone
 * it invites nobody. How often a group can be invited in a day is counted last
 * (tastingGroupOps.reserveSend), so a tasting that is refused uses none up.
 *
 * With `requestKey` the same start sent again, by a second tap or from a page
 * that never heard the answer, makes no second tasting and invites nobody twice:
 * it is answered with the first one, as it is now. (MCP keeps its
 * idempotency_key in its own ledger.)
 * REST POST /api/tastings and MCP create_tasting.
 * → { tasting, skipped, invited (with a group) } | { error }, with
 * `already: true` where it was there
 */
async function createTasting({ req, via }, body = {}) {
  const { requestKey } = body;
  if (requestKey !== undefined && !(typeof requestKey === 'string' && REQUEST_KEY.test(requestKey))) {
    return invalid('requestKey must be 16 to 64 letters, digits, "-" or "_"');
  }
  const madeBefore = async () => {
    const tasting = requestKey ? await Tasting.findOne({ host: req.user.id, requestKey }).lean() : null;
    return tasting && { tasting, skipped: [], already: true };
  };
  const before = await madeBefore();
  if (before) return before;
  const seed = await seedFrom(req.user.id, body);
  if (seed.error) return seed;
  const { settings, error } = await settingsFor(body, seed, req.user.id);
  if (error) return { error };

  // Two caps with two ways out: closing one helps against the first, only
  // deleting one against the second.
  const hosted = await Tasting.find({ host: req.user.id }).select('status').lean();
  if (hosted.length >= LIMITS.perHost) return REFUSE.tooMany();
  if (hosted.filter((t) => t.status !== 'closed').length >= LIMITS.openPerHost) return REFUSE.tooManyOpen();

  let wines = [];
  let skipped = [];
  if (body.wines !== undefined && !(Array.isArray(body.wines) && !body.wines.length)) {
    const resolved = await resolveWineInputs(req, body.wines);
    if (resolved.error) return resolved;
    ({ wines, skipped } = resolved);
  }

  const now = new Date();
  const send = seed.group ? await reserveSend(req.user.id, seed.group._id, now) : null;
  // The last start of the day may have gone to this very request, sent a moment earlier.
  if (send && send.error) return (await madeBefore()) || send;
  const invited = send ? send.members : [];
  const hostSeat = new mongoose.Types.ObjectId();
  let created = null;
  try {
    created = await Tasting.create({
      ...settings,
      ...(requestKey ? { requestKey } : {}),
      host: req.user.id,
      group: seed.group ? seed.group._id : null,
      wines: settings.bring ? wines.map((w) => ({ ...w, broughtBy: hostSeat })) : wines,
      tasters: [
        { _id: hostSeat, user: req.user.id, role: 'host', state: 'joined', joinedAt: now },
        ...invited.map((user) => ({ user, role: 'taster', state: 'invited', invitedAt: now })),
      ],
    });
  } catch (err) {
    // The same start, sent twice in one moment: the index on the key let one through.
    if (!requestKey || err?.code !== DUPLICATE_KEY) throw err;
  } finally {
    if (!created && send) await send.giveBack();
  }
  if (!created) return (await madeBefore()) || REFUSE.changed();
  const tasting = created.toObject();
  audit(req, 'tasting.create', tasting, auditDetail(via, {
    mode: tasting.mode, wines: wines.length, ...(send ? { group: true, invited: invited.length } : {}), ...(seed.copied ? { copied: true } : {}),
  }));
  notifyInvited(tasting, invited, { byGroup: true });
  return { tasting, skipped, ...(send ? { invited: invited.length } : {}) };
}

// The Mongo clause that matches a tasting whose guess fields are exactly
// these: as many, and each with its points (a field is in the list once).
const withGuessFields = (fields) => (fields.length
  ? { guessFields: { $size: fields.length, $all: fields.map(({ field, points }) => ({ $elemMatch: { field, points } })) } }
  : { 'guessFields.0': { $exists: false } });

// The same for the fields of the grid.
const withGridFields = (fields) => (fields && fields.length ? { gridFields: fields } : { 'gridFields.0': { $exists: false } });

// The Mongo clause for "each taster brings a bottle, or not, as it was read".
const bringAsRead = (tasting) => (tasting.bring ? true : { $ne: true });

/**
 * Whom the person changing the number of seats was told it gives one: the ids of
 * the rows on the waiting list, none where nobody waited on their screen.
 * → { shown: [ids] }, with null where nothing was sent | { error }
 */
function readShownSeated(raw) {
  if (raw === undefined || raw === null) return { shown: null };
  if (!Array.isArray(raw.seated) || !raw.seated.every(isValidId)) {
    return invalid('shown must hold seated, the ids of the people on the waiting list whom the person was told this gives a seat');
  }
  return { shown: raw.seated.map((rowId) => rowId.toLowerCase()) };
}

/**
 * Change a tasting's settings. The name, date, place, theme, reveal step and
 * number of seats, whether the results show the wines' prices, and whether the
 * screens go through the grid one field at a time, can change until it is
 * closed; the mode, the key holder, who brings the bottles, whether the wines
 * are scored or ranked, the scales, what is guessed, the fields of the grid and
 * whether flavours are named only before it starts, since they decide what the
 * tasters were told and how they judged. Where the price is guessed the currency
 * is one of those: a price is judged in it, so another one would judge the
 * guesses anew.
 *
 * Where each taster brings a bottle, what the others brought is not the
 * host's to tell by changing a setting: while a bottle of somebody else's is in
 * the flight, the mode does not become one that tells the table more of the
 * wines than its bringer was told it would (tastingBringers.broughtUnderLess),
 * and the flight does not go back to being the host's. A more hidden mode can
 * be tried and taken back: what decides is the mode a bottle was brought in,
 * not the one before.
 *
 * A setting that leaves nothing for a helper to do makes them a taster like
 * the others again.
 *
 * Fewer seats than there are people at the table take nobody's away, and give
 * nobody one; more of them, or no limit any more, seat the waiting list in its
 * order, also once the scoring has begun (services/tastingSeats.fillSeats).
 * Nobody is put back in the line, so `shown` is whom the person was told it
 * seats ({ seated: [taster ids] }): where it would seat anybody else, since
 * their screen was behind or what they said has only now got through, it is
 * refused and nothing is changed.
 *
 * A tasting that shows its prices, or has a cost, and has no currency gets the
 * host's own (fitCurrency). The first currency a tasting gets is also that of the prices
 * said before it had one. REST PATCH /api/tastings/:id and MCP update_tasting.
 * → { tasting, changed } | { error }: `changed` names the settings that differ
 * from before, the ones that came along with those sent among them; `seated` is
 * how many people have a seat for it now, where anybody does.
 */
async function updateTasting({ req, via }, id, body = {}, { shown } = {}) {
  const seen = readShownSeated(shown);
  if (seen.error) return seen;
  const loaded = await loadForHost(req.user.id, id);
  if (loaded.error) return loaded;
  const { tasting, me } = loaded;
  if (tasting.status === 'closed') return REFUSE.closed();
  const parsed = parseSettings(body);
  if (parsed.error) return parsed;
  const { settings } = parsed;
  const storedGuessFields = (tasting.guessFields || []).map(({ field, points }) => ({ field, points }));
  const structural = ['mode', 'keyHolder', 'scale', 'ownScale'].filter((k) => settings[k] !== undefined && settings[k] !== tasting[k]);
  if (settings.method !== undefined && isRanked(settings) !== isRanked(tasting)) structural.push('method');
  if (settings.flavourMode !== undefined && settings.flavourMode !== (tasting.flavourMode || 'off')) structural.push('flavourMode');
  // What is guessed, and for how many points, is part of the rules too.
  if (settings.guessFields !== undefined && JSON.stringify(settings.guessFields) !== JSON.stringify(storedGuessFields)) {
    structural.push('guessFields');
  }
  if (settings.gridFields !== undefined && !sameValue(settings.gridFields, tasting.gridFields)) structural.push('gridFields');
  const bringTurned = settings.bring !== undefined && settings.bring !== Boolean(tasting.bring);
  if (bringTurned) structural.push('bring');
  // And so is the currency, where a price is guessed in it.
  const currencyJudges = settings.currency !== undefined && asksForPrice(storedGuessFields);
  if (currencyJudges && settings.currency !== (tasting.currency || null)) structural.push('currency');
  if (structural.length && tasting.status !== 'planned') return REFUSE.notPlanned();
  // The status the check above read: a start landing in between must not
  // let the mode change under tasters who already see letters.
  const guard = { _id: tasting._id, status: tasting.status };
  // The currency that check compared with, where it decided anything.
  if (currencyJudges) guard.currency = tasting.currency || null;
  // A setting checked against another one names that one as it was read: two
  // settings saved at once must not each pass against the other's old value
  // and land together as a pair that fits no mode.
  if (settings.mode !== undefined || settings.keyHolder !== undefined || settings.bring !== undefined) {
    const key = fitKeyHolder(settings, tasting);
    if (key.error) return key;
    settings.keyHolder = key.keyHolder;
    Object.assign(guard, { mode: tasting.mode, keyHolder: tasting.keyHolder, bring: bringAsRead(tasting) });
  }
  const givenBack = settings.bring === false;
  if (tasting.bring && (givenBack || (settings.mode !== undefined && tellsMore(settings.mode, tasting.mode)))) {
    const inTheWay = broughtUnderLess(tasting, me, givenBack ? null : settings.mode);
    if (inTheWay.any) return REFUSE.bottlesBrought();
    guard.wines = inTheWay.filter;
  }
  if (settings.mode !== undefined || settings.guessFields !== undefined) {
    const guessing = fitGuessFields(settings, tasting);
    if (guessing.error) return guessing;
    Object.assign(settings, guessing);
    Object.assign(guard, { mode: tasting.mode }, withGuessFields(storedGuessFields));
  }
  // The method and the reveal step are such a pair.
  const step = fitRevealStep(settings, tasting);
  if (step.error) return step;
  if (settings.method !== undefined) guard.revealStep = tasting.revealStep;
  if (settings.revealStep !== undefined) guard.method = tasting.method ?? null;
  Object.assign(settings, step);
  // So are the grid and going through it one field at a time.
  const drilling = fitDrill(settings, tasting);
  if (drilling.error) return drilling;
  if (settings.gridFields !== undefined) guard.drill = tasting.drill ? true : { $ne: true };
  if (settings.drill !== undefined) Object.assign(guard, withGridFields(tasting.gridFields));
  Object.assign(settings, drilling);
  // And so are showing the prices and the currency they are in.
  if (settings.showPrices && settings.currency === undefined) guard.currency = tasting.currency || null;
  if (settings.currency === null && settings.showPrices === undefined) guard.showPrices = tasting.showPrices ? true : { $ne: true };
  // The same for a cost that is noted while its currency is cleared.
  if (settings.currency === null) guard['cost.total'] = tasting.cost?.total ?? null;
  Object.assign(settings, await fitCurrency(settings, req.user.id, tasting));
  if (!Object.keys(settings).length) return invalid('Nothing to change');
  const firstCurrency = settings.currency && !tasting.currency;
  if (firstCurrency) guard.currency = null;
  // A first currency that came with the cost is not yet on the prices the others said of their own bottles
  // (tastingCost.planCost): they get the tasting's from the moment that prices are told.
  const currency = settings.currency === undefined ? tasting.currency : settings.currency;
  const pricesTold = Boolean(!firstCurrency && currency && tasting.bring && showsPrices({ ...tasting, ...settings }) && !showsPrices(tasting));
  if (pricesTold && settings.currency === undefined) guard.currency = currency;
  const helperDone = settings.keyHolder !== undefined && !needsHelper(settings.keyHolder);
  if (settings.seats !== undefined) {
    // More or fewer than there were when it was read.
    guard.seats = tasting.seats ?? null;
    if (seen.shown) {
      if (seatedBy(tasting, settings.seats).some((row) => !seen.shown.includes(String(row._id)))) return REFUSE.changed();
      guard.$and = [lineAsRead(tasting)];
    }
  }

  const updated = await Tasting.findOneAndUpdate(
    guard,
    {
      $set: {
        ...settings,
        // Every wine there is when the switch is turned is the host's: brought
        // by them from here on, or by nobody again.
        ...(bringTurned ? { 'wines.$[].broughtBy': settings.bring ? me._id : null } : {}),
        ...(firstCurrency || pricesTold ? { 'wines.$[priced].answer.currency': currency } : {}),
        ...(helperDone ? { 'tasters.$[helper].role': 'taster' } : {}),
      },
      $inc: { version: 1 },
    },
    {
      returnDocument: 'after',
      arrayFilters: [
        ...(firstCurrency || pricesTold ? [{
          'priced.answer.price': { $ne: null }, 'priced.answer.currency': null, ...(pricesTold ? { 'priced.broughtBy': { $nin: [null, me._id] } } : {}),
        }] : []),
        ...(helperDone ? [{ 'helper.role': 'helper' }] : []),
      ],
    },
  ).lean();
  if (!updated) {
    if (settings.seats === undefined) return REFUSE.changed();
    // The seats or the line moved in the same moment: once more, from what
    // there is now. Each time somebody came, went or was seated, so this ends.
    const again = await loadForHost(req.user.id, id);
    if (again.error) return again;
    return lineMoved(tasting, again.tasting) ? updateTasting({ req, via }, id, body, { shown }) : REFUSE.changed();
  }
  audit(req, 'tasting.update', updated, auditDetail(via, { fields: Object.keys(settings) }));
  const changed = Object.keys(settings).filter((key) => !sameValue(tasting[key], updated[key]));
  // A seat that is free although people wait is the host's to give: fewer seats are no yes to that.
  const filled = settings.seats !== undefined && moreSeats(settings.seats, tasting.seats) ? await fillSeats(updated._id, { by: 'host', req, via }) : null;
  return { tasting: filled?.tasting || updated, changed, ...(filled?.seated.length ? { seated: filled.seated.length } : {}) };
}

/**
 * What the person adding a wine had before them when they did: the stage and
 * the mode of the tasting, as their screen or the assistant's look-up said.
 * → { shown: { status, mode } }, with null where nothing was sent | { error }
 */
function readShown(raw) {
  if (raw === undefined || raw === null) return { shown: null };
  if (!STATUSES.includes(raw.status) || !MODES.includes(raw.mode)) {
    return invalid('shown must hold the status and the mode of the tasting as the person saw it');
  }
  return { shown: { status: raw.status, mode: raw.mode } };
}

/**
 * Has the tasting moved on from what they were shown, in a way that makes
 * adding a wine another thing? Once it has started a wine gets a letter and
 * stays, and another mode tells the table more or less of it.
 */
const movedOnFrom = (tasting, shown) => tasting.mode !== shown.mode || (shown.status === 'planned' && tasting.status !== 'planned');

/**
 * Put `me`'s resolved wine rows at the end of the flight of a tasting that is
 * planned or running, in one guarded write. The stage, the mode, the key holder
 * and whether each taster brings a bottle are as they were read, since they
 * say who is told of these wines. That there is room, and that none of the
 * bottles is in the flight already, the write counts itself, so others may add
 * theirs in the same moment; `clauses` are what else has to hold. In a running
 * tasting each wine also gets the next letter and bag number that were never
 * dealt; where the wines are ranked, a flight that is revealed takes none,
 * whoever brings it. The host's addWines and a taster's own bottle
 * (services/tastingBringOps).
 * → { tasting }, null when it moved since it was read, or { error }
 */
async function putInFlight(tasting, me, rows, clauses = []) {
  const wines = rows.map((w) => ({ ...w, _id: new mongoose.Types.ObjectId() }));
  const filter = {
    _id: tasting._id, status: tasting.status, mode: tasting.mode, keyHolder: tasting.keyHolder, bring: bringAsRead(tasting),
    $and: [
      { $expr: { $lte: [{ $size: '$wines' }, LIMITS.wines - wines.length] } },
      withoutBottles(tasting, me, wines.map((w) => w.bottle).filter(Boolean)),
      ...clauses,
    ],
  };
  const update = { $push: { wines: { $each: wines } }, $inc: { version: 1 } };
  if (tasting.status === 'running') {
    const dealt = lettersDealtIn(tasting);
    const letters = dealLetters(wines, tasting.mode, dealt);
    wines.forEach((w, i) => Object.assign(w, { letter: letters.get(String(w._id)), bag: dealt + i + 1, late: true }));
    // The counter as it was read: another add that got there first has raised
    // it, and this one is told to look again.
    filter.lettersDealt = tasting.lettersDealt ?? null;
    update.$set = { lettersDealt: dealt + wines.length };
    if (isRanked(tasting)) {
      const open = openFlights(tasting, wines.map((w) => w.flight));
      if (open.error) return open;
      filter.$and.push({ wines: open.filter });
    }
  }
  return { tasting: await Tasting.findOneAndUpdate(filter, update, { returnDocument: 'after' }).lean() };
}

/**
 * Add wines to the flight (see resolveWineInputs for what a wine may be).
 * Before the start they go to the end of the flight order; in a running
 * tasting each also gets the next letter, for the bottle that turns up late.
 * Where each taster brings a bottle these are the host's own.
 *
 * `shown` is what the host's screen said of the tasting (readShown). A wine sent
 * from a device that has not heard of the start, or of another mode, is refused
 * where it could not be made undone: one that got its letter stays where the
 * host does not hold the key, and in a semi-blind tasting everyone has read by
 * then which wine is in the new glass.
 * REST POST /api/tastings/:id/wines and MCP update_tasting.
 * → { tasting, added, skipped } | { error }
 */
async function addWines({ req, via }, id, inputs, { shown } = {}) {
  const seen = readShown(shown);
  if (seen.error) return seen;
  const loaded = await loadForHost(req.user.id, id);
  if (loaded.error) return loaded;
  const { tasting, me } = loaded;
  if (tasting.status !== 'planned' && tasting.status !== 'running') {
    return tasting.status === 'closed' ? REFUSE.closed() : REFUSE.notRunning();
  }
  const final = tasting.keyHolder !== 'host' || tasting.mode === 'semi_blind';
  if (seen.shown && final && movedOnFrom(tasting, seen.shown)) return REFUSE.changed();
  const resolved = await resolveWineInputs(req, inputs, knownBottles(tasting, me));
  if (resolved.error) return resolved;
  const { skipped } = resolved;
  if (!resolved.wines.length) return { tasting, added: 0, skipped };
  if (tasting.wines.length + resolved.wines.length > LIMITS.wines) return REFUSE.winesFull();

  const wines = tasting.bring ? resolved.wines.map((w) => ({ ...w, broughtBy: me._id })) : resolved.wines;
  const { tasting: updated, error } = await putInFlight(tasting, me, wines);
  if (error) return { error };
  if (!updated) return REFUSE.changed();
  audit(req, 'tasting.wines.add', updated, auditDetail(via, { wines: wines.length }));
  return { tasting: updated, added: wines.length, skipped };
}

// "Not revealed", of a wine in an expression: '$$wine'.
const isHidden = { $eq: [{ $ifNull: ['$$wine.revealedAt', null] }, null] };

/**
 * The last stage of every pipeline update that reveals a wine of a running
 * tasting or takes one out of it: where that leaves none hidden the tasting as a
 * whole is revealed by the same write, since a tasting that runs with nothing
 * hidden would let people in to read what the whole table entered. There is no
 * seat to wait for any more, so whoever still waits is taken off with it. It
 * counts the flight as the write finds it, so a wine added in the same moment is
 * still hidden; a flight left without any wine stays running. Whoever sat down
 * before the write has had their seat before the results
 * (services/tastingCost.inSplit), also where that was after `now`.
 */
function resultsWhenNothingIsHidden(now) {
  const over = { $and: [{ $gt: [{ $size: '$wines' }, 0] }, { $eq: [{ $size: { $filter: { input: '$wines', as: 'wine', cond: isHidden } } }, 0] }] };
  const whenOver = (field, value) => ({ [field]: { $cond: [over, value, `$${field}`] } });
  return {
    $set: {
      ...whenOver('status', 'revealed'),
      ...whenOver('revealedAt', { $max: [now, { $max: '$tasters.joinedAt' }] }),
      ...whenOver('tasters', afterTheLine({ $ne: ['$$row.state', 'waiting'] })),
    },
  };
}

/** For the activity log: how many people without a seat went when the results came out or the tasting closed. Left out where nobody did. */
const unseatedDetail = (count) => (count ? { unseated: count } : {});

/** Why this wine cannot be taken out of a running tasting, or null when it can. */
function removalRefusal(tasting, wine) {
  if (tasting.keyHolder !== 'host') return REFUSE.wineLocked();
  if (wine.revealedAt) return REFUSE.wineRevealed();
  if ((tasting.entries || []).some((e) => sameId(e.wine, wine._id))) return REFUSE.wineScored();
  return null;
}

/**
 * Take a wine out of the flight. Before the start any wine. In a running
 * tasting only one that is not revealed and that nobody has entered anything
 * for, and none at all where the host does not hold the key: which wine may
 * go, and which letter is then missing, would tell the host what is in a
 * glass. When the wine taken out was the last hidden one, the tasting is
 * revealed, for good: the host's screen and the MCP tool ask about that one
 * first. A bottle somebody else brought is the host's to take out before the
 * start, too. The guesses that said a glass was the wine taken out go with the
 * same wine where it stays in another glass (tastingLineup.takenOutOfRow).
 * REST DELETE /api/tastings/:id/wines/:wineId and MCP update_tasting.
 * → { tasting } | { error }, with `complete: true` where that revealed it
 */
async function removeWine({ req, via }, id, wineId) {
  const loaded = await loadForHost(req.user.id, id);
  if (loaded.error) return loaded;
  const { tasting } = loaded;
  const wine = rowById(tasting.wines, wineId);
  if (!wine) return REFUSE.changed();
  if (tasting.status !== 'planned' && tasting.status !== 'running') {
    return tasting.status === 'closed' ? REFUSE.closed() : REFUSE.notRunning();
  }
  const filter = { _id: tasting._id, status: tasting.status };
  const running = tasting.status === 'running';
  let update = { $pull: { wines: { _id: wine._id }, entries: { wine: wine._id } }, $inc: { version: 1 } };
  if (running) {
    const refusal = removalRefusal(tasting, wine);
    if (refusal) return refusal;
    // Still hidden and still without an entry when the write lands, not only when it was read.
    filter.wines = { $elemMatch: { _id: wine._id, revealedAt: null } };
    filter.entries = { $not: { $elemMatch: { wine: wine._id } } };
    update = [{ $set: { version: { $add: ['$version', 1] }, wines: { $filter: { input: '$wines', as: 'wine', cond: { $ne: ['$$wine._id', wine._id] } } } } }];
    if (tasting.mode === 'semi_blind') {
      const row = rowsByWine(tasting.wines).get(String(wine._id));
      if (row.length > 1) {
        const { stays, update: handingOver } = takenOutOfRow(row, wine);
        update = handingOver;
        // The one the guesses go to is still there when they do.
        filter['wines._id'] = stays._id;
      } else {
        // And no bottle has come since that may be the same wine.
        filter.lettersDealt = tasting.lettersDealt ?? null;
      }
    }
    update = [...update, resultsWhenNothingIsHidden(new Date())];
  }
  const updated = await Tasting.findOneAndUpdate(filter, update, { returnDocument: 'after', updatePipeline: true }).lean();
  if (!updated) {
    // The guard said no: read once more and say which part of it.
    const again = await loadForHost(req.user.id, id);
    if (again.error) return again;
    const now = rowById(again.tasting.wines, String(wine._id));
    return (now && again.tasting.status === 'running' && removalRefusal(again.tasting, now)) || REFUSE.changed();
  }
  const complete = running && updated.status === 'revealed';
  if (complete) notifyResults(updated);
  audit(req, 'tasting.wines.remove', updated, auditDetail(via, complete ? { complete, ...unseatedDetail(waitingIn(tasting).length) } : {}));
  return { tasting: updated, ...(complete ? { complete } : {}) };
}

/**
 * Correct what a wine IS, for the guessing: the answer the registry gave it
 * may lack a region or name a grape too few, and a wine that was typed in
 * has none. Only the fields sent change, and a price sent is in the
 * tasting's currency, the one the tasters guess in. Until that wine is
 * revealed: from then on its guesses have been judged against it. A price
 * nobody guesses at is judged by nothing, and is what the results show where
 * the host shows the prices, so it alone can be put right until the tasting
 * is closed. A wine somebody else brought is theirs to answer for, not the
 * host's (services/tastingBringOps.setMyWineAnswer).
 *
 * `structure` in it is the steps the tasters' own are compared with at the
 * reveal (services/tastingGrid): the host's to put right for a level the
 * registry has wrong or has none for, each step on its own.
 * REST PATCH /api/tastings/:id/wines/:wineId and MCP update_tasting.
 * → { tasting, saved, cleared } | { error }, the two as storeWineAnswer has them
 */
async function setWineAnswer({ req, via }, id, wineId, rawAnswer) {
  const loaded = await loadForHost(req.user.id, id);
  if (loaded.error) return loaded;
  const { tasting, me } = loaded;
  const wine = rowById(tasting.wines, wineId);
  if (!wine) return REFUSE.changed();
  if (!isHostsOwn(tasting, wine, me)) return invalid('Somebody else brought that wine: only they can say what it is.');
  const result = await storeWineAnswer(tasting, wine, rawAnswer, { byHost: true });
  if (result.error) return result;
  // Another step was set in the same moment: this one goes on top of it. Each
  // time something else was saved, so this ends.
  if (result.moved) return setWineAnswer({ req, via }, id, wineId, rawAnswer);
  const { fields, ...stored } = result;
  if (fields.length) audit(req, 'tasting.wines.answer', stored.tasting, auditDetail(via, { fields }));
  return stored;
}

// The same number in another currency is another price.
const withPriced = (answer = {}) => ({ ...answer, price: typeof answer.price === 'number' ? { price: answer.price, currency: answer.currency || null } : null });

/**
 * The one write behind setWineAnswer and setMyWineAnswer: the caller has
 * established that this wine is the asker's to answer for, and writes the
 * audit row. `byHost` says that it is the host who asks: only they set the
 * steps of `structure`.
 * → { tasting, fields, saved, cleared } | { error }: the fields that were
 * written, and which of them hold something new or nothing any more
 * (tastingShared.changesIn); or { moved: true } where the steps were changed
 * since they were read, and the caller reads again
 */
async function storeWineAnswer(tasting, wine, rawAnswer, { byHost = false } = {}) {
  if (tasting.status === 'closed') return REFUSE.closed();
  const parsed = parseAnswer(rawAnswer, await vocabulary());
  if (parsed.error) return invalid(parsed.error);
  const stepsRead = wine.answer?.structure ?? null;
  if (byHost && rawAnswer.structure !== undefined) {
    const read = parseReference(rawAnswer.structure, stepsRead);
    if (read.error) return invalid(read.error);
    parsed.answer.structure = read.structure;
  }
  const fields = Object.keys(parsed.answer);
  if (!fields.length) return invalid('Nothing to change');
  const onlyAPriceNobodyGuesses = fields.every((field) => field === 'price') && !asksForPrice(tasting.guessFields);
  if (wine.revealedAt && !onlyAPriceNobodyGuesses) return REFUSE.wineRevealed();
  const steps = fields.includes('structure');
  if (steps && fields.length === 1 && sameValue(parsed.answer.structure, stepsRead)) return { tasting, fields: [], saved: [], cleared: [] };
  const $set = {};
  for (const field of fields) $set[`wines.$[w].answer.${field}`] = parsed.answer[field];
  // Still brought by whoever it was when it was read. The steps are written
  // whole, so the ones laid under this one have to be there still.
  const theirs = { _id: wine._id, broughtBy: wine.broughtBy ?? null, ...(steps ? { 'answer.structure': stepsRead } : {}) };
  const filter = onlyAPriceNobodyGuesses
    ? { _id: tasting._id, status: { $ne: 'closed' }, 'guessFields.field': { $ne: 'price' }, wines: { $elemMatch: theirs } }
    : { _id: tasting._id, wines: { $elemMatch: { ...theirs, revealedAt: null } } };
  if (fields.includes('price')) {
    // A price taken away takes its currency along.
    const currency = parsed.answer.price === null ? null : tasting.currency || null;
    $set['wines.$[w].answer.currency'] = currency;
    // One that is set is in the currency that was read: it lands only while that is the tasting's still.
    if (parsed.answer.price !== null) filter.currency = currency;
  }
  const updated = await Tasting.findOneAndUpdate(
    filter,
    { $set, $inc: { version: 1 } },
    { returnDocument: 'after', arrayFilters: [{ 'w._id': wine._id }] },
  ).lean();
  if (!updated) {
    // The guard said no: was the wine revealed in the same moment, or has something else moved?
    const again = await Tasting.findById(tasting._id).select('wines._id wines.revealedAt wines.answer.structure').lean();
    const now = again && rowById(again.wines, String(wine._id));
    if (now && now.revealedAt && !onlyAPriceNobodyGuesses) return REFUSE.wineRevealed();
    return steps && now && !sameValue(now.answer?.structure, stepsRead) ? { moved: true } : REFUSE.changed();
  }
  const stands = rowById(updated.wines, String(wine._id));
  return { tasting: updated, fields, ...changesIn(fields, withPriced(wine.answer), withPriced(stands.answer)) };
}

/**
 * Put the flight in a new order and its wines in their flights, before the
 * start: `order` names every wine once, as [{ id, flight? }], in the order
 * the host pours (or numbers the bags). REST PUT /api/tastings/:id/wines
 * and MCP update_tasting.
 * → { tasting } | { error }, with `already: true` where that was the order
 */
async function arrangeWines({ req, via }, id, order) {
  const loaded = await loadForHost(req.user.id, id);
  if (loaded.error) return loaded;
  const { tasting } = loaded;
  if (tasting.status !== 'planned') return REFUSE.notPlanned();
  if (!Array.isArray(order)) return invalid('order must name every wine of the flight once');
  const byId = new Map(tasting.wines.map((w) => [String(w._id), w]));
  const seen = new Set();
  const wines = [];
  for (const item of order) {
    const wineId = item && typeof item === 'object' && isValidId(item.id) ? item.id.toLowerCase() : null;
    if (!wineId || seen.has(wineId)) return invalid('order must name every wine of the flight once');
    seen.add(wineId);
    const wine = byId.get(wineId);
    // A well-formed order that names a wine the flight does not hold comes
    // from a screen that is behind another change to the flight.
    if (!wine) return REFUSE.changed();
    const flight = item.flight === undefined ? { flight: wine.flight } : parseFlight(item.flight);
    if (flight.error) return flight;
    wines.push({ ...wine, flight: flight.flight });
  }
  // And so does one that leaves out a wine the flight has gained.
  if (wines.length !== tasting.wines.length) return REFUSE.changed();
  const updated = await Tasting.findOneAndUpdate(
    { _id: tasting._id, status: 'planned', version: tasting.version },
    { $set: { wines }, $inc: { version: 1 } },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) return REFUSE.changed();
  audit(req, 'tasting.wines.arrange', updated, auditDetail(via));
  const already = wines.every((wine, i) => sameId(wine._id, tasting.wines[i]._id) && wine.flight === tasting.wines[i].flight);
  return { tasting: updated, ...(already ? { already: true } : {}) };
}

/**
 * Start the tasting: every wine gets its letter and its bag number (its
 * place in the flight, from 1), and the tasters can score. Where each taster
 * brings a bottle the flights of the others' bottles are dealt too
 * (dealFlights). A double-blind tasting needs its helper first, since the
 * helper is the one who gets the key (or the card), unless each taster brings a
 * bottle and nobody holds it; one that asks for the price needs its currency
 * first, since from here on that is what a price is guessed and judged in.
 * REST POST /api/tastings/:id/start and MCP update_tasting.
 */
async function startTasting({ req, via }, id) {
  const loaded = await loadForHost(req.user.id, id);
  if (loaded.error) return loaded;
  const { tasting, me } = loaded;
  if (tasting.status !== 'planned') return REFUSE.notPlanned();
  if (!tasting.wines.length) return REFUSE.noWines();
  if (needsHelper(tasting.keyHolder) && !tasting.tasters.some((t) => t.role === 'helper' && t.state === 'joined')) {
    return REFUSE.helperNeeded();
  }
  if (asksForPrice(tasting.guessFields) && !tasting.currency) return REFUSE.currencyNeeded();
  const inFlights = dealFlights(tasting, me);
  const letters = dealLetters(inFlights, tasting.mode);
  const wines = inFlights.map((w, i) => ({ ...w, letter: letters.get(String(w._id)), bag: i + 1 }));
  const updated = await Tasting.findOneAndUpdate(
    // The version read above: the letters were dealt for exactly this flight,
    // this helper and these settings.
    { _id: tasting._id, status: 'planned', version: tasting.version },
    { $set: { wines, lettersDealt: wines.length, status: 'running', startedAt: new Date() }, $inc: { version: 1 } },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) return REFUSE.changed();
  audit(req, 'tasting.start', updated, auditDetail(via, { wines: wines.length, mode: updated.mode }));
  return { tasting: updated };
}

/** The wines a reveal request names, among those still hidden. → { wines } | { error } */
function winesToReveal(tasting, what = {}) {
  const hidden = tasting.wines.filter((w) => !w.revealedAt);
  if (what.all === true) return { wines: hidden };
  if (what.next === true) return { wines: isRanked(tasting) ? nextFlight(hidden) : hidden.slice().sort(byLetter).slice(0, 1) };
  // A flight sent as null names no flight (parseFlight would read it as the first).
  if (what.flight !== undefined && what.flight !== null) {
    const flight = parseFlight(what.flight);
    if (flight.error) return flight;
    return { wines: hidden.filter((w) => w.flight === flight.flight) };
  }
  if (Array.isArray(what.letters) && what.letters.length) {
    const wines = [];
    for (const letter of what.letters) {
      if (typeof letter !== 'string') return invalid('letters must be the letters of glasses, such as "A"');
      const wine = wineByLetter(tasting, letter);
      if (!wine) return REFUSE.noSuchGlass(letter);
      if (!wine.revealedAt && !wines.includes(wine)) wines.push(wine);
    }
    return { wines };
  }
  return invalid('Say what to reveal: letters, next, flight or all');
}

/**
 * Reveal wines: their names and what the group thought of them. From then
 * on their scores cannot change. `what` is { letters: [...] }, { next: true }
 * (the next hidden glass in letter order), { flight: n } or { all: true }.
 * Where the wines are ranked a reveal goes by whole flights: "next" is the
 * next flight, and letters that leave out a hidden wine of one are refused.
 * When the last wine is revealed the tasting is "revealed", by the same write,
 * and its members are told.
 * REST POST /api/tastings/:id/reveal and MCP reveal_tasting.
 * → { tasting, revealed: [letters], complete } | { error }
 */
async function revealWines({ req, via }, id, what) {
  const loaded = await loadForHost(req.user.id, id);
  if (loaded.error) return loaded;
  const { tasting } = loaded;
  if (tasting.status !== 'running') return tasting.status === 'closed' ? REFUSE.closed() : REFUSE.notRunning();
  const target = winesToReveal(tasting, what);
  if (target.error) return target;
  if (!target.wines.length) return { tasting, revealed: [], complete: false };
  const whole = isRanked(tasting) ? wholeFlights(tasting, target.wines) : null;
  if (whole && whole.error) return whole;

  const now = new Date();
  const isNamed = { $and: [{ $in: ['$$wine._id', target.wines.map((w) => w._id)] }, isHidden] };
  const updated = await Tasting.findOneAndUpdate(
    { _id: tasting._id, status: 'running', ...(whole ? { wines: whole.filter } : {}) },
    [
      {
        $set: {
          version: { $add: ['$version', 1] },
          wines: { $map: { input: '$wines', as: 'wine', in: { $cond: [isNamed, { $mergeObjects: ['$$wine', { revealedAt: now }] }, '$$wine'] } } },
        },
      },
      resultsWhenNothingIsHidden(now),
    ],
    { returnDocument: 'after', updatePipeline: true },
  ).lean();
  if (!updated) return REFUSE.changed();
  const complete = updated.status === 'revealed';
  if (complete) notifyResults(updated);
  const revealed = target.wines.map((w) => w.letter);
  audit(req, 'tasting.reveal', updated, auditDetail(via, { wines: revealed.length, complete, ...(complete ? unseatedDetail(waitingIn(tasting).length) : {}) }));
  return { tasting: updated, revealed, complete };
}

/**
 * What a closed tasting keeps of what the table entered, from the tasting as it
 * was read: each wine's figures and its place, how many placed it on each step
 * of the grid and the flavours the group gave it, the votes between the first
 * two, the best buy, and what everybody earned in the guessing. An evening that
 * is recorded has no wine hidden any more.
 * → { results: [one for each wine, in order], headToHead, bestValue,
 *     guessed: [{ taster, points, of }], for whoever entered anything where something is guessed }
 */
function recordOf(tasting) {
  const live = { ...tasting, wines: tasting.wines.map((w) => ({ ...w, revealedAt: w.revealedAt || new Date(), result: null })) };
  const tally = tallyFor(live, live.wines);
  const levels = levelsAsked(tasting.gridFields);
  const entriesOf = (wine) => (tasting.entries || []).filter((e) => sameId(e.wine, wine._id));
  return {
    results: live.wines.map((wine) => {
      const { average, count, spread, low, high, rank } = tally.get(String(wine._id));
      return {
        average, count, spread, low, high, rank,
        ...(levels.length ? { levels: countLevels(entriesOf(wine), levels) } : {}),
        ...(asksForFlavours(tasting) ? flavourRecord(entriesOf(wine)) : {}),
      };
    }),
    headToHead: headToHead(live),
    bestValue: bestValue(live),
    guessed: (tasting.guessFields || []).length ? guessTable(live) : [],
  };
}

/**
 * Rows of the tasting (its wines, its tasters; `rows` is an expression for a
 * pipeline update), each with what is laid over it: `over` holds { id, fields }
 * for the ones that get any.
 */
const laidOver = (rows, over) => (over.length ? {
  $map: {
    input: rows,
    as: 'one',
    in: {
      $let: {
        vars: { at: { $indexOfArray: [{ $literal: over.map(({ id }) => id) }, '$$one._id'] } },
        in: { $cond: [{ $lt: ['$$at', 0] }, '$$one', { $mergeObjects: ['$$one', { $arrayElemAt: [{ $literal: over.map(({ fields }) => fields) }, '$$at'] }] }] },
      },
    },
  },
} : rows);
/** What each taster gets of a record: their line of the guessing table. */
const guessedOver = (guessed) => guessed.map(({ taster, points, of }) => ({ id: taster, fields: { guessed: { points, of } } }));

/**
 * Write the group's figures on a closed tasting whose wines do not all carry
 * them. A closing writes them itself (closeNow); this is for a tasting that was
 * closed without, and is asked before anybody is taken out of one, while their
 * entries are still there to count: the retention job, tastingPeopleOps and
 * tastingErasure, and services/tastingWriteupOps before it publishes a page.
 */
async function freezeResults(tasting) {
  if (tasting.status !== 'closed' || !tasting.wines.length || tasting.wines.every((w) => w.result)) return tasting;
  const { results, guessed, ...evening } = recordOf(tasting);
  return Tasting.findOneAndUpdate(
    { _id: tasting._id, status: 'closed' },
    [{
      $set: {
        wines: laidOver('$wines', tasting.wines.map((wine, i) => ({ id: wine._id, fields: { result: results[i] } }))),
        tasters: laidOver('$tasters', guessedOver(guessed)),
        headToHead: { $literal: evening.headToHead },
        bestValue: { $literal: evening.bestValue },
      },
    }],
    { returnDocument: 'after', updatePipeline: true },
  ).lean();
}

/**
 * Close a tasting for good: nothing can be scored or joined any more, every
 * wine is revealed, and the group's figures are frozen as the record of the
 * evening. It keeps the people who had a seat: whoever still waited for one, or
 * was invited and said nothing or no, goes with the same update, so that nobody
 * opens an evening they missed, and so does the note of whom the host had taken
 * out. The guests' entries are deleted GUEST_RETENTION_DAYS later
 * (services/tastingRetentionJob). REST POST /api/tastings/:id/close, MCP
 * update_tasting, and the retention job for a tasting nobody closed
 * (`closeAsSystem`).
 */
async function closeTasting({ req, via }, id) {
  const loaded = await loadForHost(req.user.id, id);
  if (loaded.error) return loaded;
  if (loaded.tasting.status === 'closed') return REFUSE.closed();
  // Theirs still when it lands: an erased account may have passed it on.
  const { closed, before } = await closeNow(loaded.tasting._id, { host: req.user.id });
  if (!closed) {
    const again = await loadForHost(req.user.id, id);
    if (again.error) return again;
    return again.tasting.status === 'closed' ? REFUSE.closed() : REFUSE.changed();
  }
  // Closed with wines still hidden: this is when the tasters get the results.
  if (before.status === 'running') notifyResults(closed);
  audit(req, 'tasting.close', closed, auditDetail(via, unseatedDetail(before.tasters.length - closed.tasters.length)));
  return { tasting: closed };
}

// How often a closing is worked out again. Each miss is something that was
// entered or changed since it was read, in the few milliseconds that takes.
const CLOSE_ATTEMPTS = 20;

// The Mongo clause for "what the table entered is what was read". A save that
// changes nothing for the others' screens leaves the version alone, and each
// entry has a new time with every save (services/tastingEntryOps).
const entriesAsRead = (tasting) => ({
  $expr: {
    $eq: [
      { $map: { input: { $ifNull: ['$entries', []] }, as: 'entry', in: ['$$entry.taster', '$$entry.wine', '$$entry.updatedAt'] } },
      { $literal: (tasting.entries || []).map((entry) => [entry.taster, entry.wine, entry.updatedAt ?? null]) },
    ],
  },
});

/**
 * The one write that closes a tasting, whoever closes it: every wine is
 * revealed, the group's figures are frozen, only who had a seat stays, and
 * nothing says any more who waited, whom the host had taken out, or whose bottle
 * a wine was that somebody who is not in it any more had poured, nor what a guest
 * who has left had said theirs cost. The figures
 * are worked out from the tasting as it was read, so the write asks that nothing
 * they rest on has moved since; where it has it is all done again. A closing
 * that does not land has changed nothing.
 * `onlyIf` is a filter the tasting still has to match when it lands.
 * → { closed, before }: the closed tasting, and as it was read; `closed` is null
 *   where it did not land
 */
async function closeNow(tastingId, onlyIf = {}) {
  const open = { _id: tastingId, $and: [{ status: { $ne: 'closed' } }, onlyIf] };
  for (let attempt = 0; attempt < CLOSE_ATTEMPTS; attempt++) {
    const before = await Tasting.findOne(open).lean();
    if (!before) break;
    const { wines, lettersDealt } = allLettered(before);
    const { results, guessed, ...evening } = recordOf({ ...before, wines });
    const now = new Date();
    const hadASeat = { $eq: ['$$row.state', 'joined'] };
    const whoStays = { $map: { input: { $filter: { input: '$tasters', as: 'row', cond: hadASeat } }, as: 'row', in: '$$row.user' } };
    const asRecorded = {
      $map: {
        input: '$wines',
        as: 'wine',
        in: { $mergeObjects: [
          '$$wine',
          { revealedAt: { $ifNull: ['$$wine.revealedAt', now] } },
          { $cond: [{ $in: ['$$wine.addedBy', whoStays] }, {}, { addedBy: null, bottle: null }] },
          guestLeft,
        ] },
      },
    };
    const closed = await Tasting.findOneAndUpdate(
      { ...open, version: before.version, $and: [...open.$and, entriesAsRead(before)] },
      // A pipeline, because it rewrites the rows it keeps.
      [{
        $set: {
          status: 'closed',
          closedAt: now,
          joinOpen: false,
          lettersDealt,
          wines: laidOver(asRecorded, wines.map(({ _id, letter, bag }, i) => ({ id: _id, fields: { letter, bag, result: results[i] } }))),
          headToHead: { $literal: evening.headToHead },
          bestValue: { $literal: evening.bestValue },
          tasters: laidOver(afterTheLine(hadASeat), guessedOver(guessed)),
          keptOut: [],
          version: { $add: ['$version', 1] },
        },
      }],
      { returnDocument: 'after', updatePipeline: true },
    ).lean();
    if (closed) return { closed, before };
  }
  return { closed: null, before: null };
}

/**
 * The wines of a tasting that closes, each with a letter: one that never
 * started has dealt none, and a record still needs something to call each wine.
 * Dealt as a start deals them, in the flight's order and once.
 * → { wines, lettersDealt }
 */
function allLettered(tasting) {
  const dealt = lettersDealtIn(tasting);
  const unlettered = tasting.wines.filter((w) => !w.letter);
  const letters = dealLetters(unlettered, 'open', dealt);
  const bagOf = new Map(unlettered.map((w, i) => [String(w._id), dealt + i + 1]));
  return {
    wines: tasting.wines.map((w) => (w.letter ? w : { ...w, letter: letters.get(String(w._id)), bag: bagOf.get(String(w._id)) })),
    lettersDealt: dealt + unlettered.length,
  };
}

/**
 * Close a tasting nobody closed (services/tastingRetentionJob). `stillDue` is
 * the filter that made it due, asked again by the write itself: a close is
 * final, and its host may have come back since the job read its list.
 * → the closed tasting, or null when it was left alone
 */
async function closeAsSystem(tastingId, stillDue) {
  const { closed, before } = await closeNow(tastingId, stillDue);
  if (closed) logAudit(null, 'tasting.close', { type: 'tasting', id: closed._id }, { via: 'retention', ...unseatedDetail(before.tasters.length - closed.tasters.length) });
  return closed;
}

/**
 * Delete a tasting and everything in it: the page of its write-up is gone in
 * the same write, and the reports on that follow. REST DELETE /api/tastings/:id
 * and MCP update_tasting (delete: true, confirm: true). → { deleted: true } | { error }
 */
async function deleteTasting({ req, via }, id) {
  const loaded = await loadForHost(req.user.id, id);
  if (loaded.error) return loaded;
  const gone = await Tasting.findOneAndDelete({ _id: loaded.tasting._id, host: req.user.id }).lean();
  if (!gone) return REFUSE.notFound();
  audit(req, 'tasting.delete', gone, auditDetail(via, { status: gone.status, wines: gone.wines.length, published: isPublished(gone) }));
  try {
    await forgetWriteupReports([gone._id]);
  } catch (err) {
    logger.warn({ err, tasting: String(gone._id) }, 'a tasting was deleted, and the reports on its write-up could not be');
  }
  return { deleted: true };
}

module.exports = {
  createTasting, updateTasting, addWines, removeWine, arrangeWines, setWineAnswer,
  startTasting, revealWines, closeTasting, closeAsSystem, freezeResults, deleteTasting,
  parseSettings, dealLetters, resolveWineInputs, readShown, movedOnFrom, putInFlight, storeWineAnswer,
};
