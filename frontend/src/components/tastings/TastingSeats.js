import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import Icon from '../Icon';
import SaveState from './SaveState';
import { useAuth } from '../../contexts/AuthContext';
import useOneChange from '../../hooks/useOneChange';
import useSavedField from '../../hooks/useSavedField';
import { giveTastingSeat, updateTasting } from '../../api/tastings';
import { LIMITS, seatsTakenText } from '../../config/tastings';

/**
 * How many people taste, for the host to say until the tasting is closed: a
 * number, or an empty field for as many as come. Saved when they leave the
 * field and kept in it until that has got through (hooks/useSavedField);
 * anything but a number of seats there can be gives way to the one there was.
 */
export function SeatsSetting({ tasting, act }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const field = useSavedField({
    name: 'seats',
    stored: tasting.seats ? String(tasting.seats) : '',
    save: (text, again) => {
      const seats = text ? Number(text) : null;
      return act(updateTasting(apiFetch, tasting.id, { seats }), again ? undefined : { seats }, { kept: true });
    },
  });
  const leave = () => {
    const typed = field.text.trim();
    const seats = /^\d+$/.test(typed) ? Number(typed) : 0;
    if (!typed) field.leave('');
    else field.leave(seats >= 1 && seats <= LIMITS.tasters ? String(seats) : undefined);
  };
  return (
    <div className="tasting-seats">
      <label className="tasting-field">
        <span>{t('tastings.seats.label', 'Seats, you included')}</span>
        <input
          className="input"
          type="text"
          inputMode="numeric"
          maxLength={2}
          value={field.text}
          onFocus={() => field.type(field.text)}
          onChange={(e) => field.type(e.target.value)}
          onBlur={leave}
          autoComplete="off"
        />
      </label>
      {tasting.seats && <p className="tasting-seats-taken" role="status">{seatsTakenText(t, tasting)}</p>}
      {field.waiting && <SaveState state="waiting" />}
      <p className="help-text">{t('tastings.seats.help', 'Empty means no limit. When every seat is taken, the next people wait in line. A seat that comes free passes to the first of them by itself until the scoring begins, and by your hand after that.')}</p>
    </div>
  );
}
SeatsSetting.propTypes = { tasting: PropTypes.object.isRequired, act: PropTypes.func.isRequired };

/**
 * Who waits for a seat, the first in line first, for the host: they can give
 * one to anybody in it, first or not, for as long as people come and go, and
 * take somebody off it. One tap at a time: the line moves up with each answer.
 */
export function WaitingList({ tasting, act, onRemove }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const { busy, change } = useOneChange(act);
  const waiting = tasting.tasters.filter((taster) => taster.state === 'waiting').sort((a, b) => a.place - b.place);
  if (!waiting.length) return null;
  const give = t('tastings.seats.give', 'Give a seat');
  return (
    <div className="tasting-waiting">
      <h3>{t('tastings.seats.waitingList', 'Waiting list')}</h3>
      <ol className="tasting-people-list">
        {waiting.map((taster) => {
          const name = taster.name || t('tastings.people.formerMember', 'Former member');
          return (
            <li key={taster.id} className="tasting-person">
              <span className="tasting-waiting-place">{taster.place}</span>
              <span className="tasting-person-name">{name}</span>
              {taster.guest && <span className="tasting-tag tasting-tag--quiet">{t('tastings.people.guest', 'Guest')}</span>}
              <span className="tasting-waiting-actions">
                {tasting.can.seat && (
                  <button type="button" className="btn btn-secondary btn-small" disabled={busy} onClick={() => change(() => giveTastingSeat(apiFetch, tasting.id, taster.id))} aria-label={`${give}: ${name}`}>
                    {give}
                  </button>
                )}
                <button type="button" className="tasting-icon-btn" onClick={() => onRemove(taster)} aria-label={t('tastings.people.remove', { name, defaultValue: 'Remove {{name}}' })}>
                  <Icon icon={X} />
                </button>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
WaitingList.propTypes = { tasting: PropTypes.object.isRequired, act: PropTypes.func.isRequired, onRemove: PropTypes.func.isRequired };
