import { useCallback, useEffect, useRef, useState } from 'react';
import { readDrafts, writeDrafts } from '../utils/tastingStore';
import { rankable } from '../utils/tastingRanking';

// Where the wines are ranked, a sheet holds places: 1, 2, 3 … in each flight.
// The host types them in one at a time, but an order is saved whole
// (hooks/useTastingEntries rank). So the places of a flight are kept here, on
// the phone from the first one on, until they are an order: every place once.
// Then they are handed over and go the way of every ranking.

const KEPT_AS = 'paper-places';
const placeIn = (text) => (text ? Number(text) : null);

/**
 * The places the host is typing in, for hooks/usePaperEntries. `cells` is the
 * tasting as that hook reads one (a "glass" for each glass of each taster on
 * paper, a "flight" for each flight of each of them), or null where nothing is
 * ranked; `kept` is what useTastingEntries holds of it.
 *
 * → { textOf(cell, flight), stateOf(flight), type(cell, text), leave(flight), flush, discard, refused, clearRefused }
 *   textOf    what the field of a cell shows: what is being typed, else the place it has
 *   stateOf   'open' while a flight holds places and they are no order yet, 'waiting' after a send that did not get
 *             through, else null
 *   leave     a field was left: the flight's places are handed over if they are an order, or all gone
 *   flush     the same for every flight
 *   refused   [{ letter: cell, why }]: a place that was typed and never became part of an order that counted
 */
export default function usePaperPlaces(cells, kept) {
  const id = cells ? cells.id : null;
  const glasses = cells ? cells.glasses : null;
  // The fields being typed in, by cell. A ref, since a field that is left and
  // a button that is pressed come in the same breath, before the page is drawn.
  const typed = useRef({});
  const [, redraw] = useState(0);
  const [refused, setRefused] = useState([]);

  const keep = useCallback((next) => {
    typed.current = next;
    if (id) writeDrafts(id, KEPT_AS, next);
    redraw((n) => n + 1);
  }, [id]);

  // Pick up what an earlier visit left half typed.
  useEffect(() => {
    typed.current = id ? readDrafts(id, KEPT_AS) : {};
    redraw((n) => n + 1);
  }, [id]);

  // The tasting moved: a place typed for a wine that is revealed or gone meanwhile counts nowhere.
  useEffect(() => {
    if (!glasses) return;
    const lost = [];
    const next = {};
    for (const [cell, text] of Object.entries(typed.current)) {
      const glass = glasses.find((one) => one.letter === cell);
      if (glass && !glass.revealed) next[cell] = text;
      else if (!glass || placeIn(text) !== (glass.my?.rank ?? null)) lost.push({ letter: cell, why: glass ? 'late' : 'gone' });
    }
    if (Object.keys(next).length === Object.keys(typed.current).length) return;
    keep(next);
    setRefused((list) => [...list, ...lost]);
  }, [glasses, keep]);

  /** One flight of one taster, as its fields stand. */
  const flightNow = (flight) => {
    const open = rankable(glasses, flight);
    const { order, state } = kept.rankingOf(flight);
    const textOf = (cell) => typed.current[cell] ?? (order.includes(cell) ? String(order.indexOf(cell) + 1) : '');
    const places = open.map((cell) => placeIn(textOf(cell)));
    const touched = open.some((cell) => typed.current[cell] !== undefined);
    const whole = open.every((_, i) => places.includes(i + 1));
    return { open, order, state, textOf, places, touched, whole, empty: places.every((place) => place === null) };
  };

  const discard = useCallback(() => keep({}), [keep]);

  const leave = (flight) => {
    const { open, order, places, touched, whole, empty } = flightNow(flight);
    if (!touched || !(whole || empty)) return;
    const next = empty ? [] : [...open].sort((a, b) => places[open.indexOf(a)] - places[open.indexOf(b)]);
    if (next.join() !== order.join()) kept.rank(flight, next);
    keep(Object.fromEntries(Object.entries(typed.current).filter(([cell]) => !open.includes(cell))));
  };

  return {
    textOf: (cell, flight) => flightNow(flight).textOf(cell),
    stateOf: (flight) => {
      const { state, touched, whole, empty } = flightNow(flight);
      if ((touched && !whole && !empty) || state === 'held') return 'open';
      return state === 'waiting' ? 'waiting' : null;
    },
    // Digits alone: a place is a number, and there are at most two in one.
    type: (cell, text) => keep({ ...typed.current, [cell]: text.replace(/\D/g, '').slice(0, 2) }),
    leave,
    flush: () => new Set((glasses || []).map((glass) => glass.flight)).forEach(leave),
    discard,
    refused,
    clearRefused: () => setRefused([]),
  };
}
