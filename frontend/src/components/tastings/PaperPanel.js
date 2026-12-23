import { useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { CloudOff } from 'lucide-react';
import Icon from '../Icon';
import PaperSheet from './PaperSheet';
import { scoreText } from './ScoreInput';
import { useAuth } from '../../contexts/AuthContext';
import { addPaperTasters } from '../../api/tastings';
import { paperEntryIn } from '../../hooks/usePaperEntries';
import { SCALE_META } from '../../utils/ratingUtils';
import { LIMITS } from '../../config/tastings';

/**
 * One score off a sheet, saved when the host leaves the field. What was typed
 * stays in the field until the server has it, marked when it is no score on
 * the scale or could not be sent (hooks/usePaperEntries, which holds it).
 */
function PaperScore({ taster, letter, entries, label }) {
  const { score, scale } = entries.entryOf(taster.id, letter);
  const typing = entries.scoreField(taster.id, letter);
  const waiting = !typing && entries.stateOf(taster.id, letter) === 'waiting';
  return (
    <input
      type="text"
      inputMode="decimal"
      className={`input tasting-paper-score${waiting ? ' tasting-paper-score--waiting' : ''}`}
      value={typing ? typing.text : scoreText(score, scale)}
      onChange={(e) => entries.typeScore(taster.id, letter, e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={() => entries.leaveScore(taster.id, letter)}
      onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); }}
      autoComplete="off"
      aria-label={label}
      aria-invalid={waiting || Boolean(typing && typing.misfit) || undefined}
    />
  );
}
PaperScore.propTypes = {
  taster: PropTypes.object.isRequired,
  letter: PropTypes.string.isRequired,
  entries: PropTypes.object.isRequired,
  label: PropTypes.string.isRequired,
};

/**
 * People without a phone, for the host of a running tasting: add them by
 * name, then type in the scores off their sheets, a row for each and a column
 * for each glass, until the wine is revealed. A name opens the rest of that
 * sheet, the guesses and the notes (PaperSheet).
 *
 * `entries` is theirs, from hooks/usePaperEntries.
 */
export default function PaperPanel({ tasting, act, entries, vocabulary }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  // Whose sheet is open, by their id.
  const [reading, setReading] = useState(null);
  const onPaper = tasting.tasters.filter((taster) => taster.paper);
  const sheetOf = onPaper.find((taster) => taster.id === reading);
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
    // A revealed glass is the server's to tell; a hidden one is what is typed in here.
    const { score, scale } = glass.revealed ? paperEntryIn(glass, taster.id) || { score: null, scale: tasting.scale } : entries.entryOf(taster.id, glass.letter);
    // A score entered on another scale (an assistant can, where each taster chooses) is shown and corrected on its own.
    const unit = scale !== tasting.scale && <span className="tasting-paper-unit">{SCALE_META[scale].suffix}</span>;
    if (glass.revealed) return <>{scoreText(score, scale) || '–'}{unit}</>;
    return (
      <>
        <PaperScore
          taster={taster}
          letter={glass.letter}
          entries={entries}
          label={t('tastings.paper.cell', { name: taster.name, letter: glass.letter, defaultValue: '{{name}}, wine {{letter}}' })}
        />
        {unit}
      </>
    );
  };

  return (
    <div className="tasting-card">
      <h2>{t('tastings.paper.title', 'People without a phone')}</h2>
      <p className="help-text">{t('tastings.paper.help', 'Add them by name, print a scoring sheet for each, and type in their scores before you reveal the wine. Tap a name for the rest of their sheet. They count as guests: their names and scores are deleted 30 days after the tasting closes.')}</p>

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
                  <th scope="row">
                    <button type="button" className="tasting-link-btn" aria-haspopup="dialog" onClick={() => setReading(taster.id)}>{taster.name}</button>
                  </th>
                  {glasses.map((g) => <td key={g.letter}>{cell(taster, g)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {onPaper.length > 0 && entries.misfit && (
        <p className="alert alert-warning" role="alert">
          {t('errors.codes.tasting_score_invalid', { scale: entries.misfit, defaultValue: 'That score does not fit the {{scale}}-point scale.' })}
        </p>
      )}
      {onPaper.length > 0 && entries.waiting && (
        <p className="tasting-save-state tasting-save-state--waiting" role="status">
          <Icon icon={CloudOff} size="sm" /> {t('tastings.table.kept', 'Kept on this phone. It is sent as soon as there is a connection.')}
        </p>
      )}

      <form className="tasting-paper-add" onSubmit={add}>
        <label>
          <span>{t('common.name', 'Name')}</span>
          <input className="input" type="text" value={name} maxLength={LIMITS.guestName} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </label>
        <button type="submit" className="btn btn-secondary" disabled={adding || !name.trim()}>{t('tastings.paper.add', 'Add')}</button>
      </form>
      {sheetOf && <PaperSheet tasting={tasting} taster={sheetOf} entries={entries} vocabulary={vocabulary} onClose={() => setReading(null)} />}
    </div>
  );
}

PaperPanel.propTypes = {
  tasting: PropTypes.object.isRequired,
  act: PropTypes.func.isRequired,
  entries: PropTypes.object,
  vocabulary: PropTypes.object,
};
