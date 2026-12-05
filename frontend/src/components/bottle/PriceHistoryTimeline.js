import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { convertAmountHistorical } from '../../utils/currency';
import { calculatePriceChange } from '../../utils/priceHistoryUtils';
import timeAgo from '../../utils/timeAgo';
import { formatNumber, formatPrice } from '../../utils/appLocale';

function PriceHistoryTimeline({ history, rates, userCurrency }) {
  const { t } = useTranslation();
  const [showSommNotes, setShowSommNotes] = useState(false);
  if (history === null) {
    return <span className="bd-no-dates">{t('bottleDetail.loadingMaturity')}</span>;
  }
  // No price data: render nothing here — the "Track market price" button below
  // (PriceTrackingToggle) is the only thing we want to show in the empty state.
  if (history.length === 0) {
    return null;
  }

  const latest = history[0];
  const previous = history.length > 1 ? history[1] : null;
  const change = calculatePriceChange(latest, previous);

  // Convert latest price using historically-anchored rates (rate at time of recording)
  const latestConverted = convertAmountHistorical(latest.price, latest.currency, userCurrency, latest.exchangeRates, rates);

  return (
    <div className="bd-price-history">
      <div className="bd-price-latest">
        <span className="bd-price-latest__amount">
          {formatPrice(latest.price)} {latest.currency}
        </span>
        {latestConverted !== null && (
          <span className="bd-price-converted">&asymp; {formatPrice(latestConverted)} {userCurrency}</span>
        )}
        {change && (
          <span className={`bd-price-change bd-price-change--${change.up ? 'up' : 'down'}`}>
            {change.up ? '\u2191' : '\u2193'} {formatPrice(Math.abs(change.diff))} ({change.up ? '+' : ''}{formatNumber(Number(change.pct), { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%)
          </span>
        )}
      </div>
      <div className="bd-price-latest__meta">
        {timeAgo(latest.setAt)}
        {latest.source && <> &middot; <em>{latest.source}</em></>}
        {latest.setBy?.username && <> &middot; {latest.setBy.username}</>}
      </div>

      {latest.sommNotes && (
        <div className="bd-somm-notes-toggle">
          <button
            className="bd-somm-notes-btn"
            onClick={() => setShowSommNotes(v => !v)}
            aria-expanded={showSommNotes}
          >
            {t('bottleDetail.sommNotes')}
            <span className={`bd-somm-notes-chevron${showSommNotes ? ' bd-somm-notes-chevron--open' : ''}`}>&rsaquo;</span>
          </button>
          {showSommNotes && (
            <p className="bd-maturity-notes">{latest.sommNotes}</p>
          )}
        </div>
      )}

      {history.length > 1 && (
        <div className="bd-price-timeline">
          {history.slice(1).map((entry, i) => {
            const converted = convertAmountHistorical(entry.price, entry.currency, userCurrency, entry.exchangeRates, rates);
            return (
              <div key={i} className="bd-price-entry">
                <span className="bd-price-entry__price">{formatPrice(entry.price)} {entry.currency}</span>
                {converted !== null && (
                  <span className="bd-price-entry__converted">&asymp; {formatPrice(converted)} {userCurrency}</span>
                )}
                <span className="bd-price-entry__date">{timeAgo(entry.setAt)}</span>
                {entry.source && <span className="bd-price-entry__source">{entry.source}</span>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default PriceHistoryTimeline;
