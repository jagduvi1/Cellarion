// Ranking a flight, where a tasting's wines are ranked instead of scored
// (backend services/tastingRanking): what hooks/useTastingEntries keeps of a
// ranking that is not sent yet, and how it is fitted to the tasting when that
// moves. An order is the letters of a flight, best first.

// A ranking lies on the phone among the entries that are not sent yet
// (utils/tastingStore), under a name no glass can have: a glass is letters only.
export const rankingKey = (flight) => `flight-${flight}`;
/** The flight a stored draft ranks, or null for a draft of one glass. */
export const flightOfKey = (key) => (/^flight-\d+$/.test(key) ? Number(key.slice('flight-'.length)) : null);

const inFlight = (glasses, flight) => (glasses || []).filter((g) => g.flight === flight);
/** The letters that can still be ranked in a flight, in the tasting's own order. */
export const rankable = (glasses, flight) => inFlight(glasses, flight).filter((g) => !g.revealed).map((g) => g.letter);
/** The order the server holds for a flight; a wine that has no rank yet is not in it. */
export const storedOrder = (glasses, flight) => inFlight(glasses, flight)
  .filter((g) => g.my && g.my.rank)
  .sort((a, b) => a.my.rank - b.my.rank)
  .map((g) => g.letter);

/** Can this order be sent: one that names every wine there is to rank, or none, which clears the ranking. */
export const isWholeOrder = (order, letters) => !order.length || letters.every((letter) => order.includes(letter));

/**
 * An order that is not sent yet, after the tasting moved.
 *   { done: true }  the server has it already
 *   { lost: why }   it cannot count any more: the flight was revealed ('late')
 *                   or its wines are gone ('gone')
 *   { order }       it still counts, without the wines that were taken out. A
 *                   wine that joined is not in it: the taster has not said
 *                   where it goes, and nobody else may
 */
export function fitOrder(order, glasses, flight) {
  if (storedOrder(glasses, flight).join() === order.join()) return { done: true };
  const letters = rankable(glasses, flight);
  if (!letters.length) return { lost: inFlight(glasses, flight).length ? 'late' : 'gone' };
  const left = order.filter((letter) => letters.includes(letter));
  return order.length && !left.length ? { lost: 'gone' } : { order: left };
}

/** The glasses with the taster's ranking of one flight in them, as the server stored it. */
export const withRanking = (glasses, flight, order) => glasses.map((g) => {
  if (g.flight !== flight || g.revealed) return g;
  const rank = order.indexOf(g.letter) + 1 || null;
  return g.my || rank ? { ...g, my: { score: null, note: '', ...g.my, rank } } : g;
});
