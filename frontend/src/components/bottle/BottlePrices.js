import { useTranslation } from 'react-i18next';
import { convertAmountHistorical } from '../../utils/currency';
import { formatVintage } from '../../utils/vintage';
import { formatPrice } from '../../utils/appLocale';
import { DOT } from '../../utils/dot';

/** What the bottle cost, with the member's currency beside it at the rates of the day it was entered. */
export function PricePaid({ bottle, rates, userCurrency }) {
  const { t } = useTranslation();
  const c = convertAmountHistorical(bottle.price, bottle.currency, userCurrency, bottle.priceCurrencyRates, rates);
  return (
    <>
      {formatPrice(bottle.price)} {bottle.currency}
      {c !== null && (
        <span className="bd-detail-converted" title={t('bottleDetail.priceAtEntryTooltip')}> &asymp; {formatPrice(c)} {userCurrency}</span>
      )}
    </>
  );
}

/**
 * What the wine's latest vintage costs members today: the price, the vintage,
 * and how firm it is. The difference from what the bottle cost shows only at
 * 'firm' confidence (three owners or more): one owner's price must not shout
 * "+125%" at people. The indicative price itself still shows, with its label.
 */
export function CurrentRelease({ currentRelease, bottle, rates, userCurrency }) {
  const { t } = useTranslation();
  const c = convertAmountHistorical(currentRelease.medianPrice, currentRelease.currency, userCurrency, null, rates);
  const pct = bottle.price > 0 && currentRelease.currency === bottle.currency && currentRelease.confidence === 'firm'
    ? Math.round(((currentRelease.medianPrice - bottle.price) / bottle.price) * 100)
    : 0;
  return (
    <>
      {formatPrice(currentRelease.medianPrice)} {currentRelease.currency}
      {currentRelease.vintage && (
        <span className="bd-detail-converted"> &middot; {formatVintage(currentRelease.vintage, t)}</span>
      )}
      {c !== null && <span className="bd-detail-converted"> &asymp; {formatPrice(c)} {userCurrency}</span>}
      {isFinite(pct) && pct !== 0 && (
        <span
          style={{ color: pct >= 0 ? '#2D7A45' : '#C0504D' }}
          title={t('bottleDetail.currentReleaseDeltaTooltip', 'Current release vs what you paid')}
        > {pct >= 0 ? '+' : ''}{pct}%</span>
      )}
      <span
        className="bd-detail-converted"
        title={t('bottleDetail.currentReleaseTooltip', 'Estimated from what Cellarion users paid for the latest vintage of this wine (standard 750 ml), in this currency. A replacement-price guide, not a secondary-market valuation.')}
      >
        {currentRelease.confidence === 'firm'
          ? `${DOT}${currentRelease.sampleSize} ${currentRelease.sampleSize === 1
              ? t('bottleDetail.buyerOne', 'buyer')
              : t('bottleDetail.buyerOther', 'buyers')}`
          : `${DOT}${t('bottleDetail.indicativePrice', 'indicative')}`}
      </span>
    </>
  );
}
