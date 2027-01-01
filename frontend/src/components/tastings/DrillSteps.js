import { useEffect, useId, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import WineFacts from './WineFacts';
import { GridLine } from './GridInput';
import { moveBetweenSteps, stepProps } from './LevelInput';
import { GRID_TEXTS, LEVEL_STEPS, gridFieldText, gridFieldsOf, gridStepText, flavoursText, guessFieldText, isPlaced, lineupOf } from '../../config/tastings';
import '../../pages/tastings/TastingGrid.css';

// Long enough to see which step was tapped, and to tap another one.
const MOVE_ON_MS = 250;

const isGuessed = (guess, field) => {
  if (!guess) return false;
  if (field === 'grape') return (guess.grapes || []).length > 0;
  return (guess[field] ?? '') !== '';
};

/**
 * One glass, one field at a time, in the fixed order: the grid, then the flavours
 * where they are named (`flavours`, the control for them), then each thing that is
 * guessed at this glass (`asked`), then a last card with what the table shows for a score and a
 * note (`children`, called `lastName`). A level that is tapped moves on by
 * itself; anything else waits for "Next", which also passes over a field that is
 * left empty. A glass opens at the first field still empty; which card is shown
 * is this screen's alone and is kept nowhere.
 *
 * `onGrid` and `onGuess` hear what was entered, `onLeave` that a field was left,
 * and `onNextWine` leads to the next glass; the last one has none. `led` says
 * that this glass was come to that way, from a button that is gone: the focus
 * goes to its first card, and `glassName`, the id of what names the glass, says
 * with the card's name which one it is.
 */
export default function DrillSteps({ tasting, asked, entry, vocabulary, flavours = null, onGrid, onGuess, onLeave, onNextWine = null, led = false, glassName, lastName, lastDone, children }) {
  const { t } = useTranslation();
  const nameId = useId();
  const steps = [
    ...gridFieldsOf(tasting).map((field) => ({ key: `grid.${field}`, field, grid: true, name: gridFieldText(t, field), done: isPlaced(entry.grid, field) })),
    ...(flavours ? [{ key: 'flavours', flavours: true, name: flavoursText(t), done: entry.flavours.length > 0 }] : []),
    ...asked.map((field) => ({ key: `guess.${field}`, field, name: `${t('tastings.guess.yours', 'Your guess')}: ${guessFieldText(t, field)}`, done: isGuessed(entry.guess, field) })),
    { key: 'last', name: lastName, done: lastDone },
  ];
  // The card the taster is on, from when they touch one. Until then it is the
  // first with nothing in it, also when what this phone still holds of the glass
  // comes in after the page (hooks/useTastingEntries). It goes by its key, since the
  // cards of the guess can leave from under them (config/tastings guessedAt).
  const [touched, setTouched] = useState(null);
  const empty = steps.findIndex((step) => !step.done);
  const kept = steps.findIndex((step) => step.key === touched);
  const at = kept !== -1 ? kept : empty === -1 ? steps.length - 1 : empty;
  const now = steps[at];
  const stay = () => setTouched(now.key);
  const card = useRef(null);
  const name = useRef(null);
  const timer = useRef(null);
  // Somebody went to this card, it did not just come up with the glass.
  const went = useRef(led);
  useEffect(() => () => clearTimeout(timer.current), []);
  // The button that led here has left the page: without this the focus would be nowhere.
  useEffect(() => { if (went.current) name.current.focus({ preventScroll: true }); }, [now.key]);

  const go = (to) => {
    clearTimeout(timer.current);
    // What is being typed in belongs to the card it stands on: leaving that hands it on first.
    const typingIn = document.activeElement;
    if (typingIn && card.current.contains(typingIn)) typingIn.blur();
    onLeave();
    went.current = true;
    setTouched(steps[to].key);
  };
  const choose = (field, step) => {
    clearTimeout(timer.current);
    stay();
    onGrid({ [field]: step });
    if (step !== null) timer.current = setTimeout(() => go(at + 1), MOVE_ON_MS);
  };

  const last = at === steps.length - 1;
  const value = now.grid ? entry.grid?.[now.field] : null;
  return (
    <div className="tasting-grid-drill">
      <ol className="tasting-grid-dots">
        {steps.map((step, i) => (
          <li key={step.key}>
            <button
              type="button"
              className={`tasting-grid-dot${step.done ? ' tasting-grid-dot--done' : ''}${i === at ? ' tasting-grid-dot--current' : ''}`}
              onClick={() => go(i)}
              aria-label={step.name}
              aria-current={i === at ? 'step' : undefined}
            />
          </li>
        ))}
      </ol>
      <div className="tasting-grid-card" key={now.key} ref={card} onFocus={stay} onChange={stay} onClick={stay}>
        <h3 id={nameId} ref={name} tabIndex={-1} aria-describedby={glassName}>{now.name}</h3>
        {now.grid && GRID_TEXTS.includes(now.field) && (
          <GridLine field={now.field} value={value} onChange={(text) => onGrid({ [now.field]: text })} onLeave={onLeave} named />
        )}
        {now.grid && !GRID_TEXTS.includes(now.field) && (
          <div className="tasting-grid-list" role="radiogroup" aria-labelledby={nameId} onKeyDown={moveBetweenSteps}>
            {LEVEL_STEPS.map((step) => (
              <button
                key={step}
                className={`tasting-grid-choice${step === value ? ' tasting-grid-choice--on' : ''}`}
                {...stepProps(t, { field: now.field, step, value, onChange: (chosen) => choose(now.field, chosen) })}
              >
                {step} · {gridStepText(t, now.field, step)}
              </button>
            ))}
          </div>
        )}
        {now.flavours && flavours}
        {!now.grid && !now.flavours && !last && (
          <WineFacts fields={[now.field]} value={entry.guess} onChange={onGuess} vocabulary={vocabulary} lineup={lineupOf(tasting)} currency={tasting.currency} />
        )}
        {last && children}
      </div>
      <div className="tasting-grid-footer">
        <button type="button" className="btn btn-secondary" disabled={at === 0} onClick={() => go(at - 1)}>{t('common.back', 'Back')}</button>
        {!last && <button type="button" className="btn btn-primary" onClick={() => go(at + 1)}>{t('common.next', 'Next')}</button>}
        {last && onNextWine && <button type="button" className="btn btn-primary" onClick={onNextWine}>{t('tastings.table.next', 'Next wine')}</button>}
      </div>
    </div>
  );
}

DrillSteps.propTypes = {
  tasting: PropTypes.object.isRequired,
  asked: PropTypes.arrayOf(PropTypes.string).isRequired,
  entry: PropTypes.object.isRequired,
  vocabulary: PropTypes.object,
  flavours: PropTypes.node,
  onGrid: PropTypes.func.isRequired,
  onGuess: PropTypes.func.isRequired,
  onLeave: PropTypes.func.isRequired,
  onNextWine: PropTypes.func,
  led: PropTypes.bool,
  glassName: PropTypes.string,
  lastName: PropTypes.string.isRequired,
  lastDone: PropTypes.bool,
  children: PropTypes.node,
};
