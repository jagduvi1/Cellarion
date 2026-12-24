import { useCallback, useMemo, useRef, useState } from 'react';
import useTastingEntries from './useTastingEntries';
import usePaperPlaces from './usePaperPlaces';
import { SCALE_META, isValidRating } from '../utils/ratingUtils';
import { isRanked } from '../config/tastings';

// What the host types in off the sheets of the tasters on paper is kept and
// sent the way a taster's own entries are, by the same hook: on the phone
// first, sent when it can be, tried again, and named when it did not count.
// One entry there is a glass; here it is a cell, one glass of one taster, and
// where the wines are ranked a flight there is here one flight of one taster.

const cellOf = (tasterId, letter) => `${tasterId}/${letter}`;
const partsOf = (cell) => {
  const at = cell.indexOf('/');
  return { tasterId: cell.slice(0, at), letter: cell.slice(at + 1) };
};
// The name of a taster's flight, made and read the same way.
const flightOf = cellOf;
const partsOfFlight = (name) => {
  const { tasterId, letter: flight } = partsOf(name);
  return { tasterId, flight: Number(flight) };
};

/** What the server has for this taster in this glass, or null. */
export const paperEntryIn = (glass, tasterId) => ((glass.revealed ? glass.scores : glass.paper) || [])
  .find((entry) => String(entry.taster) === String(tasterId)) || null;

// The scale a cell's score is on: the one it was given on, else the tasting's, which the sheet asks for.
const scaleIn = (tasting, tasterId, letter) => {
  const glass = (tasting.glasses || []).find((one) => one.letter === letter);
  const entry = glass && paperEntryIn(glass, tasterId);
  return entry && entry.score !== null ? entry.scale : tasting.scale;
};

/** A typed score as the number to store (as exact as its scale), null for an empty field, undefined for no score at all. */
function scoreOf(text, scale) {
  const raw = text.trim().replace(',', '.');
  if (!raw) return null;
  const typed = Number(raw);
  if (!isValidRating(typed, scale)) return undefined;
  return Number(typed.toFixed((String(SCALE_META[scale].step).split('.')[1] || '').length));
}

/**
 * The host's tasting as useTastingEntries reads one: a "glass" for each cell.
 * Nobody picks a scale for a taster on paper, so there is none to choose here
 * (a score says which one it is on as it is sent). All of them are kept under
 * one name on the phone, so what was typed for somebody who has been taken
 * out since is found there, and dropped.
 */
function asCells(tasting) {
  if (!tasting || tasting.me.role !== 'host') return null;
  const onPaper = tasting.tasters.filter((taster) => taster.paper);
  return {
    id: tasting.id,
    me: { tasterId: 'paper', scale: tasting.scale },
    scale: tasting.scale,
    ownScale: false,
    glasses: tasting.glasses && onPaper.flatMap((taster) => tasting.glasses.map((glass) => ({
      letter: cellOf(taster.id, glass.letter), flight: flightOf(taster.id, glass.flight), revealed: glass.revealed, faulty: Boolean(glass.faulty), my: paperEntryIn(glass, taster.id),
    }))),
  };
}

/**
 * The entries of the tasters on paper, for the host. It lives with the page
 * of the tasting, not with the tab they are typed in on, so changing tab
 * loses nothing. For anybody else it holds nothing.
 *
 * `onSaved(tasterId, letter, entry)` and `onRanked(tasterId, flight, order)`
 * hear what the server stored.
 *
 * → { entryOf(tasterId, letter), edit(tasterId, letter, patch), stateOf(tasterId, letter),
 *     scoreField(tasterId, letter), typeScore(tasterId, letter, text), leaveScore(tasterId, letter),
 *     placeField(tasterId, letter), typePlace(tasterId, letter, text), leavePlace(tasterId, letter),
 *     flavourTextOf(tasterId, letter), keepFlavourText(tasterId, letter, text),
 *     misfit, unplaced, unfinished(tasterId, letter), waiting, flush, discard, refused, clearRefused }
 *   entryOf, edit, stateOf, discard, flavourTextOf, keepFlavourText   as in useTastingEntries, for one cell
 *   scoreField   { text, misfit }: what is typed in a score field and is no score yet
 *                (null when nothing is), and whether it was left as one that fits no scale
 *   typeScore    the field changed; nothing is sent before it is left
 *   leaveScore   the field was left: a score is sent, anything else stays in the field, marked
 *   placeField, typePlace, leavePlace   the same where the wines are ranked (hooks/usePaperPlaces): { text, state } is
 *                what the field shows, and 'open' while its flight does not hold every place once, 'waiting' or null.
 *                A flight is sent when it does
 *   misfit       the scale a score that was left does not fit, or null
 *   unplaced     the names of the tasters with such an open flight
 *   unfinished   would a reveal of this glass now lose what is typed in for this taster: a flight that is open, or a
 *                score that fits no scale?
 *   waiting      is anything kept here that a send did not get through?
 *   flush        leave every field, and send what is kept; resolves when all of it has an answer
 *   refused      [{ letter: 'C (Olga)', why }]: what was typed in and did not count
 */
export default function usePaperEntries({ session, tasting, onSaved, onRanked }) {
  const cells = useMemo(() => asCells(tasting), [tasting]);
  const latest = useRef(tasting);
  latest.current = tasting;
  const sending = useMemo(() => ({
    by: session.by,
    guest: false,
    saveEntry: (id, cell, fields, options) => {
      const { tasterId, letter } = partsOf(cell);
      const scaled = latest.current.ownScale && fields.score !== undefined ? { ...fields, scale: scaleIn(latest.current, tasterId, letter) } : fields;
      return session.saveEntry(id, letter, scaled, { ...options, forTaster: tasterId });
    },
    saveRanking: (id, name, order, options) => {
      const { tasterId, flight } = partsOfFlight(name);
      return session.saveRanking(id, flight, order.map((cell) => partsOf(cell).letter), { ...options, forTaster: tasterId });
    },
  }), [session]);
  const saved = useCallback((cell, entry) => {
    const { tasterId, letter } = partsOf(cell);
    onSaved(tasterId, letter, entry);
  }, [onSaved]);
  const ranked = useCallback((name, order) => {
    const { tasterId, flight } = partsOfFlight(name);
    onRanked(tasterId, flight, order.map((cell) => partsOf(cell).letter));
  }, [onRanked]);
  const kept = useTastingEntries({ session: sending, tasting: cells, onSaved: saved, onRanked: ranked });
  const ranking = Boolean(tasting && isRanked(tasting));
  const places = usePaperPlaces(ranking ? cells : null, kept, session.by);
  // The score fields being typed in, by cell: { text, misfit }.
  const [typed, setTyped] = useState({});

  const open = new Set((cells?.glasses || []).filter((glass) => !glass.revealed).map((glass) => glass.letter));
  const misfits = Object.keys(typed).filter((cell) => typed[cell].misfit && open.has(cell));

  const leave = (cell) => {
    if (!typed[cell] || !open.has(cell)) return;
    const { score: now, scale } = kept.entryOf(cell);
    const score = scoreOf(typed[cell].text, scale);
    if (score === undefined) {
      setTyped((all) => ({ ...all, [cell]: { ...all[cell], misfit: true } }));
      return;
    }
    setTyped((all) => Object.fromEntries(Object.entries(all).filter(([other]) => other !== cell)));
    if (score !== now) kept.edit(cell, { score });
  };
  const flush = () => {
    Object.keys(typed).forEach(leave);
    places.flush();
    return kept.flush();
  };

  const { discard: discardKept } = kept;
  const { discard: discardPlaces } = places;
  const discard = useCallback(() => { discardKept(); discardPlaces(); }, [discardKept, discardPlaces]);

  // The flight a glass is poured in, as the taster's own.
  const flightAt = (tasterId, letter) => flightOf(tasterId, (tasting.glasses || []).find((glass) => glass.letter === letter)?.flight);
  const flights = ranking ? [...new Set((cells?.glasses || []).filter((glass) => !glass.revealed).map((glass) => glass.flight))] : [];
  const unplaced = new Set(flights.filter((flight) => places.stateOf(flight) === 'open').map((flight) => partsOfFlight(flight).tasterId));

  return {
    entryOf: (tasterId, letter) => kept.entryOf(cellOf(tasterId, letter)),
    edit: (tasterId, letter, patch) => kept.edit(cellOf(tasterId, letter), patch),
    stateOf: (tasterId, letter) => kept.stateOf(cellOf(tasterId, letter)),
    flavourTextOf: (tasterId, letter) => kept.flavourTextOf(cellOf(tasterId, letter)),
    keepFlavourText: (tasterId, letter, text) => kept.keepFlavourText(cellOf(tasterId, letter), text),
    scoreField: (tasterId, letter) => typed[cellOf(tasterId, letter)] || null,
    typeScore: (tasterId, letter, text) => setTyped((all) => ({ ...all, [cellOf(tasterId, letter)]: { text, misfit: false } })),
    // Also where nothing changed: a score that could not be sent is tried again.
    leaveScore: (tasterId, letter) => { leave(cellOf(tasterId, letter)); kept.flush(); },
    placeField: (tasterId, letter) => {
      const flight = flightAt(tasterId, letter);
      return { text: places.textOf(cellOf(tasterId, letter), flight), state: places.stateOf(flight) };
    },
    typePlace: (tasterId, letter, text) => places.type(cellOf(tasterId, letter), flightAt(tasterId, letter), text),
    leavePlace: (tasterId, letter) => { places.leave(flightAt(tasterId, letter)); kept.flush(); },
    misfit: misfits.length ? kept.entryOf(misfits[misfits.length - 1]).scale : null,
    unplaced: (tasting?.tasters || []).filter((taster) => unplaced.has(String(taster.id))).map((taster) => taster.name),
    unfinished: (tasterId, letter) => (ranking
      ? places.stateOf(flightAt(tasterId, letter)) === 'open'
      : misfits.includes(cellOf(tasterId, letter))),
    waiting: [...open].some((cell) => kept.stateOf(cell) === 'waiting') || flights.some((flight) => places.stateOf(flight) === 'waiting'),
    flush,
    discard,
    // Somebody the host took out went with what they wrote: nothing to name.
    refused: [...kept.refused, ...places.refused].flatMap(({ letter: cell, why }) => {
      const { tasterId, letter } = partsOf(cell);
      const taster = (tasting?.tasters || []).find((one) => String(one.id) === tasterId);
      return taster ? [{ letter: `${letter} (${taster.name})`, why }] : [];
    }),
    clearRefused: () => { kept.clearRefused(); places.clearRefused(); },
  };
}
