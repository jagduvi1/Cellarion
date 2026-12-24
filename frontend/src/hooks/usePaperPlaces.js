import { useCallback, useEffect, useRef, useState } from 'react';
import { keepUnsent, readUnsent } from '../utils/tastingStore';
import { isWholeOrder, placeHeld, rankable, storedOrder } from '../utils/tastingRanking';

// Where the wines are ranked, a sheet holds places: 1, 2, 3 … in each flight.
// The host types them in one at a time, but an order is saved whole
// (hooks/useTastingEntries rank). So the places of a flight are kept here, on
// the phone from the first one on, until they are an order: every place once.
// Then they are handed over and go the way of every ranking.
//
// With them is kept which orders of the flight there were when the typing
// began (`from`). A whole order that was given on another screen since is
// newer than what stands half typed here, and takes its place, as it does for
// a taster's own ranking (utils/tastingRanking fitOrder): else the fields would
// show a mix of the two, and nobody would be told.

const KEPT_AS = 'paper-places';
const placeIn = (text) => (text ? Number(text) : null);
const count = (typed) => Object.values(typed).reduce((sum, { places }) => sum + Object.keys(places).length, 0);

/**
 * The places the host is typing in, for hooks/usePaperEntries. `cells` is the
 * tasting as that hook reads one (a "glass" for each glass of each taster on
 * paper, a "flight" for each flight of each of them), or null where nothing is
 * ranked; `kept` is what useTastingEntries holds of it, and `by` is the host,
 * under whose name the places are kept on this phone (utils/tastingSession).
 *
 * → { textOf(cell, flight), stateOf(flight), type(cell, flight, text), leave(flight), flush, discard, refused, clearRefused }
 *   textOf    what the field of a cell shows: what is being typed, else the place it has
 *   stateOf   'open' while a flight holds places and they are no order yet, 'waiting' after a send that did not get
 *             through, else null
 *   leave     a field was left: the flight's places are handed over if they are an order, or all gone
 *   flush     the same for every flight. It is done by itself for what an earlier visit left, and when the page is
 *             hidden: a field that is never left again would look saved and not be
 *   refused   [{ letter: cell, why }]: a place that was typed and never became part of an order that counted
 */
export default function usePaperPlaces(cells, kept, by) {
  const id = cells ? cells.id : null;
  const glasses = cells ? cells.glasses : null;
  // What is being typed, by flight: { from: [orders], places: { [cell]: text } }.
  // A ref, since a field that is left and a button that is pressed come in the
  // same breath, before the page is drawn.
  const typed = useRef({});
  // Places of an earlier visit that nobody has looked at yet.
  const left = useRef(false);
  const [, redraw] = useState(0);
  const [refused, setRefused] = useState([]);

  // Only a flight that changed is written: a second tab may keep others there.
  const keep = useCallback((next) => {
    const before = typed.current;
    typed.current = next;
    if (id) {
      for (const flight of Object.keys({ ...before, ...next })) {
        if (next[flight] !== before[flight]) keepUnsent(by, id, KEPT_AS, flight, next[flight]);
      }
    }
    redraw((n) => n + 1);
  }, [by, id]);

  /** One flight of one taster, as its fields stand. */
  const flightNow = (flight) => {
    const open = rankable(glasses, flight);
    const { order, state } = kept.rankingOf(flight);
    const typing = typed.current[flight] ? typed.current[flight].places : {};
    const textOf = (cell) => typing[cell] ?? (order.includes(cell) ? String(order.indexOf(cell) + 1) : '');
    const places = open.map((cell) => placeIn(textOf(cell)));
    const touched = open.some((cell) => typing[cell] !== undefined);
    const whole = open.every((_, i) => places.includes(i + 1));
    return { open, order, state, textOf, places, touched, whole, empty: places.every((place) => place === null) };
  };

  const type = (cell, flight, text) => {
    // As the phone has it: a second tab may have added places to this very flight.
    const before = readUnsent(by, id, KEPT_AS)[flight] || typed.current[flight]
      || { from: [storedOrder(glasses, flight).join(), kept.rankingOf(flight).order.join()], places: {} };
    // Digits alone: a place is a number, and there are at most two in one.
    keep({ ...typed.current, [flight]: { ...before, places: { ...before.places, [cell]: text.replace(/\D/g, '').slice(0, 2) } } });
  };
  const leave = (flight) => {
    const { open, order, places, touched, whole, empty } = flightNow(flight);
    if (!touched || !(whole || empty)) return;
    const next = empty ? [] : [...open].sort((a, b) => places[open.indexOf(a)] - places[open.indexOf(b)]);
    if (next.join() !== order.join()) kept.rank(flight, next);
    keep(Object.fromEntries(Object.entries(typed.current).filter(([other]) => other !== flight)));
  };
  const flush = () => new Set((glasses || []).map((glass) => glass.flight)).forEach(leave);
  const discard = useCallback(() => keep({}), [keep]);

  // Pick up what an earlier visit left.
  useEffect(() => {
    typed.current = id ? readUnsent(by, id, KEPT_AS) : {};
    left.current = count(typed.current) > 0;
    redraw((n) => n + 1);
  }, [by, id]);

  // The tasting moved: a place typed for a wine that is revealed or gone meanwhile counts nowhere, and one that stands
  // beside a newer whole order gives way to it. This phone's own order, still on its way, is no newer one.
  useEffect(() => {
    if (!glasses) return;
    const lost = [];
    const next = {};
    for (const [flight, typing] of Object.entries(typed.current)) {
      const { from, places } = typing;
      const stored = storedOrder(glasses, flight);
      const newer = stored.length > 0 && isWholeOrder(stored, rankable(glasses, flight)) && !from.includes(stored.join())
        && !['saving', 'waiting'].includes(kept.rankingOf(flight).state);
      const still = {};
      for (const [cell, text] of Object.entries(places)) {
        const glass = glasses.find((one) => one.letter === cell);
        if (glass && !glass.revealed) {
          if (!newer) still[cell] = text;
        } else if (!glass || placeIn(text) !== placeHeld(glasses, flight, cell, from.map((order) => order.split(',')))) lost.push({ letter: cell, why: glass ? 'late' : 'gone' });
      }
      const open = Object.keys(still).length;
      if (open) next[flight] = open === Object.keys(places).length ? typing : { from, places: still };
    }
    if (count(next) !== count(typed.current)) {
      keep(next);
      setRefused((list) => [...list, ...lost]);
    }
    if (left.current) {
      left.current = false;
      flush();
    }
  }, [glasses, keep]); // eslint-disable-line react-hooks/exhaustive-deps -- runs when the tasting moved, not when the helpers were rebuilt

  // The phone is locked, or the page closed, with a field that nobody has left.
  const handOver = useRef(() => {});
  handOver.current = () => {
    if (!count(typed.current)) return;
    flush();
    kept.flush({ leaving: true });
  };
  useEffect(() => {
    const onHide = () => { if (document.hidden) handOver.current(); };
    const onLeave = () => { handOver.current(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onLeave);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onLeave);
    };
  }, []);

  return {
    textOf: (cell, flight) => flightNow(flight).textOf(cell),
    stateOf: (flight) => {
      const { state, touched, whole, empty } = flightNow(flight);
      if ((touched && !whole && !empty) || state === 'held') return 'open';
      return state === 'waiting' ? 'waiting' : null;
    },
    type,
    leave,
    flush,
    discard,
    refused,
    clearRefused: () => setRefused([]),
  };
}
