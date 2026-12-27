import { useState, useEffect, useCallback, useRef, Suspense } from 'react';
import { lazy } from '../utils/lazyWithReload';
import { friendlyError, httpError } from '../utils/friendlyError';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { getValueHistory } from '../api/stats';
import { TYPE_COLORS, COUNTRY_COLORS, GRAPE_COLORS, fmt, fmtRating, fmtCurrency, filteredBottlesUrl } from '../components/charts/chartHelpers';
import scrollBelowNavbar from '../utils/scrollBelowNavbar';
import DonutChart from '../components/charts/DonutChart';
import HBarChart from '../components/charts/HBarChart';
import VintageBarChart from '../components/charts/VintageBarChart';
import RatingViewsCard from '../components/charts/RatingViewsCard';
import MaturityViz from '../components/charts/MaturityViz';
import HealthScoreCard from '../components/charts/HealthScoreCard';
import RegretIndexCard from '../components/charts/RegretIndexCard';
import MaturityForecastChart from '../components/charts/MaturityForecastChart';
import UrgencyLadder from '../components/charts/UrgencyLadder';
import HoldingTimeChart from '../components/charts/HoldingTimeChart';
import JoyPerDollarChart from '../components/charts/JoyPerDollarChart';
import RegretSignalCard from '../components/charts/RegretSignalCard';
import PaceCard from '../components/charts/PaceCard';
import ConsumptionChart from '../components/charts/ConsumptionChart';
import PurchaseHistoryChart from '../components/charts/PurchaseHistoryChart';
import TopValueList from '../components/charts/TopValueList';
import CellarBreakdownViz from '../components/charts/CellarBreakdownViz';
import CellarMaturityTable from '../components/charts/CellarMaturityTable';
import BottleSizeChart from '../components/charts/BottleSizeChart';
import ValueOverTimeChart from '../components/ValueOverTimeChart';
import YearInWineEntry from '../components/yearInWine/YearInWineEntry';
import WhenNear from '../components/WhenNear';
import useTaxonomyNames from '../hooks/useTaxonomyNames';
import { useFeature } from '../utils/featureFlags';
import { taxonomyName } from '../utils/taxonomyName';
import Icon from '../components/Icon';
import { PanelsTopLeft } from 'lucide-react';
import './Statistics.css';

// Lazy-loaded: pulls in react-simple-maps + a 108 KB world-atlas topojson, and
// the map sits at the bottom of the page (desktop-only), so keep it out of the
// Statistics route chunk — matches the ShelfView3D / modal code-splitting pattern.
const WorldMapChart = lazy(() => import('../components/charts/WorldMapChart'));
// The map by region, with a finer drawing of the countries: loaded when somebody gets near it.
const RegionMap = lazy(() => import('../components/charts/RegionMap'));

// ── KPI Card ──────────────────────────────────────────────────────────────────
function KPICard({ icon, label, value, sub, accentColor }) {
  return (
    <div className="kpi-card" style={accentColor ? { borderTopColor: accentColor } : {}}>
      <div className="kpi-icon">{icon}</div>
      <div className="kpi-value">{value}</div>
      <div className="kpi-label">{label}</div>
      {sub && <div className="kpi-sub">{sub}</div>}
    </div>
  );
}

// ── Empty State ───────────────────────────────────────────────────────────────
function EmptyCollection() {
  const { t } = useTranslation();
  return (
    <div className="stats-empty-state">
      <div className="stats-empty-icon">{'\ud83c\udf7e'}</div>
      <h2>{t('statistics.emptyTitle')}</h2>
      <p>{t('statistics.emptyDesc')}</p>
      <Link to="/cellars" className="btn btn-primary">{t('statistics.emptyBtn')}</Link>
    </div>
  );
}

// ── Main Statistics Page ──────────────────────────────────────────────────────
function Statistics() {
  const { t } = useTranslation();
  const taxonomyNames = useTaxonomyNames();
  const placeLabel = (item) => taxonomyName(item.name, taxonomyNames);
  const { apiFetch } = useAuth();
  const hasRegionMap = useFeature('regionMap');
  const navigate = useNavigate();
  const [stats, setStats]  = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]  = useState(null);
  const [valueHistory, setValueHistory] = useState(null);

  // Each chart segment hands us a value; we encode it into a URL that lists
  // just those bottles. Bottles you still have open in the cellar view,
  // widened to every cellar you own (?scope=owned) — the same list, filters,
  // sorting, grouping and photos as a cellar, which a separate drill-down
  // list would not have. The consumption charts list
  // DRUNK bottles, which the cellar view does not show, so they keep /bottles.
  const drillCellarId = stats?.cellarBreakdown?.[0]?.id || null;
  const goWithFilter = useCallback((params) => {
    navigate(filteredBottlesUrl(params, { cellarId: drillCellarId, scope: 'owned' }));
  }, [navigate, drillCellarId]);

  // The health card's phase counts lead to the Maturity Status card: it
  // scrolls into view and its heading takes focus, so a keyboard or screen
  // reader user lands where a sighted one looks.
  const maturitySectionRef = useRef(null);
  const maturityHeadingRef = useRef(null);
  const showMaturity = useCallback(() => {
    scrollBelowNavbar(maturitySectionRef.current);
    maturityHeadingRef.current?.focus({ preventScroll: true });
  }, []);

  const load = useCallback(async () => {
    try {
      const res  = await apiFetch('/api/stats/overview');
      const data = await res.json();
      if (!res.ok) throw httpError(res, data, 'Failed to load statistics');
      setStats(data.stats);
    } catch (e) {
      setError(friendlyError(e, t));
    } finally {
      setLoading(false);
    }
  }, [apiFetch]);

  const loadValueHistory = useCallback(async () => {
    try {
      const res = await getValueHistory(apiFetch);
      const data = await res.json();
      if (res.ok && data.valueHistory) setValueHistory(data.valueHistory);
    } catch {}
  }, [apiFetch]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadValueHistory(); }, [loadValueHistory]);

  if (loading) {
    return (
      <div className="stats-page stats-loading">
        <div className="stats-spinner" />
        <p>{t('statistics.loading')}</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="stats-page">
        <div className="alert alert-error">{error}</div>
      </div>
    );
  }

  if (!stats) return null;

  const {
    overview, byType, byCountry, byRegion, byGrape,
    byVintage, byRating, ratingViews, byBottleSize, byPurchaseYear,
    maturity, maturityCoverage, topValueBottles,
    consumptionByYear, consumptionByReason, cellarBreakdown,
    maturityForecast, urgencyLadder, holdingTime,
    joyPerDollar, regretSignal, pace, topProducers,
  } = stats;

  if (overview.totalBottles === 0 && overview.totalConsumed === 0) {
    return <div className="stats-page"><EmptyCollection /></div>;
  }

  const typeSegments = Object.entries(byType)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([type, value]) => ({
      type, label: t(`statistics.typeLabels.${type}`, { defaultValue: type }),
      value, color: TYPE_COLORS[type] || '#6a6a6a',
    }));

  const total          = overview.totalBottles;
  const currency       = overview.currency;
  const targetScale    = overview.targetRatingScale || '5';
  const hasConsumption = overview.totalConsumed > 0;
  const hasMultipleSizes = Object.keys(byBottleSize).length > 1;
  const hasPurchaseDates = byPurchaseYear && byPurchaseYear.length > 0;
  const hasUrgency     = urgencyLadder && urgencyLadder.length > 0;
  const hasForecast    = maturityForecast && maturityForecast.some(d => d.count > 0);
  const hasProducers   = topProducers && topProducers.length > 0;

  return (
    <div className="stats-page">

      {/* ── Header ── */}
      <div className="stats-header">
        <div className="stats-title-row">
          <h1 className="stats-title">{t('statistics.title')}</h1>
          <Link to="/statistics/card" className="btn btn-small btn-secondary stats-card-link">
            <Icon icon={PanelsTopLeft} size="sm" />
            {t('statsCard.createCard', 'Share Card')}
          </Link>
        </div>
        <p className="stats-subtitle">
          {t('statistics.subtitleFull', {
            cellars: t('statistics.cellars', { count: overview.totalCellars }),
            countries: t('statistics.countries', { count: overview.totalCountries }),
            grapes: t('statistics.kpi.grapeVarieties', { count: overview.totalGrapes }),
          })}
        </p>
        {/* The charts deep-link to a filtered bottle list, but their only
            affordance is a cursor change and a hover tint, easy to miss. One
            hint under the subtitle beats repeating a note on every clickable
            card. */}
        <p className="stats-hint">{t('statistics.clickHint')}</p>
        <p className="stats-hint"><Link to="/dashboard">{t('statistics.dashboardLink', 'Build your own tables and charts in the Dashboard →')}</Link></p>
        <YearInWineEntry />
      </div>

      {/* ── Primary KPIs ── */}
      <div className="kpi-grid">
        <KPICard icon={'\ud83c\udf7e'} label={t('statistics.kpi.activeBottles')} value={fmt(total)}
          sub={t('statistics.kpi.uniqueWines', { count: overview.uniqueWines })} accentColor="#7A1E2D" />
        <KPICard icon={'\ud83c\udf0d'} label={t('statistics.kpi.countries')} value={fmt(overview.totalCountries)}
          sub={t('statistics.kpi.grapeVarieties', { count: overview.totalGrapes })} accentColor="#6EC6C6" />
        <KPICard icon={'\u2b50'} label={t('statistics.kpi.avgRating')}
          // Every rating, as the rating card's "All": a drunk bottle with the
          // rating given when drinking.
          value={(ratingViews?.all?.avg ?? overview.avgRating) != null ? fmtRating(ratingViews?.all?.avg ?? overview.avgRating, targetScale) : '\u2014'}
          accentColor="#D4C87A" />
        <KPICard icon={'\ud83d\udcc5'} label={t('statistics.kpi.avgVintageAge')}
          value={overview.avgVintageAge ? `${overview.avgVintageAge} ${t('statistics.kpi.yrs')}` : '\u2014'}
          sub={overview.oldestVintage
            ? `${overview.oldestVintage} \u2192 ${overview.newestVintage}` : undefined}
          accentColor="#8B6A9A" />
        <KPICard icon={'\u23f1'} label={t('statistics.kpi.decliningLate')}
          value={`${(maturity.declining || 0) + (maturity.late || 0)}`}
          sub={maturity.declining > 0
            ? t('statistics.kpi.pastPrime', { count: maturity.declining })
            : t('statistics.kpi.atPeak', { count: maturity.peak || 0 })}
          accentColor={maturity.declining > 0 ? '#C94040' : '#7A1E2D'} />
        <KPICard icon={'\ud83d\udcb0'} label={t('statistics.kpi.estValue')}
          value={overview.totalValue > 0 ? fmtCurrency(overview.totalValue, currency) : '\u2014'}
          sub={overview.avgPrice > 0
            ? t('statistics.kpi.avgPerBottle', { price: fmtCurrency(overview.avgPrice, currency) }) : undefined}
          accentColor="#D4A070" />
      </div>

      {/* ── Secondary KPIs (consumption) ── */}
      {hasConsumption && (
        <div className="kpi-grid kpi-grid--secondary">
          <KPICard icon={'\u2713'} label={t('statistics.kpi.totalConsumed')} value={fmt(overview.totalConsumed)} />
          <KPICard icon={'\ud83e\udd42'} label={t('statistics.kpi.bottlesDrunk')}  value={fmt(overview.bottlesDrunk)} />
          <KPICard icon={'\ud83c\udf81'} label={t('statistics.kpi.gifted')}          value={fmt(overview.bottlesGifted)} />
          <KPICard icon={'\ud83d\udcb5'} label={t('statistics.kpi.sold')}            value={fmt(overview.bottlesSold)} />
          {overview.avgConsumedRating != null && (
            <KPICard icon={'\ud83c\udf1f'} label={t('statistics.kpi.avgConsumedRating')}
              value={fmtRating(overview.avgConsumedRating, targetScale)} />
          )}
        </div>
      )}

      {/* ── Health + Regret row ── */}
      <div className="stats-grid stats-grid--insight">
        <div className="stats-card">
          <h2 className="stats-card-title">
            {t('statistics.sections.healthScore')}
            <span className="stats-card-title-note">{t('statistics.sections.healthScoreNote')}</span>
          </h2>
          <HealthScoreCard
            healthScore={overview.healthScore}
            healthGrade={overview.healthGrade}
            maturity={maturity}
            onShowMaturity={showMaturity}
          />
        </div>
        <div className={`stats-card stats-card--regret${overview.regretIndex >= 15 ? ' stats-card--regret-alert' : ''}`}>
          <h2 className="stats-card-title">
            {t('statistics.sections.regretIndex')}
            <span className="stats-card-title-note">{t('statistics.sections.regretIndexNote')}</span>
          </h2>
          <RegretIndexCard
            regretIndex={overview.regretIndex}
            decliningCount={maturity.declining}
            total={total}
          />
        </div>
      </div>

      {/* ── Collection Value Over Time ── */}
      {valueHistory && valueHistory.snapshots.length > 1 && (
        <div className="stats-grid">
          <div className="stats-card stats-card--full">
            <h2 className="stats-card-title">
              {t('statistics.sections.valueOverTime', 'Collection Value Over Time')}
              {valueHistory.changePercent !== 0 && (
                <span className="stats-card-title-note" style={{
                  color: valueHistory.changePercent >= 0 ? '#2D7A45' : '#C0504D'
                }}>
                  {valueHistory.changePercent >= 0 ? '+' : ''}{valueHistory.changePercent}%
                </span>
              )}
            </h2>
            {valueHistory.latestReplacement != null && (
              <p style={{ margin: '0 0 10px', fontSize: 13, color: '#9A9484' }}>
                {t('statistics.replacementValue', 'Est. replacement value')}:{' '}
                <strong style={{ color: '#C9A24B' }}>
                  {fmtCurrency(valueHistory.latestReplacement, valueHistory.currency)}
                </strong>
                {valueHistory.latestTotal > 0 && (() => {
                  const pct = Math.round(
                    ((valueHistory.latestReplacement - valueHistory.latestTotal) / valueHistory.latestTotal) * 100
                  );
                  if (!isFinite(pct) || pct === 0) return null;
                  return (
                    <span style={{ color: pct >= 0 ? '#2D7A45' : '#C0504D' }}>
                      {' '}{pct >= 0 ? '+' : ''}{pct}% {t('statistics.vsPaid', 'vs paid')}
                    </span>
                  );
                })()}
              </p>
            )}
            <ValueOverTimeChart
              snapshots={valueHistory.snapshots}
              currency={valueHistory.currency}
            />
          </div>
        </div>
      )}
      {valueHistory && valueHistory.snapshots.length <= 1 && (
        <div className="stats-grid">
          <div className="stats-card stats-card--full">
            <h2 className="stats-card-title">
              {t('statistics.sections.valueOverTime', 'Collection Value Over Time')}
            </h2>
            <p className="value-chart-seed-msg">
              {valueHistory.snapshots.length === 0
                ? t('statistics.valueSeedStarted')
                : t('statistics.valueSeedFirst')}
            </p>
          </div>
        </div>
      )}

      {/* ── Main Grid ── */}
      <div className="stats-grid">

        {/* Wine Types Donut */}
        <div className="stats-card">
          <h2 className="stats-card-title">{t('statistics.sections.wineTypes')}</h2>
          {total > 0 ? (
            <div className="donut-layout">
              <DonutChart
                segments={typeSegments}
                total={total}
                onSegmentClick={(seg) => goWithFilter({ type: seg.type })}
              />
              <div className="donut-legend">
                {typeSegments.map(seg => (
                  <button
                    key={seg.type}
                    type="button"
                    className="donut-legend-item donut-legend-item--clickable"
                    onClick={() => goWithFilter({ type: seg.type })}
                  >
                    <span className="donut-legend-dot" style={{ background: seg.color }} />
                    <span className="donut-legend-label">{seg.label}</span>
                    <span className="donut-legend-count">{seg.value}</span>
                    <span className="donut-legend-pct">
                      ({total > 0 ? ((seg.value / total) * 100).toFixed(0) : 0}%)
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <p className="stats-empty">{t('statistics.noBottlesYet')}</p>
          )}
        </div>

        {/* Drinking Windows */}
        <div className="stats-card" ref={maturitySectionRef}>
          <h2 className="stats-card-title" ref={maturityHeadingRef} tabIndex={-1}>{t('statistics.sections.maturityStatus')}</h2>
          <MaturityViz
            maturity={maturity}
            maturityCoverage={maturityCoverage}
            total={total}
            onSegmentClick={(status) => goWithFilter({ maturity: status })}
          />
        </div>

        {/* Maturity by cellar: renders its own card, only for two or more cellars */}
        <CellarMaturityTable cellars={cellarBreakdown} />

        {/* Vintage Distribution */}
        <div className="stats-card stats-card--full">
          <h2 className="stats-card-title">
            {t('statistics.sections.vintageDistribution')}
            {overview.oldestVintage && (
              <span className="stats-card-title-note">
                {overview.oldestVintage} – {overview.newestVintage}
              </span>
            )}
          </h2>
          <VintageBarChart
            data={byVintage}
            onBarClick={(year) => goWithFilter({ vintage: year })}
          />
        </div>

        {/* The map: by region, or by country (desktop only, hover-based) for those who do not
            have the other one yet, and where no region has a place. */}
        {hasRegionMap && stats.regionMap?.places.length > 0 ? (
          <div className="stats-card stats-card--full">
            <h2 className="stats-card-title">{t('statistics.sections.collectionOrigins')}</h2>
            <WhenNear height={420}>
              <Suspense fallback={null}>
                <RegionMap regionMap={stats.regionMap} byCountry={byCountry} onShow={(place) => goWithFilter({ region: place.id })} />
              </Suspense>
            </WhenNear>
          </div>
        ) : (
          <div className="stats-card stats-card--full stats-card--desktop-only">
            <h2 className="stats-card-title">
              {t('statistics.sections.collectionOrigins')}
              <span className="stats-card-title-note">{t('statistics.sections.lighterMoreBottles')}</span>
            </h2>
            <Suspense fallback={null}>
              <WorldMapChart byCountry={byCountry} />
            </Suspense>
          </div>
        )}

        {/* Top Origins */}
        <div className="stats-card">
          <h2 className="stats-card-title">{t('statistics.sections.topOrigins')}</h2>
          <HBarChart
            data={byCountry}
            colors={COUNTRY_COLORS}
            label={placeLabel}
            onItemClick={(item) => goWithFilter({ country: item.name })}
          />
        </div>

        {/* Top Grape Varieties */}
        <div className="stats-card">
          <h2 className="stats-card-title">{t('statistics.sections.topGrapeVarieties')}</h2>
          <HBarChart
            data={byGrape}
            colors={GRAPE_COLORS}
            onItemClick={(item) => goWithFilter({ grapes: item.name })}
          />
        </div>

        {/* Top Regions */}
        {byRegion && byRegion.length > 0 && (
          <div className="stats-card">
            <h2 className="stats-card-title">{t('statistics.sections.topRegions')}</h2>
            <HBarChart
              data={byRegion}
              label={placeLabel}
              colors={['#7aade0', '#6a9dd0', '#5a8dc0', '#4a7db0', '#3a6da0']}
              onItemClick={(item) => goWithFilter({ region: item.name })}
            />
          </div>
        )}

        {/* Top Producers */}
        {hasProducers && (
          <div className="stats-card">
            <h2 className="stats-card-title">{t('statistics.sections.topProducers')}</h2>
            <HBarChart
              data={topProducers}
              colors={['#D4A070', '#C4906A', '#B48064', '#A4705E', '#946058']}
              onItemClick={(item) => goWithFilter({ producer: item.name })}
            />
          </div>
        )}

        {/* Rating Distribution */}
        <div className="stats-card">
          <h2 className="stats-card-title">{t('statistics.sections.ratingDistribution')}</h2>
          {/* All / In the cellar / History: a drunk bottle counts with the
              rating given when drinking. A band opens exactly its bottles
              (?ratingBand — the server selects with the band rule it counts
              with): the cellar list, the history, or both. */}
          <RatingViewsCard
            views={ratingViews}
            fallback={{ byRating, avg: overview.avgRating }}
            targetScale={targetScale}
            onBand={(view, band) => {
              // band.key is "0-20" / "21-40" / "41-60" / "61-80" / "81-100"
              const ratingBand = band.key;
              if (view === 'history') goWithFilter({ status: 'consumed', ratingBand });
              else if (view === 'all') goWithFilter({ status: 'all', ratingBand });
              else goWithFilter({ ratingBand });
            }}
          />
        </div>

        {/* Bottle Sizes */}
        {hasMultipleSizes && (
          <div className="stats-card">
            <h2 className="stats-card-title">{t('statistics.sections.bottleSizes')}</h2>
            <BottleSizeChart
              byBottleSize={byBottleSize}
              onSizeClick={(size) => goWithFilter({ bottleSize: size })}
            />
          </div>
        )}

        {/* Purchase History (desktop only) */}
        {hasPurchaseDates && (
          <div className="stats-card stats-card--desktop-only">
            <h2 className="stats-card-title">{t('statistics.sections.purchasesByYear')}</h2>
            <PurchaseHistoryChart
              byPurchaseYear={byPurchaseYear}
              onYearClick={(year) => goWithFilter({ purchaseYear: year })}
            />
          </div>
        )}

        {/* Pace */}
        <div className="stats-card">
          <h2 className="stats-card-title">
            {t('statistics.sections.cellarPace')}
            <span className="stats-card-title-note">{t('statistics.sections.intakeVsConsumption')}</span>
          </h2>
          <PaceCard pace={pace} totalBottles={total} />
        </div>

        {/* Consumption History */}
        <div className="stats-card stats-card--full">
          <h2 className="stats-card-title">{t('statistics.sections.consumptionHistory')}</h2>
          <ConsumptionChart
            consumptionByYear={consumptionByYear}
            consumptionByReason={consumptionByReason}
            onYearClick={(year) => goWithFilter({ consumedYear: year, status: 'consumed' })}
            onReasonClick={(reason) => goWithFilter({ status: reason })}
          />
        </div>

        {/* Cellar Breakdown */}
        <div className="stats-card">
          <h2 className="stats-card-title">{t('statistics.sections.cellarBreakdown')}</h2>
          <CellarBreakdownViz cellars={cellarBreakdown} currency={currency} />
        </div>

        {/* Maturity Forecast (desktop only) */}
        {hasForecast && (
          <div className="stats-card stats-card--full stats-card--desktop-only">
            <h2 className="stats-card-title">
              {t('statistics.sections.maturityForecast')}
              <span className="stats-card-title-note">{t('statistics.sections.forecastNote')}</span>
            </h2>
            <MaturityForecastChart forecast={maturityForecast} />
          </div>
        )}

        {/* Urgency Ladder */}
        {hasUrgency && (
          <div className="stats-card stats-card--full">
            <h2 className="stats-card-title">
              {t('statistics.sections.drinkTheseNow')}
              <span className="stats-card-title-note">{t('statistics.sections.orderedByUrgency')}</span>
            </h2>
            <UrgencyLadder bottles={urgencyLadder} currency={currency} />
          </div>
        )}

        {/* Holding Time */}
        <div className="stats-card">
          <h2 className="stats-card-title">
            {t('statistics.sections.patiencePayoff')}
            <span className="stats-card-title-note">{t('statistics.sections.doesAgingReward')}</span>
          </h2>
          <HoldingTimeChart holdingTime={holdingTime} targetScale={targetScale} />
        </div>

        {/* Joy Per Dollar */}
        <div className="stats-card">
          <h2 className="stats-card-title">
            {t('statistics.sections.joyPer', { currency })}
            <span className="stats-card-title-note">{t('statistics.sections.ratingVsPrice')}</span>
          </h2>
          <JoyPerDollarChart data={joyPerDollar} currency={currency} targetScale={targetScale} />
        </div>

        {/* Regret Signal (desktop only) */}
        {hasConsumption && (
          <div className="stats-card stats-card--full stats-card--desktop-only">
            <h2 className="stats-card-title">
              {t('statistics.sections.expectationVsReality')}
              <span className="stats-card-title-note">{t('statistics.sections.surprisedOrDisappointed')}</span>
            </h2>
            <RegretSignalCard regretSignal={regretSignal} targetScale={targetScale} />
          </div>
        )}

        {/* Most Valuable Bottles */}
        <div className="stats-card">
          <h2 className="stats-card-title">{t('statistics.sections.mostValuableBottles')}</h2>
          <TopValueList bottles={topValueBottles} currency={currency} />
        </div>

      </div>

      <p className="stats-footnote">
        {t('statistics.footnote.activeOnly')} ·{' '}
        {t('statistics.footnote.pricesConverted', { currency })} ·{' '}
        {t('statistics.footnote.maturityData')} ·
        {' '}{t('statistics.footnote.ownedOnly')}
      </p>
    </div>
  );
}

export default Statistics;
