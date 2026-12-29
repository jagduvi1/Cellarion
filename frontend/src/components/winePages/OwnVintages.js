import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronRight } from 'lucide-react';
import Icon from '../Icon';
import { formatVintage } from '../../utils/vintage';
import { DOT } from '../../utils/dot';

const PHASE_KEYS = { 'not-ready': 'maturity.notReady', early: 'maturity.early', peak: 'maturity.peak', late: 'maturity.late', declining: 'maturity.declining' };

// The vintage's page lives under a cellar: the one on screen when it holds the
// vintage, else the one that holds the most of it.
const pageOf = (v, wineId, cellarId) => {
  const home = v.cellars.find((c) => c.id === String(cellarId) && (c.bottles > 0 || v.bottles === 0)) || v.cellars[0];
  return `/cellars/${home?.id || cellarId}/vintages/${wineId}/${encodeURIComponent(v.vintage)}`;
};

function useCounts() {
  const { t } = useTranslation();
  return (v) => {
    if (v.bottles > 0) return t('winePages.bottles', { count: v.bottles });
    if (v.onOrder > 0) return t('winePages.onOrder', { count: v.onOrder });
    return t('winePages.drunk', 'drunk');
  };
}

/**
 * The member's vintages of this wine as buttons at the top of a vintage page,
 * the one on screen marked. Nothing when this is the only one: the title
 * already says the year.
 */
export function VintageButtons({ vintages, current, wineId, cellarId, linkState }) {
  const { t } = useTranslation();
  const counts = useCounts();
  if (vintages.filter((v) => v.vintage !== current).length === 0) return null;
  return (
    <nav className="wp-vintages" aria-label={t('winePages.yourVintages', 'Your vintages of this wine')}>
      {vintages.map((v) => {
        const words = <><strong>{formatVintage(v.vintage, t)}</strong> <span>{counts(v)}</span></>;
        return v.vintage === current
          ? <span key={v.vintage} className="chip wp-vintage is-current" aria-current="page">{words}</span>
          : <Link key={v.vintage} to={pageOf(v, wineId, cellarId)} state={linkState} className="chip wp-vintage">{words}</Link>;
      })}
    </nav>
  );
}

/**
 * "In your cellar" on the wine page: the vintages the member has of it, with
 * how many and where each is in its window. Every row opens that vintage's
 * page. Nothing for a wine they never had.
 */
export function InYourCellar({ vintages, wineId, linkState }) {
  const { t } = useTranslation();
  const counts = useCounts();
  if (vintages.length === 0) return null;
  return (
    <section className="card wp-card">
      <h2>{t('winePages.inYourCellar', 'In your cellar')}</h2>
      <ul className="wp-rows">
        {vintages.map((v) => (
          <li key={v.vintage}>
            <Link to={pageOf(v, wineId, null)} state={linkState} className="wp-row wp-row--link">
              <span><strong>{formatVintage(v.vintage, t)}</strong>{DOT}{counts(v)}</span>
              <span className="wp-row-end">
                {PHASE_KEYS[v.status] && <span className={`badge maturity-badge maturity-badge--${v.status}`}>{t(PHASE_KEYS[v.status])}</span>}
                <Icon icon={ChevronRight} size="sm" />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
