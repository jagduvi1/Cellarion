import { useLayoutEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp } from 'lucide-react';
import Icon from '../Icon';
import SaveState from './SaveState';
import { afterMove } from '../../utils/tastingRanking';
import { faultyText, placeText, wineAtTable, wineLine } from '../../config/tastings';

/**
 * The taster's order of one flight, best first, where the wines are ranked
 * instead of scored: a row a glass, moved up and down. Nothing is ranked
 * until the taster says so: the first move ranks the flight as it then
 * stands, and a button does for an order that is right as it is. A wine that
 * joins the flight later stands last without a rank until it is placed: by
 * its own move, or by one that puts a placed wine below it. An order changed
 * meanwhile waits for it, and the line below the list says so.
 *
 * What is ranked is kept on the phone first and sent whole
 * (hooks/useTastingEntries rankingOf, rank).
 */
export default function RankingPanel({ tasting, entries, flight }) {
  const { t } = useTranslation();
  const { order, rest, state } = entries.rankingOf(flight);
  const rows = [...order, ...rest];
  const wineOf = new Map(tasting.glasses.map((g) => [g.letter, wineAtTable(tasting, g)]));
  const isFaulty = (letter) => tasting.glasses.some((g) => g.letter === letter && g.faulty);

  const nameOf = (letter) => t('tastings.table.wine', { letter, defaultValue: 'Wine {{letter}}' });

  // Where the focus goes after a change. A row that moved took its buttons
  // along, and the focus follows them, so a wine is moved several places
  // without looking for it again. A button below the list goes once it is
  // pressed: the focus stays in the panel, on its first button.
  //
  // The wish is state, set together with the change it follows, so the render
  // that shows the change meets it. A ref would not do: React may still have to
  // run the effect of the render before when a button is pressed, and that one
  // would use the wish up on a button that is about to go.
  const panel = useRef(null);
  const [focusOn, setFocusOn] = useState(null);
  useLayoutEffect(() => {
    if (!focusOn || !panel.current) return;
    const { letter, way } = focusOn;
    const buttons = [...panel.current.querySelectorAll('button')].filter((b) => !b.disabled && (!letter || b.dataset.letter === letter));
    const next = (letter && buttons.find((b) => b.dataset.way === way)) || buttons[0];
    if (next) next.focus();
  }, [focusOn]);
  // Where the wine moved last stands now, said for whoever does not see the row
  // move: its button keeps its name, so the focus alone does not tell.
  const [moved, setMoved] = useState(null);
  const place = order.indexOf(moved) + 1;
  const move = (i, by) => {
    setFocusOn({ letter: rows[i], way: by < 0 ? 'up' : 'down' });
    setMoved(rows[i]);
    entries.rank(flight, afterMove({ order, rest }, i, by));
  };
  const rankAll = (next) => {
    setFocusOn({});
    setMoved(null);
    entries.rank(flight, next);
  };

  return (
    <section className="tasting-card tasting-order" aria-labelledby="tasting-order-title" ref={panel}>
      <h2 id="tasting-order-title">
        {t('tastings.rank.title', 'Rank the flight')}
        {tasting.counts.flights > 1 && <span className="tasting-order-flight"> · {t('tastings.flight.flightN', { n: flight, defaultValue: 'Flight {{n}}' })}</span>}
      </h2>
      <ol className="tasting-order-rows">
        {rows.map((letter, i) => {
          const ranked = i < order.length;
          const wine = wineOf.get(letter);
          const name = nameOf(letter);
          return (
            <li key={letter} className="tasting-order-row">
              <span className={`count ${ranked ? 'count--brand' : 'count--neutral'} tasting-order-place`}>{ranked ? i + 1 : '–'}</span>
              <span className="tasting-order-wine">
                <strong>{letter}</strong>
                {wine && <span>{wineLine(wine)}</span>}
                {!ranked && <span className="tasting-order-open">{t('tastings.rank.none', 'Not ranked yet')}</span>}
                {isFaulty(letter) && <span className="tasting-tag tasting-tag--faulty">{faultyText(t)}</span>}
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
          <button type="button" className="btn btn-secondary btn-small" onClick={() => rankAll(rows)}>{t('tastings.rank.asIs', 'Rank them in this order')}</button>
        )}
        {order.length > 0 && (
          <button type="button" className="tasting-link-btn" onClick={() => rankAll([])}>{t('common.clear', 'Clear')}</button>
        )}
      </div>
      <p className="tasting-sr" role="status">{place > 0 && `${nameOf(moved)}, ${placeText(t, place, order.length)}`}</p>
      <SaveState state={state} />
    </section>
  );
}

RankingPanel.propTypes = {
  tasting: PropTypes.object.isRequired,
  entries: PropTypes.object.isRequired,
  flight: PropTypes.number.isRequired,
};
