import { useTranslation } from 'react-i18next';
import { Bookmark, ExternalLink, Gift } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import Icon from '../Icon';
import RatingDisplay from '../RatingDisplay';
import { PricePaid, CurrentRelease } from '../bottle/BottlePrices';
import ServingLine, { hasServing } from '../bottle/ServingLine';
import NextPageLink from './NextPageLink';
import { bottleSizeLabel } from '../../config/bottleSizes';
import { formatDay } from '../../utils/appLocale';
import { isReserved, reservationSummary } from '../../utils/reservation';
import shopLink from '../../utils/shopLink';

/**
 * The short bottle page: only what belongs to this one bottle. How to serve it
 * today, what it cost and where it came from, its rating, note, occasion and
 * reservation. What it shares with the other bottles of its vintage (drink
 * window, tasting profile, price, reviews) is on the vintage page, one link
 * away at the end. A row the bottle has nothing for is left out.
 */
export default function BottleFacts({ bottle, currentRelease, rates, userCurrency, phase, vintageHref, linkState }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const wine = bottle.wineDefinition;
  const shop = shopLink(bottle.purchaseUrl);
  const ownYears = bottle.drinkFrom || bottle.drinkTo ? `${bottle.drinkFrom || '…'}–${bottle.drinkTo || '…'}` : null;
  const rows = [
    [t('bottleDetail.size'), bottle.bottleSize && bottleSizeLabel(bottle.bottleSize, t)],
    [t('bottleDetail.pricePaid'), bottle.price ? <PricePaid bottle={bottle} rates={rates} userCurrency={userCurrency} /> : null],
    [t('winePages.bought', 'Bought'), bottle.purchaseDate && formatDay(bottle.purchaseDate)],
    [t('cellarVintage.table.shop', 'Shop'), (bottle.purchaseLocation || shop) && (
      <>
        {bottle.purchaseLocation}{bottle.purchaseLocation && shop && ' '}
        {shop && <a href={shop.href} target="_blank" rel="noreferrer" className="bd-purchase-link"><Icon icon={ExternalLink} size="sm" /> {shop.host}</a>}
      </>
    )],
    [t('bottleDetail.currentRelease', 'Current release'), currentRelease && <CurrentRelease currentRelease={currentRelease} bottle={bottle} rates={rates} userCurrency={userCurrency} />],
    [t('bottleDetail.ratingLabel'), bottle.rating && <RatingDisplay value={bottle.rating} scale={bottle.ratingScale || '5'} preferredScale={user?.preferences?.ratingScale} />],
    [t('cellarVintage.yourWindow', 'Your drink window'), ownYears],
    [t('bottleDetail.barcode', 'Barcode'), bottle.barcode],
  ].filter(([, value]) => value);

  return (
    <>
      {bottle.status === 'active' && hasServing(wine) && (
        <section className="card wp-card">
          <h2>{t('winePages.servingToday', 'Serving today')}</h2>
          <ServingLine wine={wine} phase={phase} />
        </section>
      )}
      <section className="card wp-card">
        <h2>{t('winePages.thisBottle', 'This bottle')}</h2>
        <dl className="wp-rows">
          {rows.map(([label, value]) => (
            <div key={label} className="wp-row"><dt>{label}</dt><dd>{value}</dd></div>
          ))}
        </dl>
        {bottle.notes && (
          <div className="wp-block">
            <span className="bd-section-label">{t('common.notes')}</span>
            <p className="bd-notes">{bottle.notes}</p>
          </div>
        )}
        {bottle.occasion && (
          <div className="wp-block">
            <span className="bd-section-label">{t('bottleDetail.occasion')}</span>
            <p className="bd-notes"><Icon icon={Gift} size="sm" /> {bottle.occasion}</p>
          </div>
        )}
        {isReserved(bottle) && (
          <div className="wp-block">
            <span className="bd-section-label">{t('bottleDetail.reservationLabel')}</span>
            <div className="bd-reservation">
              <span className="badge reserved-badge"><Icon icon={Bookmark} size="sm" /> {reservationSummary(bottle, t)}</span>
              <span className="bd-reservation-hint">{t('bottleDetail.reservationHint')}</span>
            </div>
          </div>
        )}
      </section>
      {vintageHref && (
        <NextPageLink
          to={vintageHref}
          state={linkState}
          title={t('winePages.toVintage', 'The vintage page')}
          hint={t('winePages.toVintageHint', 'All your bottles of it, the drink window, tasting profile, price and reviews')}
        />
      )}
    </>
  );
}
