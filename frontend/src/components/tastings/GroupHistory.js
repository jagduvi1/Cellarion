import PropTypes from 'prop-types';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { SCALE_META } from '../../utils/ratingUtils';
import { formatDate, formatDateTime, formatNumber } from '../../utils/appLocale';
import { scoreText } from './ScoreInput';
import { averageRankText, modeText, statusText, wineLine } from '../../config/tastings';

/** What the group made of a wine: its average on the scale of that evening, or its average rank. Empty where one taster alone judged it. */
function figureText(t, row) {
  if (row.average === null) return '';
  return row.scale ? `${scoreText(row.average, row.scale)}${SCALE_META[row.scale]?.suffix || ''}` : averageRankText(t, row.average);
}

const WineName = ({ wine }) => (wine.wineId ? <Link to={`/wines/${wine.wineId}`}>{wineLine(wine)}</Link> : wineLine(wine));
WineName.propTypes = { wine: PropTypes.object.isRequired };

/** An evening that is still to come says its time, one that is over the day it was. */
const whenOf = (row) => {
  if (!row.date) return null;
  return row.status === 'planned' || row.status === 'running' ? formatDateTime(row.date) : formatDate(row.date);
};

/**
 * The tastings of a group, newest first, each closed one with the wine that
 * won: one they have a place in opens, one they missed is a line. While there
 * is a seat to take in one, "Join" takes it.
 */
export function GroupTastings({ history, onJoin, onPage }) {
  const { t } = useTranslation();
  if (!history.rows.length) return null;
  const about = (row) => (
    <>
      <span className="tastings-index-name">{row.name}</span>
      <span className="tastings-index-meta">
        {[
          whenOf(row),
          modeText(t, row.mode).name,
          t('tastings.wineCount', { count: row.wines, defaultValue: '{{count}} wines' }),
          row.host && row.host.name ? t('tastings.hostedBy', { name: row.host.name, defaultValue: 'Hosted by {{name}}' }) : null,
        ].filter(Boolean).join(' · ')}
      </span>
      <span className={`tasting-status tasting-status--${row.status}`}>{statusText(t, row.status)}</span>
    </>
  );
  return (
    <section className="tasting-card">
      <h2>{t('tastings.title', 'Tastings')}</h2>
      <ul className="tastings-index">
        {history.rows.map((row) => (
          <li key={row.id}>
            {row.mine
              ? <Link to={`/tastings/${row.id}`} className="tastings-index-link">{about(row)}</Link>
              : <div className="tastings-index-link tastings-index-link--plain">{about(row)}</div>}
            {row.canJoin && (
              <span className="tastings-index-answer">
                <button type="button" className="btn btn-primary btn-small" onClick={() => onJoin(row)}>{t('tastings.lobby.accept', 'Join')}</button>
              </span>
            )}
            {row.winners.length > 0 && (
              <ul className="tasting-won">
                {row.winners.map((won, i) => (
                  <li key={`${won.wine.name}-${i}`}>
                    <span className="count count--brand">1</span>
                    <span className="tasting-won-wine">
                      <WineName wine={won.wine} />
                      {won.flight && <> <span className="tasting-tag tasting-tag--quiet">{t('tastings.flight.flightN', { n: won.flight, defaultValue: 'Flight {{n}}' })}</span></>}
                    </span>
                    <span className="tasting-won-figure">{figureText(t, won)}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {history.pages > 1 && (
        <div className="tasting-pages">
          <button type="button" className="btn btn-secondary btn-small" disabled={history.page <= 1} onClick={() => onPage(history.page - 1)}>{t('common.previous', 'Previous')}</button>
          <button type="button" className="btn btn-secondary btn-small" disabled={history.page >= history.pages} onClick={() => onPage(history.page + 1)}>{t('common.next', 'Next')}</button>
        </div>
      )}
    </section>
  );
}
GroupTastings.propTypes = { history: PropTypes.object.isRequired, onJoin: PropTypes.func.isRequired, onPage: PropTypes.func.isRequired };

/** The wines the group liked best, each on the scale of its own evening. */
export function BestWines({ best }) {
  const { t } = useTranslation();
  if (!best.length) return null;
  return (
    <section className="tasting-card">
      <h2>{t('tastings.groups.best', 'Best wines')}</h2>
      <ol className="tasting-leaderboard">
        {best.map((row, i) => (
          <li key={`${row.wine.name}-${i}`} data-place={i + 1}>
            <span>
              <WineName wine={row.wine} />
              <span className="tasting-best-from">{[row.tasting.name, row.tasting.date && formatDate(row.tasting.date)].filter(Boolean).join(' · ')}</span>
            </span>
            <span className="tasting-won-figure">{figureText(t, row)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
BestWines.propTypes = { best: PropTypes.array.isRequired };

/** Each member's points in the guessing game over the group's evenings: by the share they earned of what there was to earn. */
export function BestGuessers({ guessers }) {
  const { t } = useTranslation();
  if (!guessers.length) return null;
  const share = (row) => row.points / row.of;
  const number = (value) => formatNumber(value, { maximumFractionDigits: 1 });
  return (
    <section className="tasting-card">
      <h2>{t('tastings.guess.leaderboard', 'Best guessers')}</h2>
      <ol className="tasting-leaderboard">
        {guessers.map((row) => (
          <li key={row.memberId} data-place={1 + guessers.filter((other) => share(other) > share(row)).length} className={row.me ? 'me' : ''}>
            <span>
              {row.name || t('tastings.people.formerMember', 'Former member')}
              <span className="tasting-best-from">{t('tastings.groups.tastingCount', { count: row.tastings, defaultValue: '{{count}} tastings' })}</span>
            </span>
            <span className="tasting-won-figure">{t('tastings.guess.earned', { points: number(row.points), of: number(row.of), defaultValue: '{{points}} of {{of}} points' })}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
BestGuessers.propTypes = { guessers: PropTypes.array.isRequired };
