// Your year in wine: the pure parts of the page (pages/YearInWine). The
// summary itself is the server's (backend services/yearInWine).

/** How long the run-through shows one card. Ten cards take 22 seconds; Skip is there from the first. */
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
    if ((y.drankByType || []).length > 0) cards.push('colours');
    if (monthPeak(y.drankByMonth) != null) cards.push('months');
    if (fav && (fav.grape || fav.region || fav.country)) cards.push('favourites');
    if (y.best) cards.push('best');
    if (y.oldest || y.longestHeld) cards.push('patience');
    if (y.window) cards.push('window');
  }
  if (y.money) cards.push('money');
  cards.push('outro');
  return cards;
}

/** The month (0-11) with the most bottles drunk, the earliest on a tie. Null when nothing was drunk. */
export function monthPeak(byMonth) {
  let peak = null;
  (byMonth || []).forEach((count, month) => {
    if (count > 0 && (peak == null || count > byMonth[peak])) peak = month;
  });
  return peak;
}

// The most bottles the wall draws; past it one drawn bottle stands for several.
const WALL_MAX = 72;

/**
 * The bottles of the wall on the "opened" card: one drawn bottle per `each`
 * real ones, drunk first, then given away, sold and the rest. A kind that
 * has any bottle gets at least one.
 */
export function wallPlan(opened, max = WALL_MAX) {
  const counts = ['drank', 'gifted', 'sold', 'other'].map((kind) => [kind, Math.max(0, opened?.[kind] || 0)]);
  const total = counts.reduce((sum, [, n]) => sum + n, 0);
  const each = Math.max(1, Math.ceil(total / max));
  const bottles = [];
  for (const [kind, n] of counts) {
    const drawn = n === 0 ? 0 : Math.max(1, Math.round(n / each));
    for (let i = 0; i < drawn; i++) bottles.push(kind);
  }
  return { each, bottles };
}

// The inside of the glass on the "colours" card, in the drawing's own units
// (components/yearInWine/YearGraphics TypeGlass draws the same profile): a
// rim that narrows a little above a half-ellipse bowl.
export const GLASS = { cx: 60, rimY: 10, wideY: 30, bottomY: 86, rimHalf: 35, wideHalf: 40, fillTopY: 24 };

/** Half the inner width of the glass at height `y`. */
export function glassHalfWidth(y) {
  const g = GLASS;
  if (y <= g.wideY) return g.rimHalf + ((g.wideHalf - g.rimHalf) * (y - g.rimY)) / (g.wideY - g.rimY);
  const t = Math.min(1, (y - g.wideY) / (g.bottomY - g.wideY));
  return g.wideHalf * Math.sqrt(1 - t * t);
}

/**
 * Where each wine type's layer sits in the glass: `[{ type, count, share,
 * top, bottom }]` from the bottom up, the most drunk type lowest. The glass
 * is narrow at the bottom, so the cuts go by AREA, not by height: a third of
 * the bottles fills a third of the wine.
 */
export function glassLayers(byType) {
  const rows = (byType || []).filter((r) => r.count > 0);
  const total = rows.reduce((sum, r) => sum + r.count, 0);
  if (total === 0) return [];
  const STEPS = 400;
  const { fillTopY, bottomY } = GLASS;
  const dy = (bottomY - fillTopY) / STEPS;
  // Area of the wine below each step line, bottom-up.
  const below = [0];
  for (let i = 1; i <= STEPS; i++) below.push(below[i - 1] + glassHalfWidth(bottomY - (i - 0.5) * dy) * dy);
  const full = below[STEPS];
  const layers = [];
  let cumulative = 0;
  let bottom = bottomY;
  rows.forEach((row, index) => {
    cumulative += row.count;
    const target = (cumulative / total) * full;
    let step = below.findIndex((area) => area >= target - 1e-9);
    if (step < 0 || index === rows.length - 1) step = STEPS;
    const top = bottomY - step * dy;
    layers.push({ type: row.type, count: row.count, share: row.count / total, top, bottom });
    bottom = top;
  });
  return layers;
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
