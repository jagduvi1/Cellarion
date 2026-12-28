import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import Icon from '../Icon';
import ConfirmModal from '../ConfirmModal';
import SaveState from './SaveState';
import { leaveOnEnter } from './leaveOnEnter';
import { useAuth } from '../../contexts/AuthContext';
import useOneChange from '../../hooks/useOneChange';
import useSavedField from '../../hooks/useSavedField';
import useWhenGone from '../../hooks/useWhenGone';
import { giveTastingSeat, updateTasting } from '../../api/tastings';
import { LIMITS, seatsTakenText } from '../../config/tastings';

/** The people on the waiting list, the first in line first. */
const waitingIn = (tasting) => tasting.tasters.filter((taster) => taster.state === 'waiting').sort((a, b) => a.place - b.place);

/**
 * Whom of them another number of seats gives one (null for no limit): nobody
 * where it is not more than there are. The server counts the same way
 * (backend services/tastingSeats seatedBy).
 */
function seatedBy(tasting, seats) {
  if (!tasting.seats || (seats !== null && seats <= tasting.seats)) return [];
  const line = waitingIn(tasting);
  return seats === null ? line : line.slice(0, Math.max(0, seats - tasting.counts.tasters));
}

const numberIn = (text) => (text ? Number(text) : null);

/**
 * How many people taste, for the host to say as long as people come: a
 * number, or an empty field for as many as come. Saved when they leave the
 * field, by Enter too, and kept in it until that has got through
 * (hooks/useSavedField); anything but a number of seats there can be gives way
 * to the one there was.
 *
 * A field is empty for a moment on the way to another number, and is left when
 * the host only looks at another app. Where what is in it then would seat
 * people who wait, who are told so and are not put back in the line, it asks
 * first, by name, and for the tasting as it is now (`lookAgain`). Whom the host
 * said yes to goes along: the server seats nobody else by it, also when it gets
 * there late. Where nobody is left to ask about, the number seats nobody any more
 * and is saved, unless the seats themselves are another number by then, set on
 * another screen. Where the page is put away with it, nobody said yes.
 */
export function SeatsSetting({ tasting, act, lookAgain }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const field = useSavedField({
    name: 'seats',
    stored: tasting.seats ? String(tasting.seats) : '',
    save: (text, again, shown) => {
      const seats = numberIn(text);
      return act(updateTasting(apiFetch, tasting.id, { seats, shown }), again ? undefined : { seats }, { kept: true });
    },
  });
  // What the host is being asked about, { text, seats: the limit there was when it was asked }, else null, and whom it
  // seats as the tasting is now.
  const [asking, setAsking] = useState(null);
  const seated = asking ? seatedBy(tasting, numberIn(asking.text)) : [];
  const answer = (text) => {
    setAsking(null);
    field.leave(text, { seated: seated.map((taster) => taster.id) });
  };
  const leave = ({ ask = true } = {}) => {
    const typed = field.text.trim();
    const seats = /^\d+$/.test(typed) ? Number(typed) : 0;
    const text = !typed || (seats >= 1 && seats <= LIMITS.tasters) ? String(seats || '') : undefined;
    if (text === undefined || !field.isNew(text) || !seatedBy(tasting, numberIn(text)).length) {
      field.leave(text, { seated: [] });
    } else if (ask) {
      setAsking({ text, seats: tasting.seats });
      if (lookAgain) lookAgain();
    }
  };
  useWhenGone(() => leave({ ask: false }));
  // Nobody is left to ask about: they have a seat by now, or are gone.
  const settled = asking !== null && !seated.length;
  const settle = useRef(null);
  settle.current = () => answer(asking.seats === tasting.seats ? asking.text : undefined);
  useEffect(() => { if (settled) settle.current(); }, [settled]);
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
          onBlur={() => leave()}
          onKeyDown={leaveOnEnter}
          autoComplete="off"
        />
      </label>
      {tasting.seats && <p className="tasting-seats-taken" role="status">{seatsTakenText(t, tasting)}</p>}
      {field.waiting && <SaveState state="waiting" />}
      <p className="help-text">{t('tastings.seats.help', 'Empty means no limit. When every seat is taken, the next people wait in line. A seat that comes free passes to the first of them by itself until the scoring begins, and by your hand after that.')}</p>
      {seated.length > 0 && (
        <ConfirmModal
          title={t('tastings.seats.waitingList', 'Waiting list')}
          message={<span className="tasting-confirm-line">{seated.map((taster) => nameOf(t, taster)).join(', ')}</span>}
          confirmLabel={t('tastings.seats.give', 'Give a seat')}
          confirmClass="btn btn-primary btn-small"
          onConfirm={() => answer(asking.text)}
          onCancel={() => answer()}
        />
      )}
    </div>
  );
}
SeatsSetting.propTypes = { tasting: PropTypes.object.isRequired, act: PropTypes.func.isRequired, lookAgain: PropTypes.func };

const nameOf = (t, taster) => taster.name || t('tastings.people.formerMember', 'Former member');

/**
 * Who still waits for a seat, for a question about a step that leaves no wine
 * hidden: it takes them off the list and nobody tells them, so the host reads
 * their names while they can still give a seat.
 */
export function WaitingAtTheEnd({ tasting }) {
  const { t } = useTranslation();
  const waiting = waitingIn(tasting);
  if (!waiting.length) return null;
  return <span className="tasting-confirm-line">{`${t('tastings.seats.waitingList', 'Waiting list')}: ${waiting.map((taster) => nameOf(t, taster)).join(', ')}`}</span>;
}
WaitingAtTheEnd.propTypes = { tasting: PropTypes.object.isRequired };

/**
 * Who waits for a seat, the first in line first, for the host: they can give
 * one to anybody in it, first or not, for as long as people come and go, and
 * take somebody off it. One tap at a time: the line moves up with each answer.
 */
export function WaitingList({ tasting, act, onRemove }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const { busy, change } = useOneChange(act);
  const waiting = waitingIn(tasting);
  if (!waiting.length) return null;
  const give = t('tastings.seats.give', 'Give a seat');
  return (
    <div className="tasting-waiting">
      <h3>{t('tastings.seats.waitingList', 'Waiting list')}</h3>
      <ol className="tasting-people-list">
        {waiting.map((taster) => {
          const name = nameOf(t, taster);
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
