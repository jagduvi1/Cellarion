import PropTypes from 'prop-types';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { scoreText } from './ScoreInput';
import { SCALE_META } from '../../utils/ratingUtils';
import { formatDate } from '../../utils/appLocale';
import { averageRankText, faultyText, isRanked, modeText, wineLine } from '../../config/tastings';

/**
 * The page of a tasting's write-up, from what the server made of it (backend
 * services/tastingWriteup.pageOf): the public page (pages/tastings/
 * TastingWriteup), and with `preview` what its host sees of it before and after
 * they publish (WriteupCard). There the host's own page has the heading.
 *
 * The host's text is shown as text: a blank line makes a paragraph, a line break
 * a line, and nothing in it becomes a link or markup. The wines stand as in the
 * results (TastingResults), without anything that is a person's; one from a faulty
 * bottle last, with that said of it and no figure. A reader who was not there
 * cannot know the scale, so an average says it.
 */
export default function TastingWriteupView({ page, preview = false }) {
  const { t } = useTranslation();
  const ranking = isRanked(page);
  const Name = preview ? 'p' : 'h1';
  const paragraphs = page.text.split(/\n\s*\n/).map((text) => text.trim()).filter(Boolean);
  // How many ranked the flight. A bottle that joined it late may have been ranked by fewer, which its row then says.
  const rankers = (wine) => Math.max(...page.wines.filter((one) => one.flight === wine.flight).map((one) => one.count));
  const judgedBy = (wine) => {
    if (!wine.count) return '';
    if (!ranking) return t('tastings.results.scores', { count: wine.count, defaultValue: '{{count}} scores' });
    return wine.count < rankers(wine)
      ? t('tastings.results.rankedBy', { n: wine.count, total: rankers(wine), defaultValue: 'Ranked by {{n}} of {{total}}' })
      : t('tastings.tasterCount', { count: wine.count, defaultValue: '{{count}} tasters' });
  };
  const average = (wine) => {
    if (wine.faulty) return '';
    if (wine.average === null) return '–';
    return ranking ? averageRankText(t, wine.average) : `${scoreText(wine.average, page.scale)}${SCALE_META[page.scale]?.suffix || ''}`;
  };

  return (
    <article className="tasting-writeup">
      <Name className="tasting-writeup-name">{page.name}</Name>
      <p className="tasting-head-meta">
        {page.date && <span>{formatDate(page.date, { year: 'numeric', month: 'long', day: 'numeric' })}</span>}
        <span>{modeText(t, page.mode).name}</span>
        <span>{t('tastings.wineCount', { count: page.wines.length, defaultValue: '{{count}} wines' })}</span>
      </p>
      {paragraphs.map((text, i) => <p key={i} className="tasting-writeup-text">{text}</p>)}
      <ol className="tasting-ranking">
        {page.wines.map((wine) => (
          <li key={wine.letter} className={`tasting-ranked${wine.rank === 1 ? ' tasting-ranked--first' : ''}`}>
            <div className="tasting-ranked-head">
              <span className={`count ${wine.rank === 1 ? 'count--brand' : 'count--neutral'}`}>{wine.rank ?? '–'}</span>
              <div className="tasting-ranked-name">
                <span className="tasting-ranked-letter">{wine.letter}</span>
                <span className="tasting-ranked-wine">{wine.wineId ? <Link to={`/wines/${wine.wineId}`}>{wineLine(wine)}</Link> : wineLine(wine)}</span>
                {wine.flight && <span className="tasting-tag tasting-tag--quiet">{t('tastings.flight.flightN', { n: wine.flight, defaultValue: 'Flight {{n}}' })}</span>}
                {wine.mostDivisive && <span className="tasting-tag">{t('tastings.results.divisive', 'Most divisive')}</span>}
              </div>
              <span className={`tasting-ranked-average${ranking ? ' tasting-ranked-average--rank' : ''}`}>{average(wine)}</span>
            </div>
            {wine.faulty && <p className="tasting-ranked-faulty"><span className="tasting-tag tasting-tag--faulty">{faultyText(t)}</span></p>}
            {judgedBy(wine) && <p className="tasting-ranked-mine">{judgedBy(wine)}</p>}
          </li>
        ))}
      </ol>
    </article>
  );
}

TastingWriteupView.propTypes = {
  page: PropTypes.shape({
    name: PropTypes.string.isRequired, date: PropTypes.string, mode: PropTypes.string.isRequired, method: PropTypes.string, scale: PropTypes.string,
    text: PropTypes.string.isRequired, wines: PropTypes.arrayOf(PropTypes.object).isRequired,
  }).isRequired,
  preview: PropTypes.bool,
};
