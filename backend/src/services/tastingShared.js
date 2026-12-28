/**
 * What every tasting service shares (tastingOps, tastingPeopleOps,
 * tastingEntryOps, tastingView, and the tastingGroup services): who is asking,
 * loading a tasting or a group for them, and the refusals with their error
 * codes.
 *
 * "Who" is a member ({ userId }, and demo: true on a public demo session) or a
 * guest ({ guestKeyHash }): a guest has no account, only the key their browser
 * got when they joined by link, and only its hash is stored. A tasting exists for its host, its tasters and its
 * guests; to anyone else it is not found, the same answer as a missing one.
 */
const crypto = require('crypto');
const { isDeepStrictEqual } = require('util');
const mongoose = require('mongoose');
const Tasting = require('../models/Tasting');
const TastingGroup = require('../models/TastingGroup');
const { errorBody } = require('../config/errorCodes');
const { isOnlyForSuperAdmin } = require('../config/featureFlags');
const { isValidId } = require('../utils/validation');
const { siteBaseUrl } = require('../utils/siteUrl');
const { getCellarRole } = require('../utils/cellarAccess');
const { ROLE_LEVELS } = require('../middleware/bottleAccess');
const { LIMITS } = require('../config/tastings');

const refuse = (status, body) => ({ error: { status, message: body.error, code: body.code || null, body } });

/**
 * A 400 in plain English with no code, for a request that is malformed: a
 * field of the wrong type, a value off its list, a step taken out of order
 * that no screen of ours offers. What a screen can run into (a stale page, a
 * cap, a tap that comes too early or too late) has a code in REFUSE, so it
 * can be said in the person's language.
 */
const invalid = (message) => refuse(400, { error: message });

/**
 * The refusal of an invitation while only the super admin has tastings (config/
 * featureFlags), or null. A stored invitation names the member and is in their
 * data export, and for them there are no tastings. Asked by services/
 * tastingPeopleOps and tastingGroupOps; without a code, because only that one
 * account can read it.
 */
const inviteRefusal = () => (isOnlyForSuperAdmin('tastings')
  ? invalid('Tastings are on for you alone, so nobody can be invited. Open them to members first, in SuperAdmin → Feature flags.')
  : null);

// One call of errorBody for each code, each with its status: a code is sent
// from here and nowhere else, so it keeps its one meaning.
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
  currencyNeeded: () => refuse(400, errorBody('tasting_currency_needed')),
  full: () => refuse(409, errorBody('tasting_full')),
  winesFull: () => refuse(400, errorBody('tasting_wines_full', { max: LIMITS.wines })),
  myWinesFull: () => refuse(400, errorBody('tasting_my_wines_full', { max: LIMITS.winesPerTaster })),
  bottlesBrought: () => refuse(409, errorBody('tasting_bottles_brought')),
  flightRevealed: () => refuse(409, errorBody('tasting_flight_revealed')),
  tooManyOpen: () => refuse(400, errorBody('tasting_too_many_open', { max: LIMITS.openPerHost })),
  tooMany: () => refuse(400, errorBody('tasting_too_many_hosted', { max: LIMITS.perHost })),
  joinClosed: () => refuse(404, errorBody('tasting_join_closed')),
  guestNameNeeded: () => refuse(400, errorBody('tasting_guest_name_needed')),
  alreadyIn: () => refuse(409, errorBody('tasting_already_in')),
  notJoined: () => refuse(409, errorBody('tasting_not_joined')),
  invitesSpent: () => refuse(429, errorBody('tasting_invites_spent', { max: LIMITS.invitesPerDay })),
  declinedStays: () => refuse(409, errorBody('tasting_declined_stays')),
  // The letter as it was asked for, cut to the length a letter can have.
  noSuchGlass: (letter) => refuse(404, errorBody('tasting_no_such_glass', { letter: typeof letter === 'string' ? letter.slice(0, 3) : '' })),
  scoreInvalid: (scale) => refuse(400, errorBody('tasting_score_invalid', { scale })),
  notYourBottle: () => refuse(409, errorBody('tasting_not_your_bottle')),
  bottleGone: () => refuse(409, errorBody('tasting_bottle_gone')),
  // The tasting is there, but not as the screen that asked still shows it: a
  // write that lost a race, a wine or a taster that has left it since.
  changed: () => refuse(409, errorBody('tasting_changed')),
  notClosed: () => refuse(409, errorBody('tasting_not_closed')),
  writeupTakenDown: () => refuse(403, errorBody('tasting_writeup_taken_down')),
  groupNotFound: () => refuse(404, errorBody('tasting_group_not_found')),
  groupOwnerOnly: () => refuse(403, errorBody('tasting_group_owner_only')),
  groupFull: () => refuse(409, errorBody('tasting_group_full', { max: LIMITS.groupMembers })),
  tooManyGroups: () => refuse(400, errorBody('tasting_too_many_groups', { max: LIMITS.groupsPerOwner })),
  organiserFull: () => refuse(409, errorBody('tasting_group_organiser_full', { max: LIMITS.groupsPerOwner })),
  groupSends: () => refuse(429, errorBody('tasting_group_sends', { max: LIMITS.groupSendsPerDay })),
  // The budget of invitesSpent, asked for a group: it has no link to pass on instead.
  groupInvitesSpent: () => refuse(429, errorBody('tasting_group_invites_spent', { max: LIMITS.invitesPerDay })),
  // As `changed`, for a group.
  groupChanged: () => refuse(409, errorBody('tasting_group_changed')),
};

// Whoever said yes to a tasting, with a seat or without.
const SAID_YES = Object.freeze(['joined', 'waiting']);
/**
 * Why somebody who is in a tasting has no part in its evening, or null when
 * they have a seat: they have an invitation to answer, or wait for a seat, which
 * no screen lets them take part from (services/tastingEntryOps, tastingRanking,
 * tastingBringOps).
 */
const seatRefusal = (me) => {
  if (me.state === 'joined') return null;
  return me.state === 'waiting' ? invalid('You are on the waiting list of this tasting: you can take part once a seat is yours.') : REFUSE.notJoined();
};

// A demo account is thrown away within hours, and what it holds with it. It
// may host a tasting of its own, join one by its link and score there; it
// invites nobody, opens no link of its own, is in no group, publishes nothing,
// reports nothing, and takes over no guest's seat: that seat's scores would be
// thrown away with the account.
const DEMO_REFUSAL = () => refuse(403, { error: 'This action is not available in the demo. Create a free account to use it.' });

// A guest's key: shown to their browser once, stored only as its hash.
const GUEST_KEY_PREFIX = 'ctg_';
const isGuestKey = (raw) => typeof raw === 'string' && /^ctg_[a-f0-9]{64}$/.test(raw);
const hashGuestKey = (raw) => crypto.createHash('sha256').update(raw).digest('hex');
const mintGuestKey = () => GUEST_KEY_PREFIX + crypto.randomBytes(32).toString('hex');

// A wine's pick key: what a taster calls it when they pick it from a
// semi-blind line-up (services/tastingLineup says which wine's key a row goes
// by). Random, so it says nothing about the flight.
const mintPickKey = () => crypto.randomBytes(16).toString('hex');

const asMember = (userId) => ({ userId: String(userId) });
/** The member of a request (`req.user`, or an MCP call's `ctx.user`), with whether they are on a public demo session. */
const asThisMember = (user) => ({ ...asMember(user.id), ...(user.isDemo ? { demo: true } : {}) });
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
 * Missing, or not theirs: the same not-found. The id is text, from a path or a
 * body; a body value of any other kind names nothing.
 */
async function loadFor(who, id) {
  if (!who || !isValidId(id)) return REFUSE.notFound();
  const tasting = await Tasting.findById(id).lean();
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

/** A member's row in a group, whatever its state, or null. */
const memberIn = (group, userId) => (group?.members || []).find((row) => String(row.user) === String(userId)) || null;
/** Is this account a member of the group now: one who said yes and is still in it? */
const hasJoined = (group, userId) => memberIn(group, userId)?.state === 'joined';
/**
 * May this member come into a tasting of the group by being in it, as far as
 * the two of them go? Its host has to be in the group still, since a seat shows
 * where the tasting is, and must not have taken this member out of it. Whether
 * there is a seat is services/tastingSeats. The page of the group offers Join by
 * both, and services/tastingGroupSeat lets them in.
 */
const seatOpenTo = (group, tasting, userId) => hasJoined(group, tasting.host)
  && !(tasting.keptOut || []).some((user) => String(user) === String(userId));

/**
 * Load a group for a member with a row in it: joined, invited, or declined and
 * free to change their mind. → { group (lean), me: their row } | { error }.
 * Missing, or not theirs: the same not-found. The id is text, as for loadFor.
 */
async function loadGroupFor(userId, id) {
  if (!isValidId(id)) return REFUSE.groupNotFound();
  const group = await TastingGroup.findById(id).lean();
  const me = memberIn(group, userId);
  return me ? { group, me } : REFUSE.groupNotFound();
}

/** The same for what takes a member who has joined; one who has not answered yet is told to. */
async function loadJoinedGroup(userId, id) {
  const loaded = await loadGroupFor(userId, id);
  return !loaded.error && loaded.me.state !== 'joined' ? REFUSE.notJoined() : loaded;
}

/** The same for an action only the organiser may take. */
async function loadGroupForOwner(userId, id) {
  const loaded = await loadGroupFor(userId, id);
  return !loaded.error && String(loaded.group.owner) !== String(userId) ? REFUSE.groupOwnerOnly() : loaded;
}

/** A text cut to the length a field holds, never through the middle of a character. */
const cutTo = (text, max) => String(text).slice(0, max).replace(/[\uD800-\uDBFF]$/, '').trim();
/** What the next evening of a group is called until its host says otherwise: "Tuesday Club 13". */
const nextTastingName = (group, held) => {
  const number = ` ${held + 1}`;
  return `${cutTo(group.name, LIMITS.name - number.length)}${number}`;
};

/**
 * Is this the key of a guest of that tasting? One read by the tasting's id
 * that brings back nothing but the id: the guest router asks it before it
 * opens a request budget for the key or loads the tasting (routes/
 * tastingGuest.js). → true | false
 */
async function isGuestOf(who, id) {
  if (!who || !who.guestKeyHash || !isValidId(id)) return false;
  const found = await Tasting.exists({ _id: id, tasters: { $elemMatch: { user: null, guestKeyHash: who.guestKeyHash } } });
  return Boolean(found);
}

/**
 * The row of a tasting (a wine, a taster) with the id a request named, or
 * null. An id is text; a body value of any other kind names nothing.
 */
const rowById = (rows, rawId) => (isValidId(rawId)
  ? (rows || []).find((row) => String(row._id) === rawId.toLowerCase()) || null
  : null);

// Holds nothing: an empty text or list, or a switch that is off.
const isBlank = (value) => value === undefined || value === null || value === '' || value === false || (Array.isArray(value) && !value.length);
// An id or a date reads the same whether it was just sent or comes from the database.
const plain = (value) => JSON.parse(JSON.stringify(value ?? null));
/** Do two values of a stored field say the same? */
const sameValue = (a, b) => (isBlank(a) && isBlank(b)) || isDeepStrictEqual(plain(a), plain(b));

/**
 * What a write did to these fields, by name: the ones that hold something new,
 * and the ones that hold nothing any more. A field that is as it was is in
 * neither, so with both empty nothing changed.
 * → { saved, cleared }
 */
function changesIn(fields, before, after) {
  const other = fields.filter((field) => !sameValue(before?.[field], after?.[field]));
  return { saved: other.filter((field) => !isBlank(after?.[field])), cleared: other.filter((field) => isBlank(after?.[field])) };
}

const auditDetail = (via, extra = {}) => ({ ...extra, ...(via ? { via } : {}) });

/**
 * The request an audit row about `me`'s own action is written from. A member's
 * is the request itself. A guest has no account to answer for, and all that is
 * kept about one is their row and their entries (models/Tasting): their
 * rows are written from a stand-in with no address and no browser in it, so
 * the log holds the action, the tasting and the taster row, and nothing that
 * outlives the guest.
 */
const auditRequestOf = (req, me) => (me && !me.user ? { headers: {} } : req);

// The stages in which somebody can still come in: by a join link, by a yes to an
// invitation, or as a member of the tasting's group. Once every wine is revealed
// a newcomer would read every result, so from then on nobody does, as if the host
// had shut the link.
const LINK_STAGES = Object.freeze(['planned', 'running']);
/** Why nobody comes in any more: the tasting is closed, or every wine is revealed. */
const pastJoining = (tasting) => (tasting.status === 'closed' ? REFUSE.closed() : REFUSE.notRunning());
/** Does this tasting's join link let people in now? */
const linkAdmits = (tasting) => Boolean(tasting && tasting.joinOpen && tasting.joinCode && LINK_STAGES.includes(tasting.status));
// A join code, as services/tastingPeopleOps mints one, and the link of a
// write-up (services/tastingWriteupOps): 16 random bytes.
const JOIN_CODE = /^[A-Za-z0-9_-]{22}$/;
/** The address of a join link, for the host to pass on (the QR code of routes/tastings.js, the MCP tools). */
const joinUrlOf = (code) => `${siteBaseUrl()}/tastings/join/${code}`;
/** The address of a published write-up, for whoever is handed its link (the MCP tools; the screens build it themselves). */
const writeupUrlOf = (token) => `${siteBaseUrl()}/tastings/writeup/${token}`;
/**
 * The join code in what a person was handed: the code itself, or a join link
 * (joinUrlOf) on whatever address, with whatever a chat or a mail put after
 * it. MCP respond_to_tasting reads a pasted link with it.
 * → the code, or null when the text holds none
 */
function joinCodeIn(text) {
  if (typeof text !== 'string') return null;
  const given = text.trim();
  if (JOIN_CODE.test(given)) return given;
  const inLink = given.match(/\/tastings\/join\/([A-Za-z0-9_-]+)/);
  return inLink && JOIN_CODE.test(inLink[1]) ? inLink[1] : null;
}

/**
 * May this member change the bottles of that cellar: are they its owner or
 * an editor of it, by the ladder of middleware/bottleAccess? Asked by
 * services/tastingEntryOps before it changes a bottle, and by the view that
 * offers "mark as drunk" (services/tastingView).
 */
const mayEditBottlesOf = (cellar, userId) => (ROLE_LEVELS[getCellarRole(cellar, userId)] || 0) >= ROLE_LEVELS.editor;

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

/** The day of an evening: the one its host gave it, else the day it was started. Null for one that has neither. */
const heldOn = (tasting) => tasting.date || tasting.startedAt || null;

/** The glass with this letter, however the letter was typed. */
const wineByLetter = (tasting, letter) => {
  const wanted = typeof letter === 'string' ? letter.trim().toUpperCase() : '';
  return (wanted && (tasting.wines || []).find((w) => w.letter === wanted)) || null;
};

module.exports = {
  REFUSE, DEMO_REFUSAL, invalid, inviteRefusal, refuse, SAID_YES, seatRefusal,
  isGuestKey, hashGuestKey, mintGuestKey, mintPickKey, asMember, asThisMember, asGuest,
  memberIn, hasJoined, seatOpenTo, loadGroupFor, loadJoinedGroup, loadGroupForOwner, cutTo, nextTastingName,
  meIn, tasterMatch, loadFor, loadForHost, isGuestOf, rowById, sameValue, changesIn, auditDetail, auditRequestOf,
  LINK_STAGES, pastJoining, linkAdmits, JOIN_CODE, joinUrlOf, joinCodeIn, writeupUrlOf, mayEditBottlesOf, wineByLetter, wineLine, heldOn, displayNames,
};
