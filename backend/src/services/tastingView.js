/**
 * What one person may see of a tasting. Every screen and every MCP result
 * that shows a tasting is built here, so the rule "the server never sends a
 * blind wine's identity to someone who should not have it yet" has one
 * owner. REST GET /api/tastings[/:id], GET /api/tasting-guest/:id and the MCP
 * tools get_tasting, list_tastings and tasting_results read it, and so does
 * a member's data export (services/tastingErasure).
 *
 * Two lists carry the wines, and they never share an id:
 *   flight   wines by what they ARE — for the host, who put them there, a row
 *            for each bottle; for everyone in an open tasting before it
 *            starts; as a line-up for the tasters of a semi-blind one, a row
 *            for each wine, from the first day to the closed record
 *   glasses  wines by their LETTER, once the tasting has started: the asker's
 *            own score (or rank) and note, and after the host revealed a
 *            wine its name, the group's figures (on the tasting's scale, or
 *            as ranks) and everybody's scores; before that the host gets, of
 *            all the others, only what was typed in for the tasters on paper
 * `stats` says what the figures add up to (services/tastingStats), once no
 * wine is hidden any more.
 * A glass names its wine only when the asker may know it: the tasting is
 * open, the wine is revealed, they hold the key, or they brought it. A glass
 * never carries a wine's id or its pick key: the id belongs to the host's
 * flight rows, the pick key to the rows of a line-up, and a "which wine" guess
 * names its wine by that key.
 *
 * That a glass came out of a faulty bottle (services/tastingFaulty) everyone at
 * the table is told, by its letter. The host's flight row says it only where it
 * has the letter: on a row that does not, the mark would tie the wine to the one
 * glass that carries it. Where the wines are ranked a taster reads their order of
 * a hidden flight as they gave it, with that glass in it, and from its reveal on
 * every place is one among the sound wines (services/tastingTally soundPlaces).
 *
 * Where the tasting has a grid (services/tastingGrid) each glass holds the
 * asker's own, and from its reveal on everybody's, how many placed the wine on
 * each step, and its reference: the steps the registry's profile or the host
 * gives it. The reference follows from what the wine is, so it leaves here in
 * two places: on a revealed glass, and on the host's flight rows of the wines
 * that are theirs to answer for, which name the wine already. Never on a hidden
 * glass, not even one the asker may name, and on no row a taster reads.
 *
 * Where the tasters name flavours (services/tastingFlavours) a glass holds the
 * asker's own words, and from its reveal on everybody's, the group's and, for a
 * member, those of the wine's registry profile. Before that a word of somebody
 * else is not in here in any shape, nor that there is one, but for the host what
 * was typed in for a taster on paper. The profile says what the wine is: it is
 * looked up for revealed wines alone (contextFor), so there is none here to let
 * out for a hidden one.
 *
 * The same wine poured twice is one row of the line-up (services/tastingLineup)
 * with how many glasses there are of it. That one of them is still hidden
 * follows from that; which one it is nothing says. The host of a semi-blind
 * tasting gets the tasters' line-up as well, as a list of its own (lineup),
 * beside the flight they manage the bottles in.
 *
 * Where each taster brings a bottle (services/tastingBringers) a third list,
 * myWines, holds the asker's own with their ids and letters, and the host is
 * one of the tasters: a flight row of somebody else's wine says who brought
 * it and nothing of what it is until it is revealed. Once the letters are
 * dealt it also holds nothing that would tie its bringer to a glass. The row
 * of a bottle that comes after that is one: it appears with its glass, and in a
 * semi-blind tasting with its name in the line-up, so it says of nobody that
 * it is theirs. In a semi-blind one the host gets the line-up once it has
 * started, and matches the glasses like everyone. Not before: a name that
 * appears as somebody's bottle does would say who brought what, and a key that
 * changes on the row of their own wine that somebody else brought it too.
 *
 * Whoever waits for a seat (services/tastingSeats) reads what an invited member
 * does, the host and themselves, with their own place in the line. Who waits is
 * for the host alone to see; somebody seated is not told that anybody does. The
 * key and the card are for somebody seated.
 *
 * `cost` is what the evening cost, as services/tastingCost lets this person read
 * it: a total is a sum of prices, so nobody but the host is told that there is
 * one while a wine is hidden. The currency would tell it, since a tasting may get
 * its first with its cost: they read that where it is the currency of something
 * they are told, a price or their share.
 *
 * A group's page (services/tastingGroupView) tells members who were not there
 * what its evenings came to. All it reads of what a wine is, or of what anybody
 * entered, comes from closedRecords below, and from closed tastings only.
 *
 * And publicPage tells anyone who has the link of a host's write-up what
 * services/tastingWriteup puts on its page, read from a closed tasting without
 * its people and without anything they entered.
 */
const WineDefinition = require('../models/WineDefinition');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const Tasting = require('../models/Tasting');
const TastingGroup = require('../models/TastingGroup');
const { isValidId } = require('../utils/validation');
const { CONSUMED_STATUSES } = require('../config/constants');
const { GUEST_RETENTION_DAYS, LIMITS, GROUP, isRanked, asksForPrice, showsPrices, asksForFlavours, byLetter } = require('../config/tastings');
const { tallyFor, scoreOn, soundPlaces, withoutALoneJudge } = require('./tastingTally');
const { scoreGuess, isDone } = require('./tastingGuess');
const { levelsAsked, gridOut, levelsOut, referenceOut, calibrationOf } = require('./tastingGrid');
const { flavoursOf, profileFlavours, flavoursOut } = require('./tastingFlavours');
const { tastingStats } = require('./tastingStats');
const { isBringerOf, isHostsOwn } = require('./tastingBringers');
const { textMatcher, winesNamedIn } = require('./tastingSearch');
const { rowsByWine, rowKeyOf } = require('./tastingLineup');
const { seatedIn, waitingIn, placeOf, offerIn } = require('./tastingSeats');
const { costFor } = require('./tastingCost');
const { PAGE_FIELDS, isPublished, publishedWith, pageOf, writeupOut, writeupCan } = require('./tastingWriteup');
const { REFUSE, asMember, meIn, memberIn, loadFor, displayNames, LINK_STAGES, linkAdmits, mayEditBottlesOf, wineLine, heldOn } = require('./tastingShared');

const DAY_MS = 24 * 60 * 60 * 1000;
const sameId = (a, b) => String(a) === String(b);

// The number of the bag a wine goes in: the one it was dealt at the start
// (or when it came late), and before the start its place in the flight.
const bagOf = (wine, index) => wine.bag || index + 1;

/** Does this taster hold the key: may they know which letter is which wine before the reveal? */
function holdsKey(tasting, me) {
  if (tasting.keyHolder === 'host') return me.role === 'host';
  if (tasting.keyHolder === 'helper') return me.role === 'helper';
  // split: the host knows the bags, the helper the card, nobody both.
  // bringers: each knows the wine they brought, and nobody the others'.
  return false;
}

/** Did this person put the wine in the flight themselves? */
const isMine = (wine, me) => Boolean(me.user && wine.addedBy && sameId(wine.addedBy, me.user));

/** What a wine is, as the asker may read it. */
function identityOf(wine, me, ctx) {
  const live = wine.wineDefinition ? ctx.wines.get(String(wine.wineDefinition)) : null;
  const label = wine.label || {};
  return {
    name: (live ? live.name : label.name) || '',
    producer: (live ? live.producer : label.producer) || '',
    vintage: label.vintage || '',
    type: (live ? live.type : label.type) || null,
    // A link to the wine's page, only for a wine anyone may open.
    wineId: live ? live._id : null,
    mine: isMine(wine, me),
  };
}

/** What a wine is, for the guessing (models/Tasting answerSchema): all of it, as the host reads it. */
function answerOut(answer) {
  const a = answer || {};
  return {
    country: a.country && a.country.name ? { id: a.country.id, name: a.country.name } : null,
    region: a.region && a.region.name ? { id: a.region.id, name: a.region.name } : null,
    appellation: a.appellation || '',
    grapes: (a.grapes || []).map((g) => ({ id: g.id, name: g.name })),
    producer: a.producer || '',
    vintage: a.vintage || '',
    price: a.price ?? null,
    currency: a.currency || null,
  };
}

// The part of an answer each guess field stands for. 'wine' has none: the
// glass names its wine.
const ANSWER_KEYS = {
  grape: ['grapes'], country: ['country'], region: ['region'], appellation: ['appellation'],
  vintage: ['vintage'], producer: ['producer'], price: ['price', 'currency'],
};

/**
 * The answer as the tasters read it at the reveal: only the fields of it that
 * are told, which are the ones the tasting asks them to guess. What a bottle
 * cost, above all, is among them only where config/tastings showsPrices says so.
 */
function toldAnswerOut(answer, fields) {
  const whole = answerOut(answer);
  const asked = {};
  for (const field of fields) {
    for (const key of ANSWER_KEYS[field] || []) asked[key] = whole[key];
  }
  return asked;
}

/**
 * A guess as its own taster, or everyone after the reveal, reads it. The wine
 * it names goes out as the pick key of its row of the line-up, one key for
 * every glass of that wine. `rowOf` is what tastingLineup.rowsByWine made of
 * the wines.
 */
function guessOut(guess, rowOf) {
  if (!guess) return null;
  return {
    wine: rowKeyOf(rowOf, guess.wine),
    grapes: (guess.grapes || []).map((g) => ({ id: g.id, name: g.name })),
    country: guess.country ? { id: guess.country.id, name: guess.country.name } : null,
    region: guess.region ? { id: guess.region.id, name: guess.region.name } : null,
    appellation: guess.appellation || '',
    vintage: guess.vintage || '',
    producer: guess.producer || '',
    price: guess.price ?? null,
  };
}

// A wine's figures (services/tastingTally, on the tasting's scale, or as
// ranks) with how far the asker's own score or rank sits from the group's average.
function resultOut(figures, mine) {
  if (!figures) return null;
  return {
    ...figures,
    myDelta: figures.average === null || mine === null ? null : Math.round((mine - figures.average) * 100) / 100,
  };
}

// Each wine's own entries, sorted out once: a view asks for them glass by glass, and a long evening has thousands. → (wine) => [entry]
function entriesByWine(entries) {
  const of = new Map();
  for (const entry of entries) {
    const id = String(entry.wine);
    if (of.has(id)) of.get(id).push(entry);
    else of.set(id, [entry]);
  }
  return (wine) => of.get(String(wine._id)) || [];
}

/**
 * How a guess at a wine of this tasting is judged: (wine, guess) → what it
 * earns (services/tastingGuess), worked out once though the glass and the table
 * of the guessers both ask. `rowOf` as for guessOut.
 */
function judgeOf(tasting, rowOf) {
  const judged = new Map();
  return (wine, guess) => {
    if (!judged.has(wine)) judged.set(wine, new Map());
    const known = judged.get(wine);
    if (!known.has(guess)) known.set(guess, scoreGuess(tasting.guessFields, wine, guess, tasting.currency, rowOf.get(String(wine._id))));
    return known.get(guess);
  };
}

/**
 * The guessing game's table: each taster's points over the revealed wines, out
 * of the same total for all of them (a glass nobody guessed at still counts, one
 * from a faulty bottle does not), for everyone who entered anything for one of
 * them. Whoever did so only for a glass that is still hidden is not in it: their
 * row would tell the table that they did.
 * → [{ taster, points, of }], the most points first
 */
function guessTable(tasting, pointsFor, entriesOf = entriesByWine(tasting.entries || [])) {
  const entries = tasting.entries || [];
  const revealedWines = (tasting.wines || []).filter((w) => w.revealedAt);
  const total = Math.round(revealedWines.reduce((sum, wine) => sum + pointsFor(wine, null).of, 0) * 100) / 100;
  const revealedIds = new Set(revealedWines.map((wine) => String(wine._id)));
  const rows = new Map();
  for (const e of entries) {
    if (revealedIds.has(String(e.wine)) && !rows.has(String(e.taster))) rows.set(String(e.taster), { taster: e.taster, points: 0, of: total });
  }
  for (const wine of revealedWines) {
    for (const e of entriesOf(wine)) {
      const row = rows.get(String(e.taster));
      row.points = Math.round((row.points + pointsFor(wine, e.guess).points) * 100) / 100;
    }
  }
  return [...rows.values()].sort((a, b) => b.points - a.points);
}

/**
 * The group whose evening this is, as `me` reads it. Its name for everyone in
 * the tasting; its id, which opens its page, for who has a row in the group.
 */
function groupOut(group, me) {
  if (!group) return null;
  return { ...(memberIn(group, me.user) ? { id: group._id } : {}), name: group.name };
}

/**
 * The tasting as `me` (their own taster row) may see it. Pure: `ctx` holds
 * what had to be looked up — names: Map(user id → name), wines: Map(registry
 * wine id → { _id, name, producer, type }) for wines anyone may open,
 * askDrunk: Set(bottle id) of the asker's own bottles still to be answered,
 * group: the group it belongs to, where there is one,
 * member: whether they are a member who is not on a public demo session, who
 * reads a wine's profile to the step (tastingGrid.referenceOut) and its flavours,
 * and profiles: Map(registry wine id → tastingFlavours.profileFlavours) of the
 * revealed wines, for such a member where flavours are named.
 */
function buildView(tasting, me, ctx) {
  const isHost = me.role === 'host';
  const joined = me.state === 'joined';
  const started = tasting.status !== 'planned';
  const closed = tasting.status === 'closed';
  const key = joined && holdsKey(tasting, me);
  const wines = tasting.wines || [];
  const entries = tasting.entries || [];
  const entriesOf = entriesByWine(entries);
  const brought = (wine) => joined && isBringerOf(tasting, wine, me);
  const faultyOut = (wine) => (wine.faulty ? { faulty: true } : {});
  const mayKnow = (wine) => tasting.mode === 'open' || Boolean(wine.revealedAt) || closed || (started && key) || brought(wine);

  const guessFields = (tasting.guessFields || []).map(({ field, points }) => ({ field, points }));
  const guessing = guessFields.length > 0;
  const matching = guessFields.some((f) => f.field === 'wine');
  const told = guessFields.map((f) => f.field);
  if (showsPrices(tasting) && !asksForPrice(guessFields)) told.push('price');
  // Which wines are one row of the line-up: only a semi-blind tasting has one.
  const rowOf = rowsByWine(tasting.mode === 'semi_blind' ? wines : []);
  const pointsFor = judgeOf(tasting, rowOf);
  const ranking = isRanked(tasting);
  const soundPlaceOf = ranking ? soundPlaces(tasting) : undefined;
  const rankOut = (entry, revealed = false) => (ranking ? { rank: revealed ? soundPlaceOf(entry) : entry.rank ?? null } : {});
  // Nothing of a grid is said where there is none, nor of levels where only words are asked for.
  const gridFields = tasting.gridFields || [];
  const levels = levelsAsked(gridFields);
  const gridFor = (entry) => (gridFields.length ? { grid: gridOut(entry.grid, gridFields) } : {});
  const referenceFor = (wine) => (levels.length ? { reference: referenceOut(wine.answer?.structure, levels, ctx.member) } : {});
  const flavoured = asksForFlavours(tasting);
  const flavoursFor = (entry) => (flavoured ? { flavours: flavoursOf(entry) } : {});
  const profileFor = (wine) => (ctx.member && wine.wineDefinition && ctx.profiles?.get(String(wine.wineDefinition))) || null;

  // The tasters without a phone: the host types in what they wrote, and has
  // to see it before the reveal to check and correct it.
  const onPaper = new Set((tasting.tasters || []).filter((t) => t.paper && !t.user).map((t) => String(t._id)));

  const nameOf = (taster) => (taster.user ? ctx.names.get(String(taster.user)) || '' : taster.guestName || '');
  // The name of the one who brought this wine; null when they are no longer in the tasting.
  const bringerName = (wine) => {
    const bringer = wine.broughtBy ? (tasting.tasters || []).find((t) => sameId(t._id, wine.broughtBy)) : null;
    return (bringer && nameOf(bringer)) || null;
  };
  const visibleTasters = (tasting.tasters || []).filter((t) => {
    if (isHost) return true;
    if (!joined) return t.role === 'host' || sameId(t._id, me._id);
    return t.state === 'joined';
  });

  // The line-up of a semi-blind tasting: which wines are in it, in an order
  // that says nothing about the glasses. It stays to the end, so the results
  // can name the wine each taster picked.
  // A row carries its pick key only where a glass can be matched to it. The
  // key is random and no glass carries one, so it says nothing about the
  // letters. `count` is how many glasses there are of a wine that is poured
  // more than once, `letters` which glasses of it are revealed. By name, and
  // two rows that read the same by that key: their order in the flight is the
  // one they were put in.
  const lineupRows = () => {
    const called = (row) => `${row.wine.producer} ${row.wine.name} ${row.wine.vintage}`;
    return [...new Set(rowOf.values())]
      .map((same) => {
        const [first] = same;
        const letters = joined ? same.filter((wine) => wine.revealedAt && wine.letter).sort(byLetter).map((wine) => wine.letter) : [];
        return {
          key: first.pick || '',
          row: {
            ...(matching && first.pick ? { id: first.pick } : {}),
            wine: { ...identityOf(first, me, ctx), mine: same.some((wine) => isMine(wine, me)) },
            ...(same.length > 1 ? { count: same.length } : {}),
            ...(letters.length ? { letters } : {}),
          },
        };
      })
      .sort((a, b) => called(a.row).localeCompare(called(b.row)) || a.key.localeCompare(b.key))
      .map(({ row }) => row);
  };

  // ── flight ──
  let flight = null;
  let lineup = null;
  if (isHost) {
    // Somebody else's bottle once the letters are dealt: that it is there, and
    // whose, unless it came late: then the row and the glass came together. A
    // late bottle's bag number is the number of its letter, a flight may hold
    // one bottle, and an id tells when a wine was put in.
    const hiddenRows = [];
    if (tasting.mode === 'semi_blind' && (started || tasting.keyHolder !== 'bringers')) lineup = lineupRows();
    flight = wines.flatMap((wine, i) => {
      const own = isHostsOwn(tasting, wine, me);
      if (!own && started && !mayKnow(wine)) {
        hiddenRows.push({ revealed: false, letter: null, wine: null, broughtBy: wine.late ? null : bringerName(wine) });
        return [];
      }
      const row = { id: wine._id, bag: bagOf(wine, i), flight: wine.flight, revealed: Boolean(wine.revealedAt), letter: null, wine: null };
      if (!own) {
        row.broughtBy = bringerName(wine);
        // Somebody else's bottle: that it is there, and no more. Not its pick
        // key either, which would tie who brought it to a row of the line-up.
        if (!mayKnow(wine)) return row;
      }
      return {
        ...row,
        // The row of the line-up beside it this bottle is one of.
        ...(matching && lineup ? { pick: rowKeyOf(rowOf, wine._id) } : {}),
        wine: identityOf(wine, me, ctx),
        hasBottle: Boolean(wine.bottle),
        letter: wine.letter && (mayKnow(wine)) ? wine.letter : null,
        ...(mayKnow(wine) ? faultyOut(wine) : {}),
        // What the guesses are judged against: the host's to check and correct,
        // so all of it, with the currency a price is on record in. Of a wine
        // somebody else brought the host reads what the tasters read, when they do.
        ...(own ? { answer: answerOut(wine.answer) } : {}),
        ...(!own && wine.revealedAt ? { answer: toldAnswerOut(wine.answer, told) } : {}),
        ...(own || wine.revealedAt ? referenceFor(wine) : {}),
      };
    });
    // By name, after the rest: where a row stands says as much as a number.
    flight.push(...hiddenRows.sort((a, b) => (a.broughtBy || '').localeCompare(b.broughtBy || '')));
  } else if (tasting.mode === 'open' && !started) {
    flight = wines.map((wine) => ({ flight: wine.flight, wine: identityOf(wine, me, ctx) }));
  } else if (tasting.mode === 'semi_blind') {
    flight = lineupRows();
  }

  // ── glasses ──
  let glasses = null;
  if (started && joined) {
    const revealedWines = wines.filter((w) => w.revealedAt);
    const tally = tallyFor(tasting, revealedWines, soundPlaceOf);
    glasses = wines.filter((w) => w.letter).map((wine) => {
      const forWine = entriesOf(wine);
      const mine = forWine.find((e) => sameId(e.taster, me._id)) || null;
      const revealed = Boolean(wine.revealedAt);
      const glass = {
        letter: wine.letter,
        flight: wine.flight,
        revealed,
        revealedAt: wine.revealedAt,
        ...faultyOut(wine),
        wine: mayKnow(wine) ? identityOf(wine, me, ctx) : null,
        my: mine
          ? { score: mine.score, scale: mine.scale, ...rankOut(mine, revealed), note: mine.note, updatedAt: mine.updatedAt, ...(guessing ? { guess: guessOut(mine.guess, rowOf) } : {}), ...gridFor(mine), ...flavoursFor(mine) }
          : null,
      };
      if (revealed) {
        glass.result = resultOut(tally.get(String(wine._id)), ranking ? soundPlaceOf(mine) : scoreOn(mine, tasting.scale));
        glass.scores = forWine.map((e) => ({
          taster: e.taster, score: e.score, scale: e.scale, normalized: e.normalized, ...rankOut(e, true), note: e.note,
          ...(guessing ? { guess: guessOut(e.guess, rowOf), points: pointsFor(wine, e.guess) } : {}), ...gridFor(e), ...flavoursFor(e),
        }));
        if (levels.length) Object.assign(glass, { levels: levelsOut(wine, forWine, mine, levels), ...referenceFor(wine) });
        if (flavoured) glass.flavours = flavoursOut(wine, forWine, mine, profileFor(wine));
        if (told.length) glass.answer = toldAnswerOut(wine.answer, told);
        if (tasting.bring) glass.broughtBy = bringerName(wine);
        // Only a bottle that was poured: a tasting closed before it started
        // opened none. And only of the one who put it in: where nobody knows
        // what the others brought, two can have brought the same bottle.
        glass.askDrunk = Boolean(tasting.startedAt && wine.bottle && !wine.drunkAnsweredAt
          && me.user && wine.addedBy && sameId(wine.addedBy, me.user) && ctx.askDrunk.has(String(wine.bottle)));
      } else if (isHost) {
        // Who is done with it (tastingGuess.isDone), never what they entered.
        glass.scoredBy = forWine.filter((e) => isDone(e, { ranked: ranking, grid: gridFields.length > 0 })).map((e) => e.taster);
        // The one exception: what was typed in for the tasters on paper.
        if (onPaper.size) {
          glass.paper = forWine.filter((e) => onPaper.has(String(e.taster))).map((e) => ({
            taster: e.taster, score: e.score, scale: e.scale, ...rankOut(e), note: e.note, ...(guessing ? { guess: guessOut(e.guess, rowOf) } : {}), ...gridFor(e), ...flavoursFor(e),
          }));
        }
      }
      return glass;
    }).sort(byLetter);
  }

  // The asker's own bottles, where each taster brings one: what it is and the
  // letter to write on it, for them alone.
  const myWines = wines.filter(brought).map((wine) => ({
    id: wine._id, wine: identityOf(wine, me, ctx), letter: wine.letter || null, answer: answerOut(wine.answer),
  }));

  // The helper's card in a split tasting: what to write on each numbered bag.
  let card = null;
  if (joined && started && !closed && tasting.keyHolder === 'split' && me.role === 'helper') {
    card = wines.map((wine, i) => ({ bag: bagOf(wine, i), letter: wine.letter })).filter((row) => row.letter)
      .sort((a, b) => a.bag - b.bag);
  }

  const leaderboard = guessing && started && joined ? guessTable(tasting, pointsFor, entriesOf) : null;

  // How the asker's own steps lie to the others' and to the references, over
  // the revealed wines: worked out here and stored nowhere. A faulty bottle's
  // wine is no measure of anybody's palate.
  const compared = (glasses || []).filter((glass) => glass.levels && !glass.faulty);
  const calibration = compared.length ? calibrationOf(compared, levels) : null;

  const myEntries = entries.filter((e) => sameId(e.taster, me._id));
  const resultsOut = tasting.status === 'revealed' || closed;
  const hasGuests = (tasting.tasters || []).some((t) => !t.user);
  // While people come and go: afterwards nobody can, and it says nothing any more who waited for their seat.
  const seating = LINK_STAGES.includes(tasting.status);
  // What it all adds up to would say something of a wine that is still hidden.
  const nothingHidden = resultsOut && wines.every((w) => w.revealedAt);
  const cost = costFor(tasting, me);
  const readsCurrency = isHost || showsPrices(tasting) || cost !== null;

  return {
    id: tasting._id,
    name: tasting.name,
    date: tasting.date,
    place: tasting.place,
    theme: tasting.theme,
    mode: tasting.mode,
    keyHolder: tasting.keyHolder,
    bring: Boolean(tasting.bring),
    method: ranking ? 'rank' : 'score',
    scale: tasting.scale,
    ownScale: tasting.ownScale,
    revealStep: tasting.revealStep,
    guessFields,
    gridFields,
    drill: Boolean(tasting.drill),
    flavourMode: tasting.flavourMode || 'off',
    currency: (readsCurrency && tasting.currency) || null,
    showPrices: Boolean(tasting.showPrices),
    // How many people taste, or null for no limit. counts.tasters is how many seats are taken.
    seats: tasting.seats ?? null,
    status: tasting.status,
    version: tasting.version,
    startedAt: tasting.startedAt,
    revealedAt: tasting.revealedAt,
    closedAt: tasting.closedAt,
    host: { name: ctx.names.get(String(tasting.host)) || '' },
    group: groupOut(ctx.group, me),
    me: {
      tasterId: me._id,
      role: me.role,
      state: me.state,
      guest: !me.user,
      name: nameOf(me),
      scale: (tasting.ownScale && me.scale) || tasting.scale,
      holdsKey: started && key,
      // Their place in the line for a seat, from 1, and what an invited member's yes gets them (services/tastingSeats).
      place: placeOf(tasting, me),
      offer: me.state === 'invited' ? offerIn(tasting) : null,
    },
    can: {
      edit: isHost && !closed,
      arrange: isHost && tasting.status === 'planned',
      addWines: isHost && (tasting.status === 'planned' || tasting.status === 'running'),
      bring: joined && Boolean(tasting.bring) && (tasting.status === 'planned' || tasting.status === 'running'),
      // As long as whoever is asked can say yes.
      invite: isHost && seating,
      // Give a seat to somebody on the waiting list.
      seat: isHost && seating,
      start: isHost && tasting.status === 'planned',
      reveal: isHost && tasting.status === 'running',
      markFaulty: isHost && (tasting.status === 'running' || tasting.status === 'revealed'),
      close: isHost && !closed,
      // Note what it cost and who has paid, also once it is closed.
      cost: isHost,
      delete: isHost,
      score: joined && tasting.status === 'running',
      respond: me.state === 'invited' && seating,
      leave: !isHost,
      // Make a group of its people, where it has none yet; put it in one, or take it out.
      makeGroup: isHost && !ctx.group,
      setGroup: isHost,
      ...writeupCan(tasting, isHost),
    },
    counts: {
      wines: wines.length,
      flights: new Set(wines.map((w) => w.flight)).size,
      tasters: seatedIn(tasting),
      ...(isHost ? { waiting: waitingIn(tasting).length } : {}),
      revealed: wines.filter((w) => w.revealedAt).length,
    },
    tasters: visibleTasters.map((t) => ({
      id: t._id, name: nameOf(t), role: t.role, state: t.state, guest: !t.user, me: sameId(t._id, me._id),
      // The host invites by account: they are told which accounts are in already.
      ...(isHost && t.user ? { userId: t.user } : {}),
      // And whose sheets are theirs to type in.
      ...(isHost && onPaper.has(String(t._id)) ? { paper: true } : {}),
      // Who waits, and where in the line, and who has their seat from there: a guest is told of it by nobody but the host.
      ...(isHost && t.state === 'waiting' ? { place: placeOf(tasting, t) } : {}),
      ...(isHost && seating && t.state === 'joined' && t.waitingSince ? { waited: true } : {}),
    })),
    flight,
    // The host's line-up beside the flight of a semi-blind tasting; else null.
    lineup,
    glasses,
    myWines,
    leaderboard,
    stats: glasses && nothingHidden ? tastingStats(tasting, me._id, soundPlaceOf) : null,
    // The host's text about a closed tasting and its page (services/tastingWriteup).
    writeup: writeupOut(tasting, me, (wine) => calledIn({ is: wine }, ctx.wines)),
    calibration,
    card,
    cost,
    // Open as long as it lets people in: not once every wine is revealed.
    join: isHost ? { open: linkAdmits(tasting), code: tasting.joinCode || null } : null,
    prompts: {
      // "Save your notes to your cellar?" — a member, once, when the results are out.
      notes: Boolean(me.user && joined && resultsOut && !me.notesAnsweredAt && myEntries.length),
      notesSaved: Boolean(me.notesSaved),
    },
    // When the guests' names and entries are deleted: so the host and the
    // guests can be told. Null while the tasting is open or holds no guest.
    guestsDeletedAt: closed && hasGuests && tasting.closedAt
      ? new Date(new Date(tasting.closedAt).getTime() + GUEST_RETENTION_DAYS * DAY_MS)
      : null,
  };
}

/**
 * The registry wines behind these wines of a flight, by id. Not one still
 * waiting for its identity (a private draft is one too): such a wine reads
 * from the label kept with the tasting and gets no link.
 */
async function openWines(wines) {
  const ids = [...new Set(wines.map((w) => w.wineDefinition).filter(Boolean).map(String))];
  if (!ids.length) return new Map();
  const found = await WineDefinition.find({ _id: { $in: ids }, pendingIdentity: { $ne: true } }).select('name producer type').lean();
  return new Map(found.map((w) => [String(w._id), w]));
}

/**
 * The flavours of the registry profiles of these wines, by the registry wine's
 * id. Not of one whose page not everyone may open, as in openWines, nor of a
 * record that is no wine.
 */
async function profilesOf(wines) {
  const ids = [...new Set(wines.map((w) => w.wineDefinition).filter(Boolean).map(String))];
  if (!ids.length) return new Map();
  const found = await WineDefinition.find({ _id: { $in: ids }, pendingIdentity: { $ne: true }, nonWine: { $ne: true } })
    .select(['flavors', 'description', 'heldAt', 'source', 'generatedAt', 'localized'].map((field) => `aiProfile.${field}`).join(' ')).lean();
  return new Map(found.map((w) => [String(w._id), profileFlavours(w)]));
}

/** Look up what buildView needs for this tasting and this asker (`who`, services/tastingShared). */
async function contextFor(tasting, me, who) {
  const member = Boolean(me.user) && !who.demo;
  const memberIds = [tasting.host, ...(tasting.tasters || []).map((t) => t.user)].filter(Boolean);
  // The asker's own bottles that wait for "mark as drunk?": poured (the
  // tasting did start), revealed, not answered, still in a cellar they may
  // change, not drunk already.
  const waiting = me.user && tasting.startedAt
    ? (tasting.wines || []).filter((w) => w.bottle && w.revealedAt && !w.drunkAnsweredAt && w.addedBy && sameId(w.addedBy, me.user))
    : [];
  const [names, wines, bottles, group, profiles] = await Promise.all([
    displayNames(memberIds),
    openWines(tasting.wines || []),
    waiting.length ? Bottle.find({ _id: { $in: waiting.map((w) => w.bottle) } }).select('cellar status').lean() : [],
    // Null where it points at a group that is gone: that reads as no group.
    tasting.group ? TastingGroup.findById(tasting.group).select('name members.user').lean() : null,
    // Of no hidden wine, whoever asks: the profile says what is in the glass.
    member && me.state === 'joined' && asksForFlavours(tasting) ? profilesOf((tasting.wines || []).filter((w) => w.revealedAt)) : new Map(),
  ]);
  const askDrunk = new Set();
  if (bottles.length) {
    const cellars = await Cellar.find({ _id: { $in: bottles.map((b) => b.cellar) }, deletedAt: null }).select('user members').lean();
    const editable = new Set(cellars.filter((c) => mayEditBottlesOf(c, me.user)).map((c) => String(c._id)));
    for (const b of bottles) {
      if (editable.has(String(b.cellar)) && !CONSUMED_STATUSES.includes(b.status)) askDrunk.add(String(b._id));
    }
  }
  return { names, wines, askDrunk, group, member, profiles };
}

/** The view of a tasting already in hand, for the one asking; null when they are not in it. */
async function viewOf(tasting, who) {
  const me = meIn(tasting, who);
  if (!tasting || !me) return null;
  return buildView(tasting, me, await contextFor(tasting, me, who));
}

/**
 * The tasting for the one asking. `since` is the version their screen holds:
 * when nothing moved they get { unchanged: true, version } and no tasting.
 * → { view } | { unchanged, version } | { error }
 */
async function getView(who, id, { since } = {}) {
  if (since !== undefined && Number.isInteger(since)) {
    const probe = await loadForProbe(who, id);
    if (probe.error) return probe;
    if (probe.version === since) return { unchanged: true, version: since };
  }
  const loaded = await loadFor(who, id);
  if (loaded.error) return loaded;
  return { view: buildView(loaded.tasting, loaded.me, await contextFor(loaded.tasting, loaded.me, who)) };
}

// The poll's cheap read: only what says "is it theirs" and "did it move".
async function loadForProbe(who, id) {
  if (!who || !isValidId(id)) return REFUSE.notFound();
  const tasting = await Tasting.findById(id)
    .select('version tasters._id tasters.user tasters.state tasters.guestKeyHash').lean();
  if (!tasting || !meIn(tasting, who)) return REFUSE.notFound();
  return { version: tasting.version };
}

const STATUS_ORDER = { running: 0, planned: 1, revealed: 2, closed: 3 };

// How many tastings a search looks into before the server sees to everybody
// else: for a list at its longest the whole takes a good part of a second.
const LOOKED_INTO_IN_A_ROW = 10;
const othersTurn = () => new Promise((resolve) => { setImmediate(resolve); });

// A wine as the screens write it, its vintage last (frontend config/tastings
// wineLine): what a member reads there, or pastes from there, is found.
const asShown = (wine) => [wineLine(wine), wine.vintage].filter(Boolean).join(' ');

/**
 * The rows a member's search text is found in: by their name or place, else
 * by a wine the member's own view of that tasting names to them.
 */
async function rowsWith(matches, rows, userId) {
  const others = rows.filter((row) => !matches(row.name) && !matches(row.place));
  const ctx = { names: new Map(), wines: await openWines(others.flatMap((row) => row.wines || [])), askDrunk: new Set() };
  const viewOfRow = (row) => buildView({ ...row, entries: [] }, meIn(row, asMember(userId)), ctx);
  const without = new Set();
  for (const [i, row] of others.entries()) {
    if (i && i % LOOKED_INTO_IN_A_ROW === 0) await othersTurn();
    if (!winesNamedIn(viewOfRow(row)).some((wine) => matches(asShown(wine)))) without.add(row);
  }
  return rows.filter((row) => !without.has(row));
}

/**
 * The member's tastings: the ones they host and the ones they are in, or are
 * invited to and can still join, running first, then planned by date, then the
 * past, newest first. At most LIMITS.listed of them, the most recently changed;
 * `truncated` says when there are more. With `query`, only the ones of these it
 * is found in (services/tastingSearch): their name, their place, or a wine the
 * member may know to be in them. REST GET /api/tastings[?q=] and MCP
 * list_tastings. → { tastings: [...], truncated }
 */
async function listTastings(userId, { query } = {}) {
  const matches = textMatcher(query);
  // One more than is listed, to know whether any was left out.
  const found = await Tasting.find({
    tasters: { $elemMatch: { user: userId, state: { $ne: 'declined' } } },
    // An evening they never answered and can no longer come to is none of theirs.
    $nor: [{ status: { $nin: LINK_STAGES }, tasters: { $elemMatch: { user: userId, state: 'invited' } } }],
  })
    // A search builds the member's view of each, and leaves out what no view
    // takes a wine's name from: the entries, the results, the guessing's answers, a write-up's text.
    .select(matches
      ? '-entries -wines.answer -wines.result -writeup.text'
      : 'name date place status mode host seats updatedAt startedAt closedAt writeup.token wines._id tasters._id tasters.user tasters.role tasters.state tasters.waitingSince')
    .sort({ updatedAt: -1 })
    .limit(LIMITS.listed + 1)
    // A batch is made into objects in one go, and whole tastings are large.
    .batchSize(50)
    .lean();
  const read = found.slice(0, LIMITS.listed);
  const rows = matches ? await rowsWith(matches, read, userId) : read;
  const names = await displayNames(rows.map((r) => r.host));
  const tastings = rows.map((r) => {
    const me = (r.tasters || []).find((t) => t.user && sameId(t.user, userId));
    return {
      id: r._id,
      name: r.name,
      date: r.date,
      place: r.place,
      status: r.status,
      mode: r.mode,
      host: { name: names.get(String(r.host)) || '' },
      role: me.role,
      state: me.state,
      // As the tasting itself says them: buildView's seats, me.place and me.offer.
      seats: r.seats ?? null,
      waitingPlace: placeOf(r, me),
      offer: me.state === 'invited' ? offerIn(r) : null,
      wines: (r.wines || []).length,
      tasters: seatedIn(r),
      // Its host's write-up has a page, which whoever was there may pass on.
      ...(isPublished(r) && me.state === 'joined' ? { published: true } : {}),
      updatedAt: r.updatedAt,
    };
  });
  const when = (t) => new Date(t.date || t.updatedAt).getTime();
  tastings.sort((a, b) => {
    if (STATUS_ORDER[a.status] !== STATUS_ORDER[b.status]) return STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    return a.status === 'planned' ? when(a) - when(b) : when(b) - when(a);
  });
  return { tastings, truncated: found.length > read.length };
}

// ── What a group's page may know of an evening ──────────────────────────────

/** Of these rows the ones in first place, so many of each flight; rows of an evening that names no flight are one. */
function firstOfEach(rows) {
  const named = new Map();
  return rows.filter((row) => {
    const so = named.get(row.flight) || 0;
    if (row.rank !== 1 || so >= GROUP.winners) return false;
    named.set(row.flight, so + 1);
    return true;
  });
}

/**
 * What a closed tasting came to, for the page of its group: the group's figures
 * and one sum for each member who guessed. Never what anybody entered. Null for
 * a tasting that is not closed: only then is no wine hidden any more, whatever
 * a caller asks for. The figures are the frozen ones, and where a close was cut
 * short before they were, the ones its entries give.
 *
 * `winners` are the wines in first place, at most GROUP.winners where it is
 * shared; where the wines were ranked in several flights the first of each
 * flight, as many of it. `scored` are the wines enough of the table gave a score,
 * but for one whose bottle was faulty: that one wins nothing and is never among
 * the best, and there was nothing to earn on it.
 * An average rank is no score, so an evening that was ranked has winners and
 * nothing to compare with another evening's. A wine only one taster judged comes
 * without an average, and where the wines were ranked it wins nothing
 * (tastingTally.withoutALoneJudge).
 * → { id, name, date, winners, scored, guessers: [{ user, points, of }] } | null
 */
function closedRecordOf(tasting) {
  if (!tasting || tasting.status !== 'closed') return null;
  const wines = (tasting.wines || []).filter((wine) => wine.letter);
  const tally = tallyFor(tasting, wines);
  const ranked = isRanked(tasting);
  const several = new Set(wines.map((wine) => wine.flight)).size > 1;
  const rowOf = (wine) => {
    const { average, count, rank } = withoutALoneJudge(tasting, tally.get(String(wine._id)));
    return {
      is: { wineDefinition: wine.wineDefinition, label: wine.label },
      average, count, rank, scale: ranked ? null : tasting.scale, ...(ranked && several ? { flight: wine.flight } : {}),
    };
  };
  const inOrder = wines.sort((a, b) => (ranked ? a.flight - b.flight : 0) || byLetter(a, b));
  const memberOf = new Map((tasting.tasters || []).filter((t) => t.user && t.state === 'joined').map((t) => [String(t._id), t.user]));
  const judged = (tasting.guessFields || []).length
    ? guessTable(tasting, judgeOf(tasting, rowsByWine(tasting.mode === 'semi_blind' ? tasting.wines : [])))
    : [];
  return {
    id: tasting._id,
    name: tasting.name,
    date: heldOn(tasting),
    winners: firstOfEach(inOrder.map(rowOf)),
    scored: ranked ? [] : inOrder.filter((wine) => !wine.faulty).map(rowOf).filter((row) => row.count >= GROUP.bestMinScores),
    guessers: judged.filter((row) => row.of > 0 && memberOf.has(String(row.taster)))
      .map(({ taster, points, of }) => ({ user: memberOf.get(String(taster)), points, of })),
  };
}

// What a closed record is made of, and nothing beside it: the notes, the grids and the flavours of an evening are most of what
// it weighs, and a page reads up to GROUP.statTastings of them.
const RECORD_FIELDS = [
  'name date startedAt status mode method scale currency guessFields tasters._id tasters.user tasters.state',
  ...['_id', 'letter', 'flight', 'faulty', 'pick', 'revealedAt', 'wineDefinition', 'label'].map((field) => `wines.${field}`),
  ...['country', 'region', 'appellation', 'grapes', 'producer', 'vintage', 'price', 'currency'].map((field) => `wines.answer.${field}`),
  ...['average', 'count', 'spread', 'low', 'high', 'rank'].map((field) => `wines.result.${field}`),
  ...['taster', 'wine', 'score', 'scale', 'normalized', 'rank', 'guess'].map((field) => `entries.${field}`),
].join(' ');

/**
 * The records of these tastings of a group, by id. The filter asks for closed
 * ones itself. Read one after the other, since a tasting is large and only the
 * little that is made of it is kept. For services/tastingGroupView.
 * → Map(tasting id → closedRecordOf)
 */
async function closedRecords(groupId, ids) {
  const records = new Map();
  if (!ids.length) return records;
  const found = Tasting.find({ _id: { $in: ids }, group: groupId, status: 'closed' })
    .select(RECORD_FIELDS)
    .lean().cursor({ batchSize: 5 });
  for await (const tasting of found) records.set(String(tasting._id), closedRecordOf(tasting));
  return records;
}

/** The registry wines behind these rows of closed records, in one read, for calledIn. */
const registryOf = (rows) => openWines(rows.map((row) => row.is));

/** What the wine of such a row is called, by the rule of a results screen (identityOf), with a link where anyone may open it. */
function calledIn(row, registry) {
  const { name, producer, vintage, wineId } = identityOf(row.is, {}, { wines: registry });
  return { name, producer, vintage, wineId };
}

/**
 * The page of a published write-up, for anyone who has its link. Unknown, not
 * shaped like one, unpublished, taken down and deleted are one not-found.
 * GET /api/tasting-writeups/:token. → { page } (tastingWriteup.pageOf) | { error }
 */
async function publicPage(token) {
  const found = publishedWith(token);
  const tasting = found && await Tasting.findOne(found).select(PAGE_FIELDS).lean();
  if (!tasting) return REFUSE.notFound();
  const registry = await openWines(tasting.wines || []);
  return { page: pageOf(tasting, (wine) => calledIn({ is: wine }, registry)) };
}

module.exports = {
  buildView, viewOf, getView, listTastings, holdsKey, publicPage,
  closedRecordOf, closedRecords, registryOf, calledIn,
};
