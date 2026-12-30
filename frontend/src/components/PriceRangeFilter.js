import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Coins } from 'lucide-react';
import Icon from './Icon';

/**
 * "Price paid" in the filter window (BottleFilterModal): from and to, in
 * `currency`. A bound is text until blur or Enter, so a half-typed amount never
 * filters the list; an empty field is no bound. `onChange(minPrice, maxPrice)`
 * gets both as strings, '' for none. The server converts bottles in another
 * currency and leaves out those without a price (services/bottlePrice).
 */
export default function PriceRangeFilter({ minPrice = '', maxPrice = '', currency, onChange }) {
  const { t } = useTranslation();
  const [texts, setTexts] = useState({ min: minPrice, max: maxPrice });
  // Follow a bound changed from outside (chip removed, "clear all").
  useEffect(() => { setTexts({ min: minPrice, max: maxPrice }); }, [minPrice, maxPrice]);

  const commit = () => {
    const [min, max] = [texts.min, texts.max].map((text) => {
      const n = Number(String(text).trim() || NaN);
      return Number.isFinite(n) && n >= 0 ? String(n) : '';
    });
    setTexts({ min, max });
    if (min !== minPrice || max !== maxPrice) onChange(min, max);
  };

  const field = (which, label) => (
    <div className="bfm-dropdown-group">
      <label className="bfm-dropdown-label" htmlFor={`bfm-price-${which}`}>{label}</label>
      <div className="bfm-rating-input">
        <input
          id={`bfm-price-${which}`}
          className="bfm-select"
          type="number"
          inputMode="decimal"
          min="0"
          step="any"
          value={texts[which]}
          onChange={(e) => setTexts({ ...texts, [which]: e.target.value })}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }}
        />
        <span className="bfm-rating-suffix">{currency}</span>
      </div>
    </div>
  );

  return (
    <div className="bfm-section">
      <div className="bfm-section-header bfm-section-header--static">
        <Icon icon={Coins} />
        <span className="bfm-section-label">{t('bottleDetail.pricePaid')}</span>
      </div>
      <div className="bfm-rating-row">
        {field('min', t('cellarDetail.ratingFrom', 'From'))}
        {field('max', t('cellarDetail.ratingTo', 'To'))}
      </div>
      <div className="bfm-hint">{t('cellarDetail.ratingRangeHint', 'Leave a field empty for no bound')}</div>
      <div className="bfm-hint">{t('cellarDetail.priceRangeHint')}</div>
    </div>
  );
}
