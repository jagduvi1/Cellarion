import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Coins } from 'lucide-react';
import Icon from './Icon';
import FilterPill from './FilterPill';
import PriceSlider from './PriceSlider';

/**
 * "Price paid" in the filter window (BottleFilterModal): a slider over the
 * cellar's own prices, and from and to as exact amounts, in `currency`. A field
 * is text until blur or Enter, so a half-typed amount never filters the list;
 * an empty one is no bound. `onChange(minPrice, maxPrice)` gets both as
 * strings, '' for none. The server converts bottles in another currency and
 * leaves out those without a price, unless `includeUnpriced`
 * (services/bottlePrice).
 *
 * `prices` is { stops, lowest, highest, unpriced } (hooks/usePriceStops), null
 * while unknown: then, or with fewer than two stops, the fields stand alone.
 */
export default function PriceRangeFilter({
  minPrice = '', maxPrice = '', currency, prices = null, includeUnpriced = false, onChange, onIncludeUnpriced,
}) {
  const { t } = useTranslation();
  const [texts, setTexts] = useState({ min: minPrice, max: maxPrice });
  // Follow a bound changed from outside (chip removed, "clear all").
  useEffect(() => { setTexts({ min: minPrice, max: maxPrice }); }, [minPrice, maxPrice]);

  const apply = (next) => {
    const [min, max] = [next.min, next.max].map((text) => {
      const n = Number(String(text).trim() || NaN);
      return Number.isFinite(n) && n >= 0 ? String(n) : '';
    });
    setTexts({ min, max });
    if (min !== minPrice || max !== maxPrice) onChange(min, max);
  };
  const commit = () => apply(texts);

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

  // Bottles without a price are left out by a range only, so nothing is said of
  // them without one, nor in a cellar that has none. How many there are can be
  // unknown: the switch then stays where it is already on, to be turned off.
  const ranged = !!(minPrice || maxPrice);
  const unpriced = prices?.unpriced;
  const offersSwitch = ranged && (unpriced > 0 || (unpriced === undefined && includeUnpriced));
  const leavesOut = ranged && !includeUnpriced && unpriced !== 0;

  return (
    <div className="bfm-section">
      <div className="bfm-section-header bfm-section-header--static">
        <Icon icon={Coins} />
        <span className="bfm-section-label">{t('bottleDetail.pricePaid')}</span>
      </div>
      {prices?.stops?.length > 1 && (
        <PriceSlider
          prices={prices}
          min={minPrice}
          max={maxPrice}
          currency={currency}
          onSet={(side, text) => apply({ ...texts, [side]: text })}
        />
      )}
      <div className="bfm-rating-row">
        {field('min', t('cellarDetail.ratingFrom', 'From'))}
        {field('max', t('cellarDetail.ratingTo', 'To'))}
      </div>
      <div className="bfm-hint">{t('cellarDetail.ratingRangeHint', 'Leave a field empty for no bound')}</div>
      {(offersSwitch || leavesOut) && (
        <div className="bfm-range-option">
          {offersSwitch && (
            <FilterPill
              label={t('cellarDetail.includeUnpriced', 'Include bottles without a price')}
              count={unpriced}
              selected={includeUnpriced}
              onClick={() => onIncludeUnpriced(!includeUnpriced)}
            />
          )}
          {leavesOut && <div className="bfm-hint">{t('cellarDetail.priceRangeHint')}</div>}
        </div>
      )}
    </div>
  );
}
