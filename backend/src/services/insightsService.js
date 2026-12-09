/**
 * Portfolio-intelligence computations — cellar health check, coverage/gaps,
 * value report, case journeys. ONE implementation for every surface: today the
 * MCP tools (mcp/tools/insights.js, journey.js) are the only consumer; a
 * future UI page (dead-stock dashboard, value page) imports THESE functions so
 * the two can never drift (same rule as statsService/bottleOps/rackOps).
 *
 * Every function returns plain { summary, data, warnings? } objects — surface
 * adapters (MCP envelopes, future REST responses) wrap them. No caching here:
 * each surface owns its own cache policy (the MCP tools use a 60s TTL, the
 * REST stats route uses 2 minutes).
 */
const User = require('../models/User');
const Cellar = require('../models/Cellar');
const Bottle = require('../models/Bottle');
const WishlistItem = require('../models/WishlistItem');
const { CONSUMED_STATUSES, NOT_IN_CELLAR_STATUSES, ORDERED_STATUS, WINE_POPULATE_LIST } = require('../config/constants');
const { classifyMaturity, buildProfileMap, maturityLabel, resolveWindowForBottle } = require('../utils/maturityUtils');
const { toNormalized } = require('../utils/ratingUtils');

const WINE_TYPES = ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified'];

const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const wineLabel = (b) => ({
  bottle_id: b._id,
  wine: b.wineDefinition?.name || 'Unknown wine',
  producer: b.wineDefinition?.producer || null,
  type: b.wineDefinition?.type || null,
  vintage: b.vintage,
});

/** Load the caller's full bottle portfolio (owned cellars only, like stats). */
async function loadPortfolio(userId, currencyOverride) {
  const dbUser = await User.findById(userId).select('preferences').lean();
  const targetCurrency = (currencyOverride || dbUser?.preferences?.currency || 'USD').toUpperCase();
  const targetRatingScale = dbUser?.preferences?.ratingScale || '5';
  const cellars = await Cellar.find({ user: userId, deletedAt: null }).lean();
  if (cellars.length === 0) {
    return { cellars, activeBottles: [], consumedBottles: [], targetCurrency, targetRatingScale };
  }
  const scope = { user: userId, cellar: { $in: cellars.map((c) => c._id) } };
  const [activeBottles, consumedBottles] = await Promise.all([
    Bottle.find({ ...scope, status: { $nin: NOT_IN_CELLAR_STATUSES } }).populate(WINE_POPULATE_LIST).lean(),
    Bottle.find({ ...scope, status: { $in: CONSUMED_STATUSES } }).populate(WINE_POPULATE_LIST).lean(),
  ]);
  return { cellars, activeBottles, consumedBottles, targetCurrency, targetRatingScale };
}

// ── Health check ─────────────────────────────────────────────────────────────

async function computeHealthCheck(userId, currencyOverride) {
  const { computeOverview } = require('./statsService');
  const { cellars, activeBottles, consumedBottles, targetCurrency, targetRatingScale } =
    await loadPortfolio(userId, currencyOverride);
  if (activeBottles.length === 0 && consumedBottles.length === 0) {
    return { summary: 'No bottles yet — nothing to diagnose', data: { empty: true } };
  }
  const stats = await computeOverview({ activeBottles, consumedBottles, cellars, targetCurrency, targetRatingScale });

  // Per-type balance: active stock vs consumption rate over the last 5
  // calendar years. surplus_years = how long the current stock lasts at
  // that pace (null = this type is never drunk — the dead-stock signal).
  const WINDOW_YEARS = 5;
  const windowStart = new Date();
  windowStart.setFullYear(windowStart.getFullYear() - WINDOW_YEARS);
  const consumedRecentByType = {};
  for (const b of consumedBottles) {
    if (!b.consumedAt || new Date(b.consumedAt) < windowStart) continue;
    const t = b.wineDefinition?.type || 'unknown';
    consumedRecentByType[t] = (consumedRecentByType[t] || 0) + 1;
  }
  const typeBalance = Object.entries(stats.byType)
    .map(([type, active]) => {
      const perYear = round1((consumedRecentByType[type] || 0) / WINDOW_YEARS);
      return {
        type,
        active,
        consumed_per_year: perYear,
        surplus_years: perYear > 0 ? round1(active / perYear) : null,
        never_drunk_recently: perYear === 0 && active > 0,
      };
    })
    .sort((a, b) => b.active - a.active);

  // Aging blind spots: old-vintage bottles nobody has set a window for —
  // the bottles most at risk of silently dying in the rack.
  const profileMap = await buildProfileMap(activeBottles);
  const currentYear = new Date().getFullYear();
  const blind = [];
  for (const b of activeBottles) {
    const y = parseInt(b.vintage, 10);
    if (!Number.isInteger(y) || currentYear - y < 5) continue;
    if (classifyMaturity(b, profileMap) === null) blind.push(b);
  }
  blind.sort((a, b) => parseInt(a.vintage, 10) - parseInt(b.vintage, 10));

  const data = {
    currency: targetCurrency,
    totals: {
      active_bottles: activeBottles.length,
      consumed_bottles: consumedBottles.length,
      total_value: stats.overview.totalValue,
    },
    health: {
      score: stats.overview.healthScore,
      grade: stats.overview.healthGrade,
      past_peak_share_pct: stats.overview.regretIndex,
    },
    pace: stats.pace,
    maturity: stats.maturity,
    maturity_coverage: stats.maturityCoverage,
    urgent: stats.urgencyLadder,
    type_balance: typeBalance,
    aging_blind_spots: {
      count: blind.length,
      oldest: blind.slice(0, 5).map(wineLabel),
    },
    windows_opening: (stats.maturityForecast || []).slice(0, 6),
  };
  const flags = [];
  if (stats.maturity.declining > 0) flags.push(`${stats.maturity.declining} past peak`);
  if (stats.maturity.late > 0) flags.push(`${stats.maturity.late} in late window`);
  const dead = typeBalance.filter((t) => t.never_drunk_recently || (t.surplus_years !== null && t.surplus_years > 10));
  if (dead.length) flags.push(`${dead.length} type(s) oversupplied`);
  if (blind.length) flags.push(`${blind.length} aging bottle(s) without a drink window`);
  return {
    summary: `Health ${stats.overview.healthGrade || 'n/a'}${flags.length ? ' — ' + flags.join(', ') : ' — no issues flagged'}`,
    data,
  };
}

// ── Coverage / gaps ──────────────────────────────────────────────────────────

async function computeGaps(userId, currencyOverride) {
  const { computeOverview } = require('./statsService');
  const { getOrCreateDailySnapshot, convertCurrency } = require('../utils/exchangeRates');
  const { cellars, activeBottles, consumedBottles, targetCurrency, targetRatingScale } =
    await loadPortfolio(userId, currencyOverride);
  if (activeBottles.length === 0) {
    return {
      summary: 'No active bottles — every style is a gap',
      data: { empty: true, by_type: WINE_TYPES.map((t) => ({ type: t, active: 0, consumed_all_time: 0 })) },
    };
  }
  const stats = await computeOverview({ activeBottles, consumedBottles, cellars, targetCurrency, targetRatingScale });

  // All canonical types, zeros included — an absent style IS the finding.
  const byType = [...new Set([...WINE_TYPES, ...Object.keys(stats.byType), ...Object.keys(stats.consumedByType)])]
    .map((t) => ({
      type: t,
      active: stats.byType[t] || 0,
      consumed_all_time: stats.consumedByType[t] || 0,
    }));

  // Vintage decades (NV kept separate).
  const decades = {};
  let nv = 0;
  for (const { year, count } of stats.byVintage) {
    if (year === 'NV') { nv += count; continue; }
    const d = `${Math.floor(parseInt(year, 10) / 10) * 10}s`;
    decades[d] = (decades[d] || 0) + count;
  }

  // Price bands in the target currency (today's rates, like all stats money).
  let rates = null;
  try { rates = (await getOrCreateDailySnapshot())?.rates || null; } catch (_) { /* bands skip cross-currency */ }
  // Band edges are expressed in EUR magnitudes and converted to the target
  // currency so "premium" means the same thing in SEK as in USD. Without
  // usable edges (rates unavailable + non-EUR target) bands are reported as
  // unavailable — NOT computed against null edges, which would silently file
  // every priced bottle under "luxury".
  const edge = (n) => convertCurrency(n, 'EUR', targetCurrency, rates);
  const [e1, e2, e3] = [edge(15), edge(40), edge(100)];
  let bands;
  if (e1 == null || e2 == null || e3 == null) {
    bands = { unavailable: true, note: 'Exchange rates are unavailable right now — price bands cannot be computed.' };
  } else {
    bands = { budget: 0, mid: 0, premium: 0, luxury: 0, unpriced: 0 };
    for (const b of activeBottles) {
      const v = b.price ? convertCurrency(b.price, b.currency || 'USD', targetCurrency, rates) : null;
      if (v == null) { bands.unpriced++; continue; }
      if (v < e1) bands.budget++;
      else if (v < e2) bands.mid++;
      else if (v < e3) bands.premium++;
      else bands.luxury++;
    }
  }

  const wishlist = await WishlistItem.find({ user: userId, status: 'wanted' })
    .populate({ path: 'wineDefinition', select: 'name producer type' })
    .sort({ createdAt: -1 }).limit(50).lean();

  const cap = (arr, n) => (Array.isArray(arr) ? arr.slice(0, n) : []);
  const data = {
    currency: targetCurrency,
    by_type: byType,
    styles_missing: byType.filter((t) => t.active === 0 && WINE_TYPES.includes(t.type)).map((t) => t.type),
    countries: stats.byCountry,
    regions: cap(stats.allRegions, 40),
    grapes: cap(stats.allGrapes, 40),
    producers: cap(stats.allProducers, 25),
    vintage_decades: [
      ...Object.entries(decades).sort((a, b) => a[0].localeCompare(b[0])).map(([decade, count]) => ({ decade, count })),
      ...(nv ? [{ decade: 'NV', count: nv }] : []),
    ],
    price_bands: { ...bands, band_edges: { budget_under: e1 ? round2(e1) : null, mid_under: e2 ? round2(e2) : null, premium_under: e3 ? round2(e3) : null } },
    wishlist: {
      wanted: wishlist.length,
      items: wishlist.slice(0, 10).map((w) => ({
        name: w.wineDefinition?.name || null,
        producer: w.wineDefinition?.producer || null,
        type: w.wineDefinition?.type || null,
        vintage: w.vintage || null,
      })),
    },
  };
  const missing = data.styles_missing;
  return {
    summary: `${activeBottles.length} bottles over ${stats.byCountry.length} countries / ${stats.allRegions.length} regions${missing.length ? ` — no ${missing.join(', ')}` : ' — every style represented'}`,
    data,
    warnings: ['regions/grapes/producers capped at 40/40/25 entries (sorted by count) — totals reflect the full cellar.'],
  };
}

// ── Value report ─────────────────────────────────────────────────────────────

async function computeValueReport(userId, currencyOverride) {
  const { resolveReplacementForBottles } = require('./valuation');
  const { getOrCreateDailySnapshot, convertCurrency } = require('../utils/exchangeRates');
  const { paidPriceConverter } = require('../utils/paidPrice');
  const { storedIn, sameKindSpan } = require('../utils/valueSnapshotSpan');
  const CellarValueSnapshot = require('../models/CellarValueSnapshot');

  const { cellars, activeBottles, consumedBottles, targetCurrency } =
    await loadPortfolio(userId, currencyOverride);
  if (activeBottles.length === 0) {
    return { summary: 'No active bottles — nothing to value', data: { empty: true, currency: targetCurrency } };
  }

  let rates = null;
  try { rates = (await getOrCreateDailySnapshot())?.rates || null; } catch (_) { /* cross-currency values drop out */ }
  // Market estimates are values today, so today's rate.
  const toTarget = (amount, from) => (amount && from ? convertCurrency(amount, from, targetCurrency, rates) : null);
  // What was paid converts at the rate of its day (utils/paidPrice), so the
  // cost basis is the same figure as "What you paid" on Statistics.
  const paidIn = await paidPriceConverter([...activeBottles, ...consumedBottles], targetCurrency, rates);

  const replacement = await resolveReplacementForBottles(activeBottles);

  let costTotal = 0, costCount = 0;
  let estTotal = 0, estCount = 0;
  const bySource = { secondary: 0, currentRelease: 0, paid: 0 };
  const rows = []; // per-bottle for ranking
  for (const b of activeBottles) {
    const cost = paidIn(b);
    if (cost != null) { costTotal += cost; costCount++; }
    const rep = replacement.get(String(b._id));
    // A bottle with no market estimate is valued at what was paid for it: the
    // same figure as its cost, never that amount again at today's rate.
    let est = null;
    if (rep) est = rep.source === 'paid' ? cost : toTarget(rep.amount, rep.currency);
    if (est != null) { estTotal += est; estCount++; bySource[rep.source]++; }
    rows.push({ b, cost, est, source: rep?.source || null });
  }

  // Gainers: real market signal only (paid-source estimates are the cost
  // itself and would always report a 0% "gain").
  const gainers = rows
    .filter((r) => r.cost != null && r.est != null && r.source !== 'paid' && r.est > r.cost)
    .map((r) => ({
      ...wineLabel(r.b),
      cost: round2(r.cost),
      estimated: round2(r.est),
      gain: round2(r.est - r.cost),
      gain_pct: Math.round(((r.est - r.cost) / r.cost) * 100),
      source: r.source,
    }))
    .sort((a, b) => b.gain - a.gain)
    .slice(0, 8);

  const holdings = rows
    .filter((r) => (r.est ?? r.cost) != null)
    .map((r) => ({ ...wineLabel(r.b), value: round2(r.est ?? r.cost), basis: r.est != null ? 'estimated' : 'cost' }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 8);

  // Value at risk: worth money AND in a closing window — drink or lose it.
  const profileMap = await buildProfileMap(activeBottles);
  let atRiskTotal = 0;
  const atRisk = [];
  for (const r of rows) {
    const status = classifyMaturity(r.b, profileMap);
    if (status !== 'declining' && status !== 'late') continue;
    const v = r.est ?? r.cost;
    if (v == null) continue;
    atRiskTotal += v;
    atRisk.push({ ...wineLabel(r.b), value: round2(v), status });
  }
  atRisk.sort((a, b) => b.value - a.value);

  // Concentration: how much of the portfolio the top 5 bottles carry.
  const totalKnown = rows.reduce((s, r) => s + (r.est ?? r.cost ?? 0), 0);
  const top5 = rows.map((r) => r.est ?? r.cost ?? 0).sort((a, b) => b - a).slice(0, 5).reduce((s, v) => s + v, 0);

  // Spend drunk this year (cost of bottles consumed since Jan 1).
  const yearStart = new Date(new Date().getFullYear(), 0, 1);
  let consumedCost = 0, consumedCount = 0;
  for (const b of consumedBottles) {
    if (!b.consumedAt || new Date(b.consumedAt) < yearStart) continue;
    consumedCount++;
    const v = paidIn(b);
    if (v != null) consumedCost += v;
  }

  // Trend from the weekly value snapshots over the last year. A snapshot holds
  // both figures in every supported currency (services/cellarValueSnapshotJob:
  // what was paid at its price day's rates, like the cost basis above); one
  // stored before that holds USD only, converted at today's rate. The two
  // kinds differ with no bottle changing, so the trend runs between dates of
  // the newest date's kind (sameKindSpan, as the chart's change does in
  // routes/stats).
  let trend = null;
  const since = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  const snaps = await CellarValueSnapshot.find({ user: userId, date: { $gte: since } })
    .select('date totalValue replacementValue paidIn estimatedIn').sort({ date: 1 }).lean();
  if (snaps.length >= 2) {
    const inTarget = (byCurrency, usd) => {
      if (byCurrency && byCurrency[targetCurrency] != null) return byCurrency[targetCurrency];
      return usd ? convertCurrency(usd, 'USD', targetCurrency, rates) : 0;
    };
    const byDate = new Map();
    for (const s of snaps) {
      const cur = byDate.get(s.date) || { cost: 0, est: 0, inCurrency: true };
      cur.inCurrency = cur.inCurrency && storedIn(s, targetCurrency);
      const cost = inTarget(s.paidIn, s.totalValue);
      const est = s.replacementValue ? inTarget(s.estimatedIn, s.replacementValue) : cost;
      // A figure that cannot be converted leaves the whole day without a value.
      cur.cost = cur.cost == null || cost == null ? null : cur.cost + cost;
      cur.est = cur.est == null || est == null ? null : cur.est + est;
      byDate.set(s.date, cur);
    }
    const dates = [...byDate.keys()].sort();
    const { from, to } = sameKindSpan(dates.map((d) => byDate.get(d).inCurrency));
    if (from !== to) {
      const first = byDate.get(dates[from]);
      const last = byDate.get(dates[to]);
      const r2 = (v) => (v == null ? null : round2(v));
      trend = {
        from_date: dates[from],
        to_date: dates[to],
        cost_basis_from: r2(first.cost),
        cost_basis_to: r2(last.cost),
        replacement_from: r2(first.est),
        replacement_to: r2(last.est),
      };
    }
  }

  // Per-cellar rollup on the resolved values (est where known, else cost).
  const cellarName = new Map(cellars.map((c) => [String(c._id), c.name]));
  const perCellar = new Map();
  for (const r of rows) {
    const key = String(r.b.cellar);
    const cur = perCellar.get(key) || { cellar: cellarName.get(key) || 'Unknown', bottles: 0, value: 0 };
    cur.bottles++;
    cur.value += r.est ?? r.cost ?? 0;
    perCellar.set(key, cur);
  }

  const data = {
    currency: targetCurrency,
    cost_basis: { total: round2(costTotal), priced_bottles: costCount, unpriced_bottles: activeBottles.length - costCount },
    replacement: {
      total: round2(estTotal),
      covered_bottles: estCount,
      by_source: bySource,
      note: 'secondary = sommelier market snapshot, currentRelease = community release price, paid = falls back to what the user paid',
    },
    unrealized_gain: round2(estTotal - costTotal),
    top_gainers: gainers,
    top_holdings: holdings,
    value_at_risk: { total: round2(atRiskTotal), bottles: atRisk.slice(0, 8) },
    concentration_top5_pct: totalKnown > 0 ? Math.round((top5 / totalKnown) * 100) : null,
    per_cellar: [...perCellar.values()].map((c) => ({ ...c, value: round2(c.value) })).sort((a, b) => b.value - a.value),
    consumed_this_year: { bottles: consumedCount, cost: round2(consumedCost) },
    trend,
  };
  return {
    summary: `Cost basis ${round2(costTotal)} ${targetCurrency}, est. replacement ${round2(estTotal)} ${targetCurrency}${atRisk.length ? `, ${round2(atRiskTotal)} at risk in closing windows` : ''}`,
    data,
  };
}

// ── Case journeys ────────────────────────────────────────────────────────────

const JOURNEY_MAX_EVENTS = 20;
// MCP keeps consumed notes short (an envelope carries many lots); the bottle
// page shows the note as the user wrote it, so the cap is an option.
const JOURNEY_NOTE_MAX = 200;

/**
 * '' and null vintages read as NV everywhere else (the grouped cellar view,
 * services/bottleLot's sibling query), so a lot groups them together too —
 * otherwise an imported bottle with a blank vintage forms a lot of its own
 * and never joins the NV bottles it belongs with.
 */
const normalizeVintage = (v) => (typeof v === 'string' && v.trim() ? v.trim() : 'NV');

/**
 * Newest vintage first. A non-numeric vintage ('NV', '', 'Unknown') has no
 * year to place, so it sorts last rather than jumbled among the years.
 */
function vintageSortKey(vintage) {
  const n = parseInt(vintage, 10);
  return Number.isFinite(n) ? n : -Infinity;
}

/** The cellars these bottles sit in, the one holding the most first (ties by id, so the order is stable). */
function cellarsByCount(bottles) {
  const counts = new Map();
  for (const b of bottles) counts.set(String(b.cellar), (counts.get(String(b.cellar)) || 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([cellar]) => cellar);
}

/**
 * Multi-bottle lots (same wine + vintage) with their acquisition/consumption
 * story. focusWineId/focusVintage narrow to one wine (all vintages / one lot);
 * in focus mode minCount is 1.
 *
 * `sort`: 'count' (default — the biggest holdings first, what a cellar-plan
 * review wants) or 'vintage' (newest first — what a per-wine page wants, so
 * the vintages read as a column rather than by how many bottles are left).
 *
 * `pinVintage`: a vintage that must survive `limit`. The bottle page asks
 * for every vintage of the wine capped at 20, and the bottle it is showing
 * must be among them — or a 21-vintage vertical's oldest bottle would read
 * "no bottles of this vintage" about the one in the owner's hand. The
 * pinned lot takes the last place when it would be cut.
 *
 * `withCellars`: each lot also names the cellars to open it in
 * (`cellar_ids`): the cellars with bottles of it left, or — all drunk — the
 * cellars it was drunk from, the one holding the most first. A per-wine page
 * then links another vintage to its own vintage page, which belongs to a
 * cellar, without landing on an empty one while the bottles sit in another.
 * Off by default, so the MCP case_journey envelope is unchanged.
 */
async function buildCaseJourneys(userId, {
  focusWineId = null, focusVintage = null, minCount = 3, limit = 8,
  sort = 'count', noteMaxLength = JOURNEY_NOTE_MAX, pinVintage = null, withCellars = false,
} = {}) {
  const cellars = await Cellar.find({ user: userId, deletedAt: null }).select('_id').lean();
  if (cellars.length === 0) return { summary: 'No cellars yet', data: [] };
  // A lot is what came INTO the cellar: bottles still on order join it on arrival.
  const scope = { cellar: { $in: cellars.map((c) => c._id) }, status: { $ne: ORDERED_STATUS } };
  if (focusWineId) scope.wineDefinition = focusWineId;
  const bottles = await Bottle.find(scope).populate(WINE_POPULATE_LIST).lean();

  // Group into lots by wine + vintage.
  const lots = new Map();
  // null/undefined = every vintage of the wine; a PROVIDED but blank vintage
  // is the NV lot, not a missing filter (case_journey passes a bottle's own
  // vintage, and an imported bottle's can be '').
  const focus = focusVintage == null ? null : normalizeVintage(focusVintage);
  for (const b of bottles) {
    if (!b.wineDefinition?._id) continue;
    const vintage = normalizeVintage(b.vintage);
    if (focus && vintage !== focus) continue;
    const key = `${b.wineDefinition._id}:${vintage}`;
    const lot = lots.get(key) || { wine: b.wineDefinition, vintage, bottles: [] };
    lot.bottles.push(b);
    lots.set(key, lot);
  }

  const effectiveMin = focusWineId ? 1 : minCount;
  const byCount = (a, b) => b.bottles.length - a.bottles.length;
  const byVintage = (a, b) => {
    const av = vintageSortKey(a.vintage);
    const bv = vintageSortKey(b.vintage);
    return av === bv ? byCount(a, b) : bv - av;
  };
  const ranked = [...lots.values()]
    .filter((l) => l.bottles.length >= effectiveMin)
    .sort(sort === 'vintage' ? byVintage : byCount);
  let eligible = ranked.slice(0, limit);
  if (pinVintage != null) {
    const pinned = normalizeVintage(pinVintage);
    if (!eligible.some((l) => l.vintage === pinned)) {
      const lot = ranked.find((l) => l.vintage === pinned);
      if (lot) eligible = [...eligible.slice(0, Math.max(0, limit - 1)), lot];
    }
  }
  if (eligible.length === 0) {
    return {
      summary: focusWineId ? 'No bottles of that wine' : `No lots with ${effectiveMin}+ bottles`,
      data: [],
      warnings: focusWineId ? undefined : ['Lower min_count to see smaller holdings.'],
    };
  }

  const activeForProfiles = eligible.flatMap((l) => l.bottles.filter((b) => !CONSUMED_STATUSES.includes(b.status)));
  const profileMap = await buildProfileMap(activeForProfiles);
  const currentYear = new Date().getFullYear();

  const data = eligible.map((lot) => {
    const active = lot.bottles.filter((b) => !CONSUMED_STATUSES.includes(b.status));
    const consumed = lot.bottles
      .filter((b) => CONSUMED_STATUSES.includes(b.status) && b.consumedAt)
      .sort((a, b) => new Date(a.consumedAt) - new Date(b.consumedAt));

    const acquiredDates = lot.bottles.map((b) => b.purchaseDate || b.createdAt).filter(Boolean).sort((a, b) => new Date(a) - new Date(b));

    // Oldest first: a case's story reads forward, and rating_trend below is
    // computed the same way. bottle_id lets a caller link the event back to
    // the bottle it happened to (the bottle page links each row).
    const events = consumed.slice(-JOURNEY_MAX_EVENTS).map((b) => ({
      bottle_id: b._id,
      // The bottle page lives under its cellar (/cellars/:id/bottles/:id),
      // and a sibling may sit in another of the owner's cellars.
      cellar_id: b.cellar,
      date: b.consumedAt,
      reason: b.consumedReason || b.status,
      rating: b.consumedRating ?? null,
      rating_scale: b.consumedRating != null ? b.consumedRatingScale || '5' : undefined,
      note: b.consumedNote ? String(b.consumedNote).slice(0, noteMaxLength) : null,
    }));

    // Rating trend over the drunk bottles (normalized 0–100 for comparability).
    const ratedEvents = consumed.filter((b) => b.consumedRating != null);
    let ratingTrend = null;
    if (ratedEvents.length >= 2) {
      const first = toNormalized(ratedEvents[0].consumedRating, ratedEvents[0].consumedRatingScale || '5');
      const last = toNormalized(ratedEvents[ratedEvents.length - 1].consumedRating, ratedEvents[ratedEvents.length - 1].consumedRatingScale || '5');
      ratingTrend = {
        first_normalized_100: round1(first),
        latest_normalized_100: round1(last),
        direction: last > first + 2 ? 'improving' : last < first - 2 ? 'fading' : 'stable',
      };
    }

    // Window + pace verdict from a representative active bottle.
    // Prefer a bottle whose vintage is written out: '' and 'NV' share a lot,
    // and a blank vintage has no profile key (buildProfileMap skips it).
    const rep = active.find((b) => typeof b.vintage === 'string' && b.vintage.trim()) || active[0] || null;
    const status = rep ? classifyMaturity(rep, profileMap) : null;
    const wdId = rep?.wineDefinition?._id ? String(rep.wineDefinition._id) : null;
    const vintageProfile = rep && wdId ? profileMap.get(`${wdId}:${rep.vintage}`) : null;
    // Resolved per bottle: a relative (NV) lateUntil/peakUntil is an offset,
    // and read raw it would make every NV lot look 'too_slow'.
    const resolvedWindow = vintageProfile ? resolveWindowForBottle(vintageProfile, rep) : null;
    const windowCloses = rep
      ? (Number.isFinite(rep.drinkTo) ? rep.drinkTo : resolvedWindow?.lateUntil || resolvedWindow?.peakUntil || null)
      : null;

    let pace = null;
    if (active.length > 0 && consumed.length >= 1 && consumed[0].consumedAt) {
      const yearsDrinking = Math.max((Date.now() - new Date(consumed[0].consumedAt)) / (365.25 * 86400000), 0.5);
      const perYear = consumed.length / yearsDrinking;
      const projectedFinish = perYear > 0 ? Math.round(currentYear + active.length / perYear) : null;
      pace = {
        consumed_per_year: round1(perYear),
        projected_finish_year: projectedFinish,
        window_closes: windowCloses,
        verdict: windowCloses == null || projectedFinish == null
          ? 'no_window'
          : projectedFinish <= windowCloses ? 'on_track' : 'too_slow',
      };
    }

    return {
      wine: {
        wine_id: lot.wine._id,
        name: lot.wine.name,
        producer: lot.wine.producer || null,
        type: lot.wine.type || null,
        region: lot.wine.region?.name || null,
        country: lot.wine.country?.name || null,
      },
      vintage: lot.vintage,
      counts: { total: lot.bottles.length, remaining: active.length, consumed: consumed.length },
      acquired: {
        first: acquiredDates[0] || null,
        last: acquiredDates[acquiredDates.length - 1] || null,
      },
      window: rep ? maturityLabel(status, vintageProfile, rep) : null,
      maturity: status,
      consumed_events: events,
      rating_trend: ratingTrend,
      pace,
      ...(withCellars ? { cellar_ids: cellarsByCount(active.length ? active : lot.bottles) } : {}),
    };
  });

  const drinking = data.filter((l) => l.pace?.verdict === 'too_slow').length;
  return {
    summary: `${data.length} lot(s)${drinking ? ` — ${drinking} pacing too slow for their window` : ''}`,
    data,
  };
}

module.exports = {
  loadPortfolio, computeHealthCheck, computeGaps, computeValueReport, buildCaseJourneys,
  WINE_TYPES,
};
