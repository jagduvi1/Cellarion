import { forwardRef } from 'react';
import { useTranslation } from 'react-i18next';
import { formatRating } from '../../utils/ratingUtils';
import { taxonomyName } from '../../utils/taxonomyName';
import { fmtCurrency } from '../charts/chartHelpers';

/**
 * The picture of a year (components/yearInWine/YearSharePanel turns it into a
 * PNG). 360 × 450 CSS px, drawn at 3× = 1080 × 1350, the portrait size the
 * social apps keep uncropped. No name on it: what a member shares says who
 * they are only if they add it. What it cost is on it only with `withCost`.
 */
const YearShareCard = forwardRef(function YearShareCard({ y, names, withCost }, ref) {
  const { t } = useTranslation();
  const fav = y.level === 'full' ? y.favourites : null;
  const best = y.level === 'full' ? y.best : null;
  const money = withCost ? y.money : null;
  return (
    <div className="yiw-share-card" ref={ref}>
      <p className="yiw-share-kicker">{t('yearInWine.title')}</p>
      <p className="yiw-share-year">{y.year}</p>
      <p className="yiw-share-counts">
        <span>{t('yearInWine.share.drank', { count: y.opened.drank })}</span>
        <span>{t('yearInWine.share.added', { count: y.added.total })}</span>
      </p>
      {fav && (
        <dl className="yiw-share-facts">
          {fav.grape && <div><dt>{t('yearInWine.favourites.grape')}</dt><dd>{fav.grape.name}</dd></div>}
          {fav.region && <div><dt>{t('yearInWine.favourites.region')}</dt><dd>{taxonomyName(fav.region.name, names)}</dd></div>}
          {fav.country && <div><dt>{t('yearInWine.favourites.country')}</dt><dd>{taxonomyName(fav.country.name, names)}</dd></div>}
        </dl>
      )}
      {best && (
        <div className="yiw-share-best">
          <p className="yiw-share-label">{t('yearInWine.share.best')}</p>
          <p className="yiw-share-wine">{best.bottle.name}</p>
          <p className="yiw-share-rating">{formatRating(best.rating, best.ratingScale)}</p>
        </div>
      )}
      {money && (
        <dl className="yiw-share-facts">
          {money.spent.priced > 0 && <div><dt>{t('yearInWine.money.spent')}</dt><dd>{fmtCurrency(money.spent.amount, y.currency)}</dd></div>}
          {money.drank.priced > 0 && <div><dt>{t('yearInWine.money.drank')}</dt><dd>{fmtCurrency(money.drank.amount, y.currency)}</dd></div>}
        </dl>
      )}
      <p className="yiw-share-footer">{window.location.host}</p>
    </div>
  );
});

export default YearShareCard;
