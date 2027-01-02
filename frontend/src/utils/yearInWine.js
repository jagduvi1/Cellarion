// Your year in wine: the pure parts of the page (pages/YearInWine). The
// summary itself is the server's (backend services/yearInWine).

/**
 * How long the run-through shows one card: time to read a drawing and its
 * figures. Pause, Next and Skip are there from the first card.
 */
export const CARD_MS = 4000;

// A year is told when it is over: it opens on 1 January, at midnight on the
// reader's own clock. The running year is locked until then, here and on the
// server (services/yearInWine latestYear, its twin).

/** The latest year there is a year in wine for, and the one the page opens on: the last one that is over. */
export function latestYear(now = new Date()) {
  return now.getFullYear() - 1;
}

/** The year the Statistics banner offers: all of January, while the year just ended is fresh. Else null. */
export function bannerYear(now = new Date()) {
  return now.getMonth() === 0 ? now.getFullYear() - 1 : null;
}

/** The year whose opening the Statistics page announces: the running one, from 15 December. Else null. */
export function teaserYear(now = new Date()) {
  return now.getMonth() === 11 && now.getDate() >= 15 ? now.getFullYear() : null;
}

/**
 * The year the app invites to on its first opening after New Year
 * (components/yearInWine/YearInWineInvite): the one that just ended, January
 * to March. After that the year is old news, and the Statistics page still
 * leads to it. Else null.
 */
export function inviteYear(now = new Date()) {
  return now.getMonth() <= 2 ? now.getFullYear() - 1 : null;
}

/**
 * The cards a year has, in the order they are shown. A short year (fewer than
 * five bottles drunk) tells only what came in and what went out; a card with
 * nothing to say is left out.
 */
export function cardsFor(y) {
  if (!y || y.level === 'none') return [];
  const cards = ['intro', 'opened'];
  const full = y.level === 'full';
  // A card of plain figures, then one nobody asked for: the odd comparisons
  // (length, bubbles, world, timeTravel, weight) sit between the others.
  if (full) {
    const fav = y.favourites;
    cards.push('length');
    if ((y.drankByType || []).length > 0) cards.push('colours');
    if (bubblesOf(y.drankByType)) cards.push('bubbles');
    if (monthPeak(y.drankByMonth) != null) cards.push('months');
    if (fav && (fav.grape || fav.region || fav.country)) cards.push('favourites');
    if (mapCountries(y.drankByCountry).length >= 2) cards.push('world');
    if (y.best) cards.push('best');
    if (y.oldest || y.longestHeld) cards.push('patience');
    if (timeTravel(y.vintageYears, y.year)) cards.push('timeTravel');
    if (y.window) cards.push('window');
  }
  if (weightOf(y.added?.total).than) cards.push('weight');
  if (y.money) cards.push('money');
  cards.push('outro');
  return cards;
}

// ── The odd comparisons ──────────────────────────────────────────────────────
// Round figures for a standard bottle, said as "about" on the cards.

const BOTTLE_CM = 30;
const BOTTLE_KG = 1.25;
// A glass of sparkling wine gives off about a million bubbles; a bottle fills 7.5 glasses of 100 ml.
const BOTTLE_BUBBLES = 7.5e6;

// What a line of bottles is longer than, and what a pile of them is heavier
// than: [name, size], smallest first. The names are keys of the en strings
// yearInWine.length.than.* and yearInWine.weight.than.*.
const LENGTHS = [
  ['bicycle', 1.8], ['car', 4], ['bus', 12], ['bowlingLane', 18.3], ['blueWhale', 25], ['pool', 50], ['jumboJet', 70], ['footballPitch', 105],
];
const WEIGHTS = [
  ['watermelon', 8], ['dog', 30], ['panda', 100], ['piano', 200], ['bear', 300], ['horse', 500], ['car', 1000],
];

// The largest thing on a ladder that `size` reaches, or null below the first.
function reached(ladder, size) {
  let than = null;
  for (const [name, min] of ladder) {
    if (size >= min) than = name;
  }
  return than;
}

/** The bottles drunk laid end to end: `{ metres, than }`, `than` the longest thing they are longer than (or null). */
export function lengthOf(bottles) {
  const metres = (Math.max(0, bottles || 0) * BOTTLE_CM) / 100;
  return { metres, than: reached(LENGTHS, metres) };
}

/** The bottles added, full, on a scale: `{ kg, than }`, `than` the heaviest thing they outweigh (or null). */
export function weightOf(bottles) {
  const kg = Math.max(0, bottles || 0) * BOTTLE_KG;
  return { kg, than: reached(WEIGHTS, kg) };
}

/** The sparkling bottles drunk and the bubbles in them: `{ bottles, bubbles }`, or null without any. */
export function bubblesOf(byType) {
  const bottles = (byType || []).find((row) => row.type === 'sparkling')?.count || 0;
  return bottles > 0 ? { bottles, bubbles: bottles * BOTTLE_BUBBLES } : null;
}

// Below this many years the added-up ages are no journey.
const MIN_TRAVEL_YEARS = 50;

/**
 * The ages of everything drunk, added up and counted back from the year:
 * `{ years, to, bc }`, `to` the year reached (a year BC with `bc`). There is
 * no year 0. Null when the sum is too small to be a journey.
 */
export function timeTravel(vintageYears, year) {
  const years = vintageYears?.total || 0;
  if (years < MIN_TRAVEL_YEARS) return null;
  const reachedYear = year - years;
  return reachedYear >= 1 ? { years, to: reachedYear, bc: false } : { years, to: 1 - reachedYear, bc: true };
}

/** The countries drunk from that a map can show: those with a country code, most drunk first. */
export function mapCountries(byCountry) {
  return (byCountry || []).filter((country) => country.code && country.count > 0);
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
  // The unit follows the count it will show, so "from two" holds at the edges
  // (730 days are 23 whole months, not yet two years of 365.25 days).
  const years = Math.floor(days / 365.25);
  if (years >= 2) return { unit: 'years', count: years };
  const months = Math.floor(days / 30.44);
  if (months >= 2) return { unit: 'months', count: months };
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

// Whether this device was already invited to a year ('1'), or the year had
// nothing to tell ('0'): the app asks once (utils/safeStorage key).
export const invitedKey = (year) => `yearInWine.invited.${year}`;
