/**
 * The write-up of a closed tasting: a text its host writes, and the page it is
 * published on, which anyone who holds its link can open. What the page holds
 * and what each person in the tasting may see of it is decided here.
 *
 * The page tells what the evening came to and never who was there: no taster,
 * host or bringer by name, nobody's own score, rank, note or guess, no price, place or
 * theme. It is made of the fields in PAGE_FIELDS and of nothing else, so what a
 * page must not say is not even read for one. Only a closed tasting has a
 * write-up, and in a closed one no wine is hidden (services/tastingOps.closeNow
 * reveals them in the write that closes it, and nothing opens it again).
 *
 * Pure functions over plain objects. services/tastingView reads the documents
 * and hands in how a wine is named; services/tastingWriteupOps writes.
 */
const { isRanked } = require('../config/tastings');
const { tallyFor } = require('./tastingTally');
const { JOIN_CODE } = require('./tastingShared');

/** What a page is made of. The wines' ids are the tally's and go no further than pageOf. */
const PAGE_FIELDS = 'name date startedAt closedAt mode method scale writeup.text wines._id wines.letter wines.flight wines.label wines.wineDefinition wines.result';

/** Can this tasting have a write-up at all? */
const canHaveWriteup = (tasting) => tasting.status === 'closed' && (tasting.wines || []).length > 0;
/** Is its page there for whoever has the link? */
const isPublished = (tasting) => tasting.status === 'closed' && typeof tasting.writeup?.token === 'string';
/** The filter of the tasting whose page this link opens, or null when it is not shaped like one. */
const publishedWith = (token) => (typeof token === 'string' && JOIN_CODE.test(token) ? { 'writeup.token': token, status: 'closed' } : null);
/** Did a moderator take the page down, with the text as it is still? It is not published again before its host has changed it. */
const awaitsNewText = ({ takenDownAt, editedAt } = {}) => Boolean(takenDownAt) && !(editedAt && new Date(editedAt) > new Date(takenDownAt));

const byLetter = (a, b) => (a.letter.length - b.letter.length) || a.letter.localeCompare(b.letter);

/**
 * The page of a closed tasting: its name and day, how it was held, the host's
 * text, and the wines best first with what the group made of each. `calledIn`
 * says what a wine is called: { name, producer, vintage, wineId }, the id only
 * of one anyone may open.
 *
 * The average of one taster is that taster's own score, so a wine only one of
 * them judged comes without it, and in a ranked tasting without its place, which
 * is the rank they gave it. Where the wines were ranked the average is an
 * average rank, lower is better, and with several flights the wines go flight by
 * flight, since a place is a place in its own flight.
 * → { name, date, mode, method, scale, text, wines: [{ letter, flight, name,
 * producer, vintage, wineId, rank, average, count, mostDivisive }] }
 */
function pageOf(tasting, calledIn) {
  const ranked = isRanked(tasting);
  const wines = (tasting.wines || []).filter((wine) => wine.letter);
  const flights = ranked && new Set(wines.map((wine) => wine.flight)).size > 1;
  const tally = tallyFor(tasting, wines);
  const rows = wines.map((wine) => {
    const { average, count, rank, mostDivisive } = tally.get(String(wine._id));
    const byOne = count <= 1;
    const { name, producer, vintage, wineId } = calledIn(wine);
    return {
      letter: wine.letter, flight: flights ? wine.flight : null, name, producer, vintage, wineId,
      rank: ranked && byOne ? null : rank, average: byOne ? null : average, count, mostDivisive,
    };
  });
  return {
    name: tasting.name,
    // The day it was held, where its host gave it none.
    date: tasting.date || tasting.startedAt || tasting.closedAt || null,
    mode: tasting.mode,
    method: ranked ? 'rank' : 'score',
    scale: ranked ? null : tasting.scale,
    text: tasting.writeup?.text || '',
    wines: rows.sort((a, b) => (a.flight - b.flight) || ((a.rank ?? Infinity) - (b.rank ?? Infinity) || 0) || byLetter(a, b)),
  };
}

/**
 * The write-up as `me`, their own taster row, may see it. Its host: the text,
 * published or not, with the page exactly as others get it. The others who were
 * there, guests too: once it is published, the link and the text, which is what
 * the link opens. A draft is its host's alone, and nobody has any of it before
 * the tasting is closed. → a plain object | null
 */
function writeupOut(tasting, me, calledIn) {
  const { text = '', token, publishedAt = null, editedAt = null, takenDownAt } = tasting.writeup || {};
  const published = isPublished(tasting);
  if (me.role !== 'host') return published && me.state === 'joined' ? { published, token, publishedAt, text } : null;
  if (!canHaveWriteup(tasting)) return null;
  return { text, published, token: published ? token : null, publishedAt, editedAt, takenDown: Boolean(takenDownAt), page: pageOf(tasting, calledIn) };
}

/** What the asker may do with it: write it, and publish it as it stands. → { writeup, publish } */
function writeupCan(tasting, isHost) {
  const writeup = isHost && canHaveWriteup(tasting);
  return { writeup, publish: writeup && !isPublished(tasting) && !awaitsNewText(tasting.writeup) };
}

module.exports = { PAGE_FIELDS, isPublished, publishedWith, awaitsNewText, pageOf, writeupOut, writeupCan };
