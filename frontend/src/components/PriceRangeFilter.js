import { useTranslation } from 'react-i18next';
import { Coins } from 'lucide-react';
import Icon from './Icon';
import FilterPill from './FilterPill';
import PriceSlider from './PriceSlider';
import { priceRangeLabel } from '../utils/filterLabels';

/**
 * "Price paid" in the filter window (BottleFilterModal): a slider over the
 * cellar's own prices, in `currency`. `onChange(minPrice, maxPrice)` gets both
 * bounds as strings, '' for none. The server converts bottles in another
 * currency and leaves out those without a price, unless `includeUnpriced`
 * (services/bottlePrice).
 *
 * `prices` is { stops, lowest, highest, unpriced } (hooks/usePriceStops), null
 * while unknown. Then, or with fewer than two stops, there is nothing to slide:
 * a range already chosen is said in words, and without one nothing is shown.
 */
export default function PriceRangeFilter({
  minPrice = '', maxPrice = '', currency, prices = null, includeUnpriced = false, onChange, onIncludeUnpriced,
}) {
  const { t } = useTranslation();
  const slides = prices?.stops?.length > 1;
  const ranged = !!(minPrice || maxPrice);
  if (!slides && !ranged) return null;

  // Bottles without a price are left out by a range only, so nothing is said of
  // them without one, nor in a cellar that has none. How many there are can be
  // unknown: the switch then stays where it is already on, to be turned off.
  const unpriced = prices?.unpriced;
  const offersSwitch = ranged && (unpriced > 0 || (unpriced === undefined && includeUnpriced));
  const leavesOut = ranged && !includeUnpriced && unpriced !== 0;

  return (
    <div className="bfm-section">
      <div className="bfm-section-header bfm-section-header--static">
        <Icon icon={Coins} />
        <span className="bfm-section-label">{t('bottleDetail.pricePaid')}</span>
      </div>
      {slides ? (
        <PriceSlider
          prices={prices}
          min={minPrice}
          max={maxPrice}
          currency={currency}
          onSet={(side, text) => onChange(side === 'min' ? text : minPrice, side === 'max' ? text : maxPrice)}
        />
      ) : (
        <div>{priceRangeLabel(t, minPrice, maxPrice, currency)}</div>
      )}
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
