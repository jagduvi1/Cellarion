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
 * Export: the tastings the member was in, with their OWN scores and notes
 * only — never another taster's name or entry, and never the name of a wine
 * they were not shown.
 */
const mongoose = require('mongoose');
const Tasting = require('../models/Tasting');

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

/** One tasting as the member's export carries it. */
function tastingExportRow(tasting, userId) {
  const me = (tasting.tasters || []).find((t) => t.user && sameId(t.user, userId)) || {};
  const isHost = sameId(tasting.host, userId);
  const shown = (wine) => isHost || tasting.mode === 'open' || wine.revealedAt || tasting.status === 'closed';
  const mine = (tasting.entries || []).filter((e) => me._id && sameId(e.taster, me._id));
  const letterOf = new Map((tasting.wines || []).map((w) => [String(w._id), w.letter]));
  return {
    name: tasting.name,
    date: tasting.date,
    place: tasting.place,
    theme: tasting.theme,
    mode: tasting.mode,
    scale: tasting.scale,
    status: tasting.status,
    hostedByMe: isHost,
    role: me.role || null,
    state: me.state || null,
    joinedAt: me.joinedAt || null,
    notesSaved: Boolean(me.notesSaved),
    wines: (tasting.wines || []).map((wine) => (shown(wine)
      ? { letter: wine.letter, name: wine.label?.name || '', producer: wine.label?.producer || '', vintage: wine.label?.vintage || '', addedByMe: Boolean(wine.addedBy && sameId(wine.addedBy, userId)) }
      : { letter: wine.letter })),
    myEntries: mine.map((e) => ({
      letter: letterOf.get(String(e.wine)) || null, score: e.score, scale: e.scale, note: e.note, updatedAt: e.updatedAt,
    })),
    createdAt: tasting.createdAt,
  };
}

module.exports = { eraseMemberFromTastings, tastingExportRow };
