import { tastingView } from './tasting';

// A tasting whose wines are ranked instead of scored, as GET
// /api/tastings/:id answers a taster (backend services/tastingView).

/** One hidden glass; `rank` is the place the taster gave it, or null. */
export const hiddenGlass = (letter, flight = 1, rank = null, over = {}) => ({
  letter, flight, revealed: false, wine: null, my: rank ? { score: null, scale: '100', rank, note: '' } : null, ...over,
});

/** A running blind tasting that is ranked: three glasses in one flight, nothing ranked yet. */
export function rankedView(over = {}) {
  return tastingView({
    method: 'rank',
    counts: { wines: 3, flights: 1, tasters: 3, revealed: 0 },
    glasses: ['A', 'B', 'C'].map((letter) => hiddenGlass(letter)),
    ...over,
  });
}
