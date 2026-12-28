/**
 * Tastings in the two GDPR jobs of services/userDataRegistry (entry in
 * services/userData/community.js): erasing a member's account, and the
 * member's data export.
 *
 * Erasure: a member's own row, scores and notes go from every tasting they
 * were in, and everybody else's stay. Their seat goes to the first on the
 * waiting list, and the host is told that somebody left, not who. A wine they
 * brought stays in a tasting that started, and nobody is named for it. A tasting they hosted that never
 * started is deleted, as when a host deletes one: it was their plan, and
 * without them it does not take place. Where each taster brings a bottle, what
 * the others said they would bring goes with it; the bottles are in their
 * cellars as they were. One that started goes to the member who has been in it
 * longest, without its place, which is often the erased host's home, and
 * without what their bottles cost, or is deleted when no
 * other member is in it (its guests' entries with it). Where that member was
 * the helper, who holds the key of a double-blind tasting, it goes on as a
 * blind one, whose host holds it. Its new host is marked as having inherited it
 * (hostInherited), so that no page credits them with an evening they did not
 * host (services/tastingGroupView). The figures frozen on a closed tasting are
 * the group's, not a person's, and stay as they are, and so do the points the
 * others earned in the guessing; one that was closed without its figures gets
 * them first. The same goes for the share of the cost
 * somebody carried in another host's tasting: it stays as a count
 * (services/tastingCost). What an erased host had noted of the cost, and of who
 * had paid them, is theirs and goes: whoever gets the tasting starts anew. So
 * does what they wrote about the evening: it goes in the write that hands the
 * tasting over, its page with it, and so do the reports on it.
 *
 * Export: the tastings the member was in, as their own screen shows them
 * (services/tastingView), with their OWN scores, notes, guesses, grids and flavours
 * only. It never says more than that screen: no other taster's name or entry, no wine
 * they were not shown, and no letter beside a wine they may not match yet.
 */
const mongoose = require('mongoose');
const Tasting = require('../models/Tasting');
const TastingGroup = require('../models/TastingGroup');
const { logAudit, logger } = require('./audit');
const { LIMITS } = require('../config/tastings');
const { buildView } = require('./tastingView');
const { freezeResults } = require('./tastingOps');
const { withoutTasters } = require('./tastingBringers');
const { fillSeats } = require('./tastingSeats');
const { sharesStay, COST_FORGOTTEN } = require('./tastingCost');
const { notifyDropout } = require('./tastingNotify');
const { isPublished } = require('./tastingWriteup');
const { forgetWriteupReports } = require('./tastingWriteupReports');

const sameId = (a, b) => String(a) === String(b);

// What the member alone knew of a wine they put in a flight: that it was
// they who did, and what their bottle cost.
const forgetWhatTheyBrought = (uid) => ({
  $set: { 'wines.$[theirs].addedBy': null, 'wines.$[theirs].answer.price': null, 'wines.$[theirs].answer.currency': null },
  arrayFilters: [{ 'theirs.addedBy': uid }],
});

/**
 * One tasting the erased member hosts: deleted when it never started or no
 * other member is in it, else handed to the member who has been in it
 * longest. Each write names what its read found (not started, nobody else
 * in it, this heir still joined); a miss is read again, so a heir who leaves
 * in the same moment is passed over for the next. → 'deleted' | 'handedOver' | null
 */
async function passOnOrDelete(tastingId, uid) {
  // As many rounds as a tasting has seats: each miss means somebody moved.
  for (let round = 0; round <= LIMITS.tasters; round++) {
    const tasting = await Tasting.findOne({ _id: tastingId, host: uid }).select('startedAt keyHolder tasters status writeup.token').lean();
    if (!tasting) return null;
    const heir = (tasting.tasters || [])
      .filter((t) => t.user && !sameId(t.user, uid) && t.state === 'joined')
      .sort((a, b) => new Date(a.joinedAt || 0) - new Date(b.joinedAt || 0))[0];
    if (!tasting.startedAt || !heir) {
      const gone = await Tasting.deleteOne({
        _id: tastingId,
        host: uid,
        ...(tasting.startedAt ? { tasters: { $not: { $elemMatch: { user: { $nin: [null, uid] }, state: 'joined' } } } } : { startedAt: null }),
      });
      if (gone.deletedCount) return 'deleted';
      continue;
    }
    const { $set, arrayFilters } = forgetWhatTheyBrought(uid);
    // The helper knows which letter is which wine, or with the host's bag
    // numbers now does. Nobody would be left in the role the key hangs on.
    const heldTheKey = heir.role === 'helper' && ['helper', 'split'].includes(tasting.keyHolder);
    const handed = await Tasting.updateOne(
      { _id: tastingId, host: uid, tasters: { $elemMatch: { _id: heir._id, user: heir.user, role: heir.role, state: 'joined' } } },
      {
        $set: {
          ...$set, ...COST_FORGOTTEN, host: heir.user, hostInherited: true, place: '', 'tasters.$[heir].role': 'host',
          ...(heldTheKey ? { mode: 'blind', keyHolder: 'host' } : {}),
        },
        // The key of the former host's own form finds no tasting of the next one's.
        $unset: { writeup: '', requestKey: '' },
        $inc: { version: 1 },
      },
      { arrayFilters: [...arrayFilters, { 'heir._id': heir._id }] },
    );
    if (handed.matchedCount) {
      if (isPublished(tasting)) logAudit(null, 'tasting.writeup.unpublish', { type: 'tasting', id: tasting._id }, { via: 'erasure' });
      return 'handedOver';
    }
  }
  return null;
}

/**
 * Take a member out of every tasting. Called by the registry's purge for the
 * Tasting model. → { handedOver, deleted, left }
 */
async function eraseMemberFromTastings(userId) {
  const uid = new mongoose.Types.ObjectId(String(userId));
  const counts = { handedOver: 0, deleted: 0, left: 0 };

  // Counted while their entries, and what their bottles cost, are still there.
  const theirs = { $or: [{ 'tasters.user': uid }, { 'wines.addedBy': uid }] };
  const unfrozen = await Tasting.find({ status: 'closed', wines: { $elemMatch: { result: null } }, ...theirs }).select('_id').lean();
  for (const { _id } of unfrozen) {
    const tasting = await Tasting.findById(_id).lean();
    if (tasting) await freezeResults(tasting);
  }

  const hosted = await Tasting.find({ host: uid }).select('_id').lean();
  for (const { _id } of hosted) {
    // Before it goes to its next host, whose own write-up they would come to
    // stand beside: where this fails the tasting is still found here next time.
    await forgetWriteupReports([_id]);
    const outcome = await passOnOrDelete(_id, uid);
    if (outcome) counts[outcome]++;
    // And what a reader sent until the page was gone.
    try {
      await forgetWriteupReports([_id]);
    } catch (err) {
      logger.warn({ err, tasting: String(_id) }, 'a host was erased, and a report on their write-up may be left');
    }
  }

  // Wines they put in a flight that is somebody else's stay; what only they knew of them does not. Before their row
  // goes, which in a closed tasting takes along that a wine was theirs (services/tastingBringers.withoutTasters).
  const { $set, arrayFilters } = forgetWhatTheyBrought(uid);
  await Tasting.updateMany({ 'wines.addedBy': uid }, { $set }, { arrayFilters, timestamps: false });

  // Their row and their entries, wherever they still sit, and their hold on
  // the wines they brought.
  const theirsIn = await Tasting.find({ 'tasters.user': uid }).select('_id').lean();
  for (const { _id } of theirsIn) {
    // As it was when the row went, which says whether that held a seat.
    const them = { $eq: ['$$row.user', uid] };
    const before = await Tasting.findOneAndUpdate({ _id, 'tasters.user': uid }, [...sharesStay(them), ...withoutTasters(them)], { updatePipeline: true }).lean();
    counts.left++;
    const seat = before && before.tasters.find((t) => t.user && sameId(t.user, uid) && t.state === 'joined');
    if (!seat) continue;
    const { seated } = await fillSeats(_id);
    if (!sameId(before.host, uid)) notifyDropout(before, seat, seated, { erased: true });
  }

  // And that a host took them out of a tasting, which only one that is not closed holds.
  await Tasting.updateMany({ status: { $ne: 'closed' }, keptOut: uid }, { $pull: { keptOut: uid } }, { timestamps: false });
  return counts;
}

// What the view is built with for an export: nobody's name, and no registry
// look-up, so every wine reads from the label kept with the tasting.
const exportContext = (group) => ({ names: new Map(), wines: new Map(), askDrunk: new Set(), group });

const wineOut = (wine) => (wine
  ? { name: wine.name, producer: wine.producer, vintage: wine.vintage, type: wine.type, addedByMe: wine.mine }
  : null);

// A guess or an answer in plain words: names in place of taxonomy ids, and
// the wine picked from a line-up by its name.
function factsOut(facts, lineup) {
  if (!facts) return null;
  const picked = facts.wine ? lineup.get(String(facts.wine)) : null;
  return {
    ...(picked ? { wine: { name: picked.name, producer: picked.producer, vintage: picked.vintage } } : {}),
    ...(facts.country ? { country: facts.country.name } : {}),
    ...(facts.region ? { region: facts.region.name } : {}),
    ...(facts.appellation ? { appellation: facts.appellation } : {}),
    ...(facts.grapes && facts.grapes.length ? { grapes: facts.grapes.map((g) => g.name) } : {}),
    ...(facts.producer ? { producer: facts.producer } : {}),
    ...(facts.vintage ? { vintage: facts.vintage } : {}),
    ...(facts.price !== null && facts.price !== undefined ? { price: facts.price } : {}),
    ...(facts.currency ? { currency: facts.currency } : {}),
  };
}

/** Of a flight row the steps its host set themselves (services/tastingGrid), which are their words like an answer: { <level>: step }, or nothing. */
function stepsSetIn(row) {
  const set = Object.entries(row.reference?.levels || {}).filter(([, level]) => level?.source === 'host').map(([field, level]) => [field, level.from]);
  return set.length ? { structure: Object.fromEntries(set) } : {};
}

/** A bottle the member brought, as their screen and their export have it: the wine, and what they said of it. */
const broughtOut = (wine, answer, lineup) => ({ wine: wineOut(wine), answer: factsOut(answer, lineup) });

/**
 * What is kept of a member who has no part in a tasting: that they said no or
 * were taken out, and the bottles they poured there before they left, which are
 * known by their account until it closes (services/tastingBringers).
 */
function leftRow(tasting, me, userId) {
  const takenOut = !me && (tasting.keptOut || []).some((user) => sameId(user, userId));
  const poured = (tasting.wines || []).filter((wine) => wine.addedBy && sameId(wine.addedBy, userId));
  const state = me ? me.state : takenOut ? 'removed' : poured.length ? 'left' : null;
  return {
    name: tasting.name,
    date: tasting.date,
    state,
    invitedAt: me ? me.invitedAt : null,
    ...(poured.length ? { myWines: poured.map(({ label, answer }) => broughtOut({ ...label, mine: true }, answer, new Map())) } : {}),
  };
}

/**
 * One tasting as the member's export carries it (exportTastings). Built from the
 * view of that member: the tasting's settings, their own place in it, the flight
 * and the glasses as their screen has them, the wines they brought, their own
 * entries and, for a host, the steps they set of a wine's profile. What the view
 * holds of other people (the tasters, who brought which wine, their scores,
 * notes, guesses and points, the group's figures) is left out, and so is every
 * id. A host gets what they wrote about the evening, without the link it is
 * published by: that is a key, not data to carry away. A member who declined gets
 * the invitation and nothing of the evening, and one who has left it or was taken
 * out what is remembered of them (leftRow). `group` is the group whose evening it
 * is, where there is one ({ name }): what it is called everybody in the tasting reads.
 * → a plain object
 */
function tastingExportRow(tasting, userId, { group = null } = {}) {
  const me = (tasting.tasters || []).find((t) => t.user && sameId(t.user, userId));
  if (!me || me.state === 'declined') return leftRow(tasting, me, userId);
  const view = buildView(tasting, me, exportContext(group));
  // The rows a "which wine" guess can name, by the key the guess carries.
  const lineup = new Map((view.lineup || view.flight || []).filter((row) => row.id).map((row) => [String(row.id), row.wine]));
  // A row of the line-up: how many glasses there are of the wine, where it is more than one, and the ones that are revealed.
  const poured = (row) => ({ ...(row.count ? { count: row.count } : {}), ...(row.letters ? { letters: row.letters } : {}) });
  const glasses = view.glasses || [];
  const { text, published, publishedAt, editedAt, takenDown } = view.writeup || {};
  const guessed = (view.leaderboard || []).find((row) => sameId(row.taster, me._id));
  return {
    name: view.name,
    date: view.date,
    place: view.place,
    theme: view.theme,
    mode: view.mode,
    keyHolder: view.keyHolder,
    bring: view.bring,
    method: view.method,
    scale: view.scale,
    ownScale: view.ownScale,
    revealStep: view.revealStep,
    guessFields: view.guessFields,
    gridFields: view.gridFields,
    drill: view.drill,
    flavourMode: view.flavourMode,
    currency: view.currency,
    showPrices: view.showPrices,
    seats: view.seats,
    status: view.status,
    group: view.group ? view.group.name : null,
    hostedByMe: me.role === 'host',
    // It came to this member when the account of the one who hosted it was erased.
    ...(me.role === 'host' ? { hostInherited: Boolean(tasting.hostInherited) } : {}),
    role: me.role,
    state: me.state,
    myScale: view.me.scale,
    invitedAt: me.invitedAt || null,
    joinedAt: me.joinedAt || null,
    // When they said yes to a tasting that was full (kept until the results are out), and where in the line they stand while they wait.
    waitingSince: me.waitingSince || null,
    placeInLine: view.me.place,
    notesSaved: Boolean(me.notesSaved),
    // The wines by what they are, where this member's screen says so: the
    // host's flight in its own order (with the answers, which are the host's
    // own words), an open flight before the start, a semi-blind line-up, a row
    // for each wine.
    flight: view.flight && view.flight.map((row) => ({
      ...(row.bag ? { bag: row.bag } : {}),
      ...(row.hasBottle !== undefined ? { hasBottle: row.hasBottle } : {}),
      ...(row.revealed !== undefined ? { revealed: row.revealed } : {}),
      ...(row.flight ? { flight: row.flight } : {}),
      ...(row.letter !== undefined ? { letter: row.letter } : {}),
      ...(row.faulty ? { faulty: true } : {}),
      ...poured(row),
      wine: wineOut(row.wine),
      ...(row.answer ? { answer: factsOut(row.answer, lineup) } : {}),
      ...stepsSetIn(row),
    })),
    // Where the host is shown the line-up beside their flight, that too.
    ...(view.lineup ? { lineup: view.lineup.map((row) => ({ ...poured(row), wine: wineOut(row.wine) })) } : {}),
    // The glasses in letter order, each named only where the view names it.
    glasses: view.glasses && glasses.map((glass) => ({
      letter: glass.letter,
      flight: glass.flight,
      revealed: glass.revealed,
      revealedAt: glass.revealedAt,
      ...(glass.faulty ? { faulty: true } : {}),
      wine: wineOut(glass.wine),
      ...(glass.answer ? { answer: factsOut(glass.answer, lineup) } : {}),
    })),
    myEntries: glasses.filter((glass) => glass.my).map(({ letter, my }) => ({
      letter,
      score: my.score,
      scale: my.scale,
      ...(my.rank !== undefined ? { rank: my.rank } : {}),
      note: my.note,
      ...(my.guess !== undefined ? { guess: factsOut(my.guess, lineup) } : {}),
      ...(my.grid !== undefined ? { grid: my.grid } : {}),
      ...(my.flavours !== undefined ? { flavours: my.flavours.map(({ name }) => name) } : {}),
      updatedAt: my.updatedAt,
    })),
    // What they earned in the guessing over the revealed wines, and what there was to earn.
    ...(guessed ? { myGuessing: { points: guessed.points, of: guessed.of } } : {}),
    // Where each taster brings a bottle: the member's own, with its letter.
    ...(view.bring ? { myWines: view.myWines.map((mine) => ({ letter: mine.letter, ...broughtOut(mine.wine, mine.answer, lineup) })) } : {}),
    // What the evening cost and the member's own share of it, where their screen says so; of who else shares it or has paid, nothing.
    cost: view.cost && view.cost.total !== null
      ? {
          total: view.cost.total, currency: view.currency, people: view.cost.heads, share: view.cost.share,
          inSplit: view.cost.mine.inSplit, paid: view.cost.mine.paid,
        }
      : null,
    ...(me.role === 'host' && view.writeup ? { writeup: { text, published, publishedAt, editedAt, takenDown } } : {}),
    startedAt: view.startedAt,
    revealedAt: view.revealedAt,
    closedAt: view.closedAt,
    createdAt: tasting.createdAt,
  };
}

/**
 * The member's tastings as their export carries them, each with the name of the
 * group whose evening it is. For the Tasting entry of services/userData/
 * community.js, behind GET /api/users/me/export and the MCP account export.
 * → [tastingExportRow]
 */
async function exportTastings(tastings, userId) {
  const ids = tastings.map((tasting) => tasting.group).filter(Boolean);
  const groups = ids.length ? await TastingGroup.find({ _id: { $in: ids } }).select('name').lean() : [];
  const groupOf = new Map(groups.map((group) => [String(group._id), group]));
  return tastings.map((tasting) => tastingExportRow(tasting, userId, { group: groupOf.get(String(tasting.group)) }));
}

module.exports = { eraseMemberFromTastings, tastingExportRow, exportTastings };
