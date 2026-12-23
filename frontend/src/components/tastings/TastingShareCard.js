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
 *
 * Nobody can look up what was meant either, so nothing goes missing in
 * silence: a name too long for its lines ends in an ellipsis (cutToFit, on
 * what is marked tasting-share-cut), the vintage stands beside the figure,
 * where it is never cut, and a place more wines share than are shown says so.
 */
const TastingShareCard = forwardRef(function TastingShareCard({ tasting, podium }, ref) {
  const { t } = useTranslation();
  // A closed tasting loses its guests after a while and keeps its figures:
  // it had at least as many tasters as scored a wine.
  const tasters = Math.max(tasting.counts.tasters, ...podium.map((g) => g.result.count));
  // Where the wines were ranked, not scored, a low figure is the good one: it
  // says what it is, to the two decimals the places go by, as the results do.
  const averageRank = (average) => {
    const n = formatNumber(average, { maximumFractionDigits: 2 });
    return t('tastings.share.averageRank', { n, defaultValue: 'average rank {{n}}' });
  };
  const figure = ({ average }) => (tasting.method === 'rank'
    ? averageRank(average)
    : `${scoreText(average, tasting.scale)}${SCALE_META[tasting.scale]?.suffix || ''}`);
  const last = podium[podium.length - 1];
  const sharing = (glasses) => glasses.filter((g) => g.revealed && g.result?.rank === last.result.rank).length;
  const unshown = sharing(tasting.glasses) - sharing(podium);
  const factsOf = (g) => [
    g.wine.vintage,
    figure(g.result),
    g === last && unshown > 0 && t('cellarDetail.showMore', { count: unshown, defaultValue: '+{{count}} more' }),
  ].filter(Boolean).join(' · ');
  // The day it was held, where the host never gave it a date.
  const day = tasting.date || tasting.startedAt;
  return (
    <div className="tasting-share-card" ref={ref}>
      <p className="tasting-share-mark">Cellarion</p>
      <div>
        <p className="tasting-share-name tasting-share-cut">{tasting.name}</p>
        {day && <p className="tasting-share-date">{formatDate(day, { year: 'numeric', month: 'long', day: 'numeric' })}</p>}
      </div>
      <ol className="tasting-share-podium">
        {podium.map((g) => (
          <li key={g.letter}>
            <span className="tasting-share-rank">{g.result.rank}</span>
            <span className="tasting-share-wine">
              <span className="tasting-share-wine-name tasting-share-cut">{wineLine({ ...g.wine, vintage: '' })}</span>
              {' '}
              <span className="tasting-share-figure">{factsOf(g)}</span>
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
