// Ranking a flight, where a tasting's wines are ranked instead of scored
// (backend services/tastingRanking): what hooks/useTastingEntries keeps of a
// ranking that is not sent yet, and how it is fitted to the tasting when that
// moves. An order is the letters of a flight, best first.

// A ranking lies on the phone among the entries that are not sent yet
// (utils/tastingStore), under a name no glass can have: a glass is letters only.
// A flight goes by its number, and among what a host types in for the tasters
// on paper by a name of its own for each of them (hooks/usePaperEntries).
const BEFORE_A_FLIGHT = 'flight-';
export const rankingKey = (flight) => `${BEFORE_A_FLIGHT}${flight}`;
/** The flight a stored draft ranks, or null for a draft of one glass. */
export function flightOfKey(key) {
  if (!key.startsWith(BEFORE_A_FLIGHT)) return null;
  const flight = key.slice(BEFORE_A_FLIGHT.length);
  return /^\d+$/.test(flight) ? Number(flight) : flight;
}

const inFlight = (glasses, flight) => (glasses || []).filter((g) => g.flight === flight);
/** The letters that can still be ranked in a flight, in the tasting's own order. */
export const rankable = (glasses, flight) => inFlight(glasses, flight).filter((g) => !g.revealed).map((g) => g.letter);
/** The order the server holds for a flight; a wine that has no rank yet is not in it, nor, once it is revealed, one from a faulty bottle. */
export const storedOrder = (glasses, flight) => inFlight(glasses, flight)
  .filter((g) => g.my && g.my.rank)
  .sort((a, b) => a.my.rank - b.my.rank)
  .map((g) => g.letter);

/**
 * What an order is once its flight is revealed: without the wines from faulty
 * bottles, which are not counted. It was given with them, and from the reveal on
 * the server says every place among the sound wines (backend services/
 * tastingTally soundPlaces).
 */
const asCounted = (order, glasses) => order.filter((letter) => !glasses.some((g) => g.letter === letter && g.revealed && g.faulty));

/**
 * The place the server has for a wine of a flight as it was given, for a place
 * that is being typed: also after the reveal, where one of `orders`, the orders
 * there were, is what the server then counted.
 */
export function placeHeld(glasses, flight, letter, orders = []) {
  const stored = storedOrder(glasses, flight).join();
  const given = orders.find((order) => stored && asCounted(order, glasses).join() === stored);
  const place = given ? given.indexOf(letter) + 1 : glasses.find((g) => g.letter === letter)?.my?.rank;
  return place || null;
}

/** Can this order be sent: one that names every wine there is to rank, or none, which clears the ranking. */
export const isWholeOrder = (order, letters) => !order.length || letters.every((letter) => order.includes(letter));

/**
 * The order after the wine in row `i` changed places with the one above it
 * (`by` -1) or below it (1). The rows are the wines that are placed, best
 * first, then the ones still to place. The first move ranks the flight as it
 * then stands. After that only the taster places a wine: the order ends at
 * the lowest one they placed or just moved, and what stands below it is still
 * to place.
 */
export function afterMove({ order, rest }, i, by) {
  const rows = [...order, ...rest];
  const placed = [...order, rows[i]];
  [rows[i], rows[i + by]] = [rows[i + by], rows[i]];
  if (!order.length) return rows;
  return rows.slice(0, Math.max(...placed.map((letter) => rows.indexOf(letter))) + 1);
}

/** How many wines of a revealed flight a taster ranked: the last place they gave. A late bottle they did not place is none of them, nor is a faulty one. */
export const placesGiven = (glasses, flight, tasterId) => Math.max(0, ...inFlight(glasses, flight)
  .flatMap((g) => g.scores || [])
  .filter((s) => String(s.taster) === String(tasterId))
  .map((s) => s.rank || 0));

/**
 * An order that is not sent yet, after the tasting moved.
 *   { done: true }  the server has it already, or has a newer one: an order
 *                   that waits for a wine, and one that places that wine too
 *                   was given on another screen
 *   { lost: why }   it cannot count any more: the flight was revealed ('late')
 *                   or its wines are gone ('gone')
 *   { order }       it still counts, without the wines that were taken out. A
 *                   wine that joined is not in it: the taster has not said
 *                   where it goes, and nobody else may
 */
export function fitOrder(order, glasses, flight) {
  const stored = storedOrder(glasses, flight);
  if (stored.join() === asCounted(order, glasses).join()) return { done: true };
  const letters = rankable(glasses, flight);
  if (letters.length && stored.length && isWholeOrder(stored, letters) && !isWholeOrder(order, letters)) return { done: true };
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

/** The same for the order a taster on paper wrote down, among the entries the host typed in for them. */
export const withPaperRanking = (glasses, tasterId, flight, order) => glasses.map((g) => {
  if (g.flight !== flight || g.revealed) return g;
  const mine = (entry) => String(entry.taster) === String(tasterId);
  const typed = g.paper || [];
  const rank = order.indexOf(g.letter) + 1 || null;
  if (!rank && !typed.some(mine)) return g;
  return { ...g, paper: [...typed.filter((entry) => !mine(entry)), { score: null, note: '', ...typed.find(mine), taster: tasterId, rank }] };
});
