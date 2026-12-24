/**
 * The write-up of a closed tasting: a text its host writes, and the page it is
 * published on, which anyone who holds its link can open. What the page holds
 * and what each person in the tasting may see of it is decided here.
 *
 * The page tells what the evening came to and never who was there: no taster,
 * host or bringer by name, nobody's own score, rank, note or guess, no price,
 * cost, place or theme, no grid, no flavour, and not that it was a group's. What
 * the tasting is called it says, and an evening started from a group without a
 * name of its own is called after the group (services/tastingShared
 * nextTastingName), which its host reads in the preview. It is made of the
 * fields in PAGE_FIELDS and of nothing else, so what a page must not say is not
 * even read for one. Only a closed tasting has a write-up, and in a closed one
 * no wine is hidden (services/tastingOps.closeNow reveals them in the write that
 * closes it, and nothing opens it again).
 *
 * Pure functions over plain objects. services/tastingView reads the documents
 * and hands in how a wine is named; services/tastingWriteupOps writes.
 */
const { isRanked, byLetter } = require('../config/tastings');
const { tallyForOthers } = require('./tastingTally');
const { JOIN_CODE, heldOn } = require('./tastingShared');

/** What a page is made of. The wines' ids are the tally's and go no further than pageOf. */
const PAGE_FIELDS = 'name date startedAt closedAt mode method scale writeup.text wines._id wines.letter wines.flight wines.label wines.wineDefinition wines.faulty wines.result';

/** Can this tasting have a write-up at all? */
const canHaveWriteup = (tasting) => tasting.status === 'closed' && (tasting.wines || []).length > 0;
/** Is its page there for whoever has the link? */
const isPublished = (tasting) => tasting.status === 'closed' && typeof tasting.writeup?.token === 'string';
/** The filter of the tasting whose page this link opens, or null when it is not shaped like one. */
const publishedWith = (token) => (typeof token === 'string' && JOIN_CODE.test(token) ? { 'writeup.token': token, status: 'closed' } : null);
/** Did a moderator take the page down, with the text as it is still? It is not published again before its host has changed it. */
const awaitsNewText = ({ takenDownAt, editedAt } = {}) => Boolean(takenDownAt) && !(editedAt && new Date(editedAt) > new Date(takenDownAt));

/**
 * The page of a closed tasting: its name and day, how it was held, the host's
 * text, and the wines best first with what the group made of each. `calledIn`
 * says what a wine is called: { name, producer, vintage, wineId }, the id only
 * of one anyone may open.
 *
 * A wine only one taster judged comes without what would be that taster's own
 * score or rank, and leaves no gap (tastingTally.tallyForOthers). One whose bottle was faulty
 * (services/tastingFaulty) comes last, with `faulty: true` and no figure at all:
 * what a corked bottle was given does not belong beside a producer's name where
 * anyone can read it. Where the wines were ranked the average is an average
 * rank, lower is better, and with several flights the wines go flight by flight,
 * since a place is a place in its own flight.
 * → { name, date, mode, method, scale, text, wines: [{ letter, flight, name,
 * producer, vintage, wineId, faulty?, rank, average, count, mostDivisive }] }
 */
function pageOf(tasting, calledIn) {
  const ranked = isRanked(tasting);
  const wines = (tasting.wines || []).filter((wine) => wine.letter);
  const flights = ranked && new Set(wines.map((wine) => wine.flight)).size > 1;
  const tally = tallyForOthers(tasting, wines);
  const rows = wines.map((wine) => {
    const { name, producer, vintage, wineId } = calledIn(wine);
    const row = { letter: wine.letter, flight: flights ? wine.flight : null, name, producer, vintage, wineId };
    if (wine.faulty) return { ...row, faulty: true, rank: null, average: null, count: null, mostDivisive: false };
    const { average, count, rank, mostDivisive } = tally.get(String(wine._id));
    return { ...row, rank, average, count, mostDivisive };
  });
  return {
    name: tasting.name,
    // One that never started has the day it was closed, where its host gave it none.
    date: heldOn(tasting) || tasting.closedAt || null,
    mode: tasting.mode,
    method: ranked ? 'rank' : 'score',
    scale: ranked ? null : tasting.scale,
    text: tasting.writeup?.text || '',
    wines: rows.sort((a, b) => (a.flight - b.flight) || (Number(Boolean(a.faulty)) - Number(Boolean(b.faulty)))
      || ((a.rank ?? Infinity) - (b.rank ?? Infinity) || 0) || byLetter(a, b)),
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
