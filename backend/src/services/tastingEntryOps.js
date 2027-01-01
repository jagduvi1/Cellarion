/**
 * What a taster writes in a tasting — the ONE implementation behind REST
 * /api/tastings, the guest router /api/tasting-guest and the MCP tasting
 * tools: the score, note, guess, grid and flavours for one glass, and the two
 * questions a member is asked once after the evening ("save your notes?", "mark
 * your bottle as drunk?"). Ranking a flight, where the wines are not scored, is
 * services/tastingRanking.
 *
 * A glass is addressed by its letter, never by a wine id: before the reveal
 * the letter is all a blind taster has. A score can change until the host
 * reveals the wine; the check and the write are one atomic update, so a
 * score never lands on a revealed wine.
 *
 * Everyone writes their own entry and nobody else's, with one exception: the
 * host types in what a taster on paper wrote on their sheet, through the same
 * saveEntry (and services/tastingRanking.saveRanking) and under the same rules.
 *
 * Nothing in anyone's cellar changes here without that member's own yes.
 */
const Tasting = require('../models/Tasting');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const { plainText } = require('../utils/plainText');
const { scalarOf } = require('../utils/validation');
const { isValidRating, toNormalized } = require('../utils/ratingUtils');
const { logAudit, logger } = require('./audit');
const { createEntry: createJournalEntry, MAX_PAIRINGS, PAIRING_NOTES_MAX } = require('./journalOps');
const { consumeBottle, updateBottleFields } = require('./bottleOps');
const { CONSUMED_STATUSES } = require('../config/constants');
const { SCALES, LIMITS, isRanked, asksForFlavours } = require('../config/tastings');
const { parseGuess, isEmptyGuess, isDone } = require('./tastingGuess');
const { readGridPatch, mergeGrid, isEmptyGrid, sameGrid, gridOut } = require('./tastingGrid');
const { flavoursOf, parseFlavours, withUnseen, sameFlavours, fitWords } = require('./tastingFlavours');
const { vocabulary } = require('./tastingVocabulary');
const { rowsByWine, rowKeyOf } = require('./tastingLineup');
const { isSaved } = require('./tastingSaved');
const { soundPlaces } = require('./tastingTally');
const {
  REFUSE, invalid, seatRefusal, asMember, loadFor, rowById, changesIn, auditDetail, auditRequestOf, mayEditBottlesOf, wineByLetter, wineLine,
} = require('./tastingShared');

const audit = (req, action, tasting, detail) => logAudit(req, action, { type: 'tasting', id: tasting._id }, detail);
const sameId = (a, b) => String(a) === String(b);
const entryOf = (tasting, me, wine) => (tasting.entries || []).find((e) => sameId(e.taster, me._id) && sameId(e.wine, wine._id)) || null;

/** Why a glass cannot be scored right now, or null when it can. Without a glass: why nothing can (services/tastingRanking). */
function scoringRefusal(tasting, wine) {
  if (tasting.status === 'closed') return REFUSE.closed();
  if (tasting.status === 'revealed' || (wine && wine.revealedAt)) return REFUSE.wineRevealed();
  if (tasting.status !== 'running') return REFUSE.notRunning();
  return null;
}

/**
 * Whose entries a request writes: the asker's own, or, where the host names a
 * taster on paper (`forTaster`, their id), that taster's. A taster with a
 * screen of their own is never written for. saveEntry asks it, and
 * services/tastingRanking.saveRanking.
 * → { me, seated, auditReq, whose } | { error }
 *   me        the taster row the entries are of
 *   seated    what the write itself has to ask: that this taster is still in
 *             it, and for one on paper that the asker still hosts it
 *   auditReq, whose   the activity log's: a guest's own actions are logged
 *             without the address they came from, and what the host types in
 *             for a taster on paper is the host's action, by that taster's row
 */
function writtenFor({ tasting, me: asker }, who, req, forTaster) {
  const onPaper = forTaster !== undefined;
  let me = asker;
  if (onPaper) {
    if (asker.role !== 'host') return REFUSE.hostOnly();
    me = rowById(tasting.tasters, forTaster);
    if (!me) return REFUSE.changed();
    if (!me.paper) return invalid('Only what a taster on paper wrote is typed in by the host.');
  }
  return {
    me,
    seated: {
      tasters: { $elemMatch: { _id: me._id, state: 'joined', ...(onPaper ? { user: null, paper: true } : {}) } },
      ...(onPaper ? { host: who.userId } : {}),
    },
    auditReq: auditRequestOf(req, asker),
    whose: { taster: String(me._id), guest: !me.user, ...(onPaper ? { paper: true, by: 'host' } : {}) },
  };
}

/**
 * Save the asker's score, note, guess, grid and flavours for the glass with this letter.
 * Only the fields sent change: `score` null clears the score, `note` '' the
 * note, `guess` null the guess (a guess is sent whole), and an entry left with
 * none of them is removed. Of `grid` only the fields in it change, null clearing
 * one, and null for the grid clears it all (services/tastingGrid). `flavours` is
 * the whole list of the words they give the wine, and [] or null clears it
 * (services/tastingFlavours). A screen sends `flavoursShown` with it, every word
 * it has had for the glass: one that is stored and not among them is another
 * screen's or an assistant's, and is kept.
 * A "which wine" guess names its wine by the pick key of its line-up row, going in and coming back; the key of another glass of
 * the same wine is taken for the row's (services/tastingLineup). Where the host
 * lets each taster score on their own scale, `scale` chooses it and is
 * remembered on the taster's row, also when it is sent with nothing else. Where
 * the wines are ranked a score is refused; an entry's rank is not this
 * function's to change, and an entry that has one stays when all the rest of it
 * goes. What another device of the same taster, or an assistant, saves in the
 * same moment is kept: this save is then made again on top of it.
 * `forTaster` is the id of a taster on paper: the host saves that taster's
 * entry instead of their own.
 * REST PUT /api/tastings/:id/entries/:letter[?for=], PUT /api/tasting-guest/
 * :id/entries/:letter (one's own only) and MCP score_wine.
 * → { entry: { letter, score, scale, note, guess, updatedAt (and rank, where the wines are ranked, grid, where there is one, and flavours, where they are asked for) } | null, version, saved, cleared } | { error }
 *   saved, cleared   which of score, note, guess, grid, flavours and scale this save
 *                    changed, by whether they hold anything now; both empty when
 *                    it was all there before
 */
async function saveEntry({ req, via }, who, id, letter, fields = {}, { forTaster } = {}) {
  const loaded = await loadFor(who, id);
  if (loaded.error) return loaded;
  const { tasting } = loaded;
  const written = writtenFor(loaded, who, req, forTaster);
  if (written.error) return written;
  const { me, seated, auditReq, whose } = written;
  const noSeat = seatRefusal(me);
  if (noSeat) return noSeat;
  const wine = wineByLetter(tasting, letter);
  if (!wine && tasting.status !== 'planned') return REFUSE.noSuchGlass(letter);
  const refusal = scoringRefusal(tasting, wine);
  if (refusal) return refusal;

  const ranking = isRanked(tasting);
  if (ranking && (fields.scale !== undefined || (fields.score !== undefined && fields.score !== null && fields.score !== ''))) {
    return invalid('This tasting is ranked, not scored: put the wines of a flight in order instead.');
  }
  // The scale this taster scores on.
  const ownScale = tasting.ownScale && !ranking;
  let scale = tasting.scale;
  if (ownScale) {
    scale = fields.scale ?? me.scale ?? tasting.scale;
    if (!SCALES.includes(scale)) return invalid(`scale must be one of: ${SCALES.join(', ')}`);
  } else if (fields.scale !== undefined && fields.scale !== tasting.scale) {
    return invalid(`This tasting is scored on the ${tasting.scale}-point scale.`);
  }
  // A scale with nothing else is something to save only where it is the taster's to choose.
  const nothingElse = ['score', 'note', 'guess', 'grid', 'flavours'].every((field) => fields[field] === undefined);
  if (nothingElse && !(ownScale && fields.scale !== undefined)) return invalid('Send a score, a note, a guess, a grid or flavours');

  const before = entryOf(tasting, me, wine);
  const next = {
    score: before?.score ?? null, scale: before?.scale ?? scale, normalized: before?.normalized ?? null,
    note: before?.note ?? '', guess: before?.guess ?? null, grid: before?.grid ?? null, flavours: before?.flavours ?? [],
  };
  if (fields.guess !== undefined) {
    const asked = (tasting.guessFields || []).map((f) => f.field);
    if (!asked.length) return invalid('This tasting has no guessing.');
    const parsed = parseGuess(fields.guess, await vocabulary(), tasting.wines);
    if (parsed.error) return invalid(parsed.error);
    next.guess = parsed.guess && onlyAsked(parsed.guess, asked);
  }
  if (fields.grid !== undefined) {
    const asked = tasting.gridFields || [];
    if (!asked.length) return invalid('This tasting has no grid.');
    const read = readGridPatch(fields.grid, asked);
    if (read.error) return invalid(read.error);
    next.grid = mergeGrid(next.grid, read.patch, asked);
  }
  if (fields.flavours !== undefined) {
    if (!asksForFlavours(tasting)) return invalid('This tasting does not ask for flavours.');
    const read = parseFlavours(fields.flavours);
    if (read.error) return invalid(read.error);
    next.flavours = fields.flavoursShown === undefined ? read.flavours : withUnseen(before?.flavours, read.flavours, fields.flavoursShown);
  }
  if (fields.score !== undefined) {
    if (fields.score === null || fields.score === '') {
      Object.assign(next, { score: null, normalized: null, scale });
    } else {
      // A number, or a number as text; a body value of any other kind is no score.
      const sent = scalarOf(fields.score);
      const score = typeof sent === 'string' ? Number(sent) : sent;
      if (score === undefined || !isValidRating(score, scale)) return REFUSE.scoreInvalid(scale);
      Object.assign(next, { score, normalized: toNormalized(score, scale), scale });
    }
  }
  if (fields.note !== undefined) {
    if (fields.note !== null && typeof fields.note !== 'string') return invalid('note must be text');
    const note = fields.note === null ? '' : plainText(fields.note, LIMITS.note);
    if (note === null) return invalid(`note too long (max ${LIMITS.note} characters)`);
    next.note = note;
  }
  const rank = before?.rank ?? null;
  // Nothing the taster wrote is left in it. A rank still keeps the entry.
  const bare = next.score === null && !next.note && isEmptyGuess(next.guess) && isEmptyGrid(next.grid) && !next.flavours.length;
  const empty = bare && rank === null;
  const rememberScale = ownScale && me.scale !== scale;
  const changes = changesIn(['score', 'note', 'guess', 'grid', 'flavours'], putDown(before), putDown(next));
  if (rememberScale && fields.scale !== undefined) changes.saved.push('scale');
  const unchanged = before && before.score === next.score && before.scale === next.scale && before.note === next.note
    && JSON.stringify(before.guess ?? null) === JSON.stringify(next.guess ?? null) && sameGrid(before.grid, next.grid) && sameFlavours(before.flavours, next.flavours);
  if (unchanged || (!before && empty)) {
    // Nothing of the entry changes. A scale they chose is still theirs to keep.
    if (!rememberScale || fields.scale === undefined) return { entry: before ? entryOut(tasting, wine, before) : null, version: tasting.version, ...changes };
    const kept = await Tasting.findOneAndUpdate(
      { _id: tasting._id, status: 'running', ...seated },
      { $set: { 'tasters.$.scale': scale }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    ).lean();
    if (!kept) return REFUSE.changed();
    audit(auditReq, 'tasting.scale', kept, auditDetail(via, { ...whose, scale }));
    return { entry: before ? entryOut(kept, wine, before) : null, version: kept.version, ...changes };
  }

  // The wine the guess names, whether it was sent now or stands there from
  // before.
  const namedIn = (list) => (next.guess?.wine ? list.find((w) => sameId(w._id, next.guess.wine)) : null);
  const named = namedIn(tasting.wines);
  // Still running, this wine still hidden, this taster still in it: checked
  // by the write itself. And the wine the guess names still in the flight: when
  // it is taken out, the guesses go over to the same wine in another glass
  // (tastingOps.removeWine), and this write would put the old one back.
  const guard = {
    _id: tasting._id,
    status: 'running',
    wines: { $elemMatch: { _id: wine._id, revealedAt: null } },
    ...(named ? { 'wines._id': named._id } : {}),
    ...seated,
    // The tasting's scale is remembered as theirs only while they have none: another device may have chosen one since.
    ...(rememberScale && fields.scale === undefined ? { tasters: { $elemMatch: { ...seated.tasters.$elemMatch, scale: null } } } : {}),
  };
  const mine = { taster: me._id, wine: wine._id };
  // An entry is written whole, so what this save did not send goes back in as
  // it was read: the entry has to be the one that was read, or still none.
  // Where nothing the taster wrote is left it goes, unless it has a rank, and
  // that too is as it was read: an entry of nothing would hold the wine in the
  // flight (tastingOps.removeWine), and a rank must not go with a note.
  const asRead = {
    entries: before
      ? { $elemMatch: { ...mine, updatedAt: before.updatedAt ?? null, ...(bare ? { rank: empty ? null : { $ne: null } } : {}) } }
      : { $not: { $elemMatch: mine } },
  };
  // Later than what it takes the place of, so two saves in one millisecond are told apart.
  const now = new Date(Math.max(Date.now(), before?.updatedAt ? before.updatedAt.getTime() + 1 : 0));
  // The others' screens show who is done with a glass, not what they
  // entered: only what makes this taster done, a first score or guess
  // (tastingGuess.isDone), or that going away, is a change for them (nothing
  // here is where the wines are ranked: a place comes with saveRanking). The taster's own
  // screens read the scale they score on from the tasting, so a new one moves the version too; and an entry typed
  // in for a taster on paper is on every screen of the host's.
  const how = { ranked: ranking, grid: Boolean(tasting.gridFields?.length) };
  const bump = isDone(before, how) !== isDone({ ...next, rank }, how) || rememberScale || Boolean(whose.paper);
  // Taken out, changed or added.
  let write = { $push: { entries: { ...mine, ...next, updatedAt: now } } };
  if (empty) write = { $pull: { entries: mine } };
  else if (before) {
    write = {
      $set: {
        'entries.$[e].score': next.score, 'entries.$[e].scale': next.scale, 'entries.$[e].normalized': next.normalized,
        'entries.$[e].note': next.note, 'entries.$[e].guess': next.guess, 'entries.$[e].grid': next.grid,
        'entries.$[e].flavours': next.flavours, 'entries.$[e].updatedAt': now,
      },
    };
  }
  const updated = await Tasting.findOneAndUpdate(
    { ...guard, ...asRead },
    {
      ...write,
      $set: { ...write.$set, scoringBegun: true, ...(rememberScale ? { 'tasters.$[me].scale': scale } : {}) },
      ...(bump ? { $inc: { version: 1 } } : {}),
    },
    {
      returnDocument: 'after',
      arrayFilters: [...(write.$set ? [{ 'e.taster': me._id, 'e.wine': wine._id }] : []), ...(rememberScale ? [{ 'me._id': me._id }] : [])],
    },
  ).lean();
  if (!updated) {
    // The guard said no: say which part of it.
    const again = await loadFor(who, id);
    if (again.error) return again;
    const why = scoringRefusal(again.tasting, wineByLetter(again.tasting, letter));
    if (why) return why;
    const stands = entryOf(again.tasting, me, wine);
    // The last thing beside a rank was taken away as an order came or went:
    // the screen has that order to show before it sends this again.
    if (bare && hasRank(stands) !== (rank !== null)) return REFUSE.changed();
    // Another save got in first, or the wine the guess names has gone: once
    // more, from what there is now. Each time something else was saved, so
    // this ends.
    const moved = JSON.stringify(stands) !== JSON.stringify(before)
      || (rowById(again.tasting.tasters, String(me._id))?.scale ?? null) !== (me.scale ?? null)
      || (named && !namedIn(again.tasting.wines));
    return moved ? saveEntry({ req, via }, who, id, letter, fields, { forTaster }) : REFUSE.changed();
  }
  // That a grid was sent, never what is in it, and how many flavours, never one of them.
  audit(auditReq, 'tasting.score', updated, auditDetail(via, {
    ...whose, letter: wine.letter, ...(fields.grid !== undefined ? { grid: true } : {}), ...(fields.flavours !== undefined ? { flavours: next.flavours.length } : {}),
  }));
  const saved = entryOf(updated, me, wine);
  return { entry: saved ? entryOut(updated, wine, saved) : null, version: updated.version, ...changes };
}

// What a taster put in an entry, to tell what a save changed: the same number on another scale is another score.
const putDown = (entry) => ({
  score: entry && typeof entry.score === 'number' ? { score: entry.score, scale: entry.scale } : null,
  note: entry?.note,
  guess: entry?.guess,
  grid: entry?.grid,
  flavours: flavoursOf(entry),
});

// The wine a guess names is kept as that wine's id, which is the host's
// alone: the taster gets back the pick key of its row.
const entryOut = (tasting, wine, entry) => ({
  letter: wine.letter,
  score: entry.score,
  scale: entry.scale,
  note: entry.note,
  guess: entry.guess ? { ...entry.guess, wine: rowKeyOf(rowsByWine(tasting.wines), entry.guess.wine) } : null,
  ...(tasting.gridFields?.length ? { grid: gridOut(entry.grid, tasting.gridFields) } : {}),
  ...(asksForFlavours(tasting) ? { flavours: flavoursOf(entry) } : {}),
  ...(isRanked(tasting) ? { rank: entry.rank ?? null } : {}),
  updatedAt: entry.updatedAt,
});

// A guess keeps only what the tasting asks for: a field nobody is asked
// about is not stored.
function onlyAsked(guess, asked) {
  const has = (field) => asked.includes(field);
  const kept = {
    wine: has('wine') ? guess.wine : null,
    grapes: has('grape') ? guess.grapes : [],
    country: has('country') ? guess.country : null,
    region: has('region') ? guess.region : null,
    appellation: has('appellation') ? guess.appellation : '',
    vintage: has('vintage') ? guess.vintage : '',
    producer: has('producer') ? guess.producer : '',
    price: has('price') ? guess.price : null,
  };
  return isEmptyGuess(kept) ? null : kept;
}

/** "92/100", "17.5/20", "4.5/5": a score as a journal line can carry it in any language. */
const scoreText = (entry) => (entry.score === null ? '' : `${entry.score}/${entry.scale}`);
const hasRank = (entry) => Boolean(entry) && entry.rank !== null && entry.rank !== undefined;
/**
 * The same for a wine that was ranked: "#2/6", second of the six wines this
 * taster ranked in its flight. The # keeps the last place, "#6/6", from reading
 * like full marks. A bottle that joined late and that they did
 * not place is none of them, and neither is a faulty one (tastingTally
 * soundPlaces): last of three stays last.
 */
function rankText(tasting, me, wine, entry) {
  const placeOf = soundPlaces(tasting);
  const place = placeOf(entry);
  if (place === null) return '';
  const ranked = tasting.wines.filter((w) => w.flight === wine.flight && placeOf(entryOf(tasting, me, w)) !== null);
  return `#${place}/${ranked.length}`;
}

/** The day an evening is written down under in a member's journal and on their bottles: its date, or the day it started where it was held before that, as neither takes a day that has not come. */
const dayTasted = ({ date, startedAt }) => new Date(date && new Date(date) <= new Date() ? date : startedAt || Date.now()).toISOString();

/**
 * What a journal line says of a wine: the score or the rank, the note, and
 * behind them its flavours, as many as the line has room for. The note is never
 * cut for them.
 */
function journalLine(said, entry) {
  const line = said.filter(Boolean).join(' — ');
  const words = fitWords(flavoursOf(entry).map(({ name }) => name), PAIRING_NOTES_MAX - (line ? line.length + ' — '.length : 0));
  return [line, words].filter(Boolean).join(' — ');
}

/**
 * The member's answer to "Save your notes to your cellar?", asked once when
 * the results are out. Yes writes the evening into their journal — one
 * private entry, a wine a line, each with their score (or the rank they gave
 * it in its flight), note, flavours and grid (two entries when the flight is longer
 * than a journal entry holds) — and puts their score on each bottle of the flight
 * that is their own and still in the cellar: one they put in the flight
 * themselves and that belongs to them, never somebody else's, whatever they
 * may do in its cellar. A rank is no rating and goes onto no bottle. Of a wine
 * whose bottle was faulty (services/tastingFaulty) only the note goes along: a
 * score, a grid or a flavour of what was in that glass is none of the wine, and
 * without a note there is no line for it (services/tastingSaved). No writes
 * nothing.
 * Either way the question is not asked again.
 * REST POST /api/tastings/:id/notes and MCP save_tasting_notes.
 * → { saved, journalEntries: [ids], bottlesRated } | { error }, with
 * `already: true` where the question had been answered. A yes from a member who
 * gave nothing that is saved, a guess for one, makes no journal entry.
 */
async function saveNotes({ req, via }, id, save) {
  if (typeof save !== 'boolean') return invalid('save must be true or false');
  const loaded = await loadFor(asMember(req.user.id), id);
  if (loaded.error) return loaded;
  const { tasting, me } = loaded;
  const noSeat = seatRefusal(me);
  if (noSeat) return noSeat;
  if (tasting.status !== 'revealed' && tasting.status !== 'closed') return invalid('The results are not out yet.');
  if (me.notesAnsweredAt) return { saved: me.notesSaved, journalEntries: [], bottlesRated: 0, already: true };

  // Answer first, in one guarded step: a second tap finds it answered and
  // writes nothing twice.
  const claimed = await Tasting.findOneAndUpdate(
    { _id: tasting._id, tasters: { $elemMatch: { _id: me._id, notesAnsweredAt: null } } },
    { $set: { 'tasters.$.notesAnsweredAt': new Date(), 'tasters.$.notesSaved': save } },
    { returnDocument: 'after' },
  ).lean();
  if (!claimed) return { saved: me.notesSaved, journalEntries: [], bottlesRated: 0, already: true };
  if (!save) {
    audit(req, 'tasting.notes', claimed, auditDetail(via, { saved: false }));
    return { saved: false, journalEntries: [], bottlesRated: 0 };
  }

  // From the tasting as the answer found it: the host may have marked a glass as faulty since it was read.
  const scored = claimed.wines
    .map((wine) => ({ wine, entry: entryOf(claimed, me, wine) }))
    .filter(({ wine, entry }) => isSaved(entry, wine));
  const journalEntries = [];
  let bottlesRated = 0;
  try {
    const pairings = scored.map(({ wine, entry }) => ({
      bottle: wine.bottle || null,
      wine: wine.wineDefinition || null,
      wineName: wineLine(wine.label),
      vintage: wine.label?.vintage || '',
      notes: wine.faulty ? entry.note : journalLine([scoreText(entry) || rankText(claimed, me, wine, entry), entry.note], entry),
      grid: wine.faulty ? null : entry.grid ?? null,
    }));
    const parts = Math.ceil(pairings.length / MAX_PAIRINGS);
    for (let part = 0; part < parts; part++) {
      const made = await createJournalEntry(req.user.id, {
        date: dayTasted(tasting),
        title: parts > 1 ? `${tasting.name} (${part + 1}/${parts})` : tasting.name,
        occasion: 'tasting',
        visibility: 'private',
        pairings: pairings.slice(part * MAX_PAIRINGS, (part + 1) * MAX_PAIRINGS),
      }, req, { auditMeta: auditDetail(via, { tasting: String(tasting._id) }) });
      if (made.error) throw Object.assign(new Error(made.error.message), { refusal: made.error });
      journalEntries.push(made.entry._id);
    }
    bottlesRated = await rateOwnBottles(req, scored);
  } catch (err) {
    // Nothing reached the journal: let the question be asked again.
    if (!journalEntries.length) {
      await Tasting.updateOne(
        { _id: tasting._id, 'tasters._id': me._id },
        { $set: { 'tasters.$.notesAnsweredAt': null, 'tasters.$.notesSaved': false } },
      );
    }
    if (err.refusal) return { error: { status: err.refusal.status, message: err.refusal.message, code: null, body: { error: err.refusal.message } } };
    throw err;
  }
  audit(req, 'tasting.notes', claimed, auditDetail(via, { saved: true, wines: scored.length, bottlesRated }));
  return { saved: true, journalEntries, bottlesRated };
}

/** The bottle, when the member may change it (owner or editor of its cellar), else null. */
async function editableBottle(userId, bottleId) {
  const bottle = await Bottle.findById(bottleId);
  if (!bottle) return null;
  const cellar = await Cellar.findOne({ _id: bottle.cellar, deletedAt: null }).select('user members').lean();
  return mayEditBottlesOf(cellar, userId) ? bottle : null;
}

// The member's score on each bottle of the flight that is their own and still
// in the cellar: one they put in the flight, that belongs to them. A bottle
// has one rating, so a taster's yes never writes over the rating of a bottle
// that is somebody else's, also where they may edit its cellar. A bottle
// already drunk keeps what its drinking recorded; one that cannot be rated is
// left alone without failing the rest. A faulty one gets no rating: a cellar
// sorts, filters and averages by it, as if it were the wine's.
async function rateOwnBottles(req, scored) {
  let rated = 0;
  for (const { wine, entry } of scored) {
    if (wine.faulty || !wine.bottle || entry.score === null || !wine.addedBy || !sameId(wine.addedBy, req.user.id)) continue;
    const bottle = await editableBottle(req.user.id, wine.bottle);
    if (!bottle || !sameId(bottle.user, req.user.id) || bottle.status !== 'active') continue;
    const result = await updateBottleFields(bottle, { rating: entry.score, ratingScale: entry.scale }, req);
    if (!result.error) rated++;
  }
  return rated;
}

/**
 * The answer to "Mark it as drunk?", asked once of the member who put their
 * bottle in the flight, after that wine is revealed; never about a tasting
 * that did not start, where no bottle was opened. Yes marks the bottle as
 * drunk on the day of the tasting, with their own score and note when they
 * gave one; a faulty bottle with the note alone, since the rating of a drunk
 * bottle is carried over to the ones of the same wine still in the cellar
 * (services/drunkRatings). No leaves the bottle as it is. Either way it is not
 * asked again.
 * REST POST /api/tastings/:id/bottles/:letter and MCP save_tasting_notes.
 * → { drunk, bottleId } | { error }: `drunk` says that this call marked it.
 * With `already: true` where the question had been answered, also by the same
 * answer sent twice in one moment, and `gone: true` where a yes found the bottle
 * drunk, or given away or sold, before
 */
async function answerDrunk({ req, via }, id, letter, drunk) {
  if (typeof drunk !== 'boolean') return invalid('drunk must be true or false');
  const loaded = await loadFor(asMember(req.user.id), id);
  if (loaded.error) return loaded;
  const { tasting, me } = loaded;
  const wine = wineByLetter(tasting, letter);
  if (!wine) return REFUSE.noSuchGlass(letter);
  if (!tasting.startedAt || !wine.revealedAt || !wine.bottle || !wine.addedBy || !sameId(wine.addedBy, req.user.id)) {
    return REFUSE.notYourBottle();
  }
  const answered = { drunk: false, bottleId: wine.bottle, already: true };
  if (wine.drunkAnsweredAt) return answered;
  const bottle = drunk ? await editableBottle(req.user.id, wine.bottle) : null;
  if (drunk && !bottle) return REFUSE.bottleGone();
  const gone = Boolean(bottle) && CONSUMED_STATUSES.includes(bottle.status);

  // Answer first, in one guarded step, as saveNotes does: a second yes finds
  // it answered and marks nothing twice.
  const claimed = await Tasting.findOneAndUpdate(
    { _id: tasting._id, wines: { $elemMatch: { _id: wine._id, drunkAnsweredAt: null } } },
    { $set: { 'wines.$.drunkAnsweredAt': new Date() } },
    { returnDocument: 'after' },
  ).lean();
  if (!claimed) return answered;
  const marked = Boolean(bottle) && !gone;
  if (marked) {
    const entry = entryOf(tasting, me, wine);
    // As the answer found it, not as it was read.
    const { faulty } = wineByLetter(claimed, letter);
    // Nothing was marked: let the question be asked again.
    const askAgain = () => Tasting.updateOne({ _id: tasting._id, 'wines._id': wine._id }, { $set: { 'wines.$.drunkAnsweredAt': null } });
    try {
      const result = await consumeBottle(bottle, {
        reason: 'drank',
        consumedAt: dayTasted(tasting),
        ...(entry && entry.score !== null && !faulty ? { rating: entry.score, ratingScale: entry.scale } : {}),
        ...(entry && entry.note ? { note: entry.note } : {}),
      }, req);
      if (result.error) {
        await askAgain();
        return { error: { ...result.error, code: null, body: { error: result.error.message } } };
      }
    } catch (err) {
      // It may have failed at what comes after the bottle was marked. Then it is drunk, and that is the answer.
      if (!(await Bottle.exists({ _id: bottle._id, status: 'drank' }))) {
        await askAgain();
        throw err;
      }
      logger.warn({ err, bottle: String(bottle._id) }, 'a bottle was marked as drunk after a tasting, and what follows from it failed');
    }
  }
  audit(req, 'tasting.bottle_answer', claimed, auditDetail(via, { letter: wine.letter, drunk: marked }));
  return { drunk: marked, bottleId: wine.bottle, ...(gone ? { gone: true } : {}) };
}

module.exports = { saveEntry, saveNotes, answerDrunk, scoringRefusal, writtenFor };
