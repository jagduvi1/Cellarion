import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { formatDate } from '../../utils/appLocale';
import './ThreadSlider.css';

// A key that is held down runs over many replies; the jump waits until it is
// let go, and this long for a screen reader that sends no key up.
const AFTER_KEY_MS = 400;
// Closer to the handle than this part of the slider, "You were here" would lie under its text.
const CLEAR = 0.16;

const thisYear = (date) => new Date(date).getFullYear() === new Date().getFullYear();
const dayAndYear = (date) => formatDate(date, { day: 'numeric', month: 'short', year: 'numeric' });
const day = (date) => (thisYear(date) ? formatDate(date, { day: 'numeric', month: 'long' }) : dayAndYear(date));

/**
 * The slider beside a long thread: where the reader is, and the way to any
 * other reply. While it is dragged only its text changes, with the number, the
 * day and the writer of that reply (`describe(number)` → { date, name }, either
 * may be missing); letting go is what goes there (`onGo(number, { byKey })`). A
 * touch that the browser takes away goes nowhere.
 *
 * `read` is the last reply the reader had read when they came, where others are
 * new since; `nearest(number)` the reply the handle stops at, in a thread so
 * long that not every one is known.
 */
export default function ThreadSlider({ id, total, at, read = null, describe, nearest = (n) => n, onGo, onClose, autoFocus = false }) {
  const { t } = useTranslation();
  const track = useRef(null);
  const handle = useRef(null);
  const [moving, setMoving] = useState(null); // the number the handle is held at, or null
  const held = useRef(null);                  // { number, grip }: what the event that ends it goes by
  const afterKey = useRef(null);

  useEffect(() => { if (autoFocus) handle.current?.focus({ preventScroll: true }); }, [autoFocus]);
  useEffect(() => () => clearTimeout(afterKey.current), []);

  const number = Math.min(total, Math.max(1, moving ?? at));
  const part = (n) => (total > 1 ? (n - 1) / (total - 1) : 0);
  const percent = (n) => `${part(n) * 100}%`;
  const hold = (next) => {
    held.current = next && { ...held.current, ...next };
    setMoving(next ? held.current.number : null);
  };
  const go = (to, how) => { clearTimeout(afterKey.current); hold(null); onGo(to, how); };

  const numberAt = (y) => {
    const { top, height } = track.current.getBoundingClientRect();
    const along = height > 0 ? Math.min(1, Math.max(0, (y - top) / height)) : 0;
    return nearest(Math.round(along * (total - 1)) + 1);
  };
  const grab = (e) => {
    if (e.button > 0 || held.current?.grip !== undefined) return;
    e.preventDefault(); // no text is selected on the way
    clearTimeout(afterKey.current);
    handle.current.focus({ preventScroll: true, focusVisible: false });
    track.current.setPointerCapture?.(e.pointerId);
    // Taken by the handle, it stays under the finger where it was taken.
    const box = handle.current.getBoundingClientRect();
    const byHandle = handle.current.contains(e.target);
    hold({ number: byHandle ? number : numberAt(e.clientY), grip: byHandle ? e.clientY - (box.top + box.height / 2) : 0 });
  };
  const drag = (e) => { if (held.current?.grip !== undefined) hold({ number: numberAt(e.clientY - held.current.grip) }); };
  const drop = () => {
    if (held.current?.grip === undefined) return;
    const to = held.current.number;
    if (to === at) hold(null); else go(to);
  };
  const cancel = () => hold(null);
  // Letting go can close the slider (onGo), and the click the browser makes of a
  // tap would then press what lies under it.
  const noClick = (e) => { if (e.cancelable) e.preventDefault(); };

  const press = (e) => {
    if (e.key === 'Escape' && held.current) { e.stopPropagation(); cancel(); return; }
    const step = Math.max(5, Math.round(total / 20));
    const to = {
      ArrowDown: number + 1, ArrowRight: number + 1, ArrowUp: number - 1, ArrowLeft: number - 1,
      PageDown: number + step, PageUp: number - step, Home: 1, End: total,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    hold({ number: Math.min(total, Math.max(1, to)) });
    clearTimeout(afterKey.current);
    afterKey.current = setTimeout(release, AFTER_KEY_MS);
  };
  // Also when the keyboard leaves the handle before the key is up.
  const release = () => { if (held.current && held.current.grip === undefined) go(held.current.number, { byKey: true }); };

  const { date, name } = describe(number);
  const [first, last] = [describe(1).date, describe(total).date];
  const end = (to, label, date) => (
    <button type="button" className="thread-slider__end" onClick={() => go(to)} aria-label={date ? `${label}, ${dayAndYear(date)}` : undefined}>
      {date ? dayAndYear(date) : label}
    </button>
  );
  return (
    <div className="thread-slider" id={id} onKeyDown={(e) => { if (e.key === 'Escape') onClose?.(); }}>
      {end(1, t('discussions.thread.first'), first)}
      <div
        ref={track}
        className="thread-slider__track"
        onPointerDown={grab}
        onPointerMove={drag}
        onPointerUp={drop}
        onPointerCancel={cancel}
        onTouchEnd={noClick}
      >
        <div className="thread-slider__bar" />
        {read !== null && (
          <>
            <div className="thread-slider__unread" style={{ top: percent(Math.max(1, read)) }} />
            <div className="thread-slider__here" style={{ top: percent(Math.max(1, read)) }}>
              {Math.abs(part(number) - part(Math.max(1, read))) > CLEAR && <span>{t('discussions.thread.youWereHere')}</span>}
            </div>
          </>
        )}
        <div
          ref={handle}
          className="thread-slider__handle"
          style={{ top: percent(number) }}
          role="slider"
          tabIndex={0}
          aria-label={t('discussions.thread.place')}
          aria-orientation="vertical"
          aria-valuemin={1}
          aria-valuemax={total}
          aria-valuenow={number}
          aria-valuetext={[t('discussions.thread.replyOf', { number, total }), date && day(date), name].filter(Boolean).join(', ')}
          onKeyDown={press}
          onKeyUp={release}
          onBlur={release}
        >
          <span className="thread-slider__text">
            <b>{number} / {total}</b>
            {date && <small>{day(date)}</small>}
            {name && <small>{name}</small>}
          </span>
        </div>
      </div>
      {end(total, t('discussions.thread.latest'), last)}
    </div>
  );
}

ThreadSlider.propTypes = {
  id: PropTypes.string,
  total: PropTypes.number.isRequired,
  at: PropTypes.number.isRequired,
  read: PropTypes.number,
  describe: PropTypes.func.isRequired,
  nearest: PropTypes.func,
  onGo: PropTypes.func.isRequired,
  onClose: PropTypes.func,
  autoFocus: PropTypes.bool,
};
