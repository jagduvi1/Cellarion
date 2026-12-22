/**
 * Tastings in the two GDPR jobs of services/userDataRegistry (entry in
 * services/userData/community.js): erasing a member's account, and the
 * member's data export.
 *
 * Erasure: a member's own row, scores and notes go from every tasting they
 * were in, and everybody else's stay. A tasting they hosted goes to the
 * member who has been in it longest, or is deleted when no other member is
 * (its guests' entries with it). The figures frozen on a closed tasting are
 * the group's, not a person's, and stay as they are.
 *
 * Export: the tastings the member was in, as their own screen shows them
 * (services/tastingView), with their OWN scores, notes and guesses only. It
 * never says more than that screen: no other taster's name or entry, no wine
 * they were not shown, and no letter beside a wine they may not match yet.
 */
const mongoose = require('mongoose');
const Tasting = require('../models/Tasting');
const { buildView } = require('./tastingView');

const sameId = (a, b) => String(a) === String(b);

/**
 * Take a member out of every tasting. Called by the registry's purge for the
 * Tasting model. → { handedOver, deleted, left }
 */
async function eraseMemberFromTastings(userId) {
  const uid = new mongoose.Types.ObjectId(String(userId));
  const counts = { handedOver: 0, deleted: 0, left: 0 };

  const hosted = await Tasting.find({ host: uid }).select('tasters').lean();
  for (const tasting of hosted) {
    const heir = (tasting.tasters || [])
      .filter((t) => t.user && !sameId(t.user, uid) && t.state === 'joined')
      .sort((a, b) => new Date(a.joinedAt || 0) - new Date(b.joinedAt || 0))[0];
    if (!heir) {
      await Tasting.deleteOne({ _id: tasting._id, host: uid });
      counts.deleted++;
      continue;
    }
    await Tasting.updateOne(
      { _id: tasting._id, host: uid },
      { $set: { host: heir.user, 'tasters.$[heir].role': 'host' }, $inc: { version: 1 } },
      { arrayFilters: [{ 'heir._id': heir._id }] },
    );
    counts.handedOver++;
  }

  // Their row and their entries, wherever they still sit.
  const seated = await Tasting.find({ 'tasters.user': uid }).select('tasters._id tasters.user').lean();
  for (const tasting of seated) {
    const rows = (tasting.tasters || []).filter((t) => t.user && sameId(t.user, uid)).map((t) => t._id);
    await Tasting.updateOne(
      { _id: tasting._id },
      { $pull: { tasters: { user: uid }, entries: { taster: { $in: rows } } }, $inc: { version: 1 } },
    );
    counts.left++;
  }

  // Wines they put in someone else's flight stay; who added them does not.
  await Tasting.updateMany(
    { 'wines.addedBy': uid },
    { $set: { 'wines.$[w].addedBy': null } },
    { arrayFilters: [{ 'w.addedBy': uid }] },
  );
  return counts;
}

// What the view is built with for an export: nobody's name, and no registry
// look-up, so every wine reads from the label kept with the tasting.
const exportContext = () => ({ names: new Map(), wines: new Map(), askDrunk: new Set() });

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

/**
 * One tasting as the member's export carries it (the Tasting entry of
 * services/userData/community.js, behind GET /api/users/me/export and the
 * MCP account export). Built from the view of that member: the tasting's
 * settings, their own place in it, the flight and the glasses as their
 * screen has them, and their own entries. What the view holds of other
 * people (the tasters, their scores, notes, guesses and points, the group's
 * figures) is left out, and so is every id. A member who declined gets the
 * invitation and nothing of the evening. → a plain object
 */
function tastingExportRow(tasting, userId) {
  const me = (tasting.tasters || []).find((t) => t.user && sameId(t.user, userId));
  if (!me || me.state === 'declined') {
    return { name: tasting.name, date: tasting.date, state: me ? me.state : null, invitedAt: me ? me.invitedAt : null };
  }
  const view = buildView(tasting, me, exportContext());
  // The rows a "which wine" guess can name, by the key the guess carries.
  const lineup = new Map((view.flight || []).filter((row) => row.pick || row.id).map((row) => [String(row.pick || row.id), row.wine]));
  const glasses = view.glasses || [];
  return {
    name: view.name,
    date: view.date,
    place: view.place,
    theme: view.theme,
    mode: view.mode,
    keyHolder: view.keyHolder,
    scale: view.scale,
    ownScale: view.ownScale,
    revealStep: view.revealStep,
    guessFields: view.guessFields,
    currency: view.currency,
    status: view.status,
    hostedByMe: me.role === 'host',
    role: me.role,
    state: me.state,
    myScale: view.me.scale,
    invitedAt: me.invitedAt || null,
    joinedAt: me.joinedAt || null,
    notesSaved: Boolean(me.notesSaved),
    // The wines by what they are, where this member's screen says so: the
    // host's flight in its own order (with the answers, which are the host's
    // own words), an open flight before the start, a semi-blind line-up.
    flight: view.flight && view.flight.map((row) => ({
      ...(row.bag ? { bag: row.bag, hasBottle: row.hasBottle, revealed: row.revealed } : {}),
      ...(row.flight ? { flight: row.flight } : {}),
      ...(row.letter !== undefined ? { letter: row.letter } : {}),
      wine: wineOut(row.wine),
      ...(row.answer ? { answer: factsOut(row.answer, lineup) } : {}),
    })),
    // The glasses in letter order, each named only where the view names it.
    glasses: view.glasses && glasses.map((glass) => ({
      letter: glass.letter,
      flight: glass.flight,
      revealed: glass.revealed,
      revealedAt: glass.revealedAt,
      wine: wineOut(glass.wine),
      ...(glass.answer ? { answer: factsOut(glass.answer, lineup) } : {}),
    })),
    myEntries: glasses.filter((glass) => glass.my).map(({ letter, my }) => ({
      letter,
      score: my.score,
      scale: my.scale,
      note: my.note,
      ...(my.guess !== undefined ? { guess: factsOut(my.guess, lineup) } : {}),
      updatedAt: my.updatedAt,
    })),
    startedAt: view.startedAt,
    revealedAt: view.revealedAt,
    closedAt: view.closedAt,
    createdAt: tasting.createdAt,
  };
}

module.exports = { eraseMemberFromTastings, tastingExportRow };
