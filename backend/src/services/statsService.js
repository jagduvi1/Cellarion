const { getOrCreateDailySnapshot } = require('../utils/exchangeRates');
const { paidPriceConverter } = require('../utils/paidPrice');
const { toNormalized, bottleRating, RATING_BANDS, emptyBands, ratingBand } = require('../utils/ratingUtils');
const {
  classifyMaturity, classifyPersonalWindow, buildProfileMap, resolveWindowForBottle, bottleSortKey, compareMaturitySortKeys,
} = require('../utils/maturityUtils');
const { thumbPath } = require('../utils/thumbPath');

// The type a bottle is counted under: 'other' for a drink that is not wine
// (the non-wine category), 'unknown' while the colour is not recorded.
const statType = (wd) => (wd?.nonWine === true ? 'other' : (wd?.type || 'unknown'));

const avgOf = (sum, count) => (count > 0 ? Math.round((sum / count) * 10) / 10 : null);

// One shape for the maturity buckets: the overall counts, each cellar's row
// and the empty answer all start here, so their keys cannot drift apart.
const emptyMaturity = () => ({ declining: 0, late: 0, peak: 0, early: 0, notReady: 0, noProfile: 0 });

// The Regret Index: the share of the bottles WITH a drink window that are
// past it, in whole percent; 0 when no bottle has a window.
function regretIndexOf(m) {
  const withWindow = m.declining + m.late + m.peak + m.early + m.notReady;
  return withWindow > 0 ? Math.round((m.declining / withWindow) * 100) : 0;
}

/**
 * The rating distribution three ways (someone who rates only when drinking
 * must not see an empty "Rating distribution"): the bottles
 * in the cellar, the history — bottles drunk, gifted or sold, each with the
 * rating given when drinking, else the one on the bottle
 * (utils/ratingUtils.bottleRating) — and all of them, each bottle once.
 */
function ratingViews(cellar, history) {
  const all = emptyBands();
  for (const k of RATING_BANDS) all[k] = cellar.byRating[k] + history.byRating[k];
  return {
    all: { byRating: all, avg: avgOf(cellar.sum + history.sum, cellar.count + history.count), count: cellar.count + history.count },
    cellar: { byRating: cellar.byRating, avg: avgOf(cellar.sum, cellar.count), count: cellar.count },
    history: { byRating: history.byRating, avg: avgOf(history.sum, history.count), count: history.count },
  };
}

// The map of the Statistics page: each region with a place, each without one, and how many
// bottles are not on it (their region has no place, or the wine has no region). By the
// region's id, because two countries can have a region of one name.
const mapPlace = (id, { region, country }) => ({
  id, name: region.name, country: country?.name || null, code: country?.code || null, ...(region.place ? { lat: region.place.lat, lng: region.place.lng } : {}), count: 0,
});
const byCount = (a, b) => b.count - a.count || a.name.localeCompare(b.name);
const regionMapOf = (places, unplaced, bottles) => ({
  places: places.sort(byCount),
  unplaced: unplaced.sort(byCount),
  notOnMap: bottles - places.reduce((sum, place) => sum + place.count, 0),
});

// ── Main export ───────────────────────────────────────────────────────────────

/**
 * Compute the full stats overview given pre-fetched data.
 *
 * @param {object} opts
 * @param {Array}  opts.activeBottles
 * @param {Array}  opts.consumedBottles
 * @param {Array}  opts.cellars          Lean cellar docs the user owns
 * @param {string} opts.targetCurrency
 * @param {string} opts.targetRatingScale
 * @returns {Promise<object>} Full stats payload
 */
async function computeOverview({ activeBottles, consumedBottles, cellars, targetCurrency, targetRatingScale }) {
  const profileMap = await buildProfileMap(activeBottles);

  let todayRates = null;
  try {
    const snap = await getOrCreateDailySnapshot();
    todayRates = snap?.rates || null;
  } catch (_) {}

  // What was paid converts at the rate of its day (utils/paidPrice), the same
  // rule as the cellar overview and the MCP value report, so they all give
  // the same total.
  const paidIn = await paidPriceConverter([...activeBottles, ...consumedBottles], targetCurrency, todayRates);

  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const currentYear = now.getFullYear();

  // ── Active-bottle accumulators ────────────────────────────────────────────
  const uniqueWineIds = new Set();
  let totalValue = 0, priceCount = 0;
  let ratingSum  = 0, ratingCount = 0;
  let oldestYear = Infinity, newestYear = -Infinity;
  let vintageAgeSum = 0, vintageAgeCount = 0;

  const byType        = {};
  const byCountry     = {}; // name → { count, code }
  const byRegion      = {};
  const mapped        = new Map(); // region id → its dot on the map
  const unplaced      = new Map(); // region id → a region without one
  const byGrape       = {};
  const byVintage     = {};
  const byRating      = emptyBands();
  const byBottleSize  = {};
  const byPurchaseYear = {};
  const byProducer    = {};
  const maturity      = emptyMaturity();
  const maturityCoverage = { sommSet: 0, none: 0 };
  const cellarMap     = {};
  const topValueArr   = [];
  const urgencyArr    = [];

  const HEALTH_SCORES = { peak: 100, early: 85, 'not-ready': 85, late: 70, declining: 0 };
  let healthScoreSum = 0, healthScoreCount = 0;

  const forecastYears  = Array.from({ length: 11 }, (_, i) => currentYear + i);
  const forecastCounts = Object.fromEntries(forecastYears.map(y => [y, 0]));

  for (const b of activeBottles) {
    const wd = b.wineDefinition;
    if (wd?._id) uniqueWineIds.add(wd._id.toString());

    if (b.price) {
      const v = paidIn(b);
      if (v != null) { totalValue += v; priceCount++; }
    }

    const ownRating = bottleRating(b);
    if (ownRating != null) {
      ratingSum += ownRating; ratingCount++;
      byRating[ratingBand(ownRating)]++;
    }

    const type = statType(wd);
    byType[type] = (byType[type] || 0) + 1;

    const country = wd?.country?.name || 'Unknown';
    if (!byCountry[country]) byCountry[country] = { count: 0, code: wd?.country?.code || null };
    byCountry[country].count++;
    if (wd?.region?.name) byRegion[wd.region.name] = (byRegion[wd.region.name] || 0) + 1;
    if (wd?.region?._id) {
      const id = String(wd.region._id);
      const regions = wd.region.place ? mapped : unplaced;
      if (!regions.has(id)) regions.set(id, mapPlace(id, wd));
      regions.get(id).count++;
    }
    for (const g of (wd?.grapes || [])) {
      const gn = g.name || 'Unknown';
      byGrape[gn] = (byGrape[gn] || 0) + 1;
    }

    if (wd?.producer) byProducer[wd.producer] = (byProducer[wd.producer] || 0) + 1;

    const vintage = b.vintage || 'NV';
    byVintage[vintage] = (byVintage[vintage] || 0) + 1;
    if (vintage !== 'NV') {
      const yr = parseInt(vintage, 10);
      if (!isNaN(yr)) {
        if (yr < oldestYear) oldestYear = yr;
        if (yr > newestYear) newestYear = yr;
        vintageAgeSum += (currentYear - yr);
        vintageAgeCount++;
      }
    }

    const sz = b.bottleSize || '750ml';
    byBottleSize[sz] = (byBottleSize[sz] || 0) + 1;

    if (b.purchaseDate) {
      const py = new Date(b.purchaseDate).getFullYear().toString();
      byPurchaseYear[py] = (byPurchaseYear[py] || 0) + 1;
    }

    // Maturity classification. classifyMaturity prefers the bottle's PERSONAL
    // drink window (drinkFrom/drinkTo) over the sommelier profile, so the phase
    // buckets + health score reflect the user's own intent wherever it's set.
    const personalStatus = classifyPersonalWindow(b);
    const wdId = wd?._id?.toString() || (typeof b.wineDefinition === 'string' ? b.wineDefinition : null);
    const reviewedProfile = (wdId && b.vintage)
      ? profileMap.get(`${wdId}:${b.vintage}`)
      : null;
    // Windows resolved per bottle so relative (NV) offsets become calendar
    // years; null when a relative window has no anchor — same as classifyMaturity.
    const resolvedWindow = reviewedProfile ? resolveWindowForBottle(reviewedProfile, b) : null;
    // A reviewed profile only "counts" when it carries a usable window boundary —
    // same guard classifyMaturity uses, so a usable profile always yields a phase
    // (and is never left in the noProfile bucket).
    const hasUsableProfile = !!resolvedWindow &&
      (resolvedWindow.earlyFrom != null || resolvedWindow.peakFrom != null || resolvedWindow.peakUntil != null);

    const maturityStatus = classifyMaturity(b, profileMap);
    // The bucket counts here and again in the bottle's cellar row below, so
    // the cellars' counts always add up to these.
    const maturityKey = !maturityStatus ? 'noProfile'
      : maturityStatus === 'not-ready' ? 'notReady' : maturityStatus;
    maturity[maturityKey]++;
    if (maturityStatus) {
      healthScoreSum += HEALTH_SCORES[maturityStatus] ?? 0;
      healthScoreCount++;
    }

    // Coverage note ("N with sommelier profiles") counts ONLY a usable reviewed
    // sommelier profile (BUG 5). A personal drink window is the user's own
    // overlay, not a somm profile, so it must not inflate sommSet. A bottle with
    // neither signal is "without data" (none); a personal-only bottle carries the
    // user's data but no somm profile, so it counts toward neither — it still
    // shows in the phase distribution above, just not in this coverage line.
    if (hasUsableProfile) maturityCoverage.sommSet++;
    else if (!personalStatus) maturityCoverage.none++;

    // Forecast: count the years each drinkable bottle sits in its window, using
    // the SAME window that governed its bucket — the personal window when it
    // governs (so personal-only bottles are included and a personal override on a
    // profiled wine uses the personal years), else the sommelier profile. This
    // keeps the forecast reconciled with how the buckets were counted.
    if (maturityStatus) {
      let pFrom = null, pUntil = null;
      if (personalStatus) {
        pFrom  = Number.isFinite(b.drinkFrom) ? b.drinkFrom : null;
        pUntil = Number.isFinite(b.drinkTo)   ? b.drinkTo   : null;
      } else if (resolvedWindow) {
        pFrom  = resolvedWindow.peakFrom || resolvedWindow.earlyFrom;
        pUntil = resolvedWindow.lateUntil || resolvedWindow.peakUntil || resolvedWindow.earlyUntil;
      }
      if (personalStatus || resolvedWindow) {
        for (const fy of forecastYears) {
          if ((!pFrom || fy >= pFrom) && (!pUntil || fy <= pUntil)) forecastCounts[fy]++;
        }
      }
    }

    if (maturityStatus === 'declining' || maturityStatus === 'late') {
      // No rate for the bottle's currency means no price, not a price of 0.
      const paid = paidIn(b);
      const sortKey = bottleSortKey(b, profileMap, maturityStatus);
      urgencyArr.push({ sortKey, row: {
        // Bottle id lets API consumers (e.g. the Home Assistant card) act on the
        // item — consume via POST /api/bottles/:id/consume. Optional-chained so a
        // missing _id omits the field instead of crashing (clients treat absence
        // as "no actions available").
        id:            b._id?.toString(),
        // cellarId travels WITH the bottle id because a bottle's page is
        // /cellars/:cellarId/bottles/:bottleId — the id alone cannot address
        // it. The HA card does not need it: it calls the API, not a URL.
        cellarId:      b.cellar?.toString(),
        name:          wd?.name      || 'Unknown',
        producer:      wd?.producer  || '',
        vintage:       b.vintage     || 'NV',
        type:          statType(wd),
        price:         paid != null ? Math.round(paid * 100) / 100 : null,
        status:        maturityStatus,
        // The last year of the window: for these two stages, the year the
        // stage's sort goes by.
        drinkUntil:    sortKey.due,
        // The registry photo only, never the owner's own upload: the Home
        // Assistant card keeps this list in a state attribute every user of
        // that Home Assistant can read. thumbPath() gives null for an inline
        // data: URI or another host's URL, so neither reaches the MCP stats
        // and insight answers that return this ladder too.
        image:         thumbPath(wd?.image),
      } });
    }

    const cid = b.cellar.toString();
    if (!cellarMap[cid]) {
      const cel = cellars.find(x => x._id.toString() === cid);
      // id lets the Statistics cellar breakdown link straight to the cellar.
      // Falls back to the map key, which IS the cellar id — so the link works
      // even when the cellar doc wasn't in the fetched list.
      cellarMap[cid] = { id: cid, name: cel?.name || 'Cellar', count: 0, value: 0, wines: new Set(), maturity: emptyMaturity() };
    }
    cellarMap[cid].count++;
    cellarMap[cid].maturity[maturityKey]++;
    if (b.price) {
      const v = paidIn(b);
      if (v != null) cellarMap[cid].value += v;
    }
    if (wd?._id) cellarMap[cid].wines.add(wd._id.toString());

    if (b.price && wd) {
      const v = paidIn(b);
      // id + cellarId: same reason as the urgency ladder's — together they
      // address the bottle's page (/cellars/:cellarId/bottles/:id), where the
      // owner sees its rack slot and label photo. Optional-chained so a missing
      // id omits the field rather than crashing; the UI then renders plain text.
      if (v != null) topValueArr.push({ id: b._id?.toString(), cellarId: b.cellar?.toString(), name: wd.name || 'Unknown', producer: wd.producer || '', vintage: b.vintage || 'NV', type: statType(wd), price: Math.round(v * 100) / 100 });
    }
  }

  // ── Consumption-bottle accumulators ───────────────────────────────────────
  const consumptionByYear   = {};
  const consumptionByReason = { drank: 0, gifted: 0, sold: 0, other: 0 };
  const consumedByType      = {};
  const consumedByRegion    = {};
  const consumedByCountry   = {};
  const consumedByGrape     = {};
  const consumedByProducer  = {};
  let cRatingSum = 0, cRatingCount = 0;
  // Every history bottle's own rating (drunk, gifted, sold), for the distribution.
  const historyRatings = { byRating: emptyBands(), sum: 0, count: 0 };
  const outputByYear = {};

  const HOLD_BUCKETS = ['<1yr', '1–2yr', '2–5yr', '5–10yr', '10+yr'];
  const holdingBuckets = Object.fromEntries(HOLD_BUCKETS.map(b => [b, { count: 0, ratingSum: 0, ratingCount: 0 }]));
  const jpdByType = {};
  const regretItems = [];
  const MS_PER_DAY = 86400000;

  for (const b of consumedBottles) {
    const reason = b.consumedReason || 'other';
    consumptionByReason[reason] = (consumptionByReason[reason] || 0) + 1;

    const cwd = b.wineDefinition;
    if (cwd?.type || cwd?.nonWine === true) consumedByType[statType(cwd)] = (consumedByType[statType(cwd)] || 0) + 1;
    if (cwd?.region?.name) consumedByRegion[cwd.region.name] = (consumedByRegion[cwd.region.name] || 0) + 1;
    if (cwd?.country?.name) consumedByCountry[cwd.country.name] = (consumedByCountry[cwd.country.name] || 0) + 1;
    if (cwd?.producer) consumedByProducer[cwd.producer] = (consumedByProducer[cwd.producer] || 0) + 1;
    if (cwd?.grapes) {
      for (const g of cwd.grapes) {
        const gName = g?.name || g;
        if (gName && typeof gName === 'string') consumedByGrape[gName] = (consumedByGrape[gName] || 0) + 1;
      }
    }

    const consumedYear = b.consumedAt ? new Date(b.consumedAt).getFullYear().toString() : null;
    if (consumedYear) {
      if (!consumptionByYear[consumedYear]) consumptionByYear[consumedYear] = { drank: 0, gifted: 0, sold: 0, other: 0 };
      consumptionByYear[consumedYear][reason]++;
      outputByYear[consumedYear] = (outputByYear[consumedYear] || 0) + 1;
    }

    if (b.consumedRating) {
      const normCR = toNormalized(b.consumedRating, b.consumedRatingScale || '5');
      cRatingSum += normCR; cRatingCount++;
    }
    const own = bottleRating(b);
    if (own != null) {
      historyRatings.byRating[ratingBand(own)]++;
      historyRatings.sum += own; historyRatings.count++;
    }

    // Held from the purchase, else from the day the bottle was added. A bottle
    // drunk more than a day BEFORE that (a drinking history logged after the
    // fact, from another app) has no known holding time and stays out of the
    // chart; the one day of slack keeps a same-day add-and-drink, whose
    // date-only consumedAt is noon UTC, in the first bucket.
    const anchor = b.purchaseDate || b.createdAt;
    const daysHeld = b.consumedAt && anchor
      ? (new Date(b.consumedAt) - new Date(anchor)) / MS_PER_DAY
      : null;
    if (daysHeld !== null && daysHeld >= -1) {
      const bucket = daysHeld < 365 ? '<1yr' : daysHeld < 730 ? '1–2yr' : daysHeld < 1825 ? '2–5yr' : daysHeld < 3650 ? '5–10yr' : '10+yr';
      holdingBuckets[bucket].count++;
      if (b.consumedRating) {
        const normCR = toNormalized(b.consumedRating, b.consumedRatingScale || '5');
        holdingBuckets[bucket].ratingSum   += normCR;
        holdingBuckets[bucket].ratingCount++;
      }
    }

    if (reason === 'drank' && b.consumedRating && b.price) {
      const type     = statType(b.wineDefinition);
      const priceCvt = paidIn(b);
      if (priceCvt && priceCvt > 0) {
        const normCR = toNormalized(b.consumedRating, b.consumedRatingScale || '5');
        if (!jpdByType[type]) jpdByType[type] = { ratingSum: 0, ratingCount: 0, priceSum: 0, priceCount: 0 };
        jpdByType[type].ratingSum   += normCR;
        jpdByType[type].ratingCount++;
        jpdByType[type].priceSum    += priceCvt;
        jpdByType[type].priceCount++;
      }
    }

    if (b.rating && b.consumedRating) {
      const wd = b.wineDefinition;
      regretItems.push({
        name:           wd?.name  || 'Unknown',
        vintage:        b.vintage || 'NV',
        type:           statType(wd),
        rating:         toNormalized(b.rating,         b.ratingScale         || '5'),
        consumedRating: toNormalized(b.consumedRating, b.consumedRatingScale || '5'),
        delta:          toNormalized(b.consumedRating, b.consumedRatingScale || '5') - toNormalized(b.rating, b.ratingScale || '5'),
      });
    }
  }

  // ── Derived stats ─────────────────────────────────────────────────────────
  const healthScore = healthScoreCount > 0 ? Math.round(healthScoreSum / healthScoreCount) : null;
  const healthGrade = healthScore === null ? null : healthScore >= 85 ? 'A' : healthScore >= 70 ? 'B' : healthScore >= 55 ? 'C' : healthScore >= 40 ? 'D' : 'F';

  const regretIndex = regretIndexOf(maturity);

  const maturityForecast = forecastYears.map(y => ({ year: y, count: forecastCounts[y] || 0, isCurrent: y === currentYear }));

  // Time first, as the cellar's "Maturity (Drink Soon→Later)" sort: past the
  // window, then the late stage, and in each the window that ends (or ended)
  // first. Between windows that end the same year the dearer bottle is the
  // more urgent one: there is more to lose.
  urgencyArr.sort((a, b) => compareMaturitySortKeys(a.sortKey, b.sortKey)
    || (b.row.price || 0) - (a.row.price || 0)
    || a.row.name.localeCompare(b.row.name));

  const holdingTime = HOLD_BUCKETS.map(bucket => ({
    bucket,
    count: holdingBuckets[bucket].count,
    avgConsumedRating: holdingBuckets[bucket].ratingCount > 0
      ? Math.round((holdingBuckets[bucket].ratingSum / holdingBuckets[bucket].ratingCount) * 10) / 10
      : null,
  }));

  const joyPerDollar = Object.entries(jpdByType)
    .filter(([, d]) => d.ratingCount > 0 && d.priceCount > 0)
    .map(([type, d]) => ({
      type,
      avgRating: Math.round((d.ratingSum / d.ratingCount) * 10) / 10,
      avgPrice:  Math.round((d.priceSum  / d.priceCount)  * 100) / 100,
      score:     Math.round(((d.ratingSum / d.ratingCount) / (d.priceSum / d.priceCount)) * 1000 * 10) / 10,
      count:     d.ratingCount,
    }))
    .sort((a, b) => b.score - a.score);

  const regretSignal = {
    surprises:      regretItems.filter(r => r.delta >= 1).sort((a, b) => b.delta - a.delta).slice(0, 5),
    disappointments: regretItems.filter(r => r.delta <= -1).sort((a, b) => a.delta - b.delta).slice(0, 5),
    avgDelta: regretItems.length > 0 ? Math.round((regretItems.reduce((s, r) => s + r.delta, 0) / regretItems.length) * 10) / 10 : null,
    count: regretItems.length,
  };

  const allDataYears = [...new Set([...Object.keys(byPurchaseYear), ...Object.keys(outputByYear)])].map(Number).sort((a, b) => b - a).slice(0, 5);
  const recentIntake = allDataYears.length > 0 ? allDataYears.reduce((s, y) => s + (byPurchaseYear[y.toString()] || 0), 0) / allDataYears.length : 0;
  const recentOutput = allDataYears.length > 0 ? allDataYears.reduce((s, y) => s + (outputByYear[y.toString()] || 0), 0) / allDataYears.length : 0;
  const pace = {
    avgIntakePerYear: Math.round(recentIntake * 10) / 10,
    avgOutputPerYear: Math.round(recentOutput * 10) / 10,
    netPerYear:       Math.round((recentIntake - recentOutput) * 10) / 10,
    runway: recentOutput > 0 ? Math.round(activeBottles.length / recentOutput) : null,
  };

  const sortDesc = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([name, count]) => ({ name, count }));

  return {
    overview: {
      totalBottles:      activeBottles.length,
      totalConsumed:     consumedBottles.length,
      uniqueWines:       uniqueWineIds.size,
      totalCellars:      cellars.length,
      totalCountries:    Object.keys(byCountry).length,
      totalGrapes:       Object.keys(byGrape).length,
      totalValue:        Math.round(totalValue * 100) / 100,
      currency:          targetCurrency,
      avgPrice:          priceCount > 0 ? Math.round((totalValue / priceCount) * 100) / 100 : 0,
      avgRating:         ratingCount  > 0 ? Math.round((ratingSum  / ratingCount)  * 10) / 10 : null,
      avgConsumedRating: cRatingCount > 0 ? Math.round((cRatingSum / cRatingCount) * 10) / 10 : null,
      targetRatingScale,
      oldestVintage:     oldestYear !== Infinity  ? oldestYear  : null,
      newestVintage:     newestYear !== -Infinity ? newestYear  : null,
      avgVintageAge:     vintageAgeCount > 0 ? Math.round(vintageAgeSum / vintageAgeCount) : null,
      bottlesDrunk:      consumptionByReason.drank,
      bottlesGifted:     consumptionByReason.gifted,
      bottlesSold:       consumptionByReason.sold,
      healthScore,
      healthGrade,
      regretIndex,
    },
    byType,
    byCountry: Object.entries(byCountry).sort((a, b) => b[1].count - a[1].count).map(([name, d]) => ({ name, count: d.count, code: d.code })),
    byRegion:  sortDesc(byRegion),
    regionMap: regionMapOf([...mapped.values()], [...unplaced.values()], activeBottles.length),
    byGrape:   sortDesc(byGrape),
    byVintage: [
      ...Object.entries(byVintage).filter(([y]) => y !== 'NV').sort((a, b) => parseInt(a[0], 10) - parseInt(b[0], 10)).map(([year, count]) => ({ year, count })),
      ...(byVintage['NV'] ? [{ year: 'NV', count: byVintage['NV'] }] : []),
    ],
    byRating,
    ratingViews: ratingViews({ byRating, sum: ratingSum, count: ratingCount }, historyRatings),
    byBottleSize,
    byPurchaseYear: Object.entries(byPurchaseYear).sort((a, b) => parseInt(a[0], 10) - parseInt(b[0], 10)).map(([year, count]) => ({ year, count })),
    maturity,
    maturityCoverage,
    topValueBottles:  topValueArr.sort((a, b) => b.price - a.price).slice(0, 10),
    consumptionByYear: Object.entries(consumptionByYear).sort((a, b) => parseInt(a[0], 10) - parseInt(b[0], 10)).map(([year, d]) => ({ year, ...d })),
    consumptionByReason,
    consumedByType,
    consumedByRegion,
    consumedByCountry,
    consumedByGrape,
    consumedByProducer,
    // `maturity` and `regretIndex` per cellar feed the Statistics page's
    // "by cellar" table. They are left out of the public API document
    // (openapi/document.js) on purpose: documented fields are a contract.
    cellarBreakdown: Object.values(cellarMap).map(c => ({
      id: c.id, name: c.name, bottleCount: c.count, value: Math.round(c.value * 100) / 100, uniqueWines: c.wines.size,
      maturity: c.maturity, regretIndex: regretIndexOf(c.maturity),
    })).sort((a, b) => b.bottleCount - a.bottleCount),
    maturityForecast,
    urgencyLadder: urgencyArr.slice(0, 10).map(({ row }) => row),
    holdingTime,
    joyPerDollar,
    regretSignal,
    pace,
    topProducers: Object.entries(byProducer).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, count]) => ({ name, count })),
    allProducers: Object.entries(byProducer).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
    // Full (untruncated) grape/region breakdowns. byGrape/byRegion above are
    // capped at the top 15 for the Statistics charts; Smart Restock needs the
    // complete list so low-count categories with consumption history report
    // their real stock instead of 0 (mirrors topProducers vs allProducers).
    allGrapes: Object.entries(byGrape).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
    allRegions: Object.entries(byRegion).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
  };
}

function buildEmptyStats(currency, targetRatingScale) {
  return {
    overview: {
      totalBottles: 0, totalConsumed: 0, uniqueWines: 0, totalCellars: 0,
      totalCountries: 0, totalGrapes: 0, totalValue: 0, currency,
      avgPrice: 0, avgRating: null, avgConsumedRating: null, targetRatingScale,
      oldestVintage: null, newestVintage: null, avgVintageAge: null,
      bottlesDrunk: 0, bottlesGifted: 0, bottlesSold: 0,
      healthScore: null, healthGrade: null, regretIndex: 0,
    },
    byType: {}, byCountry: [], byRegion: [], byGrape: [],
    regionMap: regionMapOf([], [], 0),
    byVintage: [], byRating: emptyBands(),
    ratingViews: ratingViews({ byRating: emptyBands(), sum: 0, count: 0 }, { byRating: emptyBands(), sum: 0, count: 0 }),
    byBottleSize: {}, byPurchaseYear: [],
    maturity:   emptyMaturity(),
    maturityCoverage: { sommSet: 0, none: 0 },
    topValueBottles: [], consumptionByYear: [],
    consumptionByReason: { drank: 0, gifted: 0, sold: 0, other: 0 },
    cellarBreakdown: [],
    maturityForecast: [], urgencyLadder: [], holdingTime: [],
    joyPerDollar: [],
    regretSignal: { surprises: [], disappointments: [], avgDelta: null, count: 0 },
    pace: { avgIntakePerYear: 0, avgOutputPerYear: 0, netPerYear: 0, runway: null },
    topProducers: [], allProducers: [], allGrapes: [], allRegions: [],
  };
}

module.exports = { computeOverview, buildEmptyStats };
