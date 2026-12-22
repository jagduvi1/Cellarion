import { useEffect, useRef, useState } from 'react';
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

const ANSWER_KEYS = ['grapes', 'country', 'region', 'appellation', 'vintage', 'producer', 'price'];
const SEND_AFTER_MS = 900;
// Two values of an answer field are the same when the server would store them the same: text is stored trimmed.
const asStored = (value) => (typeof value === 'string' ? value.trim() : value ?? null);
const sameFact = (a, b) => JSON.stringify(asStored(a)) === JSON.stringify(asStored(b));

/**
 * What one wine is, for the guessing: what the registry and the bottle gave
 * it, for the host to check and to fill in. It says which of the fields the
 * tasters are asked about still have no answer.
 *
 * The answer is edited here and sent a moment after the host stops typing,
 * or at once when they leave a field: one request at a time, only the
 * fields that changed. While the host is in the form it shows what they
 * typed; once they have left it, it follows the tasting again.
 */
function WineAnswer({ tasting, row, asked, act, vocabulary }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  // The answer as it is being edited here, or null when nothing is.
  const [draft, setDraft] = useState(null);
  const box = useRef(null);
  const timer = useRef(null);
  const sending = useRef(false);
  const again = useRef(false);
  // What the server took of this draft, until the tasting on screen says so itself.
  const taken = useRef({});
  const now = useRef({});
  now.current = { draft, answer: row.answer };
  useEffect(() => { taken.current = {}; }, [row.answer]);

  // `staysIn`: the focus is moving to another field of this form.
  const send = async (staysIn = false) => {
    clearTimeout(timer.current);
    if (sending.current) { again.current = true; return; }
    sending.current = true;
    let mine = null;
    let waited = false;
    try {
      do {
        again.current = false;
        mine = now.current.draft;
        if (!mine) break;
        const has = { ...now.current.answer, ...taken.current };
        const changed = Object.fromEntries(ANSWER_KEYS.filter((key) => !sameFact(mine[key], has[key])).map((key) => [key, mine[key]]));
        if (Object.keys(changed).length) {
          waited = true;
          if (await act(setTastingWineAnswer(apiFetch, tasting.id, row.id, changed))) taken.current = { ...taken.current, ...changed };
        }
      } while (again.current);
    } finally {
      sending.current = false;
    }
    // Nothing newer was typed and nobody is in the form: show the wine's own answer again.
    const typingHere = (box.current && box.current.contains(document.activeElement)) || (staysIn && !waited);
    if (!typingHere) setDraft((held) => (held === mine ? null : held));
  };
  const sendNow = useRef(send);
  sendNow.current = send;
  // What was typed last is still sent when the form goes off screen.
  useEffect(() => () => { sendNow.current(); }, []);

  const edit = (next) => {
    setDraft(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { sendNow.current(); }, SEND_AFTER_MS);
  };
  const shown = draft || row.answer;
  const missing = asked.filter((field) => !hasAnswer(shown, field));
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
      <div ref={box} onBlur={(e) => { sendNow.current(e.currentTarget.contains(e.relatedTarget)); }}>
        <WineFacts fields={asked} value={shown} onChange={edit} vocabulary={vocabulary} currency={tasting.currency} maxGrapes={12} />
      </div>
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
 * bottle can still be added, and a wine nobody has scored taken out, except
 * in a double-blind one, where the server lets no wine go once the letters
 * are dealt (which wine could go would tell the host what is in a glass).
 *
 * A wine comes from the host's cellar, from the registry, or is typed in.
 * `act(call)` runs a request and shows the tasting its answer carried. One
 * change to the flight is on its way at a time: until it is answered the
 * buttons that would cross it are off.
 */
export default function FlightEditor({ tasting, act, vocabulary }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [pick, setPick] = useState(EMPTY_PICK);
  const [pickerKey, setPickerKey] = useState(0);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  // The same, for two taps that arrive before the page has drawn the first.
  const onItsWay = useRef(false);
  const rows = tasting.flight || [];
  const planned = tasting.can.arrange;
  const canRemove = tasting.can.addWines && !(tasting.status === 'running' && tasting.keyHolder !== 'host');
  const lastFlight = rows.length ? Math.max(...rows.map((r) => r.flight)) : 1;
  const flightChoices = Array.from({ length: Math.min(LIMITS.flights, lastFlight + 1) }, (_, i) => i + 1);
  const full = rows.length >= LIMITS.wines;
  // "Which wine of the line-up" has no answer to set: the wine is the answer.
  const asked = tasting.guessFields.map((f) => f.field).filter((field) => field !== 'wine');

  // Run one change to the flight; a second one asked for meanwhile is not sent.
  // `request()` → the call's promise, started only when it may go.
  const change = async (request) => {
    if (onItsWay.current) return null;
    onItsWay.current = true;
    setBusy(true);
    try {
      return await act(request());
    } finally {
      onItsWay.current = false;
      setBusy(false);
    }
  };

  const add = async (wine) => {
    setNotice('');
    const body = await change(() => addTastingWines(apiFetch, tasting.id, [{ ...wine, flight: lastFlight }]));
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

  const arrange = (next) => change(() => arrangeTastingWines(apiFetch, tasting.id, next.map((r) => ({ id: r.id, flight: r.flight }))));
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
                <select className="input" value={row.flight} disabled={busy} onChange={(e) => setFlight(i, Number(e.target.value))}>
                  {flightChoices.map((n) => <option key={n} value={n}>{t('tastings.flight.flightN', { n, defaultValue: 'Flight {{n}}' })}</option>)}
                </select>
              </label>
            )}
            {planned && (
              <>
                <button type="button" className="tasting-icon-btn" onClick={() => move(i, -1)} disabled={busy || i === 0} aria-label={t('tastings.flight.up', 'Move up')}><Icon icon={ArrowUp} /></button>
                <button type="button" className="tasting-icon-btn" onClick={() => move(i, 1)} disabled={busy || i === rows.length - 1} aria-label={t('tastings.flight.down', 'Move down')}><Icon icon={ArrowDown} /></button>
              </>
            )}
            {canRemove && !row.revealed && (
              <button type="button" className="tasting-icon-btn" disabled={busy} onClick={() => change(() => removeTastingWine(apiFetch, tasting.id, row.id))} aria-label={t('tastings.flight.remove', { wine: wineLine(row.wine), defaultValue: 'Remove {{wine}}' })}>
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
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => add({ name: pick.wineName.trim() })}>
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
