import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useBackHere } from '../utils/useBackHere';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { listBottles } from '../api/bottles';
import BottleCard from '../components/BottleCard';
import { ratingRangeLabel, ratingBandName, toMaturityArray, MATURITY_I18N_KEY } from '../utils/filterLabels';
import { friendlyError, httpError } from '../utils/friendlyError';
import './Bottles.css';
import { formatVintage } from '../utils/vintage';
import useTaxonomyNames from '../hooks/useTaxonomyNames';
import { taxonomyName } from '../utils/taxonomyName';

const FILTER_KEYS = [
  'search', 'type', 'country', 'region', 'appellation', 'grapes',
  'vintage', 'producer', 'bottleSize', 'minRating', 'maxRating', 'ratingBand', 'maturity', 'sort',
  'purchaseYear', 'consumedYear', 'status',
];

// English fallbacks — the displayed labels come from the locale files
// (statistics.typeLabels.* / bottles.statusLabels.*) via t() in chipLabels below.
const TYPE_LABELS = {
  red: 'Red', white: 'White', 'rosé': 'Rosé', sparkling: 'Sparkling',
  dessert: 'Dessert', fortified: 'Fortified',
};

const STATUS_LABELS = {
  active: 'Active',
  consumed: 'Consumed',
  all: 'All',
  drank: 'Drunk',
  gifted: 'Gifted',
  sold: 'Sold',
  other: 'Other',
};

const PAGE_SIZE = 30;

/**
 * Cross-cellar bottle list — reached by clicking a chart segment on the
 * Statistics page, or from the "Search" nav link. The filter to apply is
 * encoded in the URL query params and the page is essentially read-only:
 * the user lands here with a specific filter pre-applied (or types a search)
 * and can clear individual chips or all of them to broaden the view.
 *
 * The set of bottles shown matches the Statistics page's scope: only
 * cellars the user OWNS (shared/read-only cellars are excluded), so a
 * count on the chart and the count of bottles here always agree.
 */
function Bottles() {
  const { t } = useTranslation();
  const taxonomyNames = useTaxonomyNames();
  // Handed to the bottle page so its back link returns here (BottleDetail).
  const backHere = useBackHere('allBottles');
  const { apiFetch, user } = useAuth();
  const ratingScale = user?.preferences?.ratingScale || '5';
  const [searchParams, setSearchParams] = useSearchParams();

  const filters = useMemo(() => {
    const out = {};
    for (const key of FILTER_KEYS) {
      const v = searchParams.get(key);
      if (v) out[key] = v;
    }
    return out;
  }, [searchParams]);

  // The page is in the address (?page=2), so Back from a bottle — and the
  // bottle page's back link — returns to the same page, not the first. It is
  // replaced, not pushed: Back still leaves the list in one press. A filter
  // change drops it (removeFilter, clearAll), so a new filter starts at the top.
  const page = Math.max(0, (parseInt(searchParams.get('page'), 10) || 1) - 1);
  const setPage = (p) => {
    const next = new URLSearchParams(searchParams);
    if (p > 0) next.set('page', String(p + 1)); else next.delete('page');
    setSearchParams(next, { replace: true });
  };
  const [data, setData] = useState({ items: [], total: 0, count: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Latest-wins guard for out-of-order responses between page changes.
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    try {
      const res = await listBottles(apiFetch, {
        ...filters,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      });
      const json = await res.json();
      if (!res.ok) throw httpError(res, json, 'Failed to load bottles');
      if (seq === loadSeq.current) {
        setData(json.bottles || { items: [], total: 0, count: 0 });
      }
    } catch (err) {
      if (seq === loadSeq.current) setError(friendlyError(err, t));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [apiFetch, filters, page]);

  useEffect(() => { load(); }, [load]);

  // A page that no longer exists (bottles drunk since; an old link): the last
  // one there is, instead of an empty list with no way back.
  const lastPage = Math.max(0, Math.ceil((data.total || 0) / PAGE_SIZE) - 1);
  useEffect(() => {
    if (!loading && !error && page > lastPage) setPage(lastPage);
  }, [loading, error, page, lastPage]); // eslint-disable-line react-hooks/exhaustive-deps

  const removeFilter = (key) => {
    const next = new URLSearchParams(searchParams);
    // The rating chip stands for a range — both bounds go together.
    if (key === 'rating') { next.delete('minRating'); next.delete('maxRating'); } else next.delete(key);
    next.delete('page');
    setSearchParams(next, { replace: true });
  };

  const clearAll = () => {
    setSearchParams(new URLSearchParams(), { replace: true });
  };

  // The search box mirrors the `search` filter: typing is local until submit,
  // and the box follows the address when a chip or "Clear all" removes it.
  const [searchDraft, setSearchDraft] = useState(filters.search || '');
  useEffect(() => { setSearchDraft(filters.search || ''); }, [filters.search]);

  // "/" jumps to the search box, unless the person is already typing somewhere.
  const searchInput = useRef(null);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
      // An open dialog (the policy prompt, a modal) keeps the keyboard.
      if (document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      searchInput.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const submitSearch = (e) => {
    e.preventDefault();
    const next = new URLSearchParams(searchParams);
    const query = searchDraft.trim();
    if (query) next.set('search', query); else next.delete('search');
    next.delete('page');
    setSearchParams(next, { replace: true });
  };

  // Scope of the search: bottles still in the cellar (the API default, so it
  // stays out of the address), everything, or only those already drunk/gone.
  const statusScope = filters.status || 'active';
  const changeStatusScope = (e) => {
    const next = new URLSearchParams(searchParams);
    if (e.target.value === 'active') next.delete('status'); else next.set('status', e.target.value);
    // What is typed in the box counts too: type a name, then pick where to
    // look, and the list answers both.
    const query = searchDraft.trim();
    if (query) next.set('search', query); else next.delete('search');
    next.delete('page');
    setSearchParams(next, { replace: true });
  };

  // Build a friendly label for each active filter chip. We resolve
  // country/region/grape names from the populated bottle data we already
  // received, so we don't need an extra taxonomy fetch.
  const chipLabels = useMemo(() => {
    const labels = {};
    if (filters.type) {
      // Reuse the Statistics page's type labels so the chip matches the
      // chart segment the user clicked.
      const typeName = t(`statistics.typeLabels.${filters.type}`, TYPE_LABELS[filters.type] || filters.type);
      labels.type = t('bottles.chipType', 'Type: {{value}}', { value: typeName });
    }
    if (filters.country) {
      const country = data.items.find(b => b.wineDefinition?.country?._id === filters.country)
        ?.wineDefinition?.country;
      labels.country = t('bottles.chipCountry', 'Country: {{value}}', { value: taxonomyName(country || filters.country, taxonomyNames) });
    }
    if (filters.region) {
      const region = data.items.find(b => b.wineDefinition?.region?._id === filters.region)
        ?.wineDefinition?.region;
      labels.region = t('bottles.chipRegion', 'Region: {{value}}', { value: taxonomyName(region || filters.region, taxonomyNames) });
    }
    if (filters.appellation) {
      labels.appellation = t('bottles.chipAppellation', 'Appellation: {{value}}', { value: filters.appellation });
    }
    if (filters.grapes) {
      const ids = String(filters.grapes).split(',');
      const names = ids.map(id => {
        for (const b of data.items) {
          const g = (b.wineDefinition?.grapes || []).find(g => g._id === id);
          if (g) return g.name;
        }
        return id;
      });
      labels.grapes = t('bottles.chipGrape', 'Grape: {{value}}', { value: names.join(', ') });
    }
    if (filters.vintage) labels.vintage = t('bottles.chipVintage', 'Vintage: {{value}}', { value: formatVintage(filters.vintage, t) });
    if (filters.producer) labels.producer = t('bottles.chipProducer', 'Producer: {{value}}', { value: filters.producer });
    if (filters.bottleSize) labels.bottleSize = t('bottles.chipSize', 'Size: {{value}}', { value: filters.bottleSize });
    // Rating bounds arrive normalised (0–100) and read back in the user's scale.
    const ratingLabel = ratingRangeLabel(t, filters.minRating || '', filters.maxRating || '', ratingScale);
    if (ratingLabel) labels.rating = t('bottles.chipRatingRange', 'Rating: {{value}}', { value: ratingLabel });
    // A statistics band link: the band's name ("Excellent").
    if (filters.ratingBand) labels.ratingBand = t('bottles.chipRatingRange', 'Rating: {{value}}', { value: ratingBandName(filters.ratingBand, t) });
    if (filters.maturity) {
      const names = toMaturityArray(filters.maturity).map(v => t(MATURITY_I18N_KEY[v] || v, v));
      labels.maturity = t('bottles.chipMaturity', 'Maturity: {{value}}', { value: names.join(', ') });
    }
    if (filters.search) labels.search = t('bottles.chipSearch', 'Search: "{{value}}"', { value: filters.search });
    if (filters.purchaseYear) labels.purchaseYear = t('bottles.chipPurchased', 'Purchased: {{value}}', { value: filters.purchaseYear });
    if (filters.consumedYear) labels.consumedYear = t('bottles.chipConsumed', 'Consumed: {{value}}', { value: filters.consumedYear });
    if (filters.status) {
      const statusName = t(`bottles.statusLabels.${filters.status}`, STATUS_LABELS[filters.status] || filters.status);
      labels.status = t('bottles.chipStatus', 'Status: {{value}}', { value: statusName });
    }
    return labels;
  }, [filters, data.items, t, ratingScale, taxonomyNames]);

  const chips = Object.entries(chipLabels);
  const total = data.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // Build a rackMap so BottleCard's "Rack: …" line works. The cross-cellar
  // endpoint doesn't return rack details for performance, so we just hand
  // BottleCard an empty Map — it falls back gracefully.
  const rackMap = useMemo(() => new Map(), []);

  return (
    <div className="bottles-page">
      <div className="page-header">
        <div>
          <h1>{t('bottles.title', 'All bottles')}</h1>
          <p className="page-subtitle">
            {loading
              ? t('bottles.loading', 'Loading…')
              : t('bottles.summary', '{{shown}} of {{count}} bottles', { shown: data.count, count: total })}
          </p>
        </div>
        <div className="header-actions">
          <Link to="/statistics" className="btn btn-secondary btn-small">
            {t('bottles.backToStats', '← Back to Statistics')}
          </Link>
        </div>
      </div>

      <form className="bottles-search" role="search" onSubmit={submitSearch}>
        <input
          ref={searchInput}
          type="search"
          className="bottles-search-input"
          value={searchDraft}
          onChange={(e) => setSearchDraft(e.target.value)}
          placeholder={t('bottles.searchPlaceholder', 'Search name, producer, region, grape…')}
          aria-label={t('bottles.searchLabel', 'Search all your bottles')}
        />
        <select
          className="bottles-search-scope"
          value={statusScope}
          onChange={changeStatusScope}
          aria-label={t('bottles.scopeLabel', 'Which bottles to search')}
        >
          <option value="active">{t('bottles.scopeActive', 'In cellar')}</option>
          <option value="all">{t('bottles.scopeAll', 'Everything')}</option>
          <option value="consumed">{t('bottles.scopeConsumed', 'Drunk or gone')}</option>
          {!['active', 'all', 'consumed'].includes(statusScope) && (
            <option value={statusScope}>
              {t(`bottles.statusLabels.${statusScope}`, STATUS_LABELS[statusScope] || statusScope)}
            </option>
          )}
        </select>
        <button type="submit" className="btn btn-primary">
          {t('bottles.searchButton', 'Search')}
        </button>
      </form>

      {chips.length > 0 && (
        <div className="bottles-chips-row">
          {chips.map(([key, label]) => (
            <span key={key} className="chip bottles-chip">
              {label}
              <button
                type="button"
                onClick={() => removeFilter(key)}
                aria-label={t('bottles.removeFilter', 'Remove this filter')}
                className="bottles-chip-remove"
              >
                ×
              </button>
            </span>
          ))}
          {chips.length > 1 && (
            <button type="button" className="bottles-chip-clear" onClick={clearAll}>
              {t('bottles.clearAll', 'Clear all')}
            </button>
          )}
        </div>
      )}

      {error && <div className="alert alert-error">{error}</div>}

      {!loading && data.items.length === 0 && !error && (
        <div className="bottles-empty">
          {chips.length > 0
            ? t('bottles.noneForFilters', 'No bottles match those filters.')
            : t('bottles.noneInCellar', 'No bottles in your cellars yet.')}
        </div>
      )}

      <div className="bottles-page-grid">
        {data.items.map(bottle => (
          <BottleCard
            key={bottle._id}
            bottle={bottle}
            rackMap={rackMap}
            cellarId={bottle.cellar}
            viewMode="card"
            linkState={backHere}
          />
        ))}
      </div>

      {totalPages > 1 && (
        <div className="bottles-pagination">
          <button
            type="button"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            ← {t('bottles.prev', 'Previous')}
          </button>
          <span className="bottles-page-indicator">
            {t('bottles.pageOf', 'Page {{page}} of {{total}}', { page: page + 1, total: totalPages })}
          </span>
          <button
            type="button"
            disabled={page + 1 >= totalPages}
            onClick={() => setPage(page + 1)}
          >
            {t('bottles.next', 'Next')} →
          </button>
        </div>
      )}
    </div>
  );
}

export default Bottles;
