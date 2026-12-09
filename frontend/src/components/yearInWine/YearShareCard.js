import { forwardRef } from 'react';
import { useTranslation } from 'react-i18next';
import { taxonomyName } from '../../utils/taxonomyName';
import { fmt, fmtCurrency } from '../charts/chartHelpers';
import { monthPeak } from '../../utils/yearInWine';
import { MonthBars, Stars, TypeGlass, starsOf } from './YearGraphics';

/**
 * The picture of a year (components/yearInWine/YearSharePanel turns it into a
 * PNG). 360 × 450 CSS px, drawn at 3× = 1080 × 1350, the portrait size the
 * social apps keep uncropped. It stands still: a picture has no animation.
 * No name on it: what a member shares says who they are only if they add it.
 * What it cost is on it only with `withCost`.
 */
const YearShareCard = forwardRef(function YearShareCard({ y, names, withCost }, ref) {
  const { t } = useTranslation();
  const full = y.level === 'full';
  const fav = full ? y.favourites : null;
  const best = full ? y.best : null;
  const money = withCost ? y.money : null;
  const byType = y.drankByType || [];
  const months = full && monthPeak(y.drankByMonth) != null;
  return (
    <div className={`yiw-share-card${money ? ' has-cost' : ''}`} ref={ref}>
      <div className="yiw-share-head">
        <p className="yiw-share-kicker">{t('yearInWine.title')}</p>
        <p className="yiw-share-year">{y.year}</p>
      </div>
      <div className="yiw-share-hero">
        {byType.length > 0 && <TypeGlass byType={byType} />}
        <p className="yiw-share-counts">
          <span className="yiw-share-number">{fmt(y.opened.drank)}</span>
          <span>{t('yearInWine.opened.drank', { count: y.opened.drank })}</span>
          <span className="yiw-share-added">{t('yearInWine.share.added', { count: y.added.total })}</span>
        </p>
      </div>
      {months && <MonthBars byMonth={y.drankByMonth} compact />}
      {fav && (fav.grape || fav.region || fav.country) && (
        <dl className="yiw-share-facts">
          {fav.grape && <div><dt>{t('yearInWine.favourites.grape')}</dt><dd>{fav.grape.name}</dd></div>}
          {fav.region && <div><dt>{t('yearInWine.favourites.region')}</dt><dd>{taxonomyName(fav.region.name, names)}</dd></div>}
          {fav.country && <div><dt>{t('yearInWine.favourites.country')}</dt><dd>{taxonomyName(fav.country.name, names)}</dd></div>}
        </dl>
      )}
      {best && (
        <div className="yiw-share-best">
          <p className="yiw-share-label">{t('yearInWine.share.best')}</p>
          <Stars value={starsOf(best.rating, best.ratingScale)} />
          <p className="yiw-share-wine">{best.bottle.name}</p>
        </div>
      )}
      {money && (
        <dl className="yiw-share-facts yiw-share-cost">
          {money.spent.priced > 0 && <div><dt>{t('yearInWine.money.spent')}</dt><dd>{fmtCurrency(money.spent.amount, y.currency)}</dd></div>}
          {money.drank.priced > 0 && <div><dt>{t('yearInWine.money.drank')}</dt><dd>{fmtCurrency(money.drank.amount, y.currency)}</dd></div>}
        </dl>
      )}
      <p className="yiw-share-footer">{window.location.host}</p>
    </div>
  );
});

export default YearShareCard;
