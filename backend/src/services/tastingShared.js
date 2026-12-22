/**
 * What every tasting service shares (tastingOps, tastingPeopleOps,
 * tastingEntryOps, tastingView): who is asking, loading a tasting for them,
 * and the refusals with their error codes.
 *
 * "Who" is a member ({ userId }) or a guest ({ guestKeyHash }): a guest has
 * no account, only the key their browser got when they joined by link, and
 * only its hash is stored. A tasting exists for its host, its tasters and its
 * guests; to anyone else it is not found, the same answer as a missing one.
 */
const crypto = require('crypto');
const mongoose = require('mongoose');
const Tasting = require('../models/Tasting');
const { errorBody } = require('../config/errorCodes');
const { isValidId } = require('../utils/validation');
const { LIMITS } = require('../config/tastings');

const refuse = (status, body) => ({ error: { status, message: body.error, code: body.code || null, body } });

/** A 400 for input no screen of ours sends: plain English, no code. */
const invalid = (message) => refuse(400, { error: message });

// One call of errorBody for each code, each with its status.
const REFUSE = {
  notFound: () => refuse(404, errorBody('tasting_not_found')),
  hostOnly: () => refuse(403, errorBody('tasting_host_only')),
  closed: () => refuse(409, errorBody('tasting_closed')),
  notPlanned: () => refuse(409, errorBody('tasting_not_planned')),
  notRunning: () => refuse(409, errorBody('tasting_not_running')),
  wineRevealed: () => refuse(409, errorBody('tasting_wine_revealed')),
  wineScored: () => refuse(400, errorBody('tasting_wine_scored')),
  wineLocked: () => refuse(409, errorBody('tasting_wine_locked')),
  noWines: () => refuse(400, errorBody('tasting_no_wines')),
  helperNeeded: () => refuse(400, errorBody('tasting_helper_needed')),
  full: () => refuse(409, errorBody('tasting_full')),
  winesFull: () => refuse(400, errorBody('tasting_wines_full', { max: LIMITS.wines })),
  tooManyOpen: () => refuse(400, errorBody('tasting_too_many_open', { max: LIMITS.openPerHost })),
  joinClosed: () => refuse(404, errorBody('tasting_join_closed')),
  guestNameNeeded: () => refuse(400, errorBody('tasting_guest_name_needed')),
  alreadyIn: () => refuse(409, errorBody('tasting_already_in')),
  noSuchGlass: (letter) => refuse(404, errorBody('tasting_no_such_glass', { letter })),
  scoreInvalid: (scale) => refuse(400, errorBody('tasting_score_invalid', { scale })),
  changed: () => refuse(409, errorBody('tasting_changed')),
};

// A guest's key: shown to their browser once, stored only as its hash.
const GUEST_KEY_PREFIX = 'ctg_';
const isGuestKey = (raw) => typeof raw === 'string' && /^ctg_[a-f0-9]{64}$/.test(raw);
const hashGuestKey = (raw) => crypto.createHash('sha256').update(raw).digest('hex');
const mintGuestKey = () => GUEST_KEY_PREFIX + crypto.randomBytes(32).toString('hex');

// A wine's pick key: what a taster calls it when they pick it from a
// semi-blind line-up. Random, so it says nothing about the flight.
const mintPickKey = () => crypto.randomBytes(16).toString('hex');
/** The pick key of the wine of this tasting with that id, or null. */
const pickKeyOf = (tasting, wineId) => {
  const wine = wineId ? (tasting.wines || []).find((w) => String(w._id) === String(wineId)) : null;
  return (wine && wine.pick) || null;
};

const asMember = (userId) => ({ userId: String(userId) });
/** Who a guest key stands for, or null when it is not shaped like one. */
const asGuest = (rawKey) => (isGuestKey(rawKey) ? { guestKeyHash: hashGuestKey(rawKey) } : null);

/** The asker's own row among the tasters, or null. A member who declined is no longer in it. */
function meIn(tasting, who) {
  if (!tasting || !who) return null;
  const tasters = tasting.tasters || [];
  if (who.userId) {
    return tasters.find((t) => t.user && String(t.user) === who.userId && t.state !== 'declined') || null;
  }
  if (who.guestKeyHash) {
    return tasters.find((t) => !t.user && t.guestKeyHash === who.guestKeyHash) || null;
  }
  return null;
}

/** The Mongo clause that matches the asker's own taster row. */
function tasterMatch(who) {
  return who.userId
    ? { user: new mongoose.Types.ObjectId(who.userId) }
    : { user: null, guestKeyHash: who.guestKeyHash };
}

/**
 * Load a tasting for the one asking. → { tasting (lean), me } | { error }.
 * Missing, or not theirs: the same not-found.
 */
async function loadFor(who, id) {
  if (!who || !isValidId(String(id))) return REFUSE.notFound();
  const tasting = await Tasting.findById(String(id)).lean();
  const me = meIn(tasting, who);
  if (!tasting || !me) return REFUSE.notFound();
  return { tasting, me };
}

/** The same for an action only the host may take. */
async function loadForHost(userId, id) {
  const loaded = await loadFor(asMember(userId), id);
  if (loaded.error) return loaded;
  if (loaded.me.role !== 'host') return REFUSE.hostOnly();
  return loaded;
}

const auditDetail = (via, extra = {}) => ({ ...extra, ...(via ? { via } : {}) });

/**
 * The name each member goes by among the tasters: their display name, else
 * their username. → Map(user id → name); a deleted account has no entry.
 */
async function displayNames(userIds) {
  const ids = [...new Set((userIds || []).filter(Boolean).map(String))];
  if (!ids.length) return new Map();
  const User = require('../models/User');
  const users = await User.find({ _id: { $in: ids } }).select('username displayName').lean();
  return new Map(users.map((u) => [String(u._id), u.displayName || u.username || '']));
}

/**
 * "Brovia — Barolo Cannubi", from a wine's name and producer; a name that
 * already carries its producer is said once. The screens' twin is
 * frontend config/tastings wineLine. MCP results and the journal lines of
 * saved notes use it.
 */
function wineLine(wine) {
  if (!wine) return '';
  const name = wine.name || '';
  const producer = wine.producer || '';
  const repeated = producer && name.toLowerCase().includes(producer.toLowerCase());
  return producer && name && !repeated ? `${producer} — ${name}` : name || producer;
}

/** The glass with this letter, however the letter was typed. */
const wineByLetter = (tasting, letter) => {
  const wanted = typeof letter === 'string' ? letter.trim().toUpperCase() : '';
  return (wanted && (tasting.wines || []).find((w) => w.letter === wanted)) || null;
};

module.exports = {
  REFUSE, invalid, refuse,
  isGuestKey, hashGuestKey, mintGuestKey, mintPickKey, pickKeyOf, asMember, asGuest,
  meIn, tasterMatch, loadFor, loadForHost, auditDetail, wineByLetter, wineLine, displayNames,
};
