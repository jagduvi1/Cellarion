import { useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { scoreText } from './ScoreInput';
import { useAuth } from '../../contexts/AuthContext';
import { addPaperTasters } from '../../api/tastings';
import { SCALE_META, isValidRating } from '../../utils/ratingUtils';
import { LIMITS } from '../../config/tastings';

/** A typed score as the number to store (as exact as its scale), null for an empty field, undefined for no score at all. */
function scoreOf(text, scale) {
  const raw = text.trim().replace(',', '.');
  if (!raw) return null;
  const typed = Number(raw);
  if (!isValidRating(typed, scale)) return undefined;
  return Number(typed.toFixed((String(SCALE_META[scale].step).split('.')[1] || '').length));
}

/**
 * One score off a sheet, saved when the host leaves the field. What was typed
 * stays in the field until the server has it: a value that is no score, or
 * one that could not be sent, is marked and goes nowhere by itself; leaving
 * the field once more tries again.
 */
function PaperScore({ value, scale, label, onSave, onMisfit }) {
  // What is typed here and not stored yet; null shows what the server has.
  const [typed, setTyped] = useState(null);
  const [unsaved, setUnsaved] = useState(false);
  // One send at a time, in the order they were typed; `sent` is the newest
  // value on its way, which is what the server is about to hold.
  const queue = useRef(Promise.resolve());
  const sent = useRef(undefined);

  const commit = async () => {
    if (typed === null) return;
    const score = scoreOf(typed, scale);
    if (score === undefined) {
      setUnsaved(true);
      onMisfit(scale);
      return;
    }
    if (score === (sent.current !== undefined ? sent.current : value)) {
      if (sent.current === undefined) setTyped(null);
      return;
    }
    sent.current = score;
    const saving = queue.current.then(() => onSave(score));
    queue.current = saving;
    const saved = await saving;
    // Typed again meanwhile: that newer text is on its way itself, or still being typed.
    if (queue.current !== saving) return;
    sent.current = undefined;
    if (saved) setTyped((now) => (now === typed ? null : now));
    else setUnsaved(true);
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      className="input tasting-paper-score"
      value={typed ?? scoreText(value, scale)}
      onChange={(e) => { setTyped(e.target.value); setUnsaved(false); onMisfit(null); }}
      onFocus={(e) => e.target.select()}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }}
      autoComplete="off"
      aria-label={label}
      aria-invalid={unsaved || undefined}
    />
  );
}
PaperScore.propTypes = {
  value: PropTypes.number,
  scale: PropTypes.string.isRequired,
  label: PropTypes.string.isRequired,
  onSave: PropTypes.func.isRequired,
  onMisfit: PropTypes.func.isRequired,
};

/**
 * People without a phone, for the host of a running tasting: add them by
 * name, then type in the scores off their sheets, a row for each and a column
 * for each glass, until the wine is revealed. They score on the tasting's
 * scale, which is the one the sheet asks for.
 *
 * `saveEntry(tasterId, letter, fields)` resolves to the answer, or to null
 * when it was not saved (the page says why).
 */
export default function PaperPanel({ tasting, act, saveEntry }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  // The scale a typed value did not fit, for as long as that is the last thing typed.
  const [misfit, setMisfit] = useState(null);
  const onPaper = tasting.tasters.filter((taster) => taster.paper);
  const glasses = tasting.glasses || [];

  const add = async (e) => {
    e.preventDefault();
    if (!name.trim() || adding) return;
    setAdding(true);
    const body = await act(addPaperTasters(apiFetch, tasting.id, [name]));
    setAdding(false);
    // The next name may have been started while this one was on its way.
    if (body) setName((now) => (now === name ? '' : now));
  };

  const cell = (taster, glass) => {
    const entry = (glass.revealed ? glass.scores : glass.paper || []).find((one) => String(one.taster) === String(taster.id));
    const score = entry ? entry.score : null;
    // A score entered on another scale (an assistant can, where each taster chooses) is shown and corrected on its own.
    const scale = score !== null ? entry.scale : tasting.scale;
    const unit = scale !== tasting.scale && <span className="tasting-paper-unit">{SCALE_META[scale].suffix}</span>;
    if (glass.revealed) return <>{scoreText(score, scale) || '–'}{unit}</>;
    return (
      <>
        <PaperScore
          value={score}
          scale={scale}
          label={t('tastings.paper.cell', { name: taster.name, letter: glass.letter, defaultValue: '{{name}}, wine {{letter}}' })}
          onSave={(next) => saveEntry(taster.id, glass.letter, { score: next, ...(tasting.ownScale ? { scale } : {}) })}
          onMisfit={setMisfit}
        />
        {unit}
      </>
    );
  };

  return (
    <div className="tasting-card">
      <h2>{t('tastings.paper.title', 'People without a phone')}</h2>
      <p className="help-text">{t('tastings.paper.help', 'Add them by name, print a scoring sheet for each, and type in their scores before you reveal the wine. They count as guests: their names and scores are deleted 30 days after the tasting closes.')}</p>

      {onPaper.length > 0 && glasses.length > 0 && (
        <div className="tasting-paper-scroll">
          <table className="tasting-paper">
            <thead>
              <tr>
                <td />
                {glasses.map((g) => <th key={g.letter} scope="col">{g.letter}</th>)}
              </tr>
            </thead>
            <tbody>
              {onPaper.map((taster) => (
                <tr key={taster.id}>
                  <th scope="row">{taster.name}</th>
                  {glasses.map((g) => <td key={g.letter}>{cell(taster, g)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {misfit && (
        <p className="alert alert-warning" role="alert">
          {t('errors.codes.tasting_score_invalid', { scale: misfit, defaultValue: 'That score does not fit the {{scale}}-point scale.' })}
        </p>
      )}

      <form className="tasting-paper-add" onSubmit={add}>
        <label>
          <span>{t('common.name', 'Name')}</span>
          <input className="input" type="text" value={name} maxLength={LIMITS.guestName} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </label>
        <button type="submit" className="btn btn-secondary" disabled={adding || !name.trim()}>{t('tastings.paper.add', 'Add')}</button>
      </form>
    </div>
  );
}

PaperPanel.propTypes = {
  tasting: PropTypes.object.isRequired,
  act: PropTypes.func.isRequired,
  saveEntry: PropTypes.func,
};
