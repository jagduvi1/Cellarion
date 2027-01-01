import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Minus, Plus } from 'lucide-react';
import Icon from '../Icon';
import { leaveOnEnter } from './leaveOnEnter';
import { SCALE_META, isValidRating } from '../../utils/ratingUtils';
import { formatNumber } from '../../utils/appLocale';
import { SCORE_STEP } from '../../config/tastings';

const decimalsOf = (step) => (String(step).split('.')[1] || '').length;
const snap = (value, step) => Number((Math.round(value / step) * step).toFixed(4));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** A score as the app's language writes numbers ("17,5"), for display and for the field. */
export function scoreText(value, scale) {
  if (value === null || value === undefined) return '';
  const digits = decimalsOf(SCALE_META[scale]?.step ?? 1);
  return formatNumber(value, { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

/**
 * A score, entered in seconds with one thumb: drag the slider, nudge with −
 * and +, or tap the number and type. Nothing is chosen until the taster
 * touches it — an untouched slider is not a score.
 *
 * A browser moves the slider to a finger the moment it lands on it, before it
 * knows whether the finger will scroll the page. So what a finger does there is
 * shown at once, and is the score when the finger is lifted; where the page took
 * the touch to scroll, nobody is told of it and the score is what it was.
 *
 * The number is drawn large as text and becomes a field only while it is
 * being typed: on a phone every text field is held at the size that stops
 * the browser zooming in, which is too small to read back across a table.
 */
export default function ScoreInput({ value, scale, onChange, disabled = false }) {
  const { t } = useTranslation();
  const meta = SCALE_META[scale] || SCALE_META['100'];
  const step = SCORE_STEP[scale] || 1;
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState('');
  // What the field held when it opened: leaving it untouched changes nothing.
  const opened = useRef('');
  const field = useRef(null);
  // A finger on the slider: 'down', or 'scrolls' from when the page took it until it is lifted; null for none.
  const finger = useRef(null);
  // Where the finger has the slider: the ref for the event that ends it, the state to draw it.
  const held = useRef(null);
  const [dragged, setDragged] = useState(null);

  useEffect(() => { if (typing && field.current) { field.current.focus(); field.current.select(); } }, [typing]);

  const fit = (next) => clamp(snap(next, step), meta.min, meta.max);
  const set = (next) => onChange(fit(next));
  // The first nudge of an untouched score starts in the upper middle of the
  // scale, where most wines at a tasting land, not at its floor.
  const start = snap(meta.min + (meta.max - meta.min) * 0.7, step);
  const shown = dragged ?? value;
  const empty = shown === null || shown === undefined;
  const nudge = (by) => set(empty ? start : shown + by);

  const hold = (next) => { held.current = next; setDragged(next); };
  const slide = (next) => {
    if (finger.current === 'down') hold(fit(next));
    else if (!finger.current) set(next);
  };
  const lift = () => {
    finger.current = null;
    if (held.current === null) return;
    onChange(held.current);
    hold(null);
  };

  const open = () => {
    opened.current = scoreText(value, scale);
    setText(opened.current);
    setTyping(true);
  };
  const commit = () => {
    setTyping(false);
    if (text === opened.current) return;
    const raw = text.trim().replace(',', '.');
    if (!raw) { if (!empty) onChange(null); return; }
    const typed = Number(raw);
    // What was typed is kept as typed where the scale allows it (16.3 on a
    // 20-point scale); a value off the scale is not a score at all.
    if (isValidRating(typed, scale)) onChange(Number(typed.toFixed(decimalsOf(meta.step))));
  };

  return (
    <div className={`tasting-score${empty ? ' tasting-score--empty' : ''}`}>
      <div className="tasting-score-row">
        <button type="button" className="tasting-score-nudge" onClick={() => nudge(-step)} disabled={disabled || (!empty && shown <= meta.min)} aria-label={t('tastings.score.lower', 'Lower')}>
          <Icon icon={Minus} size="lg" />
        </button>
        {typing ? (
          <input
            ref={field}
            type="text"
            inputMode="decimal"
            className="input tasting-score-field"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={leaveOnEnter}
            autoComplete="off"
            aria-label={t('tastings.score.label', 'Your score')}
          />
        ) : (
          <button
            type="button"
            className="tasting-score-value"
            disabled={disabled}
            onClick={open}
            // The name says the score the button shows, then what tapping it does.
            aria-label={empty
              ? t('tastings.score.type', 'Type a score')
              : `${scoreText(shown, scale)} ${meta.suffix}. ${t('tastings.score.type', 'Type a score')}`}
          >
            <span className="tasting-score-number">{empty ? '–' : scoreText(shown, scale)}</span>
            <span className="tasting-score-suffix">{meta.suffix}</span>
          </button>
        )}
        <button type="button" className="tasting-score-nudge" onClick={() => nudge(step)} disabled={disabled || (!empty && shown >= meta.max)} aria-label={t('tastings.score.higher', 'Higher')}>
          <Icon icon={Plus} size="lg" />
        </button>
      </div>
      <input
        type="range"
        className="tasting-score-slider"
        min={meta.min}
        max={meta.max}
        step={step}
        value={empty ? start : shown}
        disabled={disabled}
        onChange={(e) => slide(Number(e.target.value))}
        // A mouse never scrolls by pressing, so it sets the score as it goes.
        // Anything else is kept on the slider until it is lifted: a browser does
        // that for a finger, and a pen lifted beside the slider would not be heard.
        onPointerDown={(e) => {
          finger.current = e.pointerType === 'mouse' ? null : 'down';
          if (finger.current) e.currentTarget.setPointerCapture?.(e.pointerId);
        }}
        onPointerCancel={() => { if (finger.current) finger.current = 'scrolls'; hold(null); }}
        onPointerUp={lift}
        // A touch the page took has no pointer up, only these.
        onTouchEnd={lift}
        onTouchCancel={() => { hold(null); finger.current = null; }}
        aria-label={t('tastings.score.label', 'Your score')}
        aria-valuetext={empty ? t('tastings.score.none', 'No score yet') : `${scoreText(shown, scale)} ${meta.suffix}`}
      />
      <div className="tasting-score-ends" aria-hidden="true">
        <span>{meta.min}</span>
        <span>{meta.max}</span>
      </div>
    </div>
  );
}

ScoreInput.propTypes = {
  value: PropTypes.number,
  scale: PropTypes.string.isRequired,
  onChange: PropTypes.func.isRequired,
  disabled: PropTypes.bool,
};
