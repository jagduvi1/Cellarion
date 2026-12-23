import { useEffect, useRef } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp } from 'lucide-react';
import Icon from '../Icon';
import SaveState from './SaveState';
import { wineLine } from '../../config/tastings';

/**
 * The taster's order of one flight, best first, where the wines are ranked
 * instead of scored: a row a glass, moved up and down. Nothing is ranked
 * until the taster says so: the first move ranks the flight as it then
 * stands, and a button does for an order that is right as it is. A wine that
 * joins the flight later stands last without a rank until it is placed.
 *
 * What is ranked is kept on the phone first and sent whole
 * (hooks/useTastingEntries rankingOf, rank).
 */
export default function RankingPanel({ tasting, entries, flight }) {
  const { t } = useTranslation();
  const { order, rest, state } = entries.rankingOf(flight);
  const rows = [...order, ...rest];
  const wineOf = new Map(tasting.glasses.map((g) => [g.letter, g.wine]));

  // A row that moved took its buttons along: the focus follows them, so a
  // wine is moved several places without looking for it again.
  const list = useRef(null);
  const moved = useRef(null);
  useEffect(() => {
    if (!moved.current || !list.current) return;
    const { letter, way } = moved.current;
    moved.current = null;
    const buttons = [...list.current.querySelectorAll('button')].filter((b) => b.dataset.letter === letter && !b.disabled);
    const next = buttons.find((b) => b.dataset.way === way) || buttons[0];
    if (next) next.focus();
  });
  const move = (i, by) => {
    const next = rows.slice();
    [next[i], next[i + by]] = [next[i + by], next[i]];
    moved.current = { letter: rows[i], way: by < 0 ? 'up' : 'down' };
    entries.rank(flight, next);
  };

  return (
    <section className="tasting-card tasting-order" aria-labelledby="tasting-order-title">
      <h2 id="tasting-order-title">
        {t('tastings.rank.title', 'Rank the flight')}
        {tasting.counts.flights > 1 && <span className="tasting-order-flight"> · {t('tastings.flight.flightN', { n: flight, defaultValue: 'Flight {{n}}' })}</span>}
      </h2>
      <ol className="tasting-order-rows" ref={list}>
        {rows.map((letter, i) => {
          const ranked = i < order.length;
          const wine = wineOf.get(letter);
          const name = t('tastings.table.wine', { letter, defaultValue: 'Wine {{letter}}' });
          return (
            <li key={letter} className={`tasting-order-row${ranked ? '' : ' tasting-order-row--open'}`}>
              <span className="tasting-order-place">{ranked ? i + 1 : '–'}</span>
              <span className="tasting-order-wine">
                <strong>{letter}</strong>
                {wine && <span>{wineLine(wine)}</span>}
                {!ranked && <span className="tasting-order-open">{t('tastings.rank.none', 'Not ranked yet')}</span>}
              </span>
              <button type="button" className="tasting-icon-btn tasting-order-btn" data-letter={letter} data-way="up" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`${name}: ${t('tastings.flight.up', 'Move up')}`}>
                <Icon icon={ArrowUp} />
              </button>
              <button type="button" className="tasting-icon-btn tasting-order-btn" data-letter={letter} data-way="down" disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label={`${name}: ${t('tastings.flight.down', 'Move down')}`}>
                <Icon icon={ArrowDown} />
              </button>
            </li>
          );
        })}
      </ol>
      <div className="tasting-order-actions">
        {rest.length > 0 && (
          <button type="button" className="btn btn-secondary btn-small" onClick={() => entries.rank(flight, rows)}>{t('tastings.rank.asIs', 'Rank them in this order')}</button>
        )}
        {order.length > 0 && (
          <button type="button" className="tasting-link-btn" onClick={() => entries.rank(flight, [])}>{t('common.clear', 'Clear')}</button>
        )}
      </div>
      <SaveState state={state} />
    </section>
  );
}

RankingPanel.propTypes = {
  tasting: PropTypes.object.isRequired,
  entries: PropTypes.object.isRequired,
  flight: PropTypes.number.isRequired,
};
