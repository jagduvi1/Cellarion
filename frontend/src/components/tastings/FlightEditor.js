import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import Icon from '../Icon';
import ConfirmModal from '../ConfirmModal';
import { useAuth } from '../../contexts/AuthContext';
import useOneChange from '../../hooks/useOneChange';
import { useUnsentForm } from '../../hooks/useUnsentForms';
import AddWine from './AddWine';
import GridReference from './GridReference';
import SaveState from './SaveState';
import { WaitingAtTheEnd } from './TastingSeats';
import WineFacts from './WineFacts';
import { addTastingWines, arrangeTastingWines, removeTastingWine, setTastingWineAnswer } from '../../api/tastings';
import { formatPrice } from '../../utils/appLocale';
import { LIMITS, asShown, guessFieldText, isRanked, onlyShowsPrices, wineLine } from '../../config/tastings';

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
const sameCurrency = (a, b) => String(a || '').toUpperCase() === String(b || '').toUpperCase();

/**
 * What one wine is, for the guessing: what the registry and the bottle gave
 * it, for the host to check and to fill in, or for the taster who brought it
 * (YourBottle). It says which of the fields the tasters are asked about still
 * have no answer. `store(fields)` sends the fields that changed.
 *
 * The answer is edited here and sent a moment after the host stops typing,
 * or at once when they leave a field: one request at a time, only the
 * fields that changed. While the host is in the form it shows what they
 * typed; once they have left it, it follows the tasting again, with what has
 * no answer yet over it: that is kept on the phone and sent again until the
 * server has it (hooks/useUnsentForms).
 *
 * A price is judged in the tasting's currency, and the server takes one on
 * record in another (a bottle bought in it) as no answer. So does this
 * form: it says what is on record with its own currency, names the price as
 * missing, and whatever the host then types is sent, the same number too,
 * which puts it in the tasting's currency.
 *
 * A price nobody guesses is among the `asked` where the results show the
 * prices. No wine has to have one, so it is never named as missing; where it
 * is all there is to set, the closed form says the price that will be shown.
 * `priceHint` is a line under the price, for whoever has to know who reads it.
 */
export function WineAnswer({ tasting, row, asked, act, store, vocabulary, priceHint = '' }) {
  const { t } = useTranslation();
  // The answer while somebody is in the form, or null.
  const [draft, setDraft] = useState(null);
  // The same, for a send that starts in the event that made the edit, before the page has drawn it.
  const newest = useRef(null);
  const box = useRef(null);
  const timer = useRef(null);
  const unsent = useUnsentForm(`answer.${row.id}`, (fields) => act(store(fields), undefined, { kept: true }));
  const elsewhere = (row.answer.price ?? null) !== null && !sameCurrency(row.answer.currency, tasting.currency);
  // The answer as the tasting counts it, and over it what was typed here and has not got through.
  const counted = elsewhere ? { ...row.answer, price: null } : row.answer;
  const onRecord = useRef(counted);
  onRecord.current = counted;
  const hold = (next) => { newest.current = next; setDraft(next); };

  // Save what was changed: only the fields that say something else than the wine's answer does.
  const send = () => {
    clearTimeout(timer.current);
    const mine = newest.current;
    if (!mine) return;
    const has = { ...onRecord.current, ...unsent.now() };
    const changed = ANSWER_KEYS.filter((key) => !sameFact(mine[key], has[key])).map((key) => [key, mine[key]]);
    if (changed.length) unsent.put({ ...unsent.now(), ...Object.fromEntries(changed) });
  };
  const sendNow = useRef(send);
  sendNow.current = send;
  // What was typed last is still sent when the form goes off screen.
  useEffect(() => () => { sendNow.current(); }, []);

  const edit = (next) => {
    hold(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      sendNow.current();
      // Nobody is in the form: a grape that was tapped away took the focus with it.
      if (!box.current.contains(document.activeElement)) hold(null);
    }, SEND_AFTER_MS);
  };
  const onLeave = (e) => {
    sendNow.current();
    if (!e.currentTarget.contains(e.relatedTarget)) hold(null);
  };
  const shown = draft || { ...counted, ...unsent.value };
  const priceIsShown = onlyShowsPrices(tasting);
  const missing = asked.filter((field) => !hasAnswer(shown, field) && !(field === 'price' && priceIsShown));
  const amount = [formatPrice(row.answer.price), row.answer.currency].filter(Boolean).join(' ');
  const justThePrice = priceIsShown && asked.every((field) => field === 'price');
  const priceNote = !elsewhere ? ''
    : tasting.currency
      ? t('tastings.guess.priceElsewhere', { amount, currency: tasting.currency, defaultValue: 'On record as {{amount}}, which is not counted: prices here are in {{currency}}. Enter the price in {{currency}}.' })
      : t('tastings.guess.priceNoCurrency', { amount, defaultValue: 'On record as {{amount}}, which is not counted yet: say first which currency the prices are in.' });
  return (
    <details className="tasting-answer">
      <summary>
        {justThePrice ? guessFieldText(t, 'price') : t('tastings.guess.answer', 'The answer')}
        {justThePrice && amount && <span className="tasting-answer-price">{amount}</span>}
        {missing.length > 0 && (
          <span className="tasting-answer-missing">
            {t('tastings.guess.missing', { fields: missing.map((field) => guessFieldText(t, field)).join(', '), defaultValue: 'Missing: {{fields}}' })}
          </span>
        )}
      </summary>
      <div ref={box} onBlur={onLeave}>
        <WineFacts fields={asked} value={shown} onChange={edit} vocabulary={vocabulary} currency={tasting.currency} priceNote={[priceNote, priceHint].filter(Boolean).join(' ')} maxGrapes={12} />
        {unsent.waiting && <SaveState state="waiting" />}
      </div>
    </details>
  );
}
WineAnswer.propTypes = {
  tasting: PropTypes.object.isRequired, row: PropTypes.object.isRequired, asked: PropTypes.array.isRequired,
  act: PropTypes.func.isRequired, store: PropTypes.func.isRequired, vocabulary: PropTypes.object, priceHint: PropTypes.string,
};

/**
 * The host's flight: the wines in pouring order (the order the bags are
 * numbered in), each in its flight. Before the start the host adds, removes,
 * reorders and moves wines between flights; in a running tasting a late
 * bottle can still be added, and a wine nobody has entered anything for taken
 * out, except where the host does not hold the key: there the server lets no
 * wine go once the letters are dealt (which wine could go would tell the host
 * what is in a glass), so there a late bottle asks first. So it does in a
 * semi-blind tasting whoever holds the key, since it gives itself away (AddWine
 * `asks`).
 * Where each taster brings a bottle, a row the host did not bring says whose it
 * is, or of one that came late only that it is there; the server sends no more
 * of it before its reveal, and once the letters are dealt neither an id nor a
 * flight. Taking such a bottle out asks first, since only the one who brought
 * it can put it back. So does taking out any wine of a running tasting: added
 * again it gets the next letter, not the one on its bottle. With the last one
 * still hidden the tasting is revealed, for good (backend
 * services/tastingOps.removeWine), and the question says so.
 *
 * Under a wine stands what it is, for the guessing (WineAnswer), and what the
 * tasters' levels are compared with where the tasting has a grid (GridReference).
 *
 * A wine comes from the host's cellar, from the registry, or is typed in.
 * `act(call)` runs a request and shows the tasting its answer carried. One
 * change to the flight is on its way at a time: until it is answered the
 * buttons that would cross it are off, and a wine picked from the search
 * meanwhile waits its turn and is added then.
 */
export default function FlightEditor({ tasting, act, vocabulary }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const { busy, change } = useOneChange(act);
  // The row the host is being asked about before it is taken out.
  const [removing, setRemoving] = useState(null);
  const rows = tasting.flight || [];
  const planned = tasting.can.arrange;
  const wineStays = tasting.status === 'running' && tasting.keyHolder !== 'host';
  const canRemove = tasting.can.addWines && !wineStays;
  const asks = wineStays ? 'stays' : tasting.status === 'running' && tasting.mode === 'semi_blind' ? 'told' : null;
  // The row of somebody else's hidden bottle does not say its flight; a glass always does.
  const poured = [...rows, ...(tasting.glasses || [])].filter((r) => r.flight);
  const lastFlight = Math.max(1, ...poured.map((r) => r.flight));
  // Where the wines are ranked, a flight that is revealed takes no late
  // bottle: it goes to the last flight with a wine still hidden.
  const openFlights = poured.filter((r) => !r.revealed).map((r) => r.flight);
  const joins = isRanked(tasting) && openFlights.length ? Math.max(...openFlights) : lastFlight;
  const flightChoices = Array.from({ length: Math.min(LIMITS.flights, lastFlight + 1) }, (_, i) => i + 1);
  const full = rows.length >= LIMITS.wines;
  // "Which wine of the line-up" has no answer to set: the wine is the answer.
  const asked = tasting.guessFields.map((f) => f.field).filter((field) => field !== 'wine');
  // What the host can set of a wine: what is guessed, until its reveal has
  // judged the guesses, and a price that is only shown until the tasting is
  // closed. Nothing of a wine somebody else brought, which is theirs to answer for.
  const toSet = (row) => ('broughtBy' in row ? []
    : [...(row.revealed ? [] : asked), ...(onlyShowsPrices(tasting) && tasting.can.edit ? ['price'] : [])]);

  const add = (wine, { waits } = {}) => change(() => addTastingWines(apiFetch, tasting.id, [{ ...wine, flight: joins }], asShown(tasting)), { waits });
  // What a row is called: its wine, or whose bottle it is where that is all the host is told.
  const nameOf = (row) => (row.wine
    ? wineLine(row.wine) || t('common.unknownWine', 'Unknown wine')
    : t('tastings.flight.bottleOf', { name: row.broughtBy || t('tastings.results.someone', 'A taster'), defaultValue: '{{name}}\'s bottle' }));
  // A bag number is for the one who numbers the bags: where everyone bags their own there is none.
  const markOf = (row) => row.letter || (tasting.keyHolder === 'bringers' && !planned ? '?' : row.bag);

  const arrange = (next) => change(() => arrangeTastingWines(apiFetch, tasting.id, next.map((r) => ({ id: r.id, flight: r.flight }))));
  const move = (i, by) => {
    const next = rows.slice();
    [next[i], next[i + by]] = [next[i + by], next[i]];
    arrange(next);
  };
  const endsIt = (row) => tasting.status === 'running' && rows.every((r) => r.revealed || r.id === row.id);
  const remove = (row) => change(() => removeTastingWine(apiFetch, tasting.id, row.id));
  const removeText = (row) => t('tastings.flight.remove', { wine: nameOf(row), defaultValue: 'Remove {{wine}}' });
  const setFlight = (i, flight) => arrange(rows.map((r, at) => (at === i ? { ...r, flight } : r)));

  return (
    <div className="tasting-flight">
      {rows.length === 0 && <p className="empty-state">{t('tastings.flight.empty', 'No wines yet. Add the first one below.')}</p>}
      <ol className="tasting-flight-rows">
        {rows.map((row, i) => (
          <li key={row.id || `hidden-${i}`} className="tasting-flight-row">
            <span className="count count--neutral">{markOf(row)}</span>
            <span className="tasting-flight-wine">
              {nameOf(row)}
              {row.wine && row.broughtBy && <span className="tasting-flight-by">{t('tastings.results.broughtBy', { name: row.broughtBy, defaultValue: 'Brought by {{name}}' })}</span>}
            </span>
            <span className="tasting-flight-controls">
            {planned && (
              <label className="tasting-flight-flight">
                <span className="tasting-sr">{t('tastings.flight.flightOf', { wine: nameOf(row), defaultValue: 'Flight of {{wine}}' })}</span>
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
              <button type="button" className="tasting-icon-btn" disabled={busy} onClick={() => ('broughtBy' in row || tasting.status === 'running' ? setRemoving(row) : remove(row))} aria-label={removeText(row)}>
                <Icon icon={X} />
              </button>
            )}
            </span>
            {/* The reveal ends the one form, which sends what was typed last, and begins another. */}
            {toSet(row).length > 0 && (
              <WineAnswer
                key={row.revealed ? 'revealed' : 'hidden'}
                tasting={tasting}
                row={row}
                asked={toSet(row)}
                act={act}
                store={(changed) => setTastingWineAnswer(apiFetch, tasting.id, row.id, changed)}
                vocabulary={vocabulary}
              />
            )}
            {/* Only a row of the host's own wine has one, where the grid asks for a level; its reveal has compared the tasters with it. */}
            {'reference' in row && !row.revealed && tasting.can.edit && <GridReference tasting={tasting} row={row} act={act} />}
          </li>
        ))}
      </ol>

      {tasting.can.addWines && !full && <AddWine onAdd={add} busy={busy} asks={asks} mode={tasting.mode} />}
      {removing && (
        <ConfirmModal
          title={<span className="tasting-breaks">{removeText(removing)}</span>}
          message={endsIt(removing)
            ? <>{t('tastings.close.confirm', 'Every wine is then revealed and the results are final. This cannot be undone.')}<WaitingAtTheEnd tasting={tasting} /></>
            : undefined}
          confirmLabel={t('tastings.people.removeYes', 'Remove')}
          onConfirm={async () => { await remove(removing); setRemoving(null); }}
          onCancel={() => setRemoving(null)}
        />
      )}
    </div>
  );
}

FlightEditor.propTypes = {
  tasting: PropTypes.object.isRequired,
  act: PropTypes.func.isRequired,
  vocabulary: PropTypes.object,
};
