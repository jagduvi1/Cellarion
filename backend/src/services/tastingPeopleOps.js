/**
 * Who is in a tasting — the ONE implementation behind REST /api/tastings,
 * the guest router /api/tasting-guest and the MCP tasting tools: inviting
 * members, answering an invitation, the join link, guests, the helper, and
 * leaving or being removed. Whoever says yes gets a seat or, where every one is
 * taken, a place on the waiting list, and a seat given up goes to that list:
 * services/tastingSeats.
 *
 * A guest is a person without an account who joined by link: a display name
 * and the hash of the key their browser holds. Their key is returned once,
 * by joinAsGuest. (A guest without a phone has no key: the host adds them,
 * services/tastingPaperOps.) Audit rows about a guest name the taster row,
 * never the display name, and the rows of a guest's own actions hold neither the
 * address nor the browser they came from.
 *
 * Functions take { req, via } first and return { tasting } (lean, as stored)
 * with whatever else they say, or { error }.
 */
const crypto = require('crypto');
const mongoose = require('mongoose');
const Tasting = require('../models/Tasting');
const User = require('../models/User');
const { isValidId } = require('../utils/validation');
const { plainText } = require('../utils/plainText');
const { logAudit } = require('./audit');
const { LIMITS } = require('../config/tastings');
const { freezeResults } = require('./tastingOps');
const { notifyInvited, invitationCameToNothing, saidYesAfterAll, notifyDropout } = require('./tastingNotify');
const { reserveInvitations, releaseInvitations } = require('./tastingInviteBudget');
const { withoutTasters } = require('./tastingBringers');
const { hiddenFrom } = require('./tastingNames');
const { peopleIn, offerIn, noPlaceRefusal, takePlace, fillSeats } = require('./tastingSeats');
const { sharesStay } = require('./tastingCost');
const {
  REFUSE, DEMO_REFUSAL, SAID_YES, invalid, inviteRefusal, asMember, asGuest, hashGuestKey, mintGuestKey,
  tasterMatch, loadFor, loadForHost, rowById, auditDetail, auditRequestOf, LINK_STAGES, pastJoining, linkAdmits, JOIN_CODE, displayNames,
} = require('./tastingShared');

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const audit = (req, action, tasting, detail) => logAudit(req, action, { type: 'tasting', id: tasting._id }, detail);

// 22 characters, the shape services/tastingShared JOIN_CODE reads.
const mintJoinCode = () => crypto.randomBytes(16).toString('base64url');
/** The tasting a join link leads to while it lets people in (services/tastingShared.linkAdmits), or null. */
const findByJoinCode = (code) => (typeof code === 'string' && JOIN_CODE.test(code)
  ? Tasting.findOne({ joinCode: code, joinOpen: true, status: { $in: LINK_STAGES } }).lean()
  : null);

// The Mongo clause for "`n` more people fit" (tastingSeats.peopleIn, up to
// LIMITS.tasters), counted by the write itself, so the cap holds against a join
// that lands in the same moment. The row of a member who declined stays as the
// record of their answer and takes no room.
const roomFor = (n) => ({
  $expr: {
    $lte: [
      { $size: { $filter: { input: '$tasters', as: 'row', cond: { $ne: ['$$row.state', 'declined'] } } } },
      LIMITS.tasters - n,
    ],
  },
});
/**
 * The clause for "`n` more guests fit": room for them, and among the guests
 * nobody whose name was not read. Every guest has a name of their own, so there
 * are then no more of them than were counted, and the names the new ones were
 * given (freeGuestName) are free still. The number of rows would not tell: one
 * person leaving and another joining leaves as many.
 */
const roomForGuests = (tasting, n) => ({
  ...roomFor(n),
  tasters: { $not: { $elemMatch: { user: null, guestName: { $nin: tasting.tasters.filter((t) => !t.user).map((t) => t.guestName) } } } },
});
// The Mongo clause for "this one can be the helper still": seated, or invited and to answer.
const canHelp = (tasterId) => ({ $elemMatch: { _id: tasterId, state: { $nin: ['declined', 'waiting'] } } });
/** The answer to a yes from somebody who had said it before: seated or waiting, they stay where they are. */
const saidYes = (tasting, me) => ({ tasting, waiting: me.state === 'waiting', already: true });

/**
 * Invite members by id, while the tasting is planned or running: after that
 * nobody could accept. Each can accept or decline; until they accept they see
 * what the tasting is, not who else is coming, and hold no seat: more can be
 * invited than there are seats. Each gets a notification, but for those the
 * host's last one rang not long ago (tastingNotify.notifyInvited): these are in
 * `quiet`, for the host to tell them, and have the invitation in their list.
 * One the host has taken out before is let in again by it (models/Tasting keptOut).
 * A member already in it, or one who declined, is skipped with the reason,
 * and so is an id that is nobody's or, for all the host may know, could be
 * (tastingNames.hiddenFrom); `byUsername` holds the ids of those the host named by
 * their username, who are not asked about. Skipped are also
 * those past what is left of the host's invitations for the day
 * (LIMITS.invitesPerDay, reason invites_spent); with none left it is refused.
 * The day's budget is taken before the invitations are written
 * (services/tastingInviteBudget) and given back when they do not land. Refused
 * while only the super admin has tastings (tastingShared.inviteRefusal).
 * REST POST /api/tastings/:id/invitations and MCP update_tasting.
 * → { tasting, invited, skipped: [{ id, reason }] } | { error }, with
 * `quiet: [ids]` where there is anybody who was invited without a notification
 */
async function inviteMembers({ req, via }, id, userIds, { byUsername = [] } = {}) {
  if (req.user.isDemo) return DEMO_REFUSAL();
  if (!Array.isArray(userIds) || !userIds.length || userIds.length > LIMITS.tasters || !userIds.every(isValidId)) {
    return invalid('userIds must be a list of member ids');
  }
  const loaded = await loadForHost(req.user.id, id);
  if (loaded.error) return loaded;
  const { tasting } = loaded;
  if (!LINK_STAGES.includes(tasting.status)) return pastJoining(tasting);
  const refused = inviteRefusal();
  if (refused) return refused;

  const wanted = [...new Set(userIds.map((u) => u.toLowerCase()))];
  const existing = new Map(tasting.tasters.filter((t) => t.user).map((t) => [String(t.user), t]));
  const known = new Set((await User.find({ _id: { $in: wanted } }).select('_id').lean()).map((u) => String(u._id)));
  for (const userId of await hiddenFrom(req.user.id, wanted.filter((one) => !byUsername.includes(one) && !existing.has(one)))) known.delete(userId);
  const skipped = [];
  const fresh = [];
  for (const userId of wanted) {
    if (userId === String(req.user.id)) skipped.push({ id: userId, reason: 'self' });
    else if (!known.has(userId)) skipped.push({ id: userId, reason: 'not_found' });
    else if (existing.has(userId)) skipped.push({ id: userId, reason: existing.get(userId).state === 'declined' ? 'declined' : 'already_in' });
    else fresh.push(userId);
  }
  if (!fresh.length) return { tasting, invited: 0, skipped };
  const now = new Date();
  const granted = await reserveInvitations(req.user.id, fresh.length, now);
  if (!granted) return REFUSE.invitesSpent();
  for (const userId of fresh.splice(granted.members)) skipped.push({ id: userId, reason: 'invites_spent' });

  // From here on the budget holds these invitations: an ending that does
  // not write them gives them back.
  let updated = null;
  const fits = peopleIn(tasting) + fresh.length <= LIMITS.tasters;
  try {
    if (fits) {
      updated = await Tasting.findOneAndUpdate(
        { _id: tasting._id, status: { $in: LINK_STAGES }, 'tasters.user': { $nin: fresh.map(oid) }, ...roomFor(fresh.length) },
        {
          $push: { tasters: { $each: fresh.map((user) => ({ user, role: 'taster', state: 'invited', invitedAt: now })) } },
          $pull: { keptOut: { $in: fresh.map(oid) } },
          $inc: { version: 1 },
        },
        { returnDocument: 'after' },
      ).lean();
    }
  } finally {
    if (!updated) await releaseInvitations(req.user.id, granted.id);
  }
  if (!updated) return fits ? REFUSE.changed() : REFUSE.full();
  audit(req, 'tasting.invite', updated, auditDetail(via, { members: fresh.length }));
  const quiet = await notifyInvited(updated, fresh);
  return { tasting: updated, invited: fresh.length, skipped, ...(quiet.length ? { quiet } : {}) };
}

/**
 * The members behind a list of usernames, for a caller that knows people by
 * name and not by id (MCP update_tasting). A username is matched whole.
 * `usernames` gives each id found the username it stands for, so the caller
 * can say who inviteMembers skipped.
 * → { ids, unknown: [usernames nobody has], usernames: { id: username } }
 */
async function memberIdsByUsername(usernames) {
  const wanted = [...new Set((usernames || []).filter((u) => typeof u === 'string').map((u) => u.trim().replace(/^@/, '').toLowerCase()).filter(Boolean))];
  if (!wanted.length) return { ids: [], unknown: [], usernames: {} };
  const users = await User.find({ username: { $in: wanted } }).select('username').lean();
  const found = new Set(users.map((u) => u.username));
  return {
    ids: users.map((u) => String(u._id)),
    unknown: wanted.filter((u) => !found.has(u)),
    usernames: Object.fromEntries(users.map((u) => [String(u._id), u.username])),
  };
}

/**
 * Accept or decline an invitation. Accepting is possible while the tasting is
 * planned or running, like joining by a link: once every wine is revealed a
 * newcomer would read what the whole table entered. A yes where every seat is
 * taken is a place on the waiting list. Declining takes the member out of the
 * tasting; the host can share the link if they change their mind.
 * REST POST /api/tastings/:id/respond and MCP respond_to_tasting.
 * → { tasting, waiting } | { declined: true } | { error }, with `already: true`
 * where the member had said yes before
 */
async function respondToInvitation({ req, via }, id, accept) {
  if (typeof accept !== 'boolean') return invalid('accept must be true or false');
  const read = async () => {
    const loaded = await loadFor(asMember(req.user.id), id);
    if (loaded.error) return loaded;
    // A no from a member who has said yes is a screen that is behind: leaving is its own action.
    if (loaded.me.state !== 'invited') return accept ? saidYes(loaded.tasting, loaded.me) : REFUSE.alreadyIn();
    if (accept && !LINK_STAGES.includes(loaded.tasting.status)) return pastJoining(loaded.tasting);
    return loaded;
  };
  const found = await read();
  if (found.error || found.already) return found;
  const { tasting, me } = found;
  // The guard of either write said no: read once more and say which part of it.
  // A second tap that found the first one's yes is answered like it.
  const whyNot = async () => {
    const again = await read();
    if (again.error || again.already) return again;
    return accept ? noPlaceRefusal(again.tasting) : REFUSE.changed();
  };
  if (accept) {
    // The stage too: a reveal that lands in between must not let them in behind it.
    const place = await takePlace(tasting, me, { clauses: [{ status: { $in: LINK_STAGES } }] });
    if (!place) return whyNot();
    audit(req, 'tasting.accept', place.tasting, auditDetail(via, { waiting: place.waiting }));
    return place.gone ? REFUSE.changed() : place;
  }
  const updated = await Tasting.findOneAndUpdate(
    { _id: tasting._id, tasters: { $elemMatch: { _id: me._id, state: 'invited' } } },
    { $set: { 'tasters.$.state': 'declined' }, $inc: { version: 1 } },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) return whyNot();
  audit(req, 'tasting.decline', updated, auditDetail(via));
  invitationCameToNothing(updated, me.user);
  return { declined: true };
}

/**
 * Choose the helper: the one taster who, in a double-blind tasting, gets the
 * key (or the card that turns bag numbers into letters). One at a time; null
 * takes the role away. Only before the start: a second person learning the
 * key mid-tasting is what double blind rules out.
 * REST PUT /api/tastings/:id/helper and MCP update_tasting.
 * → { tasting } | { error }, with `already: true` where the role was theirs, or
 * nobody's, before
 */
async function setHelper({ req, via }, id, tasterId) {
  const loaded = await loadForHost(req.user.id, id);
  if (loaded.error) return loaded;
  const { tasting } = loaded;
  if (tasting.status !== 'planned') return REFUSE.notPlanned();
  let target = null;
  if (tasterId !== null && tasterId !== undefined) {
    target = rowById(tasting.tasters, tasterId);
    if (!target || target.state === 'declined') return REFUSE.changed();
    if (target.role === 'host') return invalid('The host cannot be the helper: the helper is the one who knows what the host does not.');
    if (target.paper) return invalid('A taster on paper cannot be the helper: the helper reads the key on their own screen.');
    if (target.state === 'waiting') return invalid('Somebody on the waiting list cannot be the helper: they have no seat yet.');
  }
  const $set = { 'tasters.$[old].role': 'taster' };
  const arrayFilters = [{ 'old.role': 'helper', ...(target ? { 'old._id': { $ne: target._id } } : {}) }];
  if (target) {
    $set['tasters.$[next].role'] = 'helper';
    arrayFilters.push({ 'next._id': target._id });
  }
  const updated = await Tasting.findOneAndUpdate(
    // The one chosen is still in it when the role is written, not only when the list was read.
    { _id: tasting._id, status: 'planned', ...(target ? { tasters: canHelp(target._id) } : {}) },
    { $set, $inc: { version: 1 } },
    { returnDocument: 'after', arrayFilters },
  ).lean();
  if (!updated) return REFUSE.changed();
  audit(req, 'tasting.helper', updated, auditDetail(via, { taster: target ? String(target._id) : null }));
  const already = target ? target.role === 'helper' : !tasting.tasters.some((t) => t.role === 'helper');
  return { tasting: updated, ...(already ? { already: true } : {}) };
}

// Take one taster row out with the entries that are theirs, and their hold on
// a wine they brought. Never the row of a member who declined: that row is the
// record of their answer. Never the host's either, asked by the write: an
// erasure can hand the tasting to this very member after they were read as a
// taster (services/tastingErasure), and nobody would be left to run it.
// Out of a closed tasting nobody goes before the group's figures are frozen:
// counted without them they would be another result than the table saw.
// Their share of the evening's cost stays as a count once the results are out,
// whoever takes them out (services/tastingCost.sharesStay). One the host takes
// out (`byHost`) is remembered as somebody the host does not want back
// (keptOutWith), and that is no member of a closed tasting (removeTaster). All
// of it is noted, and asked, in the same write. That a member's invitation came
// to nothing is noted after it; not once the results are out, when they were there.
// What went is read off the tasting as the write found it: somebody who waited
// may have been given a seat since they were read, and that one is free now.
// → { tasting, row, detail }, or null where the write found no such row
//   tasting   as the write found it, still with them in it
//   row       theirs, as it went
//   detail    for the activity log: whose row, whether it held a seat, and how
//             many bottles went with it
async function pullTaster(tasting, tasterId, { byHost = false } = {}) {
  await freezeResults(tasting);
  const them = { $eq: ['$$row._id', tasterId] };
  const before = await Tasting.findOneAndUpdate(
    {
      _id: tasting._id,
      tasters: { $elemMatch: { _id: tasterId, state: { $ne: 'declined' }, role: { $ne: 'host' } } },
      ...(byHost ? { $or: [{ status: { $ne: 'closed' } }, { tasters: { $elemMatch: { _id: tasterId, user: null } } }] } : {}),
    },
    [...sharesStay(them), ...(byHost ? [{ $set: { keptOut: keptOutWith(them) } }] : []), ...withoutTasters(them)],
    { updatePipeline: true },
  ).lean();
  if (!before) return null;
  const row = rowById(before.tasters, String(tasterId));
  if (row.user && LINK_STAGES.includes(before.status)) invitationCameToNothing(before, row.user);
  const theirs = before.wines.filter((wine) => String(wine.broughtBy) === String(row._id));
  const wines = before.status === 'planned' ? theirs.length : 0;
  return { tasting: before, row, detail: { taster: String(row._id), guest: !row.user, seat: row.state === 'joined', wines } };
}

// The accounts the host has taken out, with this one. Noted while the tasting
// still takes people in: being in its group would let them sit down again
// (services/tastingGroupSeat), also in a group it is put in later on. The write
// decides, as it lands.
function keptOutWith(them) {
  const before = { $ifNull: ['$keptOut', []] };
  const theirs = { $filter: { input: { $map: { input: { $filter: { input: '$tasters', as: 'row', cond: them } }, as: 'row', in: '$$row.user' } }, as: 'user', cond: { $gt: ['$$user', null] } } };
  return { $cond: [{ $in: ['$status', LINK_STAGES] }, { $setUnion: [before, theirs] }, before] };
}

/**
 * The host takes someone out of the tasting, with their scores and notes, and
 * before the start with a bottle they were going to bring; or somebody off the
 * waiting list. The seat they had goes to the first in line, by the rules every
 * seat that comes free goes by (services/tastingSeats). Once the results are out
 * nobody else's share of the cost moves for it (services/tastingCost.sharesStay).
 * A member of the tasting's group cannot come back through the group after that;
 * the host can invite them again.
 * Not a member who declined: their row is what keeps them from being invited
 * a second time, and they can still come in by the link. And no member once the
 * tasting is closed: it is then the record of their evening too, with what they
 * wrote, and leaving it is their own to do. A guest, who may have lost the page
 * that lets them, and somebody on paper, who never had one, the host still takes
 * out.
 * REST DELETE /api/tastings/:id/tasters/:tasterId and MCP update_tasting.
 */
async function removeTaster({ req, via }, id, tasterId) {
  const read = async () => {
    const loaded = await loadForHost(req.user.id, id);
    if (loaded.error) return loaded;
    const target = rowById(loaded.tasting.tasters, tasterId);
    if (!target) return REFUSE.changed();
    if (target.role === 'host') return invalid('The host cannot be removed; delete the tasting instead.');
    if (target.state === 'declined') return REFUSE.declinedStays();
    if (target.user && loaded.tasting.status === 'closed') return REFUSE.closed();
    return { tasting: loaded.tasting, target };
  };
  const found = await read();
  if (found.error) return found;
  const { tasting, target } = found;
  const gone = await pullTaster(tasting, target._id, { byHost: true });
  if (!gone) {
    // The guard said no: read once more and say which part of it.
    const again = await read();
    return again.error ? again : REFUSE.changed();
  }
  audit(req, 'tasting.taster.remove', gone.tasting, auditDetail(via, gone.detail));
  const { tasting: now } = await fillSeats(gone.tasting._id);
  if (now) return { tasting: now };
  // Out they are; only the seat could not be passed on, nor the tasting read for it.
  const left = await loadForHost(req.user.id, id);
  return left.error ? left : { tasting: left.tasting };
}

/**
 * Leave a tasting, taking one's own scores and notes along, and before the
 * start one's own bottle. For a guest this is also how they erase what we hold
 * about them. A seat that comes free goes to the first on the waiting list, and
 * the host is told (services/tastingNotify.notifyDropout). Whoever waits gives
 * up their place in the line the same way, and whoever is invited the
 * invitation. The host cannot leave. Nobody else's share of the cost moves for
 * it once the results are out (services/tastingCost.sharesStay).
 * REST DELETE /api/tastings/:id/me, DELETE /api/tasting-guest/:id/me and MCP
 * respond_to_tasting. → { left: true } | { error }
 */
async function leaveTasting({ req, via }, who, id) {
  const read = async () => {
    const loaded = await loadFor(who, id);
    if (!loaded.error && loaded.me.role === 'host') return invalid('The host cannot leave; delete the tasting instead.');
    return loaded;
  };
  const found = await read();
  if (found.error) return found;
  const { tasting, me } = found;
  const gone = await pullTaster(tasting, me._id);
  if (!gone) {
    // The guard said no: they are gone already, or the tasting is theirs to host now.
    const again = await read();
    return again.error ? again : REFUSE.changed();
  }
  audit(auditRequestOf(req, me), 'tasting.leave', gone.tasting, auditDetail(via, gone.detail));
  if (gone.detail.seat) notifyDropout(gone.tasting, gone.row, (await fillSeats(gone.tasting._id)).seated);
  return { left: true };
}

/**
 * Open or close the join link, or replace it (`reset`), which cuts off
 * whoever holds the old one but has not joined yet. It opens only while the
 * tasting is planned or running: once every wine is revealed a link lets
 * nobody in, and opening one is refused like joining by it.
 * REST PUT /api/tastings/:id/join-link and MCP update_tasting.
 * → { tasting } | { error }, with `already: true` where the same link let people
 * in, or none did, before, and `replaced: true` where another link is dead now.
 * Two calls that would each make a new link make one: the later is answered with
 * the first one's, `already: true`
 */
async function setJoinLink({ req, via }, id, { open, reset = false } = {}) {
  if (req.user.isDemo) return DEMO_REFUSAL();
  if (typeof open !== 'boolean') return invalid('open must be true or false');
  const loaded = await loadForHost(req.user.id, id);
  if (loaded.error) return loaded;
  const { tasting } = loaded;
  if (tasting.status === 'closed') return REFUSE.closed();
  if (open && !LINK_STAGES.includes(tasting.status)) return REFUSE.joinClosed();
  const $set = { joinOpen: open };
  if (open && (reset === true || !tasting.joinCode)) $set.joinCode = mintJoinCode();
  const updated = await Tasting.findOneAndUpdate(
    // The stage that was read: a reveal landing in between must not leave a link open behind it.
    // And the link that was read, where a new one takes its place.
    { _id: tasting._id, status: tasting.status, ...($set.joinCode ? { joinCode: tasting.joinCode ?? null } : {}) },
    { $set, $inc: { version: 1 } },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) {
    // Another call made a new link in the same moment, and its address was handed out: it is this one's too.
    const again = await loadForHost(req.user.id, id);
    if (again.error) return again;
    const made = linkAdmits(again.tasting) && again.tasting.joinCode !== tasting.joinCode;
    return open && made ? { tasting: again.tasting, already: true } : REFUSE.changed();
  }
  audit(req, 'tasting.join_link', updated, auditDetail(via, { open, reset: Boolean($set.joinCode) }));
  const already = !$set.joinCode && linkAdmits(tasting) === open;
  const replaced = Boolean($set.joinCode && tasting.joinCode);
  return { tasting: updated, ...(already ? { already: true } : {}), ...(replaced ? { replaced: true } : {}) };
}

/**
 * What someone holding a join link may know before they join: what the
 * tasting is called, who hosts it, when and where, whether there is a bottle to
 * bring, and what a yes gets them (tastingSeats.offerIn). Nothing about its
 * wines or its other tasters, nor how many wait.
 * GET /api/tasting-guest/invite/:code.
 * → { invite: { name, host, date, place, started, bring, offer } } | { error }
 */
async function peekJoinLink(code) {
  const tasting = await findByJoinCode(code);
  if (!tasting) return REFUSE.joinClosed();
  const names = await displayNames([tasting.host]);
  return {
    invite: {
      name: tasting.name,
      host: names.get(String(tasting.host)) || '',
      date: tasting.date,
      place: tasting.place,
      started: tasting.status !== 'planned',
      bring: Boolean(tasting.bring),
      offer: offerIn(tasting, { newcomer: true }),
    },
  };
}

/**
 * A member joins by link: no invitation needed, and an invitation they had
 * (or had declined) becomes a yes. Where every seat is taken it is a place on
 * the waiting list. REST POST /api/tastings/join and MCP respond_to_tasting.
 * → { tasting, waiting } | { error }, with `already: true` where they had joined,
 * or waited, before
 */
async function joinAsMember({ req, via }, code) {
  const tasting = await findByJoinCode(code);
  if (!tasting) return REFUSE.joinClosed();
  const userId = String(req.user.id);
  const mine = (t) => t.user && String(t.user) === userId;
  const row = tasting.tasters.find(mine);
  if (row && SAID_YES.includes(row.state)) return saidYes(tasting, row);
  // An invitation still to answer counts among the people already. A member
  // who declined does not, and needs room like a newcomer.
  const counted = Boolean(row) && row.state === 'invited';
  const place = await takePlace(tasting, row || { _id: new mongoose.Types.ObjectId(), user: userId, role: 'taster' }, {
    clauses: [
      admittedBy(tasting),
      ...(row ? [] : [{ 'tasters.user': { $ne: oid(userId) } }]),
      ...(counted ? [] : [roomFor(1)]),
    ],
    newcomer: !row,
  });
  if (!place) {
    // The guard said no: read once more and say which part of it. A second
    // tap that found the first one's place is in, like the first.
    const again = await findByJoinCode(code);
    if (!again) return REFUSE.joinClosed();
    const now = again.tasters.find(mine);
    if (now && SAID_YES.includes(now.state)) return saidYes(again, now);
    if (!counted && peopleIn(again) >= LIMITS.tasters) return REFUSE.full();
    return noPlaceRefusal(again, { newcomer: !now });
  }
  audit(req, 'tasting.join', place.tasting, auditDetail(via, { by: 'link', waiting: place.waiting }));
  return place.gone ? takenOut(code) : place;
}

/**
 * The answer to a yes by the link that was a place in the line for a moment
 * (tastingSeats.takePlace `gone`): the results came out, and the link lets
 * nobody in any more, or the host took them off it.
 */
const takenOut = async (code) => ((await findByJoinCode(code)) ? REFUSE.changed() : REFUSE.joinClosed());

/**
 * The Mongo clause for "this link still lets people in": the code as the
 * tasting holds it, not as it was sent, still open and in a stage that does. A
 * link replaced or shut between the read and the write must not let the old one
 * in, for an invitation there was as for a newcomer.
 */
const admittedBy = (tasting) => ({ status: { $in: LINK_STAGES }, joinOpen: true, joinCode: tasting.joinCode });

// Characters that draw nothing, but where one holds an emoji together: a name of
// them would be a row without a name, and one with some inside it a second
// person who looks like the first.
const UNSEEN = /(\p{Extended_Pictographic}[\p{Emoji_Modifier}\uFE0F\u200D]*)|\p{Default_Ignorable_Code_Point}/gu;
// A blank that is no space to a program: an empty Braille cell.
const BLANK = /\u2800/g;
const CAN_BE_SEEN = /[\p{L}\p{N}\p{P}\p{S}]/u;

/** A guest's name as it is kept: plain text that can be seen, single spaces. '' when there is none, or it is too long. */
function guestNameOf(raw) {
  const text = typeof raw === 'string' ? plainText(raw) || '' : '';
  const name = text.replace(UNSEEN, (all, emoji) => emoji || '').replace(BLANK, ' ').replace(/\s+/g, ' ').trim();
  return name.length <= LIMITS.guestName && CAN_BE_SEEN.test(name) ? name : '';
}

// Two guests called Anna at one table: the second is "Anna 2", so the tally
// can tell them apart.
function freeGuestName(tasting, name) {
  const taken = new Set(tasting.tasters.filter((t) => !t.user).map((t) => (t.guestName || '').toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let n = 2; n <= LIMITS.tasters + 1; n++) {
    const candidate = `${name.slice(0, LIMITS.guestName - String(n).length - 1)} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return name;
}

// How often a guest's join is tried again. Each miss is another guest who came
// in between the read and the write, or a seat that was taken or came free: the
// next pass counts and names anew.
const JOIN_ATTEMPTS = 4;

/**
 * Someone without an account joins by link, under the name they typed: a seat,
 * or a place on the waiting list where every one is taken. The key that makes
 * their browser this guest is returned here and never again, for either.
 * POST /api/tasting-guest/join.
 * → { tasting, waiting, tasterId, guestKey } | { error }
 */
async function joinAsGuest({ req }, code, rawName) {
  const name = guestNameOf(rawName);
  if (!name) return REFUSE.guestNameNeeded();
  // One round more than there are attempts: the last only says why there was no place.
  for (let attempt = 0; attempt <= JOIN_ATTEMPTS; attempt++) {
    const tasting = await findByJoinCode(code);
    if (!tasting) return REFUSE.joinClosed();
    const guests = tasting.tasters.filter((t) => !t.user).length;
    if (guests >= LIMITS.guests || offerIn(tasting, { newcomer: true }) === 'none') return REFUSE.full();
    if (attempt === JOIN_ATTEMPTS) break;
    const guestKey = mintGuestKey();
    const row = {
      _id: new mongoose.Types.ObjectId(), user: null, guestName: freeGuestName(tasting, name), guestKeyHash: hashGuestKey(guestKey), role: 'taster',
    };
    const place = await takePlace(tasting, row, { clauses: [admittedBy(tasting), roomForGuests(tasting, 1)], newcomer: true });
    if (place) {
      audit(auditRequestOf(req, { user: null }), 'tasting.guest.join', place.tasting, { via: 'guest', taster: String(row._id), waiting: place.waiting });
      // Their key opens nothing: they are asked to look again, not let in anew where the host has just taken them out.
      if (place.gone) return takenOut(code);
      return { ...place, tasterId: row._id, guestKey };
    }
  }
  return REFUSE.changed();
}

/**
 * A guest who has signed in since takes their seat along: the guest row
 * becomes the member's, with its scores and notes and the wines they brought,
 * and is no longer deleted with the guests. An invitation the member had not answered (or had
 * declined) gives way to it, and the helper's role the host gave that
 * invitation comes along; a seat they already score from does not give way.
 * A guest who waits for a seat keeps their place in the line, and one who also
 * waits with their account the earlier of the two places; nobody helps from
 * the line, so there the helper's role stays behind.
 * Not for a demo account. REST POST /api/tastings/:id/claim.
 * → { tasting } | { error }
 */
async function claimGuestSeat({ req, via }, id, guestKey) {
  if (req.user.isDemo) return DEMO_REFUSAL();
  const who = asGuest(guestKey);
  const loaded = who ? await loadFor(who, id) : REFUSE.notFound();
  if (loaded.error) return loaded;
  const { tasting, me: guest } = loaded;
  const uid = oid(req.user.id);
  const own = tasting.tasters.find((t) => t.user && String(t.user) === String(uid));
  // Said only to a key that still works: the guest's page reads from it that the seat has not moved (frontend TastingGuest).
  if (own && own.state === 'joined') return REFUSE.alreadyIn();

  // One update: the member's other row goes and the guest row becomes theirs
  // in the same step, so a claim that misses has taken nothing away. As an
  // aggregation pipeline, because it reads the rows it rewrites.
  const theirOtherRows = { $filter: { input: '$tasters', as: 'row', cond: { $eq: ['$$row.user', uid] } } };
  const wasHelper = { $in: ['helper', { $map: { input: theirOtherRows, as: 'row', in: '$$row.role' } }] };
  const waits = { $eq: ['$$row.state', 'waiting'] };
  const theirYeses = { $map: { input: { $filter: { input: theirOtherRows, as: 'row', cond: waits } }, as: 'row', in: '$$row.waitingSince' } };
  const updated = await Tasting.findOneAndUpdate(
    {
      _id: tasting._id,
      $and: [
        // The seat is still this guest's, and the member has none they score from.
        { tasters: { $elemMatch: { _id: guest._id, ...tasterMatch(who) } } },
        { tasters: { $not: { $elemMatch: { user: uid, state: 'joined' } } } },
      ],
    },
    [{
      $set: {
        version: { $add: ['$version', 1] },
        tasters: {
          $map: {
            input: { $filter: { input: '$tasters', as: 'row', cond: { $ne: ['$$row.user', uid] } } },
            as: 'row',
            in: {
              $cond: [
                { $eq: ['$$row._id', guest._id] },
                { $mergeObjects: ['$$row', {
                  user: uid,
                  guestName: null,
                  guestKeyHash: null,
                  role: { $cond: [{ $and: [wasHelper, { $not: [waits] }] }, 'helper', '$$row.role'] },
                  waitingSince: { $cond: [waits, { $min: { $concatArrays: [['$$row.waitingSince'], theirYeses] } }, '$$row.waitingSince'] },
                }] },
                '$$row',
              ],
            },
          },
        },
        // The member's from here on, like a wine they put in themselves: their
        // export says so, and their erasure takes what they said it cost.
        wines: {
          $map: {
            input: '$wines',
            as: 'wine',
            in: { $cond: [{ $eq: ['$$wine.broughtBy', guest._id] }, { $mergeObjects: ['$$wine', { addedBy: uid, byGuest: false }] }, '$$wine'] },
          },
        },
      },
    }],
    { returnDocument: 'after', updatePipeline: true },
  ).lean();
  if (!updated) return REFUSE.changed();
  audit(req, 'tasting.guest.claim', updated, auditDetail(via, { taster: String(guest._id) }));
  saidYesAfterAll(updated, uid);
  return { tasting: updated };
}

module.exports = {
  inviteMembers, memberIdsByUsername, respondToInvitation, setHelper, removeTaster, leaveTasting,
  setJoinLink, peekJoinLink, joinAsMember, joinAsGuest, claimGuestSeat,
  // How the guests are counted and named, for services/tastingPaperOps.
  roomForGuests, guestNameOf, freeGuestName,
  // The room there is, and the answer to a yes said before, for services/tastingGroupSeat.
  roomFor, saidYes,
};
