import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import Icon from '../Icon';
import useOneChange from '../../hooks/useOneChange';
import AddWine from './AddWine';
import { WineAnswer } from './FlightEditor';
import { LIMITS, wineLine } from '../../config/tastings';

/**
 * "Your bottle", in a tasting where each taster brings one: say which wine it
 * is, see it, take it out again before the start, and once the letters are
 * dealt the letter to write on it. What it is and its letter are this
 * person's alone until the reveal (backend services/tastingView myWines), so
 * nothing here is shown to anybody else.
 *
 * In the lobby, and above the table while the tasting runs, where somebody
 * who has not brought one yet can still open it and add a late bottle, which
 * asks first (AddWine `stays`). The host puts wines in with the flight, before
 * the start and after; here they only read the letters of their own.
 */
export default function YourBottle({ tasting, session, act, vocabulary }) {
  const { t } = useTranslation();
  const { busy, change } = useOneChange(act);
  const rows = tasting.myWines || [];
  const planned = tasting.status === 'planned';
  const canAdd = tasting.can.bring && tasting.me.role !== 'host'
    && rows.length < LIMITS.winesPerTaster && tasting.counts.wines < LIMITS.wines;
  if (!rows.length && !canAdd) return null;

  const blind = tasting.mode !== 'open';
  const revealed = new Set((tasting.glasses || []).filter((g) => g.revealed).map((g) => g.letter));
  // "Which wine of the line-up" has no answer to set: the wine is the answer.
  // A price is asked for once there is a currency to say it in, which is the
  // host's to choose.
  const asked = tasting.guessFields.map((f) => f.field).filter((field) => field !== 'wine' && (field !== 'price' || tasting.currency));
  const add = (wine, { waits } = {}) => change(() => session.bringWines(tasting.id, [wine]), { waits });

  const title = t('tastings.bring.title', 'Your bottle');
  const adding = (
    <>
      {blind && !rows.length && (
        <p className="help-text">{t('tastings.bring.help', 'Say which wine you bring. Until the reveal nobody is told which one is yours, and the host sees only that you brought a bottle.')}</p>
      )}
      <AddWine onAdd={add} busy={busy} guest={session.guest} stays={!planned} />
    </>
  );
  // At the table the scoring comes first: a taster without a bottle gets one line to open.
  if (!rows.length && !planned) {
    return (
      <details className="tasting-card tasting-mine">
        <summary>{title}</summary>
        {adding}
      </details>
    );
  }
  return (
    <section className="tasting-card tasting-mine">
      <h2>{title}</h2>
      {rows.length > 0 && (
        <ul className="tasting-flight-rows">
          {rows.map((row) => (
            <li key={row.id} className="tasting-flight-row">
              {row.letter && <span className="tasting-flight-bag">{row.letter}</span>}
              <span className="tasting-flight-wine">
                {wineLine(row.wine) || t('common.unknownWine', 'Unknown wine')}
                {blind && row.letter && !revealed.has(row.letter) && (
                  <span className="tasting-flight-by">{t('tastings.bring.letter', { letter: row.letter, defaultValue: 'Bag your bottle and write {{letter}} on it.' })}</span>
                )}
              </span>
              {planned && (
                <button type="button" className="tasting-icon-btn" disabled={busy} onClick={() => change(() => session.takeWineBack(tasting.id, row.id))} aria-label={t('tastings.flight.remove', { wine: wineLine(row.wine), defaultValue: 'Remove {{wine}}' })}>
                  <Icon icon={X} />
                </button>
              )}
              {asked.length > 0 && !revealed.has(row.letter) && (
                <WineAnswer
                  tasting={tasting}
                  row={row}
                  asked={asked}
                  act={act}
                  store={(changed) => session.answerForWine(tasting.id, row.id, changed)}
                  vocabulary={vocabulary}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {canAdd && (rows.length
        ? <details><summary>{t('bottleNotice.addAnother', 'Add another bottle')}</summary>{adding}</details>
        : adding)}
    </section>
  );
}

YourBottle.propTypes = {
  tasting: PropTypes.object.isRequired,
  session: PropTypes.object.isRequired,
  act: PropTypes.func.isRequired,
  vocabulary: PropTypes.object,
};
