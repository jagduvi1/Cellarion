import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { getStatsOverview } from '../api/stats';
import { getRestockAlerts, dismissRestockAlert } from '../api/restockAlerts';
import { writeStored } from '../utils/safeStorage';
import './Restock.css';
import { formatVintage } from '../utils/vintage';
import { DOT } from '../utils/dot';

// Shared restock math for one category dimension: one entry per consumed
// name, where rate = bottles consumed per month over the consumption window
// and monthsRemaining = how long the current stock lasts at that rate.
function buildRestockEntries(category, stockByName, consumedByName, consumptionMonths) {
  const entries = [];
  for (const [name, consumed] of Object.entries(consumedByName)) {
    const stock = stockByName[name] || 0;
    if (consumed === 0) continue;
    const rate = consumed / consumptionMonths;
    const months = stock > 0 ? stock / rate : 0;
    entries.push({
      category,
      name,
      stock,
      consumed,
      rate: Math.round(rate * 10) / 10,
      monthsRemaining: Math.round(months),
      status: months < 2 ? 'urgent' : months < 4 ? 'low' : 'healthy'
    });
  }
  return entries;
}

// Adapter: convert a [{ name, count }] stats list into a name → stock lookup.
function toStockLookup(list) {
  const lookup = {};
  for (const entry of list) lookup[entry.name] = entry.count;
  return lookup;
}

function computeRestock(stats) {
  if (!stats) return [];

  const { overview, byType, byRegion, byCountry, byGrape, allGrapes, allRegions, allProducers, consumedByType, consumedByRegion, consumedByCountry, consumedByGrape, consumedByProducer, pace } = stats;

  // Estimate months of consumption data (from pace or fallback to 12)
  const consumptionMonths = pace?.avgOutputPerYear > 0
    ? Math.max(12, (overview.totalConsumed / pace.avgOutputPerYear) * 12)
    : 12;

  const categories = [];

  // By wine type — deviates from the other categories: it iterates the STOCK
  // side (byType's keys) rather than the consumed side, so types with
  // consumption history but absent from byType are omitted, and entry order
  // follows byType. The adapter below builds a consumed lookup restricted to
  // byType's keys (in byType's key order) to preserve exactly that.
  if (byType && consumedByType) {
    const typeConsumed = {};
    for (const type of Object.keys(byType)) typeConsumed[type] = consumedByType[type] || 0;
    categories.push(...buildRestockEntries('type', byType, typeConsumed, consumptionMonths));
  }

  // By region — use the full (untruncated) region list so low-count regions
  // with consumption history report real stock instead of 0.
  const regionList = allRegions || byRegion;
  if (regionList && consumedByRegion) {
    categories.push(...buildRestockEntries('region', toStockLookup(regionList), consumedByRegion, consumptionMonths));
  }

  // By country
  if (byCountry && consumedByCountry) {
    categories.push(...buildRestockEntries('country', toStockLookup(byCountry), consumedByCountry, consumptionMonths));
  }

  // By grape — use the full (untruncated) grape list so low-count grapes with
  // consumption history report real stock instead of 0 (the bug where a newly
  // added bottle of an uncommon grape still showed "out of stock").
  const grapeList = allGrapes || byGrape;
  if (grapeList && consumedByGrape) {
    categories.push(...buildRestockEntries('grape', toStockLookup(grapeList), consumedByGrape, consumptionMonths));
  }

  // By producer
  if (allProducers && consumedByProducer) {
    categories.push(...buildRestockEntries('producer', toStockLookup(allProducers), consumedByProducer, consumptionMonths));
  }

  return categories.sort((a, b) => a.monthsRemaining - b.monthsRemaining);
}

const STATUS_ICONS = { urgent: '🔴', low: '🟡', healthy: '🟢' };

export default function Restock() {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [stats, setStats] = useState(null);
  const [alerts, setAlerts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState('type');

  useEffect(() => {
    const fetchAll = async () => {
      try {
        const [statsRes, alertsRes] = await Promise.all([
          getStatsOverview(apiFetch),
          getRestockAlerts(apiFetch)
        ]);
        if (statsRes.ok) {
          const data = await statsRes.json();
          setStats(data.stats);
        }
        if (alertsRes.ok) {
          const data = await alertsRes.json();
          setAlerts(data.alerts || []);
        }
      } catch { /* ignore */ }
      setLoading(false);
    };
    fetchAll();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleDismiss = async (id) => {
    const res = await dismissRestockAlert(apiFetch, id);
    if (res.ok) {
      setAlerts(prev => prev.filter(a => a._id !== id));
    }
  };

  const allCategories = computeRestock(stats);

  // Dismissed categories stored in localStorage. Key format: "category:name"
  // Dismissed entries store the stock count at time of dismiss — if stock later
  // increases (user bought more), the dismiss auto-clears.
  const getDismissed = () => {
    try { return JSON.parse(localStorage.getItem('cellarion_restock_dismissed') || '{}'); } catch { return {}; }
  };
  const [dismissed, setDismissed] = useState(getDismissed);

  // localStorage mirrors the dismissed state via the effect below — state
  // updates stay pure (safe under StrictMode's double-invoked updaters).
  useEffect(() => {
    writeStored('cellarion_restock_dismissed', JSON.stringify(dismissed));
  }, [dismissed]);

  const handleDismissCategory = (category, name) => {
    const key = `${category}:${name}`;
    const item = allCategories.find(c => c.category === category && c.name === name);
    setDismissed(prev => ({ ...prev, [key]: item?.stock || 0 }));
  };

  // Pure predicate — a dismiss only holds while stock hasn't increased.
  const isItemDismissed = (item) => {
    const key = `${item.category}:${item.name}`;
    return key in dismissed && item.stock <= dismissed[key];
  };

  // Auto-clear dismisses whose stock has since increased (user bought more).
  // Runs as an effect, NOT during render: clearing inside the filter would
  // call setState/localStorage per item from the same stale snapshot, so
  // clearing two items in one pass would stomp each other's updates.
  useEffect(() => {
    const stale = allCategories.filter(item => {
      const key = `${item.category}:${item.name}`;
      return key in dismissed && item.stock > dismissed[key];
    });
    if (stale.length === 0) return;
    setDismissed(prev => {
      const updated = { ...prev };
      for (const item of stale) delete updated[`${item.category}:${item.name}`];
      return updated;
    });
  }, [allCategories, dismissed]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = allCategories.filter(c => c.category === view && !isItemDismissed(c));
  const urgent = filtered.filter(c => c.status === 'urgent');
  const low = filtered.filter(c => c.status === 'low');
  const healthy = filtered.filter(c => c.status === 'healthy');

  if (loading) return <div className="restock-page"><p className="restock-loading">{t('restock.loading', 'Analyzing your cellar...')}</p></div>;

  if (!stats || allCategories.length === 0) {
    return (
      <div className="restock-page">
        <div className="page-header">
          <h1>{t('restock.title', 'Smart Restock')}</h1>
        </div>
        <div className="restock-empty">
          <p>{t('restock.noData', 'Not enough data yet. Consume some bottles so we can analyze your drinking patterns.')}</p>
          <Link to="/cellars" className="btn btn-primary">{t('restock.goToCellars', 'Go to Cellars')}</Link>
        </div>
      </div>
    );
  }

  const paceInfo = stats.pace;

  return (
    <div className="restock-page">
      <div className="page-header">
        <div>
          <h1>{t('restock.title', 'Smart Restock')}</h1>
          <p className="page-subtitle">{t('restock.subtitle', 'Based on your consumption patterns and current inventory.')}</p>
        </div>
      </div>

      {/* Pace overview */}
      {paceInfo && paceInfo.avgOutputPerYear > 0 && (
        <div className="restock-pace card">
          <div className="restock-pace__stats">
            <div className="restock-pace__stat">
              <span className="restock-pace__value">{Math.round(paceInfo.avgOutputPerYear)}</span>
              <span className="restock-pace__label">{t('restock.bottlesPerYear', 'bottles/year')}</span>
            </div>
            <div className="restock-pace__stat">
              <span className="restock-pace__value">{Math.round(paceInfo.avgIntakePerYear)}</span>
              <span className="restock-pace__label">{t('restock.purchased', 'purchased/year')}</span>
            </div>
            <div className="restock-pace__stat">
              <span className={`restock-pace__value ${paceInfo.netPerYear > 0 ? 'restock-pace__value--growing' : 'restock-pace__value--shrinking'}`}>
                {paceInfo.netPerYear > 0 ? '+' : ''}{Math.round(paceInfo.netPerYear)}
              </span>
              <span className="restock-pace__label">{t('restock.netPerYear', 'net/year')}</span>
            </div>
            {paceInfo.runway > 0 && paceInfo.runway < 100 && (
              <div className="restock-pace__stat">
                <span className="restock-pace__value">{Math.round(paceInfo.runway)}</span>
                <span className="restock-pace__label">{t('restock.yearsRunway', 'years runway')}</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* AI Restock Alerts */}
      {alerts.length > 0 && (
        <div className="restock-alerts">
          <h2 className="restock-alerts__title">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
            {t('restock.aiAlerts', 'Restock Suggestions')}
          </h2>
          {alerts.map(alert => (
            <div key={alert._id} className="restock-alert-card">
              <div className="restock-alert-card__content">
                <strong>{alert.wineName}</strong>
                {alert.wineProducer && <span className="restock-alert-card__producer">{DOT}{alert.wineProducer}</span>}
                {alert.vintage && alert.vintage !== 'NV' && <span className="restock-alert-card__vintage">{alert.wineProducer ? DOT : ' '}{formatVintage(alert.vintage, t)}</span>}
                <p className="restock-alert-card__message">
                  {t('restock.alertMessage', 'No similar wines left in your cellar. Consider restocking.')}
                </p>
              </div>
              <div className="restock-alert-card__actions">
                <Link to="/wishlist/add" state={{ fromRestock: { wineId: alert.wine, wineName: alert.wineName, wineProducer: alert.wineProducer, wineType: alert.wineType, vintage: alert.vintage } }} className="btn btn-small btn-primary">
                  {t('restock.addToWishlist', 'Add to Wishlist')}
                </Link>
                <button className="btn btn-small btn-secondary" onClick={() => handleDismiss(alert._id)}>
                  {t('restock.dismiss', 'Dismiss')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* View tabs */}
      <div className="restock-tabs">
        <button className={`restock-tab ${view === 'type' ? 'active' : ''}`} onClick={() => setView('type')}>
          {t('restock.byType', 'By Type')}
        </button>
        <button className={`restock-tab ${view === 'grape' ? 'active' : ''}`} onClick={() => setView('grape')}>
          {t('restock.byGrape', 'By Grape')}
        </button>
        <button className={`restock-tab ${view === 'region' ? 'active' : ''}`} onClick={() => setView('region')}>
          {t('restock.byRegion', 'By Region')}
        </button>
        <button className={`restock-tab ${view === 'country' ? 'active' : ''}`} onClick={() => setView('country')}>
          {t('restock.byCountry', 'By Country')}
        </button>
        <button className={`restock-tab ${view === 'producer' ? 'active' : ''}`} onClick={() => setView('producer')}>
          {t('restock.byProducer', 'By Producer')}
        </button>
      </div>

      {/* Urgent */}
      {urgent.length > 0 && (
        <div className="restock-section">
          <h2 className="restock-section__title restock-section__title--urgent">
            {t('restock.runningLow', 'Running Low')}
          </h2>
          {urgent.map(c => <RestockCard key={c.name} item={c} t={t} onDismiss={handleDismissCategory} />)}
        </div>
      )}

      {/* Low */}
      {low.length > 0 && (
        <div className="restock-section">
          <h2 className="restock-section__title restock-section__title--low">
            {t('restock.gettingLow', 'Getting Low')}
          </h2>
          {low.map(c => <RestockCard key={c.name} item={c} t={t} onDismiss={handleDismissCategory} />)}
        </div>
      )}

      {/* Healthy */}
      {healthy.length > 0 && (
        <div className="restock-section">
          <h2 className="restock-section__title restock-section__title--healthy">
            {t('restock.wellStocked', 'Well Stocked')}
          </h2>
          {healthy.map(c => <RestockCard key={c.name} item={c} t={t} />)}
        </div>
      )}

      {filtered.length === 0 && (
        <p className="restock-empty-tab">{t('restock.noConsumption', 'No consumption data for this category yet.')}</p>
      )}
    </div>
  );
}

function RestockCard({ item, t, onDismiss }) {
  const maxMonths = 12;
  const barWidth = Math.min(item.monthsRemaining / maxMonths, 1) * 100;

  return (
    <div className={`restock-card restock-card--${item.status}`}>
      <div className="restock-card__header">
        <span className="restock-card__icon">{STATUS_ICONS[item.status]}</span>
        <span className="restock-card__name">{item.name}</span>
        <span className="restock-card__stock">
          {t('restock.inStock', { count: item.stock })}
        </span>
        {item.status !== 'healthy' && onDismiss && (
          <button
            className="restock-card__dismiss"
            onClick={() => onDismiss(item.category, item.name)}
            title={t('restock.hideCategory', 'Hide this category')}
          >
            ×
          </button>
        )}
      </div>
      <div className="restock-card__bar-bg">
        <div className={`restock-card__bar restock-card__bar--${item.status}`} style={{ width: `${barWidth}%` }} />
      </div>
      <div className="restock-card__details">
        <span>{t('restock.consumeRate', '~{{rate}}/month', { rate: item.rate })}</span>
        <span className="restock-card__runway">
          {item.monthsRemaining === 0
            ? t('restock.outOfStock', 'Out of stock')
            : t('restock.monthsSupply', "~{{count}} months' supply", { count: item.monthsRemaining })}
        </span>
      </div>
    </div>
  );
}
