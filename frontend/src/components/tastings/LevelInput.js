import { useId } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { LEVEL_STEPS, gridFieldText, gridStepText } from '../../config/tastings';
import '../../pages/tastings/TastingGrid.css';

/**
 * The arrow keys go from one step of a level to the next, and round. They move
 * the focus and choose nothing: a step passed on the way is no answer, and
 * where a choice moves on by itself (DrillSteps) it would be taken for one.
 */
export function moveBetweenSteps(e) {
  const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  if (!by) return;
  e.preventDefault();
  const steps = [...e.currentTarget.querySelectorAll('[role="radio"]')];
  steps[(steps.indexOf(document.activeElement) + by + steps.length) % steps.length].focus();
}

/** What every step of a level is, whatever it looks like: one tap chooses it, and one more takes it away again. */
export const stepProps = (t, { field, step, value, onChange }) => ({
  type: 'button',
  role: 'radio',
  'aria-checked': step === value,
  'aria-label': `${step} ${gridStepText(t, field, step)}`,
  // One of them is reached with Tab: the one chosen, or the first.
  tabIndex: step === (value || 1) ? 0 : -1,
  onClick: () => onChange(step === value ? null : step),
});

/**
 * One level of the tasting grid, entered with one tap: five steps side by side,
 * with the words of the two ends under them and the word of the chosen one
 * beside the field's name. Nothing is chosen until somebody taps.
 *
 * `band` is a range of steps to mark, { from, to }, for the host, who sees what
 * the wine's profile says before they set a step of their own (GridReference).
 */
export default function LevelInput({ field, value, onChange, band = null }) {
  const { t } = useTranslation();
  const nameId = useId();
  const known = (step) => Boolean(band) && step >= band.from && step <= band.to;
  return (
    <div className="tasting-grid-level">
      <p className="tasting-grid-level-head">
        <span id={nameId}>{gridFieldText(t, field)}</span>
        <span className="tasting-grid-level-word">{value ? gridStepText(t, field, value) : '–'}</span>
      </p>
      <div className="tasting-grid-steps" role="radiogroup" aria-labelledby={nameId} onKeyDown={moveBetweenSteps}>
        {LEVEL_STEPS.map((step) => (
          <button
            key={step}
            className={`tasting-grid-step${step === value ? ' tasting-grid-step--on' : ''}${known(step) ? ' tasting-grid-step--known' : ''}`}
            {...stepProps(t, { field, step, value, onChange })}
          >
            {step}
            {(step === 1 || step === 5) && <span className="tasting-grid-step-end">{gridStepText(t, field, step)}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

LevelInput.propTypes = {
  field: PropTypes.string.isRequired,
  value: PropTypes.number,
  onChange: PropTypes.func.isRequired,
  band: PropTypes.shape({ from: PropTypes.number.isRequired, to: PropTypes.number.isRequired }),
};
