/**
 * What a member may see of a tasting group: REST GET /api/tasting-groups[/:id]
 * and the MCP tools list_tasting_groups and get_tasting_group.
 *
 * A group exists for the people who have a row in it, and to anyone else it is
 * not found, as a missing one is. Who has not said yes yet sees its name, who
 * organises it and two counts. A member sees the others who joined, the group's
 * evenings and the tables made of them; who is only invited or said no, the
 * accounts behind the names and whom to invite next are the organiser's.
 *
 * The blind promise. Of an evening that is not closed this page says what an
 * invited taster is told: a name, a day, a mode and how many. Which wine it
 * was, and what the table thought of it, comes from tastingView.closedRecords
 * and from nowhere else: closed evenings only, where nothing is hidden any more.
 * The tastings read here are read without what their wines are and without what
 * anybody entered, and nobody's score, note or guess is ever on this page, nor
 * the place of an evening, which is often somebody's home.
 *
 * Only members who are in the group now have their name on it. A guest, a
 * taster from outside the group and one who left it are in no table, and an
 * evening whose host is no longer a member, or whose host got it when an
 * account was erased, has none. The organiser alone also reads whom they
 * invited, and is offered people to invite: those they lately sat at a table of
 * the group with, never one who has left it (candidatesFor).
 */
const mongoose = require('mongoose');
const TastingGroup = require('../models/TastingGroup');
const Tasting = require('../models/Tasting');
const User = require('../models/User');
const { GROUP, GROUP_INVITE_RETENTION_DAYS } = require('../config/tastings');
const { toNormalized } = require('../utils/ratingUtils');
const { parsePagination } = require('../utils/pagination');
const { closedRecords, registryOf, calledIn } = require('./tastingView');
const { seatedIn, offerTo } = require('./tastingSeats');
const { round2 } = require('./tastingTally');
const { namesFor } = require('./tastingNames');
const { loadGroupFor, memberIn, hasJoined, seatOpenTo, displayNames, nextTastingName, heldOn, LINK_STAGES, SAID_YES } = require('./tastingShared');

const DAY_MS = 24 * 60 * 60 * 1000;
const sameId = (a, b) => String(a) === String(b);
const joinedIn = (group) => group.members.filter((row) => row.state === 'joined');
const sortDay = (tasting) => new Date(heldOn(tasting) || tasting.createdAt).getTime();
const seatOf = (tasting, userId) => (tasting.tasters || []).find((taster) => taster.user && sameId(taster.user, userId)) || null;
// An evening that was called off is closed as well, and nobody took part in it.
const tookPlace = (tasting) => tasting.status === 'closed' && Boolean(tasting.startedAt);

// ── The tables, over what closedRecords made of the evenings ────────────────

/**
 * Of the evenings that took place, how many each account had a seat at and how
 * many they hosted. One whose host got it when an account was erased was
 * hosted by nobody. → { satAt, hosted }, each Map(user id → number)
 */
function attendance(tastings) {
  const [satAt, hosted] = [new Map(), new Map()];
  const count = (map, userId) => map.set(String(userId), (map.get(String(userId)) || 0) + 1);
  for (const tasting of tastings.filter(tookPlace)) {
    for (const taster of tasting.tasters || []) if (taster.user && taster.state === 'joined') count(satAt, taster.user);
    if (!tasting.hostInherited) count(hosted, tasting.host);
  }
  return { satAt, hosted };
}

/**
 * The wines the group liked best, whatever scale each evening was scored on,
 * each on its own evening's. Of two the group liked as much, the one more of
 * them scored, then the newer. `records` are newest first.
 */
function bestOf(records) {
  return records.flatMap((record) => record.scored.map((row) => ({ row, record, liked: toNormalized(row.average, row.scale) })))
    .sort((a, b) => (b.liked - a.liked) || (b.row.count - a.row.count))
    .slice(0, GROUP.bestWines);
}

/** Each member's points in the guessing game over these evenings, the best share of what there was to earn first. */
function guessRecord(group, me, records, nameOf) {
  return joinedIn(group).map((row) => {
    const theirs = records.flatMap((record) => record.guessers.filter((one) => sameId(one.user, row.user)));
    const sum = (key) => round2(theirs.reduce((total, one) => total + one[key], 0));
    return { memberId: row._id, name: nameOf(row.user), me: sameId(row._id, me._id), points: sum('points'), of: sum('of'), tastings: theirs.length };
  }).filter((row) => row.of > 0).sort((a, b) => (b.points / b.of - a.points / a.of) || (b.of - a.of));
}

const wineOut = (row, registry) => ({
  wine: calledIn(row, registry), average: row.average, scale: row.scale, ...(row.flight ? { flight: row.flight } : {}),
});

const STATE_ORDER = { joined: 0, invited: 1, declined: 2 };

/**
 * The group as `me` (their own row in it) may see it. Pure: `ctx` holds what had
 * to be looked up — names: Map(user id → name), held: how many tastings the
 * group has, and for a member who joined also tastings: the newest of them,
 * newest first, records: the closed records the tables are made of, newest
 * first, recordOf: Map(tasting id → record) for the evenings on this page,
 * registry: the wines behind them, candidates: [{ userId, name }], page, limit.
 */
function buildGroupView(group, me, ctx) {
  const nameOf = (userId) => ctx.names.get(String(userId)) || '';
  const isOwner = sameId(group.owner, me.user);
  const joined = joinedIn(group);
  const view = {
    id: group._id,
    name: group.name,
    owner: { name: nameOf(group.owner) },
    counts: { members: joined.length, tastings: ctx.held },
    me: { memberId: me._id, state: me.state },
  };
  if (me.state !== 'joined') return { ...view, can: { respond: true, decline: me.state === 'invited' } };

  const { satAt, hosted } = attendance(ctx.tastings);
  const members = group.members.filter((row) => isOwner || row.state === 'joined')
    .map((row) => ({
      id: row._id,
      name: nameOf(row.user),
      state: row.state,
      owner: sameId(row.user, group.owner),
      me: sameId(row._id, me._id),
      ...(row.state === 'joined' ? {
        tastings: satAt.get(String(row.user)) || 0,
        hosted: hosted.get(String(row.user)) || 0,
      } : {}),
      // The organiser invites by account: they are told which ones are in already.
      ...(isOwner ? { userId: row.user } : {}),
    }))
    .sort((a, b) => (STATE_ORDER[a.state] - STATE_ORDER[b.state]) || (Number(b.owner) - Number(a.owner)) || a.name.localeCompare(b.name));

  const historyRow = (tasting) => {
    const mine = seatOf(tasting, me.user);
    const host = hasJoined(group, tasting.host) && !tasting.hostInherited;
    const lets = LINK_STAGES.includes(tasting.status);
    const record = ctx.recordOf.get(String(tasting._id));
    // What a yes through the group gets them now, where they may say one.
    const offer = lets && !SAID_YES.includes(mine?.state) && seatOpenTo(group, tasting, me.user) ? offerTo(tasting, mine) : 'none';
    return {
      id: tasting._id,
      name: tasting.name,
      date: heldOn(tasting),
      status: tasting.status,
      mode: tasting.mode,
      method: tasting.method || 'score',
      host: host ? { name: nameOf(tasting.host) } : null,
      wines: (tasting.wines || []).length,
      tasters: seatedIn(tasting),
      // The asker's own seat in it, or their place on the waiting list, either of which opens it, or an invitation
      // they can still say yes to. How anybody else stands is not said.
      mine: mine && (mine.state === 'joined' || (lets && mine.state !== 'declined')) ? mine.state : null,
      canJoin: offer !== 'none',
      ...(offer === 'none' ? {} : { offer }),
      winners: record ? record.winners.map((row) => wineOut(row, ctx.registry)) : [],
    };
  };
  const from = (ctx.page - 1) * ctx.limit;

  return {
    ...view,
    can: {
      startTasting: true,
      leave: !isOwner,
      ...(isOwner ? { rename: true, invite: true, remove: true, handOver: true, delete: true, removeTasting: true } : {}),
    },
    nextName: nextTastingName(group, ctx.held),
    members,
    history: {
      page: ctx.page,
      pages: Math.max(1, Math.ceil(ctx.tastings.length / ctx.limit)),
      rows: ctx.tastings.slice(from, from + ctx.limit).map(historyRow),
    },
    best: bestOf(ctx.records).map(({ row, record }) => ({
      ...wineOut(row, ctx.registry), scores: row.count, tasting: { name: record.name, date: record.date },
    })),
    guessers: guessRecord(group, me, ctx.records, nameOf),
    ...(isOwner ? { candidates: ctx.candidates } : {}),
  };
}

// ── Reading it ──────────────────────────────────────────────────────────────

/** How many tastings each of these groups has, and the day of its newest. → Map(group id → { tastings, last }) */
async function heldBy(groupIds) {
  const rows = await Tasting.aggregate([
    { $match: { group: { $in: groupIds } } },
    { $group: { _id: '$group', tastings: { $sum: 1 }, last: { $max: { $ifNull: ['$date', '$startedAt', '$createdAt'] } } } },
  ]);
  return new Map(rows.map((row) => [String(row._id), row]));
}

/**
 * Whom the organiser may want to invite: members who took a seat in a tasting of
 * the group and have no row in it, the last ones seen first. A search among the
 * members does not find everyone; these have sat at the group's table.
 *
 * Only from tastings the organiser is in, where they read those names anyway:
 * who goes to one they are not in is not theirs to know. Never one who has left
 * the group or was taken out of it. That is remembered for so many days
 * (`former`), so no tasting from longer ago is looked at: one from before
 * somebody left would name them when it is forgotten.
 */
async function candidatesFor(group, tastings) {
  const since = Date.now() - GROUP_INVITE_RETENTION_DAYS * DAY_MS;
  const left = new Set((group.former || []).map((row) => String(row.user)));
  const seen = [...new Set(tastings.filter((tasting) => sortDay(tasting) > since && seatOf(tasting, group.owner)?.state === 'joined')
    .flatMap((tasting) => tasting.tasters.filter((taster) => taster.user && taster.state === 'joined').map((taster) => String(taster.user))))]
    .filter((userId) => !memberIn(group, userId) && !left.has(userId));
  if (!seen.length) return [];
  const users = await User.find({ _id: { $in: seen }, isDemo: { $ne: true } }).select('_id').lean();
  const possible = new Set(users.map((user) => String(user._id)));
  const ids = seen.filter((id) => possible.has(id)).slice(0, GROUP.candidates);
  const names = await displayNames(ids);
  return ids.map((userId) => ({ userId, name: names.get(userId) || '' }));
}

/** What buildGroupView needs to know for this member. Who has not joined costs, and is told, next to nothing. */
async function contextFor(group, me, { page, limit }) {
  if (me.state !== 'joined') {
    return { names: await displayNames([group.owner]), held: await Tasting.countDocuments({ group: group._id }) };
  }
  // Nothing here says what a wine is or what anybody entered.
  const tastings = await Tasting.find({ group: group._id })
    .select('name date status mode method host hostInherited startedAt createdAt seats keptOut wines._id tasters._id tasters.user tasters.state')
    .sort({ createdAt: -1 }).limit(GROUP.maxTastings).lean();
  tastings.sort((a, b) => sortDay(b) - sortDay(a));
  const held = tastings.length < GROUP.maxTastings ? tastings.length : await Tasting.countDocuments({ group: group._id });

  const lastPage = Math.max(1, Math.ceil(tastings.length / limit));
  const shownPage = Math.min(page, lastPage);
  const onPage = tastings.slice((shownPage - 1) * limit, shownPage * limit);
  const counted = tastings.filter((tasting) => tasting.status === 'closed').slice(0, GROUP.statTastings);
  const closedOnPage = onPage.filter((tasting) => tasting.status === 'closed');
  const recordOf = await closedRecords(group._id, [...new Set([...counted, ...closedOnPage])].map((tasting) => tasting._id));
  const records = counted.map((tasting) => recordOf.get(String(tasting._id))).filter(Boolean);
  // Only the wines that are shown are looked up.
  const shown = [...bestOf(records).map(({ row }) => row), ...closedOnPage.flatMap((tasting) => recordOf.get(String(tasting._id))?.winners || [])];
  const isOwner = sameId(group.owner, me.user);
  const [names, registry, candidates] = await Promise.all([
    namesFor(me.user, group.members, [group.owner]),
    registryOf(shown),
    isOwner ? candidatesFor(group, tastings) : [],
  ]);
  return { names, held, tastings, records, recordOf, registry, candidates, page: shownPage, limit };
}

/** A group already in hand, for a member; null when they have no row in it. After every change (routes/tastingGroups, MCP). */
async function viewOfGroup(group, userId, query = {}) {
  const me = memberIn(group, userId);
  if (!me) return null;
  const { page, limit } = parsePagination(query, { limit: GROUP.historyPage, maxLimit: GROUP.historyPageMax });
  return buildGroupView(group, me, await contextFor(group, me, { page, limit }));
}

/**
 * The group for a member with a row in it, with one page of its history (`page`,
 * `limit` as in a query string; past the last page is the last page).
 * REST GET /api/tasting-groups/:id and MCP get_tasting_group.
 * → { view } | { error }
 */
async function getGroupView(userId, id, query = {}) {
  const loaded = await loadGroupFor(userId, id);
  if (loaded.error) return loaded;
  return { view: await viewOfGroup(loaded.group, userId, query) };
}

/**
 * The groups a member is in or invited to: the invitations first, then the ones
 * whose newest tasting is the latest. At most GROUP.listed, the most recently
 * changed; `truncated` says when there are more. Of an invitation only its
 * counts are told. REST GET /api/tasting-groups and MCP list_tasting_groups.
 * → { groups: [{ id, name, owner: { name }, state, members, tastings, last }], truncated }
 */
async function listGroups(userId) {
  const user = new mongoose.Types.ObjectId(String(userId));
  const found = await TastingGroup.find({ members: { $elemMatch: { user, state: { $in: ['invited', 'joined'] } } } })
    .select('name owner members.user members.state').sort({ updatedAt: -1 }).limit(GROUP.listed + 1).lean();
  const groups = found.slice(0, GROUP.listed);
  const [names, held] = await Promise.all([displayNames(groups.map((group) => group.owner)), heldBy(groups.map((group) => group._id))]);
  const rows = groups.map((group) => {
    const { state } = memberIn(group, userId);
    const evenings = held.get(String(group._id));
    return {
      id: group._id,
      name: group.name,
      owner: { name: names.get(String(group.owner)) || '' },
      state,
      members: joinedIn(group).length,
      tastings: evenings ? evenings.tastings : 0,
      last: state === 'joined' && evenings ? evenings.last : null,
    };
  });
  const when = (row) => (row.last ? new Date(row.last).getTime() : 0);
  rows.sort((a, b) => (Number(b.state === 'invited') - Number(a.state === 'invited')) || (when(b) - when(a)));
  return { groups: rows, truncated: found.length > groups.length };
}

module.exports = { buildGroupView, viewOfGroup, getGroupView, listGroups };
