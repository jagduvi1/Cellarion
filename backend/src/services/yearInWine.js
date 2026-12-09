/**
 * Your year in wine: a member's calendar year read from their own bottles,
 * computed when asked. Nothing is stored and no AI is called.
 *
 * One body, two surfaces: GET /api/stats/year-in-wine (routes/stats.js) and
 * the MCP year_in_review tool (mcp/tools/yearInReview.js).
 *
 * The scope is the Statistics page's: bottles the member owns, in cellars
 * they own that are not deleted. Amounts are what was paid, in the member's
 * display currency at the rate of each bottle's price day (utils/paidPrice),
 * as on Statistics. A bottle's drinking
 * window is read for the year it was drunk, never shown as years: the cards
 * count bottles, the window data stays protected.
 */
const User = require('../models/User');
const Cellar = require('../models/Cellar');
const Bottle = require('../models/Bottle');
const { CONSUMED_STATUSES, NOT_IN_CELLAR_STATUSES, ORDERED_STATUS, WINE_POPULATE_LIST } = require('../config/constants');
const { getOrCreateDailySnapshot } = require('../utils/exchangeRates');
const { paidPriceConverter } = require('../utils/paidPrice');
const { logger } = require('./audit');
const { toNormalized, fromNormalized } = require('../utils/ratingUtils');
const { classifyMaturity, buildProfileMap } = require('../utils/maturityUtils');
const { bottleSizeMl, DEFAULT_POUR_ML } = require('../utils/openBottleUtils');

// The full set of cards needs this many bottles drunk in the year; below it
// the member gets the short version (what came in, what went out).
const FULL_MIN_DRANK = 5;
// The first year a member can ask for. Older bottles exist (imports), but a
// year before the app existed would be a history of imports, not a year.
const MIN_YEAR = 2000;
// "Waited N years" needs a real wait: a bottle drunk within a month of
// coming in is not a story.
const MIN_HELD_DAYS = 30;
const DAY_MS = 86400000;

// ── Calendar ──────────────────────────────────────────────────────────────────

/**
 * Whether `tz` is an IANA time zone this server knows. A name, never a bare
 * offset ("+23:59"): the year opens by a place's clock, and no place is more
 * than 14 hours ahead of UTC.
 */
function isTimeZone(tz) {
  if (typeof tz !== 'string' || !/^[A-Za-z]/.test(tz) || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The wall-clock parts of an instant in a time zone. */
function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}

/** How far a time zone's wall clock is ahead of UTC at an instant, in ms. */
function zoneOffsetMs(utcMs, timeZone) {
  const p = zonedParts(new Date(utcMs), timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(utcMs / 1000) * 1000;
}

/** The instant 1 January of `year` begins in a time zone. */
function zonedYearStart(year, timeZone) {
  const wall = Date.UTC(year, 0, 1);
  // Twice: the offset at the first guess can differ from the one at the
  // answer when a zone's offset changes near midnight.
  const first = wall - zoneOffsetMs(wall, timeZone);
  return new Date(wall - zoneOffsetMs(first, timeZone));
}

const utcMonth = (date) => new Date(date).getUTCMonth() + 1;

/** `(date) => month (1-12)` in a time zone, with one formatter for every call. */
function monthReader(timeZone) {
  const format = new Intl.DateTimeFormat('en-US', { timeZone, month: 'numeric' });
  return (date) => Number(format.format(new Date(date)));
}

// A day typed as a date is stored as that calendar day at noon UTC
// (services/bottleOps parseConsumedAt) or, from an import file, at midnight
// UTC. Such a value names a DAY, not an instant: its year and month are the
// UTC ones in every zone, as for a purchase date. Any other value is the
// instant something happened, read on the member's own clock.
const HALF_DAY_MS = DAY_MS / 2;
const isCalendarDay = (date) => new Date(date).getTime() % HALF_DAY_MS === 0;

/**
 * How one year is read from stored dates for a member in a time zone.
 * `window` is the database range wide enough for both kinds of date (a
 * calendar day and an instant), `has(date)` says whether a date falls in the
 * year, `before(date)` whether it falls before it, `monthOf(date)` gives its
 * month (1-12). `start` and `end` are the year's first and last instant on
 * the member's clock.
 */
function yearReader(year, timeZone) {
  const start = zonedYearStart(year, timeZone);
  const end = zonedYearStart(year + 1, timeZone);
  const dayStart = Date.UTC(year, 0, 1);
  const dayEnd = Date.UTC(year + 1, 0, 1);
  const zonedMonth = monthReader(timeZone);
  const ms = (date) => new Date(date).getTime();
  return {
    start,
    end,
    window: { $gte: new Date(Math.min(start.getTime(), dayStart)), $lt: new Date(Math.max(end.getTime(), dayEnd)) },
    has: (date) => {
      const t = ms(date);
      return isCalendarDay(t) ? t >= dayStart && t < dayEnd : t >= start.getTime() && t < end.getTime();
    },
    before: (date) => {
      const t = ms(date);
      return t < (isCalendarDay(t) ? dayStart : start.getTime());
    },
    monthOf: (date) => (isCalendarDay(date) ? utcMonth(date) : zonedMonth(date)),
  };
}

/**
 * What came in during the year, counted from bottles created around it.
 * `total` leaves out an order still on its way and a drinking history logged
 * this year for bottles drunk before the year began; `stillInCellar` counts
 * the ones that have not left the cellar since.
 */
function countAdded(rows, reader) {
  let total = 0;
  let stillInCellar = 0;
  for (const b of rows) {
    if (b.status === ORDERED_STATUS || !reader.has(b.createdAt)) continue;
    if (!b.consumedAt || !reader.before(b.consumedAt)) total++;
    if (!NOT_IN_CELLAR_STATUSES.includes(b.status)) stillInCellar++;
  }
  return { total, stillInCellar };
}

/**
 * The latest year there is a year in wine for: the last one that is over. A
 * year is told when it is whole, so it opens on 1 January in the member's
 * zone; the running year is locked until then, in the app and the MCP alike.
 * Twin of the frontend's utils/yearInWine latestYear.
 */
function latestYear(now, timeZone) {
  return zonedParts(now, timeZone).year - 1;
}

// ── Summary ───────────────────────────────────────────────────────────────────

const statType = (wd) => (wd?.nonWine === true ? 'other' : (wd?.type || 'unknown'));

function bottleRef(b) {
  const wd = b.wineDefinition;
  return {
    id: b._id?.toString(),
    cellarId: b.cellar?.toString(),
    name: wd?.name || 'Unknown',
    producer: wd?.producer || '',
    vintage: b.vintage || 'NV',
    type: statType(wd),
  };
}

const round2 = (n) => Math.round(n * 100) / 100;

// The most counted name, ties by name so the answer does not depend on the
// order the database returned.
function topOf(counts) {
  let best = null;
  for (const [name, entry] of counts) {
    if (!best || entry.count > best.count || (entry.count === best.count && name.localeCompare(best.name) < 0)) {
      best = { name, ...entry };
    }
  }
  return best;
}

function tally(map, name, extra = {}) {
  if (!name) return;
  const entry = map.get(name) || { count: 0, ...extra };
  entry.count++;
  map.set(name, entry);
}

// How many names a "top" list carries: enough for a bar chart on a card.
const TOP_N = 5;

// The most counted names, most first, ties by name (as topOf).
function topList(counts, n = TOP_N) {
  return [...counts]
    .map(([name, entry]) => ({ name, ...entry }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, n);
}

/**
 * The year from bottles already loaded — pure, so it is tested without a
 * database. `opened` = bottles that left the cellar in the year (populated),
 * `purchased` = bottles with a purchase date in the year, `added` = counts.
 * `paidPrice(bottle)` is what was paid for it in the display currency (null
 * without a price or a rate), `phaseOf(bottle)` reads its drinking window for
 * the year, `monthOf(date)` is the month (1-12) a stored date falls in for
 * the member (yearReader's; the UTC month when not given).
 */
function summariseYear({ year, opened, purchased, added, joinedThisYear, ratingScale, currency, paidPrice, phaseOf, monthOf = utcMonth }) {
  const byReason = { drank: 0, gifted: 0, sold: 0, other: 0 };
  for (const b of opened) {
    const reason = byReason[b.consumedReason] !== undefined ? b.consumedReason : 'other';
    byReason[reason]++;
  }
  const drank = opened.filter((b) => b.consumedReason === 'drank');

  // Favourites: what was DRUNK, not what was given away or sold.
  const grapes = new Map();
  const regions = new Map();
  const countries = new Map();
  for (const b of drank) {
    const wd = b.wineDefinition;
    for (const g of wd?.grapes || []) tally(grapes, typeof g === 'string' ? g : g?.name);
    tally(regions, wd?.region?.name);
    tally(countries, wd?.country?.name, { code: wd?.country?.code || null });
  }
  const favourites = drank.length === 0 ? null : {
    grape: topOf(grapes),
    region: topOf(regions),
    country: topOf(countries),
    countries: countries.size,
    topGrapes: topList(grapes),
    topRegions: topList(regions),
    topCountries: topList(countries),
  };

  // What was drunk by wine type and by month: counts for the page's graphics.
  const types = new Map();
  const byMonth = new Array(12).fill(0);
  for (const b of drank) {
    tally(types, statType(b.wineDefinition));
    const month = b.consumedAt ? monthOf(b.consumedAt) : null;
    if (month >= 1 && month <= 12) byMonth[month - 1]++;
  }
  const byType = topList(types, types.size).map(({ name, count }) => ({ type: name, count }));
  // Every country drunk from, for the page's map.
  const byCountry = topList(countries, countries.size);

  // The best bottle: the highest rating given when drinking; a tie goes to
  // the one with a note, then the later one.
  let best = null;
  for (const b of drank) {
    const norm = toNormalized(b.consumedRating, b.consumedRatingScale || '5');
    if (norm == null) continue;
    const hasNote = !!(b.consumedNote && b.consumedNote.trim());
    const at = b.consumedAt ? new Date(b.consumedAt).getTime() : 0;
    const beats = !best
      || norm > best.norm
      || (norm === best.norm && ((hasNote && !best.hasNote) || (hasNote === best.hasNote && at > best.at)));
    if (beats) {
      best = { b, norm, hasNote, at };
    }
  }

  // The oldest vintage opened, and the longest wait: held from the purchase,
  // else from the day the bottle was added (a history logged after the fact
  // has no wait and is skipped, as in the Statistics holding-time chart).
  let oldest = null;
  let longest = null;
  // The ages of everything drunk, added up: "together they were N years old".
  const vintageYears = { total: 0, bottles: 0 };
  for (const b of drank) {
    const v = /^\d{4}$/.test(String(b.vintage || '')) ? Number(b.vintage) : null;
    if (v && v <= year) {
      vintageYears.total += year - v;
      vintageYears.bottles++;
    }
    if (v && v <= year && (!oldest || v < oldest.vintage)) oldest = { b, vintage: v };
    const anchor = b.purchaseDate || b.createdAt;
    if (b.consumedAt && anchor) {
      const days = Math.floor((new Date(b.consumedAt) - new Date(anchor)) / DAY_MS);
      if (days >= MIN_HELD_DAYS && (!longest || days > longest.days)) longest = { b, days };
    }
  }

  // Drunk in its window, read for this year. Counts only.
  const window = { withWindow: 0, inWindow: 0, atPeak: 0, tooYoung: 0, past: 0 };
  for (const b of drank) {
    const phase = phaseOf(b);
    if (!phase) continue;
    window.withWindow++;
    if (phase === 'not-ready') window.tooYoung++;
    else if (phase === 'declining') window.past++;
    else {
      window.inWindow++;
      if (phase === 'peak') window.atPeak++;
    }
  }

  // Money. Each figure says how many of its bottles had a price.
  const priceOf = (b) => (b.price > 0 ? paidPrice(b) : null);
  const sumOf = (bottles) => {
    let amount = 0;
    let priced = 0;
    for (const b of bottles) {
      const v = priceOf(b);
      if (v != null) { amount += v; priced++; }
    }
    return { amount: round2(amount), priced, of: bottles.length };
  };
  const spent = sumOf(purchased);
  const drankMoney = sumOf(drank);
  const gifted = sumOf(opened.filter((b) => b.consumedReason === 'gifted'));
  let glasses = 0;
  let priciest = null;
  for (const b of drank) {
    const v = priceOf(b);
    if (v == null) continue;
    glasses += bottleSizeMl(b) / DEFAULT_POUR_ML;
    if (!priciest || v > priciest.price) priciest = { bottle: bottleRef(b), price: round2(v) };
  }
  const money = spent.priced + drankMoney.priced + gifted.priced === 0 ? null : {
    spent,
    drank: {
      ...drankMoney,
      perBottle: drankMoney.priced > 0 ? round2(drankMoney.amount / drankMoney.priced) : null,
      perGlass: glasses > 0 ? round2(drankMoney.amount / glasses) : null,
    },
    gifted,
    priciest,
  };

  const level = byReason.drank >= FULL_MIN_DRANK ? 'full'
    : (opened.length > 0 || added.total > 0) ? 'short' : 'none';

  return {
    year,
    level,
    joinedThisYear,
    currency,
    ratingScale,
    opened: { total: opened.length, ...byReason },
    drankByMonth: byMonth,
    drankByType: byType,
    drankByCountry: byCountry,
    vintageYears: vintageYears.bottles > 0 ? vintageYears : null,
    added: { total: added.total, stillInCellar: added.stillInCellar, net: added.total - opened.length },
    favourites,
    best: best ? {
      bottle: bottleRef(best.b),
      rating: fromNormalized(best.norm, ratingScale),
      ratingScale,
      note: best.hasNote ? best.b.consumedNote.trim() : null,
    } : null,
    oldest: oldest ? { bottle: bottleRef(oldest.b), vintage: oldest.vintage, age: year - oldest.vintage } : null,
    longestHeld: longest ? { bottle: bottleRef(longest.b), days: longest.days } : null,
    window: window.withWindow > 0 ? window : null,
    money,
  };
}

// ── Load ──────────────────────────────────────────────────────────────────────

/**
 * A member's year in wine. `year` defaults to latestYear(), and the running
 * year is refused: it is not answered before it is over. `timeZone` is an
 * IANA zone (the browser's), UTC when absent or unknown.
 * Callers: GET /api/stats/year-in-wine, MCP year_in_review.
 * Returns { ok: true, year: <summary> } or { ok: false, code: 'invalid', message }.
 */
async function computeYearInWine({ userId, year, timeZone, now = new Date() }) {
  const tz = isTimeZone(timeZone) ? timeZone : 'UTC';
  const latest = latestYear(now, tz);
  const y = year == null ? latest : year;
  if (y === latest + 1) {
    return { ok: false, code: 'invalid', message: `${y} is not over: its year in wine opens on 1 January ${y + 1}` };
  }
  if (!Number.isInteger(y) || y < MIN_YEAR || y > latest) {
    return { ok: false, code: 'invalid', message: `year must be a whole year from ${MIN_YEAR} to ${latest}` };
  }

  const reader = yearReader(y, tz);
  // A purchase date is a calendar date stored at midnight UTC: its year is
  // the UTC year, whatever the member's zone.
  const purchaseRange = { $gte: new Date(Date.UTC(y, 0, 1)), $lt: new Date(Date.UTC(y + 1, 0, 1)) };

  const user = await User.findById(userId).select('preferences createdAt').lean();
  const currency = String(user?.preferences?.currency || 'USD').toUpperCase();
  const ratingScale = user?.preferences?.ratingScale || '5';
  const joinedThisYear = !!user?.createdAt && new Date(user.createdAt) >= reader.start && new Date(user.createdAt) < reader.end;

  const cellars = await Cellar.find({ user: userId, deletedAt: null }).select('_id').lean();
  const scope = { user: userId, cellar: { $in: cellars.map((c) => c._id) } };

  // Both reads take the wide range and the reader then keeps the year's own
  // rows: the database cannot tell a calendar day from an instant.
  const [aroundOpened, purchased, aroundAdded] = cellars.length === 0 ? [[], [], []] : await Promise.all([
    Bottle.find({ ...scope, status: { $in: CONSUMED_STATUSES }, consumedAt: reader.window })
      .populate(WINE_POPULATE_LIST)
      .lean(),
    Bottle.find({ ...scope, purchaseDate: purchaseRange }).select('price currency purchaseDate priceSetAt').lean(),
    Bottle.find({ ...scope, createdAt: reader.window, status: { $ne: ORDERED_STATUS } })
      .select('createdAt consumedAt status')
      .lean(),
  ]);
  const opened = aroundOpened.filter((b) => reader.has(b.consumedAt));
  const added = countAdded(aroundAdded, reader);

  let todayRates = null;
  try {
    todayRates = (await getOrCreateDailySnapshot())?.rates || null;
  } catch (err) {
    // Without rates an amount in another currency is left out of its total
    // (the figure says how many bottles were priced).
    logger.warn({ err, userId: String(userId) }, 'Year in wine: no exchange rates');
  }
  const paidPrice = await paidPriceConverter([...opened, ...purchased], currency, todayRates);

  const drank = opened.filter((b) => b.consumedReason === 'drank');
  const profileMap = await buildProfileMap(drank);

  return {
    ok: true,
    year: summariseYear({
      year: y,
      opened,
      purchased,
      added,
      joinedThisYear,
      ratingScale,
      currency,
      paidPrice,
      phaseOf: (b) => classifyMaturity(b, profileMap, y),
      monthOf: reader.monthOf,
    }),
  };
}

module.exports = {
  computeYearInWine,
  summariseYear,
  latestYear,
  zonedYearStart,
  yearReader,
  countAdded,
  isTimeZone,
  FULL_MIN_DRANK,
  MIN_YEAR,
};
