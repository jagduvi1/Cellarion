/**
 * Tasting groups — the ONE implementation behind REST /api/tasting-groups and
 * the MCP group tools: members who meet again and again, one of whom organises
 * the group.
 *
 * A group (models/TastingGroup) is a name and who is in it. Its evenings are the
 * tastings that name it (models/Tasting `group`), and any member starts the next
 * one (seedFrom and reserveSend below, called by services/tastingOps.
 * createTasting). Being in a group opens no tasting and changes none: whoever
 * comes to one says so for it (services/tastingGroupSeat), and leaving the group, being
 * removed from it or deleting it leaves every seat, score and result as it is.
 *
 * Nobody is in a group before they said yes themselves. One who said no is not
 * asked again until their row is deleted (services/tastingGroupRetention); they
 * can still change their mind. One who left, or was taken out, is remembered as
 * long (`former`), so that the organiser is not offered them again; asked for by
 * name they can be invited. What a member may see is services/
 * tastingGroupView, what an erased account leaves services/tastingGroupErasure.
 *
 * Functions take { req, via } first and return { group } (lean, as stored) with
 * whatever else they say, or { error }. Where what was asked for was so before,
 * nothing is written and the answer says `already: true`. An audit row holds
 * counts and the ids of rows and tastings, never a name and never an account id.
 */
const mongoose = require('mongoose');
const TastingGroup = require('../models/TastingGroup');
const Tasting = require('../models/Tasting');
const User = require('../models/User');
const { isValidId } = require('../utils/validation');
const { plainText } = require('../utils/plainText');
const { logAudit, logger } = require('./audit');
const { LIMITS, GROUP, COPIED_SETTINGS, HOSTS_OWN_SETTINGS, showsPrices } = require('../config/tastings');
const { notifyGroupInvited } = require('./tastingNotify');
const { hiddenFrom } = require('./tastingNames');
const { reserveInvitations, releaseInvitations } = require('./tastingInviteBudget');
const {
  REFUSE, DEMO_REFUSAL, invalid, inviteRefusal, loadForHost, loadGroupFor, loadJoinedGroup, loadGroupForOwner, memberIn, rowById, cutTo, nextTastingName, auditDetail,
} = require('./tastingShared');

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const sameId = (a, b) => String(a) === String(b);
const audit = (req, action, group, detail) => logAudit(req, action, { type: 'tasting_group', id: group._id }, detail);
const auditTasting = (req, action, tasting, detail) => logAudit(req, action, { type: 'tasting', id: tasting._id }, detail);

function parseName(raw) {
  const name = typeof raw === 'string' ? plainText(raw, LIMITS.groupName) : '';
  if (name === null) return invalid(`Group name too long (max ${LIMITS.groupName} characters)`);
  if (!name) return invalid('A group needs a name');
  return { name };
}

/**
 * Of these accounts, the ones that can be in a group: they exist, and none of
 * them is a demo account. None at all while only the super admin has tastings.
 * → Set of ids
 */
async function canBeMembers(userIds) {
  if (!userIds.length || inviteRefusal()) return new Set();
  const users = await User.find({ _id: { $in: userIds }, isDemo: { $ne: true } }).select('_id').lean();
  return new Set(users.map((user) => String(user._id)));
}

/**
 * Take the invitations to these members out of what is left of the organiser's
 * day (services/tastingInviteBudget: one budget for tastings and groups).
 * → { granted, spent (ids past it), giveBack } or null when none is left
 */
async function withinTheDay(organiser, members, now) {
  if (!members.length) return { granted: [], spent: [], giveBack: async () => {} };
  const taken = await reserveInvitations(organiser, members.length, now);
  return taken && {
    granted: members.slice(0, taken.members),
    spent: members.slice(taken.members),
    giveBack: () => releaseInvitations(organiser, taken.id),
  };
}
// A write that asks for the organiser missed: read once more and say why.
const whyMissed = async (userId, id) => {
  const again = await loadGroupForOwner(userId, id);
  return again.error ? again : REFUSE.groupChanged();
};
const invitedRows = (userIds, now) => userIds.map((user) => ({ user, state: 'invited', invitedAt: now }));
// What a member's going leaves in the group: that they were in it, for a while.
const remembered = (user) => ({ former: { $each: [{ user, leftAt: new Date() }], $slice: -GROUP.former } });
/** How many groups this member organises. */
const organisedBy = (user) => TastingGroup.countDocuments({ owner: user });

// What follows a change of the group that has landed: the tastings that show it.
// Failing is no failure of the change; a group that is gone reads as none, and
// a name is read each time. Nothing about the tastings themselves changed, so
// the time of their last change stays: a tasting with guests that everybody
// forgot is closed by it (services/tastingRetentionJob).
async function tellItsTastings(group, filter, update) {
  try {
    const { modifiedCount } = await Tasting.updateMany({ group: group._id, ...filter }, update, { timestamps: false });
    return modifiedCount;
  } catch (err) {
    logger.warn({ err, group: String(group._id) }, 'the tastings of a group were not told that it changed');
    return 0;
  }
}

/**
 * Make a group, organised by the member. `fromTasting` makes it of a tasting
 * they host: every member who has joined that one is invited, the tasting is
 * the group's first entry, and the group is called what the tasting is unless
 * `name` says otherwise. The guests are not in it, and nothing is kept about
 * them. Without it the group holds the organiser alone.
 *
 * A tasting belongs to one group: the group is written first and linked in one
 * guarded update, and one whose link misses is deleted again before anybody is
 * told of it. So is one that would be more than a member may organise, counted
 * once it is there: of two made in the same moment each sees the other.
 * REST POST /api/tasting-groups and MCP save_tasting_group.
 * → { group, invited, skipped: [{ id, reason }] } | { error }
 */
async function createGroup({ req, via }, { name, fromTasting } = {}) {
  if (req.user.isDemo) return DEMO_REFUSAL();
  const me = oid(req.user.id);
  let tasting = null;
  if (fromTasting !== undefined && fromTasting !== null) {
    const loaded = await loadForHost(req.user.id, fromTasting);
    if (loaded.error) return loaded;
    ({ tasting } = loaded);
    if (tasting.group && await TastingGroup.exists({ _id: tasting.group })) return REFUSE.groupChanged();
  }
  const parsed = parseName(tasting && (name === undefined || name === null) ? cutTo(tasting.name, LIMITS.groupName) : name);
  if (parsed.error) return parsed;
  if (await organisedBy(me) >= LIMITS.groupsPerOwner) return REFUSE.tooManyGroups();

  const atTheTable = (tasting ? tasting.tasters : [])
    .filter((taster) => taster.user && taster.state === 'joined' && !sameId(taster.user, me)).map((taster) => String(taster.user));
  const possible = await canBeMembers(atTheTable);
  const wanted = atTheTable.filter((id) => possible.has(id));
  const now = new Date();
  // The organiser has a row of their own.
  const room = LIMITS.groupMembers - 1;
  const day = await withinTheDay(req.user.id, wanted.slice(0, room), now);
  if (!day) return REFUSE.groupInvitesSpent();

  const row = {
    _id: new mongoose.Types.ObjectId(),
    name: parsed.name,
    owner: me,
    members: [{ user: me, state: 'joined', joinedAt: now }, ...invitedRows(day.granted, now)],
  };
  let group = null;
  let oneTooMany = false;
  try {
    const made = await TastingGroup.create(row);
    oneTooMany = await organisedBy(me) > LIMITS.groupsPerOwner;
    const linked = !oneTooMany && (!tasting || await Tasting.findOneAndUpdate(
      { _id: tasting._id, host: me, group: tasting.group ?? null },
      { $set: { group: row._id }, $inc: { version: 1 } },
    ).lean());
    if (linked) group = made.toObject();
  } finally {
    if (!group) {
      await TastingGroup.deleteOne({ _id: row._id });
      await day.giveBack();
    }
  }
  if (!group) return oneTooMany ? REFUSE.tooManyGroups() : REFUSE.groupChanged();
  audit(req, 'tasting.group.create', group, auditDetail(via, { members: day.granted.length, fromTasting: tasting ? String(tasting._id) : null }));
  notifyGroupInvited(group, day.granted);
  return {
    group,
    invited: day.granted.length,
    skipped: [...day.spent.map((id) => ({ id, reason: 'invites_spent' })), ...wanted.slice(room).map((id) => ({ id, reason: 'full' }))],
  };
}

/**
 * Give the group another name. The screens of its tastings that are not closed
 * show it by themselves. REST PATCH /api/tasting-groups/:id and MCP
 * save_tasting_group. → { group } | { error }, with `already: true` where that
 * was its name
 */
async function renameGroup({ req, via }, id, { name } = {}) {
  if (req.user.isDemo) return DEMO_REFUSAL();
  const loaded = await loadGroupForOwner(req.user.id, id);
  if (loaded.error) return loaded;
  const parsed = parseName(name);
  if (parsed.error) return parsed;
  if (parsed.name === loaded.group.name) return { group: loaded.group, already: true };
  const group = await TastingGroup.findOneAndUpdate({ _id: loaded.group._id, owner: oid(req.user.id) }, { $set: { name: parsed.name } }, { returnDocument: 'after' }).lean();
  if (!group) return whyMissed(req.user.id, id);
  await tellItsTastings(group, { status: { $ne: 'closed' } }, { $inc: { version: 1 } });
  audit(req, 'tasting.group.update', group, auditDetail(via, { fields: ['name'] }));
  return { group };
}

/**
 * Delete a group for everyone in it. Its tastings stay as they are, each with
 * its own people and results, and belong to no group from then on.
 * REST DELETE /api/tasting-groups/:id and MCP save_tasting_group (delete: true,
 * confirm: true). → { deleted: true } | { error }
 */
async function deleteGroup({ req, via }, id) {
  if (req.user.isDemo) return DEMO_REFUSAL();
  const loaded = await loadGroupForOwner(req.user.id, id);
  if (loaded.error) return loaded;
  const gone = await TastingGroup.findOneAndDelete({ _id: loaded.group._id, owner: oid(req.user.id) }).lean();
  if (!gone) return whyMissed(req.user.id, id);
  const tastings = await tellItsTastings(gone, {}, { $set: { group: null }, $inc: { version: 1 } });
  audit(req, 'tasting.group.delete', gone, auditDetail(via, { members: gone.members.length, tastings }));
  return { deleted: true };
}

/**
 * Invite members by id. Each gets a notification (one a day, however often they
 * are asked: services/tastingNotify) and is in the group once they accept, one
 * who had left it like anybody. A member already in it or invited, one who
 * declined, the organiser themselves and an account that cannot be in a group
 * are skipped with the reason, and so are those past what is left of the
 * organiser's invitations for the day (reason invites_spent); with none left it
 * is refused. An id is nobody's (not_found) also where the organiser may not know
 * whose it is (tastingNames.hiddenFrom), but for the ones in `byUsername`, whom
 * they named by their username.
 * REST POST /api/tasting-groups/:id/invitations and MCP save_tasting_group.
 * → { group, invited, skipped: [{ id, reason }] } | { error }
 */
async function inviteToGroup({ req, via }, id, userIds, { byUsername = [] } = {}) {
  if (req.user.isDemo) return DEMO_REFUSAL();
  if (!Array.isArray(userIds) || !userIds.length || userIds.length > LIMITS.groupMembers || !userIds.every(isValidId)) {
    return invalid('userIds must be a list of member ids');
  }
  const loaded = await loadGroupForOwner(req.user.id, id);
  if (loaded.error) return loaded;
  const { group } = loaded;
  const refused = inviteRefusal();
  if (refused) return refused;

  const wanted = [...new Set(userIds.map((userId) => userId.toLowerCase()))];
  const possible = await canBeMembers(wanted);
  for (const userId of await hiddenFrom(req.user.id, wanted.filter((one) => !byUsername.includes(one) && !memberIn(group, one)))) possible.delete(userId);
  const whyNot = (userId) => {
    if (sameId(userId, req.user.id)) return 'self';
    if (!possible.has(userId)) return 'not_found';
    const row = memberIn(group, userId);
    if (!row) return null;
    return row.state === 'declined' ? 'declined' : 'already_in';
  };
  const skipped = wanted.filter(whyNot).map((userId) => ({ id: userId, reason: whyNot(userId) }));
  const fresh = wanted.filter((userId) => !whyNot(userId));
  if (!fresh.length) return { group, invited: 0, skipped };
  const now = new Date();
  const day = await withinTheDay(req.user.id, fresh, now);
  if (!day) return REFUSE.groupInvitesSpent();

  let updated = null;
  const fits = group.members.length + day.granted.length <= LIMITS.groupMembers;
  try {
    if (fits) {
      updated = await TastingGroup.findOneAndUpdate(
        {
          _id: group._id,
          owner: oid(req.user.id),
          $and: [
            { 'members.user': { $nin: day.granted.map(oid) } },
            // Room for all of them, counted by the write.
            { [`members.${LIMITS.groupMembers - day.granted.length}`]: { $exists: false } },
          ],
        },
        { $push: { members: { $each: invitedRows(day.granted, now) } }, $pull: { former: { user: { $in: day.granted.map(oid) } } } },
        { returnDocument: 'after' },
      ).lean();
    }
  } finally {
    if (!updated) await day.giveBack();
  }
  if (!updated) return fits ? whyMissed(req.user.id, id) : REFUSE.groupFull();
  audit(req, 'tasting.group.invite', updated, auditDetail(via, { members: day.granted.length }));
  notifyGroupInvited(updated, day.granted);
  return { group: updated, invited: day.granted.length, skipped: [...skipped, ...day.spent.map((userId) => ({ id: userId, reason: 'invites_spent' }))] };
}

/**
 * Accept or decline an invitation to a group. One who declined can still accept
 * for as long as their row is there; the organiser cannot ask them again until
 * it is not. REST POST /api/tasting-groups/:id/respond and MCP
 * respond_to_tasting_group.
 * → { group } | { declined: true } | { error }, with `already: true` where that
 * was their answer before
 */
async function respondToGroupInvitation({ req, via }, id, accept) {
  if (req.user.isDemo) return DEMO_REFUSAL();
  if (typeof accept !== 'boolean') return invalid('accept must be true or false');
  const loaded = await loadGroupFor(req.user.id, id);
  if (loaded.error) return loaded;
  const { group, me } = loaded;
  if (me.state === 'joined') return accept ? { group, already: true } : invalid('You are in this group: leave it instead.');
  if (me.state === 'declined' && !accept) return { declined: true, already: true };
  const now = new Date();
  const updated = await TastingGroup.findOneAndUpdate(
    { _id: group._id, members: { $elemMatch: { _id: me._id, state: { $in: accept ? ['invited', 'declined'] : ['invited'] } } } },
    { $set: accept ? { 'members.$.state': 'joined', 'members.$.joinedAt': now, 'members.$.declinedAt': null } : { 'members.$.state': 'declined', 'members.$.declinedAt': now } },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) {
    // Two taps in one moment, or the invitation was withdrawn: read once more and say which.
    const again = await loadGroupFor(req.user.id, id);
    if (again.error) return again;
    if (accept && again.me.state === 'joined') return { group: again.group, already: true };
    return !accept && again.me.state === 'declined' ? { declined: true, already: true } : REFUSE.groupChanged();
  }
  audit(req, accept ? 'tasting.group.accept' : 'tasting.group.decline', updated, auditDetail(via, { member: String(me._id) }));
  return accept ? { group: updated } : { declined: true };
}

/**
 * The organiser takes a member out of the group, or an invitation back: the one
 * of the two it was when it was read. Not the row of one who declined: it keeps
 * them from being asked again. The tastings they were in, or are invited to, are
 * not changed.
 * REST DELETE /api/tasting-groups/:id/members/:memberId and MCP
 * save_tasting_group. → { group } | { error }
 */
async function removeGroupMember({ req, via }, id, memberId) {
  if (req.user.isDemo) return DEMO_REFUSAL();
  const read = async () => {
    const loaded = await loadGroupForOwner(req.user.id, id);
    if (loaded.error) return loaded;
    const target = rowById(loaded.group.members, memberId);
    if (!target) return REFUSE.groupChanged();
    if (sameId(target.user, loaded.group.owner)) return invalid('The organiser cannot be removed: hand the group on first, or delete it.');
    if (target.state === 'declined') return invalid('This member said no. They stay on the list for a while, so they are not asked again, and are then deleted by themselves.');
    return { group: loaded.group, target };
  };
  const found = await read();
  if (found.error) return found;
  const { group, target } = found;
  const updated = await TastingGroup.findOneAndUpdate(
    {
      _id: group._id,
      owner: oid(req.user.id),
      members: { $elemMatch: { _id: target._id, user: { $ne: oid(req.user.id) }, state: target.state } },
    },
    { $pull: { members: { _id: target._id } }, ...(target.state === 'joined' ? { $push: remembered(target.user) } : {}) },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) {
    // The guard said no: read once more and say which part of it.
    const again = await read();
    return again.error ? again : REFUSE.groupChanged();
  }
  audit(req, 'tasting.group.member.remove', updated, auditDetail(via, { member: String(target._id) }));
  return { group: updated };
}

/**
 * Leave a group. The member's name is in it no more, and in none of its tables;
 * the tastings they were in stay theirs. The organiser hands the group on or
 * deletes it first. REST DELETE /api/tasting-groups/:id/me and MCP
 * respond_to_tasting_group. → { left: true } | { error }
 */
async function leaveGroup({ req, via }, id) {
  if (req.user.isDemo) return DEMO_REFUSAL();
  const read = async () => {
    const loaded = await loadGroupFor(req.user.id, id);
    if (loaded.error) return loaded;
    if (loaded.me.state !== 'joined') return invalid('You have not joined this group: decline the invitation instead.');
    if (sameId(loaded.group.owner, req.user.id)) return invalid('The organiser cannot leave the group: hand it on or delete it.');
    return loaded;
  };
  const found = await read();
  if (found.error) return found;
  const { group, me } = found;
  const updated = await TastingGroup.findOneAndUpdate(
    { _id: group._id, owner: { $ne: me.user }, members: { $elemMatch: { _id: me._id, state: 'joined' } } },
    { $pull: { members: { _id: me._id } }, $push: remembered(me.user) },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) {
    // They are out already, or the group was handed to them in the same moment.
    const again = await read();
    return again.error ? again : REFUSE.groupChanged();
  }
  audit(req, 'tasting.group.leave', updated, auditDetail(via, { member: String(me._id) }));
  return { left: true };
}

/**
 * Hand the group to another member who has joined. The former organiser stays a
 * member like the others, and cannot take it back. Not to one who organises as
 * many groups as a member can already. One update, so two at once leave one
 * organiser. REST PUT /api/tasting-groups/:id/owner and MCP
 * save_tasting_group. → { group } | { error }, with `already: true` where it is
 * the asker's own row
 */
async function handOverGroup({ req, via }, id, memberId) {
  if (req.user.isDemo) return DEMO_REFUSAL();
  const loaded = await loadGroupForOwner(req.user.id, id);
  if (loaded.error) return loaded;
  const { group, me } = loaded;
  const target = rowById(group.members, memberId);
  if (!target) return REFUSE.groupChanged();
  if (sameId(target._id, me._id)) return { group, already: true };
  if (target.state !== 'joined') return invalid('Only a member who has joined the group can organise it.');
  if (await organisedBy(target.user) >= LIMITS.groupsPerOwner) return REFUSE.organiserFull();
  const updated = await TastingGroup.findOneAndUpdate(
    { _id: group._id, owner: me.user, members: { $elemMatch: { _id: target._id, user: target.user, state: 'joined' } } },
    { $set: { owner: target.user } },
    { returnDocument: 'after' },
  ).lean();
  // Handed on already, or the one chosen has just left.
  if (!updated) return whyMissed(req.user.id, id);
  audit(req, 'tasting.group.owner', updated, auditDetail(via, { member: String(target._id) }));
  return { group: updated };
}

/**
 * The organiser takes a tasting out of the group, whoever hosts it. The tasting
 * itself stays as it is, the time of its last change included; only its host can
 * put it back.
 * REST DELETE /api/tasting-groups/:id/tastings/:tastingId and MCP
 * save_tasting_group. → { group } | { error }
 */
async function removeTastingFromGroup({ req, via }, id, tastingId) {
  if (req.user.isDemo) return DEMO_REFUSAL();
  const loaded = await loadGroupForOwner(req.user.id, id);
  if (loaded.error) return loaded;
  const { group } = loaded;
  // One that is in no group, in another one, or not there at all: the same answer.
  const updated = isValidId(tastingId)
    ? await Tasting.findOneAndUpdate({ _id: tastingId, group: group._id }, { $set: { group: null }, $inc: { version: 1 } }, { returnDocument: 'after', timestamps: false }).lean()
    : null;
  if (!updated) return REFUSE.notFound();
  audit(req, 'tasting.group.tasting.remove', group, auditDetail(via, { tasting: String(updated._id) }));
  return { group };
}

/**
 * The host puts a tasting of theirs in a group they are in, at whatever stage it
 * is, or with null takes it out of the one it is in. Nobody is invited by it: a
 * member of the group comes in by themselves (services/tastingGroupSeat), to a
 * seat or to the waiting list.
 * REST PUT /api/tastings/:id/group and MCP update_tasting.
 * → { tasting } | { error }, with `already: true` where it was there before
 */
async function setTastingGroup({ req, via }, id, groupId) {
  if (groupId === undefined) return invalid('group must be the id of a group, or null');
  const loaded = await loadForHost(req.user.id, id);
  if (loaded.error) return loaded;
  const { tasting } = loaded;
  let next = null;
  if (groupId !== null) {
    const found = await loadJoinedGroup(req.user.id, groupId);
    if (found.error) return found;
    next = found.group._id;
  }
  if (sameId(tasting.group ?? null, next)) return { tasting, already: true };
  const updated = await Tasting.findOneAndUpdate(
    { _id: tasting._id, host: oid(req.user.id), group: tasting.group ?? null },
    { $set: { group: next }, $inc: { version: 1 } },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) {
    const again = await loadForHost(req.user.id, id);
    if (again.error) return again;
    return sameId(again.tasting.group ?? null, next) ? { tasting: again.tasting, already: true } : REFUSE.changed();
  }
  auditTasting(req, 'tasting.group.set', updated, auditDetail(via, { filed: Boolean(next) }));
  return { tasting: updated };
}

// ── The next evening ────────────────────────────────────────────────────────

// Did this member choose the settings of that tasting: do they host it, and not only since an account was erased?
const choseIt = (tasting, userId) => sameId(tasting.host, userId) && !tasting.hostInherited;
/** What is copied of a tasting for this member: of another host's nothing that is that host's own (config/tastings HOSTS_OWN_SETTINGS). */
function pickSettings(tasting, userId) {
  const mine = choseIt(tasting, userId);
  const copied = {
    ...tasting,
    guessFields: (tasting.guessFields || []).filter(({ field }) => mine || field !== 'price').map(({ field, points }) => ({ field, points })),
    currency: mine || showsPrices(tasting) ? tasting.currency : null,
  };
  return Object.fromEntries(COPIED_SETTINGS
    .filter((key) => copied[key] !== undefined && copied[key] !== null && (mine || !HOSTS_OWN_SETTINGS.includes(key)))
    .map((key) => [key, copied[key]]));
}

/**
 * What a tasting starts with that is made from another one: how that one runs
 * (config/tastings COPIED_SETTINGS), never its wines, date, place, theme,
 * people or cost, nor that there is one; and that prices are shown or guessed,
 * and how many seats there are, only where this member chose it. Everybody of the group is invited however
 * few the seats are: an invitation holds none.
 * `copyFrom` names it: a tasting the member hosts, or with `group` one of that
 * group. With a group alone it is the group's newest; a group without a tasting
 * copies nothing. For services/tastingOps.createTasting, which checks the
 * settings as if the host had sent them.
 * → { group (or null), copied (or null), name (or null) } | { error }
 */
async function seedFrom(userId, { group: groupId, copyFrom } = {}) {
  let group = null;
  if (groupId !== undefined && groupId !== null) {
    const loaded = await loadJoinedGroup(userId, groupId);
    if (loaded.error) return loaded;
    ({ group } = loaded);
  }
  const fields = ['host', 'hostInherited', ...COPIED_SETTINGS].join(' ');
  let source = null;
  if (copyFrom !== undefined && copyFrom !== null) {
    source = isValidId(copyFrom)
      ? await Tasting.findOne({ _id: copyFrom, $or: [{ host: oid(userId) }, ...(group ? [{ group: group._id }] : [])] }).select(fields).lean()
      : null;
    if (!source) return REFUSE.notFound();
  } else if (group) {
    source = await Tasting.findOne({ group: group._id }).sort({ createdAt: -1 }).select(fields).lean();
  }
  return {
    group,
    copied: source ? pickSettings(source, userId) : null,
    name: group ? nextTastingName(group, await Tasting.countDocuments({ group: group._id })) : null,
  };
}

/**
 * Count one more tasting started from the group today, and read who is in it, in
 * one write that also asks whether the member still is (config/tastings
 * groupSendsPerDay). For services/tastingOps.createTasting, once nothing else
 * can refuse the tasting. Nobody is invited by it while only the super admin has
 * tastings.
 * → { members: the ids of the others who have joined, giveBack } | { error }
 */
async function reserveSend(userId, groupId, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const theirs = { _id: groupId, members: { $elemMatch: { user: oid(userId), state: 'joined' } } };
  const oneMore = () => TastingGroup.findOneAndUpdate(
    { ...theirs, 'sends.day': day, 'sends.count': { $lt: LIMITS.groupSendsPerDay } }, { $inc: { 'sends.count': 1 } }, { returnDocument: 'after' },
  ).lean();
  const firstToday = () => TastingGroup.findOneAndUpdate(
    { ...theirs, 'sends.day': { $ne: day } }, { $set: { sends: { day, count: 1 } } }, { returnDocument: 'after' },
  ).lean();
  // Asked again after the first of the day missed: another one may have been that first in the same moment.
  const group = await oneMore() || await firstToday() || await oneMore();
  if (!group) return await TastingGroup.exists(theirs) ? REFUSE.groupSends() : REFUSE.groupNotFound();
  return {
    members: inviteRefusal() ? [] : group.members.filter((row) => row.state === 'joined' && !sameId(row.user, userId)).map((row) => String(row.user)),
    giveBack: () => TastingGroup.updateOne({ _id: groupId, 'sends.day': day, 'sends.count': { $gt: 0 } }, { $inc: { 'sends.count': -1 } }),
  };
}

module.exports = {
  createGroup, renameGroup, deleteGroup, inviteToGroup, respondToGroupInvitation, removeGroupMember, leaveGroup, handOverGroup,
  removeTastingFromGroup, setTastingGroup, seedFrom, reserveSend,
};
