// Your year in wine: the pure parts of the page (pages/YearInWine). The
// summary itself is the server's (backend services/yearInWine).

/** How long the run-through shows one card. Nine cards stay under 20 seconds. */
export const CARD_MS = 2200;

/** The year the page opens on: this year from 1 December, else the year before. Twin of backend defaultYear. */
export function defaultYear(now = new Date()) {
  return now.getMonth() === 11 ? now.getFullYear() : now.getFullYear() - 1;
}

/** The year the Statistics banner offers: December and January only, when the year is fresh. Else null. */
export function bannerYear(now = new Date()) {
  if (now.getMonth() === 11) return now.getFullYear();
  if (now.getMonth() === 0) return now.getFullYear() - 1;
  return null;
}

/**
 * The cards a year has, in the order they are shown. A short year (fewer than
 * five bottles drunk) tells only what came in and what went out; a card with
 * nothing to say is left out.
 */
export function cardsFor(y) {
  if (!y || y.level === 'none') return [];
  const cards = ['intro', 'opened'];
  if (y.level === 'full') {
    const fav = y.favourites;
    if (fav && (fav.grape || fav.region || fav.country)) cards.push('favourites');
    if (y.best) cards.push('best');
    if (y.oldest) cards.push('oldest');
    if (y.longestHeld) cards.push('longest');
    if (y.window) cards.push('window');
  }
  if (y.money) cards.push('money');
  cards.push('outro');
  return cards;
}

/** A wait in days as the largest whole unit that reads well: years from two, months from two, else days. */
export function waitUnit(days) {
  if (days >= 730) return { unit: 'years', count: Math.floor(days / 365.25) };
  if (days >= 60) return { unit: 'months', count: Math.floor(days / 30.44) };
  return { unit: 'days', count: days };
}

/** The share of the bottles with a window that were drunk inside it, as a whole percent. */
export function inWindowPercent(window) {
  if (!window || !window.withWindow) return null;
  return Math.round((window.inWindow / window.withWindow) * 100);
}

// Whether the run-through was already watched for a year on this device:
// a later visit opens on the full page (utils/safeStorage key).
export const seenKey = (year) => `yearInWine.seen.${year}`;
