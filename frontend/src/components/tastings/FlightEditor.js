import { useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import Icon from '../Icon';
import WinePicker from '../WinePicker';
import { useAuth } from '../../contexts/AuthContext';
import WineFacts from './WineFacts';
import { addTastingWines, arrangeTastingWines, removeTastingWine, setTastingWineAnswer } from '../../api/tastings';
import { LIMITS, guessFieldText, wineLine } from '../../config/tastings';

const EMPTY_PICK = { bottle: null, wine: null, wineName: '', vintage: '' };

const hasAnswer = (answer, field) => {
  if (field === 'grape') return answer.grapes.length > 0;
  if (field === 'price') return answer.price !== null;
  return Boolean(answer[field]);
};

/**
 * What one wine is, for the guessing: what the registry and the bottle gave
 * it, for the host to check and to fill in. It says which of the fields the
 * tasters are asked about still have no answer. A change is sent as it is
 * made, only the field that changed.
 */
function WineAnswer({ tasting, row, asked, act, vocabulary }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const missing = asked.filter((field) => !hasAnswer(row.answer, field));
  const save = (next) => {
    const changed = {};
    for (const key of ['grapes', 'country', 'region', 'appellation', 'vintage', 'producer', 'price']) {
      if (JSON.stringify(next[key] ?? null) !== JSON.stringify(row.answer[key] ?? null)) changed[key] = next[key];
    }
    if (!Object.keys(changed).length) return;
    const flight = tasting.flight.map((r) => (r.id === row.id ? { ...r, answer: { ...r.answer, ...changed } } : r));
    act(setTastingWineAnswer(apiFetch, tasting.id, row.id, changed), { flight });
  };
  return (
    <details className="tasting-answer">
      <summary>
        {t('tastings.guess.answer', 'The answer')}
        {missing.length > 0 && (
          <span className="tasting-answer-missing">
            {t('tastings.guess.missing', { fields: missing.map((field) => guessFieldText(t, field)).join(', '), defaultValue: 'Missing: {{fields}}' })}
          </span>
        )}
      </summary>
      <WineFacts fields={asked} value={row.answer} onChange={save} vocabulary={vocabulary} currency={tasting.currency} maxGrapes={12} />
    </details>
  );
}
WineAnswer.propTypes = {
  tasting: PropTypes.object.isRequired, row: PropTypes.object.isRequired, asked: PropTypes.array.isRequired,
  act: PropTypes.func.isRequired, vocabulary: PropTypes.object,
};

/**
 * The host's flight: the wines in pouring order (the order the bags are
 * numbered in), each in its flight. Before the start the host adds, removes,
 * reorders and moves wines between flights; in a running tasting a late
 * bottle can still be added, and a wine nobody has scored taken out.
 *
 * A wine comes from the host's cellar, from the registry, or is typed in.
 * `act(call)` runs a request and shows the tasting its answer carried.
 */
export default function FlightEditor({ tasting, act, vocabulary }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [pick, setPick] = useState(EMPTY_PICK);
  const [pickerKey, setPickerKey] = useState(0);
  const [notice, setNotice] = useState('');
  const rows = tasting.flight || [];
  const planned = tasting.can.arrange;
  const lastFlight = rows.length ? Math.max(...rows.map((r) => r.flight)) : 1;
  const flightChoices = Array.from({ length: Math.min(LIMITS.flights, lastFlight + 1) }, (_, i) => i + 1);
  const full = rows.length >= LIMITS.wines;
  // "Which wine of the line-up" has no answer to set: the wine is the answer.
  const asked = tasting.guessFields.map((f) => f.field).filter((field) => field !== 'wine');

  const add = async (wine) => {
    setNotice('');
    const body = await act(addTastingWines(apiFetch, tasting.id, [{ ...wine, flight: lastFlight }]));
    if (!body) return;
    if (body.skipped && body.skipped.length) {
      setNotice(body.skipped[0].reason === 'already_in_flight'
        ? t('tastings.flight.alreadyIn', 'That bottle is already in the flight.')
        : t('tastings.flight.notFound', 'That wine could not be added.'));
    }
    setPick(EMPTY_PICK);
    // WinePicker copies its value into its own state when it mounts: a new key empties it.
    setPickerKey((k) => k + 1);
  };

  // A bottle or a registry wine is added the moment it is picked; typed text waits for the button.
  const onPick = (next) => {
    setPick(next);
    if (next.bottle) add({ bottleId: next.bottle });
    else if (next.wine) add({ wineId: next.wine });
  };

  const arrange = (next) => act(arrangeTastingWines(apiFetch, tasting.id, next.map((r) => ({ id: r.id, flight: r.flight }))));
  const move = (i, by) => {
    const next = rows.slice();
    [next[i], next[i + by]] = [next[i + by], next[i]];
    arrange(next);
  };
  const setFlight = (i, flight) => arrange(rows.map((r, at) => (at === i ? { ...r, flight } : r)));

  return (
    <div className="tasting-flight">
      {rows.length === 0 && <p className="empty-state">{t('tastings.flight.empty', 'No wines yet. Add the first one below.')}</p>}
      <ol className="tasting-flight-rows">
        {rows.map((row, i) => (
          <li key={row.id} className="tasting-flight-row">
            <span className="tasting-flight-bag">{row.letter || row.bag}</span>
            <span className="tasting-flight-wine">{wineLine(row.wine) || t('common.unknownWine', 'Unknown wine')}</span>
            <span className="tasting-flight-controls">
            {planned && (
              <label className="tasting-flight-flight">
                <span className="tasting-sr">{t('tastings.flight.flightOf', { wine: wineLine(row.wine), defaultValue: 'Flight of {{wine}}' })}</span>
                <select className="input" value={row.flight} onChange={(e) => setFlight(i, Number(e.target.value))}>
                  {flightChoices.map((n) => <option key={n} value={n}>{t('tastings.flight.flightN', { n, defaultValue: 'Flight {{n}}' })}</option>)}
                </select>
              </label>
            )}
            {planned && (
              <>
                <button type="button" className="tasting-icon-btn" onClick={() => move(i, -1)} disabled={i === 0} aria-label={t('tastings.flight.up', 'Move up')}><Icon icon={ArrowUp} /></button>
                <button type="button" className="tasting-icon-btn" onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label={t('tastings.flight.down', 'Move down')}><Icon icon={ArrowDown} /></button>
              </>
            )}
            {tasting.can.addWines && !row.revealed && (
              <button type="button" className="tasting-icon-btn" onClick={() => act(removeTastingWine(apiFetch, tasting.id, row.id))} aria-label={t('tastings.flight.remove', { wine: wineLine(row.wine), defaultValue: 'Remove {{wine}}' })}>
                <Icon icon={X} />
              </button>
            )}
            </span>
            {asked.length > 0 && !row.revealed && <WineAnswer tasting={tasting} row={row} asked={asked} act={act} vocabulary={vocabulary} />}
          </li>
        ))}
      </ol>

      {tasting.can.addWines && !full && (
        <div className="tasting-flight-add">
          <WinePicker key={pickerKey} value={pick} onChange={onPick} smartSearch={false} placeholder={t('tastings.flight.search', 'Search your cellar or the registry, or type a wine')} />
          {pick.wineName.trim() && !pick.bottle && !pick.wine && (
            <button type="button" className="btn btn-secondary" onClick={() => add({ name: pick.wineName.trim() })}>
              {t('tastings.flight.addTyped', { name: pick.wineName.trim(), defaultValue: 'Add “{{name}}” as typed' })}
            </button>
          )}
        </div>
      )}
      {notice && <p className="help-text" role="status">{notice}</p>}
    </div>
  );
}

FlightEditor.propTypes = {
  tasting: PropTypes.object.isRequired,
  act: PropTypes.func.isRequired,
  vocabulary: PropTypes.object,
};
