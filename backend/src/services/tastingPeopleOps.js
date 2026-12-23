/**
 * Who is in a tasting — the ONE implementation behind REST /api/tastings,
 * the guest router /api/tasting-guest and the MCP tasting tools: inviting
 * members, answering an invitation, the join link, guests, the helper, and
 * leaving or being removed.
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
const { stripHtml } = require('../utils/sanitize');
const { logAudit } = require('./audit');
const { LIMITS } = require('../config/tastings');
const { freezeResults } = require('./tastingOps');
const { notifyInvited } = require('./tastingNotify');
const { reserveInvitations, releaseInvitations } = require('./tastingInviteBudget');
const { withoutTasters } = require('./tastingBringers');
const {
  REFUSE, DEMO_REFUSAL, invalid, asMember, asGuest, hashGuestKey, mintGuestKey,
  tasterMatch, loadFor, loadForHost, rowById, auditDetail, auditRequestOf, LINK_STAGES, linkAdmits, JOIN_CODE, displayNames,
} = require('./tastingShared');

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const audit = (req, action, tasting, detail) => logAudit(req, action, { type: 'tasting', id: tasting._id }, detail);

// 22 characters, the shape services/tastingShared JOIN_CODE reads.
const mintJoinCode = () => crypto.randomBytes(16).toString('base64url');
/** The tasting a join link leads to while it lets people in (services/tastingShared.linkAdmits), or null. */
const findByJoinCode = (code) => (typeof code === 'string' && JOIN_CODE.test(code)
  ? Tasting.findOne({ joinCode: code, joinOpen: true, status: { $in: LINK_STAGES } }).lean()
  : null);

// A seat is a taster row that has not declined: joined, or invited and still
// to answer. The row of a member who declined stays as the record of their
// answer and takes no place at the table.
const seatsIn = (tasting) => (tasting.tasters || []).filter((t) => t.state !== 'declined').length;
// The Mongo clause for "`n` more seats fit", counted by the write itself, so
// the cap holds against a join that lands in the same moment.
const roomFor = (n) => ({
  $expr: {
    $lte: [
      { $size: { $filter: { input: '$tasters', as: 'row', cond: { $ne: ['$$row.state', 'declined'] } } } },
      LIMITS.tasters - n,
    ],
  },
});
/**
 * The clause for "`n` more guests fit": seats for them, and among the guests
 * nobody whose name was not read. Every guest has a name of their own, so there
 * are then no more of them than were counted, and the names the new ones were
 * given (freeGuestName) are free still. The number of rows would not tell: one
 * person leaving and another joining leaves as many.
 */
const roomForGuests = (tasting, n) => ({
  ...roomFor(n),
  tasters: { $not: { $elemMatch: { user: null, guestName: { $nin: tasting.tasters.filter((t) => !t.user).map((t) => t.guestName) } } } },
});
// Why nobody comes in any more, by invitation or by a seat of the group's: closed, or every wine revealed.
const pastJoining = (tasting) => (tasting.status === 'closed' ? REFUSE.closed() : REFUSE.notRunning());
// The Mongo clause for "this row is among the tasters, and has not declined".
const stillIn = (tasterId) => ({ $elemMatch: { _id: tasterId, state: { $ne: 'declined' } } });

/**
 * Invite members by id, while the tasting is planned or running: after that
 * nobody could accept. Each gets a notification and can accept or decline;
 * until they accept they see what the tasting is, not who else is coming.
 * One the host has taken out before is let in again by it (models/Tasting keptOut).
 * A member already in it, or one who declined, is skipped with the reason,
 * and so are those past what is left of the host's invitations for the day
 * (LIMITS.invitesPerDay, reason invites_spent); with none left it is refused.
 * The day's budget is taken before the invitations are written
 * (services/tastingInviteBudget) and given back when they do not land.
 * REST POST /api/tastings/:id/invitations and MCP update_tasting.
 * → { tasting, invited, skipped: [{ id, reason }] } | { error }
 */
async function inviteMembers({ req, via }, id, userIds) {
  if (req.user.isDemo) return DEMO_REFUSAL();
  if (!Array.isArray(userIds) || !userIds.length || userIds.length > LIMITS.tasters || !userIds.every(isValidId)) {
    return invalid('userIds must be a list of member ids');
  }
  const loaded = await loadForHost(req.user.id, id);
  if (loaded.error) return loaded;
  const { tasting } = loaded;
  if (!LINK_STAGES.includes(tasting.status)) return pastJoining(tasting);

  const wanted = [...new Set(userIds.map((u) => u.toLowerCase()))];
  const existing = new Map(tasting.tasters.filter((t) => t.user).map((t) => [String(t.user), t]));
  const known = new Set((await User.find({ _id: { $in: wanted } }).select('_id').lean()).map((u) => String(u._id)));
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
  const fits = seatsIn(tasting) + fresh.length <= LIMITS.tasters;
  try {
    if (fits) {
      updated = await Tasting.findOneAndUpdate(
        { _id: tasting._id, status: { $in: LINK_STAGES }, 'tasters.user': { $nin: fresh.map(oid) }, ...roomFor(fresh.length) },
        {
          $push: { tasters: { $each: fresh.map((user) => ({ user, role: 'taster', state: 'invited', invitedAt: now })) } },
          $pull: { keptOut: { $in: fresh.map(oid) } },
          $inc: { version: 1 },
        },
        { new: true },
      ).lean();
    }
  } finally {
    if (!updated) await releaseInvitations(req.user.id, granted.id);
  }
  if (!updated) return fits ? REFUSE.changed() : REFUSE.full();
  audit(req, 'tasting.invite', updated, auditDetail(via, { members: fresh.length }));
  notifyInvited(updated, fresh);
  return { tasting: updated, invited: fresh.length, skipped };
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
 * newcomer would read what the whole table entered. Declining takes the member
 * out of the tasting; the host can share the link if they change their mind.
 * REST POST /api/tastings/:id/respond and MCP respond_to_tasting.
 * → { tasting } | { declined: true } | { error }, with `already: true` where
 * the member had joined before
 */
async function respondToInvitation({ req, via }, id, accept) {
  if (typeof accept !== 'boolean') return invalid('accept must be true or false');
  const read = async () => {
    const loaded = await loadFor(asMember(req.user.id), id);
    if (loaded.error) return loaded;
    // A no from a member who has joined is a screen that is behind: leaving is its own action.
    if (loaded.me.state !== 'invited') return accept ? { tasting: loaded.tasting, already: true } : REFUSE.alreadyIn();
    if (accept && !LINK_STAGES.includes(loaded.tasting.status)) return pastJoining(loaded.tasting);
    return loaded;
  };
  const found = await read();
  if (found.error || found.already) return found;
  const { tasting, me } = found;
  const updated = await Tasting.findOneAndUpdate(
    // The stage too: a reveal that lands in between must not let them in behind it.
    { _id: tasting._id, ...(accept ? { status: { $in: LINK_STAGES } } : {}), tasters: { $elemMatch: { _id: me._id, state: 'invited' } } },
    {
      $set: { 'tasters.$.state': accept ? 'joined' : 'declined', 'tasters.$.joinedAt': accept ? new Date() : null },
      $inc: { version: 1 },
    },
    { new: true },
  ).lean();
  if (!updated) {
    // The guard said no: read once more and say which part of it. A second tap
    // that found the first one's yes is in, like the first.
    const again = await read();
    return again.error || again.already ? again : REFUSE.changed();
  }
  audit(req, accept ? 'tasting.accept' : 'tasting.decline', updated, auditDetail(via));
  return accept ? { tasting: updated } : { declined: true };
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
  }
  const $set = { 'tasters.$[old].role': 'taster' };
  const arrayFilters = [{ 'old.role': 'helper', ...(target ? { 'old._id': { $ne: target._id } } : {}) }];
  if (target) {
    $set['tasters.$[next].role'] = 'helper';
    arrayFilters.push({ 'next._id': target._id });
  }
  const updated = await Tasting.findOneAndUpdate(
    // The one chosen is still in it when the role is written, not only when the list was read.
    { _id: tasting._id, status: 'planned', ...(target ? { tasters: stillIn(target._id) } : {}) },
    { $set, $inc: { version: 1 } },
    { new: true, arrayFilters },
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
async function pullTaster(tasting, tasterId, { keepOut = false } = {}) {
  await freezeResults(tasting);
  const them = { $eq: ['$$row._id', tasterId] };
  const [without] = withoutTasters(them);
  return Tasting.findOneAndUpdate(
    { _id: tasting._id, tasters: { $elemMatch: { _id: tasterId, state: { $ne: 'declined' }, role: { $ne: 'host' } } } },
    [keepOut ? { $set: { ...without.$set, keptOut: keptOutWith(them) } } : without],
    { new: true },
  ).lean();
}
// The accounts the host has taken out, with this one. Noted only where being in
// the group would let them sit down again (services/tastingGroupSeat): the
// tasting has one, and still takes people in. The write decides, as it lands.
function keptOutWith(them) {
  const before = { $ifNull: ['$keptOut', []] };
  const theirs = { $filter: { input: { $map: { input: { $filter: { input: '$tasters', as: 'row', cond: them } }, as: 'row', in: '$$row.user' } }, as: 'user', cond: { $gt: ['$$user', null] } } };
  const couldComeBack = { $and: [{ $in: ['$status', LINK_STAGES] }, { $gt: ['$group', null] }] };
  return { $cond: [couldComeBack, { $setUnion: [before, theirs] }, before] };
}

/**
 * The host takes someone out of the tasting, with their scores and notes, and
 * before the start with a bottle they were going to bring. A member of the
 * tasting's group cannot take a seat through the group after that; the host can
 * invite them again.
 * Not a member who declined: their row is what keeps them from being invited
 * a second time, and they can still come in by the link.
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
    return { tasting: loaded.tasting, target };
  };
  const found = await read();
  if (found.error) return found;
  const { tasting, target } = found;
  const updated = await pullTaster(tasting, target._id, { keepOut: true });
  if (!updated) {
    // The guard said no: read once more and say which part of it.
    const again = await read();
    return again.error ? again : REFUSE.changed();
  }
  audit(req, 'tasting.taster.remove', updated, auditDetail(via, { taster: String(target._id), guest: !target.user }));
  return { tasting: updated };
}

/**
 * Leave a tasting, taking one's own scores and notes along, and before the
 * start one's own bottle. For a guest this is also how they erase what we hold
 * about them. The host cannot leave.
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
  const updated = await pullTaster(tasting, me._id);
  if (!updated) {
    // The guard said no: they are gone already, or the tasting is theirs to host now.
    const again = await read();
    return again.error ? again : REFUSE.changed();
  }
  audit(auditRequestOf(req, me), 'tasting.leave', updated, auditDetail(via, { taster: String(me._id), guest: !me.user }));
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
    { new: true },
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
 * tasting is called, who hosts it, when and where, and whether there is a
 * bottle to bring. Nothing about its wines or its other tasters.
 * GET /api/tasting-guest/invite/:code.
 * → { invite: { name, host, date, place, started, bring } } | { error }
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
    },
  };
}

/**
 * A member joins by link: no invitation needed, and an invitation they had
 * (or had declined) becomes a seat. REST POST /api/tastings/join and MCP
 * respond_to_tasting. → { tasting } | { error }, with `already: true` where they
 * had joined before
 */
async function joinAsMember({ req, via }, code) {
  const tasting = await findByJoinCode(code);
  if (!tasting) return REFUSE.joinClosed();
  const userId = String(req.user.id);
  const mine = (t) => t.user && String(t.user) === userId;
  const row = tasting.tasters.find(mine);
  if (row && row.state === 'joined') return { tasting, already: true };
  const now = new Date();
  // The link as the tasting holds it, not as it was sent, still open and in a
  // stage that lets people in: a link replaced or shut between the read and
  // this write must not let the old one in, for a seat that was waiting as
  // for a new one.
  const admitted = { _id: tasting._id, status: { $in: LINK_STAGES }, joinOpen: true, joinCode: tasting.joinCode };
  // An invitation still to answer holds its seat already. A member who
  // declined holds none, and takes one like a newcomer.
  const updated = row
    ? await Tasting.findOneAndUpdate(
      { ...admitted, tasters: { $elemMatch: { _id: row._id, state: row.state } }, ...(row.state === 'declined' ? roomFor(1) : {}) },
      { $set: { 'tasters.$.state': 'joined', 'tasters.$.joinedAt': now }, $inc: { version: 1 } },
      { new: true },
    ).lean()
    : await Tasting.findOneAndUpdate(
      { ...admitted, 'tasters.user': { $ne: oid(userId) }, ...roomFor(1) },
      { $push: { tasters: { user: userId, role: 'taster', state: 'joined', joinedAt: now } }, $inc: { version: 1 } },
      { new: true },
    ).lean();
  if (!updated) {
    // The guard said no: read once more and say which part of it. A second
    // tap that found the first one's seat is in, like the first.
    const again = await findByJoinCode(code);
    if (!again) return REFUSE.joinClosed();
    const seat = again.tasters.find(mine);
    if (seat && seat.state === 'joined') return { tasting: again, already: true };
    const needsSeat = !seat || seat.state === 'declined';
    return needsSeat && seatsIn(again) >= LIMITS.tasters ? REFUSE.full() : REFUSE.changed();
  }
  audit(req, 'tasting.join', updated, auditDetail(via, { by: 'link' }));
  return { tasting: updated };
}

/** A guest's name as it is kept: plain text, single spaces. '' when there is none, or it is too long. */
function guestNameOf(raw) {
  const name = typeof raw === 'string' ? stripHtml(raw).trim().replace(/\s+/g, ' ') : '';
  return name.length <= LIMITS.guestName ? name : '';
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

/**
 * Someone without an account joins by link, under the name they typed. The
 * key that makes their browser this guest is returned here and never again.
 * POST /api/tasting-guest/join. → { tasting, tasterId, guestKey } | { error }
 */
async function joinAsGuest({ req }, code, rawName) {
  const name = guestNameOf(rawName);
  if (!name) return REFUSE.guestNameNeeded();
  // Twice at most: a guest who joins between the read and the write makes the
  // guarded push miss, and the second pass counts and names again.
  for (let attempt = 0; attempt < 2; attempt++) {
    const tasting = await findByJoinCode(code);
    if (!tasting) return REFUSE.joinClosed();
    const guests = tasting.tasters.filter((t) => !t.user).length;
    if (guests >= LIMITS.guests || seatsIn(tasting) >= LIMITS.tasters) return REFUSE.full();
    const guestKey = mintGuestKey();
    const tasterId = new mongoose.Types.ObjectId();
    const updated = await Tasting.findOneAndUpdate(
      // The code as the tasting holds it, not as it was sent: a link replaced
      // between the read and this write must not let the old one in.
      { _id: tasting._id, status: { $in: LINK_STAGES }, joinOpen: true, joinCode: tasting.joinCode, ...roomForGuests(tasting, 1) },
      {
        $push: {
          tasters: {
            _id: tasterId, user: null, guestName: freeGuestName(tasting, name), guestKeyHash: hashGuestKey(guestKey),
            role: 'taster', state: 'joined', joinedAt: new Date(),
          },
        },
        $inc: { version: 1 },
      },
      { new: true },
    ).lean();
    if (updated) {
      audit(auditRequestOf(req, { user: null }), 'tasting.guest.join', updated, { via: 'guest', taster: String(tasterId) });
      return { tasting: updated, tasterId, guestKey };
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
                { $mergeObjects: ['$$row', { user: uid, guestName: null, guestKeyHash: null, role: { $cond: [wasHelper, 'helper', '$$row.role'] } }] },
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
    { new: true },
  ).lean();
  if (!updated) return REFUSE.changed();
  audit(req, 'tasting.guest.claim', updated, auditDetail(via, { taster: String(guest._id) }));
  return { tasting: updated };
}

module.exports = {
  inviteMembers, memberIdsByUsername, respondToInvitation, setHelper, removeTaster, leaveTasting,
  setJoinLink, peekJoinLink, joinAsMember, joinAsGuest, claimGuestSeat,
  // How a seat is counted and a guest is named, for services/tastingPaperOps and tastingGroupSeat.
  seatsIn, roomFor, roomForGuests, guestNameOf, freeGuestName, pastJoining,
};
