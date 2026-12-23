import { forwardRef } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { formatDate, formatNumber } from '../../utils/appLocale';
import { SCALE_META } from '../../utils/ratingUtils';
import { wineLine } from '../../config/tastings';
import { scoreText } from './ScoreInput';

/**
 * The picture of a tasting's result (components/tastings/TastingShare turns
 * it into a PNG). 360 × 450 CSS px, drawn at 3× = 1080 × 1350, the portrait
 * size the social apps keep uncropped.
 *
 * It is made to leave the group, so it says what the group thought and never
 * who was there: no taster, no host, nobody's own score, note or guess, not
 * who brought a wine. `podium` is the results' first three glasses, best first.
 */
const TastingShareCard = forwardRef(function TastingShareCard({ tasting, podium }, ref) {
  const { t } = useTranslation();
  // A closed tasting loses its guests after a while and keeps its figures:
  // it had at least as many tasters as scored a wine.
  const tasters = Math.max(tasting.counts.tasters, ...podium.map((g) => g.result.count));
  // Where the wines were ranked, not scored, a low figure is the good one: it says what it is.
  const averageRank = (average) => {
    const n = formatNumber(average, { maximumFractionDigits: 1 });
    return t('tastings.share.averageRank', { n, defaultValue: 'average rank {{n}}' });
  };
  const figure = ({ average }) => (tasting.method === 'rank'
    ? averageRank(average)
    : `${scoreText(average, tasting.scale)}${SCALE_META[tasting.scale]?.suffix || ''}`);
  return (
    <div className="tasting-share-card" ref={ref}>
      <p className="tasting-share-mark">Cellarion</p>
      <div>
        <p className="tasting-share-name">{tasting.name}</p>
        {tasting.date && <p className="tasting-share-date">{formatDate(tasting.date, { year: 'numeric', month: 'long', day: 'numeric' })}</p>}
      </div>
      <ol className="tasting-share-podium">
        {podium.map((g) => (
          <li key={g.letter}>
            <span className="tasting-share-rank">{g.result.rank}</span>
            <span className="tasting-share-wine">
              <span className="tasting-share-wine-name">{wineLine(g.wine)}</span>
              <span className="tasting-share-figure">{figure(g.result)}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="tasting-share-counts">
        {t('tastings.wineCount', { count: tasting.counts.wines, defaultValue: '{{count}} wines' })}
        {' · '}
        {t('tastings.tasterCount', { count: tasters, defaultValue: '{{count}} tasters' })}
      </p>
    </div>
  );
});

TastingShareCard.propTypes = {
  tasting: PropTypes.object.isRequired,
  podium: PropTypes.arrayOf(PropTypes.object).isRequired,
};

export default TastingShareCard;
