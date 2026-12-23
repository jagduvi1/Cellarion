import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import ConfirmModal from '../ConfirmModal';
import DeleteTasting from './DeleteTasting';
import FlightEditor from './FlightEditor';
import GridSetup from './GridSetup';
import PaperPanel from './PaperPanel';
import PeoplePanel from './PeoplePanel';
import PriceSetting, { CurrencyField } from './PriceSetting';
import SaveState from './SaveState';
import { useAuth } from '../../contexts/AuthContext';
import useSavedField from '../../hooks/useSavedField';
import { startTasting, updateTasting } from '../../api/tastings';
import { scaleLabel } from '../../utils/ratingUtils';
import {
  GUESS_FIELDS, GUESS_POINTS, LIMITS, METHODS, MODES, REVEAL_STEPS, SCALES,
  asksForFlavours, flavoursAskedText, guessFieldText, isRanked, keyHoldersFor, keyHolderText, methodText, modeText, needsHelper as asksForHelper, revealStepText,
} from '../../config/tastings';

const pad = (n, width = 2) => String(n).padStart(width, '0');
// A datetime-local field speaks the device's own time, without a zone, and
// takes a year only with its four digits.
const toLocalInput = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fromLocalInput = (value) => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** A text field that is saved when the host leaves it (hooks/useSavedField). One that is `required` is never saved empty. */
function SavedField({ name, label, stored, maxLength, onSave, multiline = false, required = false, placeholder }) {
  const field = useSavedField({ name, stored: stored || '', save: onSave });
  const leave = () => {
    const text = field.text.trim();
    field.leave(required && !text ? undefined : text);
  };
  const props = {
    className: 'input', value: field.text, maxLength, placeholder,
    onFocus: () => field.type(field.text), onChange: (e) => field.type(e.target.value), onBlur: leave,
  };
  return (
    <>
      <label className="tasting-field">
        <span>{label}</span>
        {multiline ? <textarea rows={2} {...props} /> : <input type="text" {...props} />}
      </label>
      {field.waiting && <SaveState state="waiting" />}
    </>
  );
}
SavedField.propTypes = {
  name: PropTypes.string.isRequired, label: PropTypes.string.isRequired, stored: PropTypes.string,
  maxLength: PropTypes.number, onSave: PropTypes.func.isRequired, multiline: PropTypes.bool, required: PropTypes.bool, placeholder: PropTypes.string,
};

/**
 * The date and time, saved when the host leaves the field: while a year is
 * being typed the field holds a whole date after every digit, and none of
 * those is the date meant. A date picked without the field ever having the
 * focus (a picker some browsers open beside it) is saved at once, and one
 * still in the field when the page is put away is saved then.
 */
function SavedDate({ tasting, label, onSave }) {
  const field = useSavedField({
    name: 'date', stored: toLocalInput(tasting.date), save: (text, again) => onSave(fromLocalInput(text), again),
  });
  const saveShown = useRef(() => {});
  saveShown.current = () => field.save(field.text);
  useEffect(() => {
    const onHide = () => { if (document.hidden) saveShown.current(); };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      saveShown.current();
    };
  }, []);
  return (
    <>
      <label className="tasting-field">
        <span>{label}</span>
        <input
          className="input"
          type="datetime-local"
          value={field.text}
          onFocus={() => field.type(field.text)}
          onChange={(e) => (document.activeElement === e.target ? field.type(e.target.value) : field.save(e.target.value))}
          onBlur={() => field.leave(field.text)}
        />
      </label>
      {field.waiting && <SaveState state="waiting" />}
    </>
  );
}
SavedDate.propTypes = { tasting: PropTypes.object.isRequired, label: PropTypes.string.isRequired, onSave: PropTypes.func.isRequired };

/** One of a few choices, as buttons in a row. */
function Choice({ legend, options, value, onChange }) {
  return (
    <fieldset className="tasting-choice">
      <legend>{legend}</legend>
      <div className="tasting-choice-row">
        {options.map((o) => (
          <button key={o.value} type="button" className={`tasting-chip${o.value === value ? ' tasting-chip--on' : ''}`} aria-pressed={o.value === value} onClick={() => o.value !== value && onChange(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
Choice.propTypes = { legend: PropTypes.string.isRequired, options: PropTypes.array.isRequired, value: PropTypes.string, onChange: PropTypes.func.isRequired };

/**
 * What the tasters guess about each glass, and for how many points. A field
 * is on or off; its points can be changed while it is on.
 */
function GuessSetup({ tasting, act, save, currency }) {
  const { t } = useTranslation();
  const on = new Map(tasting.guessFields.map((f) => [f.field, f.points]));
  const offered = GUESS_FIELDS.filter((field) => field !== 'wine' || tasting.mode === 'semi_blind');
  const send = (next) => {
    const guessFields = GUESS_FIELDS.filter((field) => next.has(field)).map((field) => ({ field, points: next.get(field) }));
    // A price is guessed in a currency: the host's own, until they choose another.
    const needsCurrency = next.has('price') && !tasting.currency && currency;
    save({ guessFields, ...(needsCurrency ? { currency } : {}) });
  };
  const toggle = (field) => {
    const next = new Map(on);
    if (next.has(field)) next.delete(field); else next.set(field, GUESS_POINTS.standard);
    send(next);
  };
  const setPoints = (field, raw) => {
    const points = Math.min(GUESS_POINTS.max, Math.max(0, Math.round(Number(raw) || 0)));
    if (points === on.get(field)) return;
    send(new Map(on).set(field, points));
  };
  return (
    <fieldset className="tasting-guess-setup">
      <legend>{t('tastings.guess.setup', 'What the tasters guess')}</legend>
      <ul>
        {offered.map((field) => (
          <li key={field}>
            <label className="tasting-switch">
              <input type="checkbox" checked={on.has(field)} onChange={() => toggle(field)} />
              <span>{guessFieldText(t, field)}</span>
            </label>
            {on.has(field) && (
              <label className="tasting-points">
                <input
                  className="input"
                  type="text"
                  inputMode="numeric"
                  maxLength={3}
                  defaultValue={on.get(field)}
                  key={on.get(field)}
                  onBlur={(e) => setPoints(field, e.target.value)}
                  aria-label={t('tastings.guess.pointsFor', { field: guessFieldText(t, field), defaultValue: 'Points for {{field}}' })}
                />
                <span>{t('tastings.guess.points', 'points')}</span>
              </label>
            )}
          </li>
        ))}
      </ul>
      {on.size > 0 && (
        <p className="help-text">{t('tastings.guess.partial', 'Close guesses earn half: another region of the right country, a vintage within two years, a price within 30%. A blend earns the share of its grapes that match.')}</p>
      )}
      {on.has('price') && <CurrencyField tasting={tasting} act={act} />}
    </fieldset>
  );
}
GuessSetup.propTypes = { tasting: PropTypes.object.isRequired, act: PropTypes.func.isRequired, save: PropTypes.func.isRequired, currency: PropTypes.string };

/**
 * Setting a tasting up, for its host, before it starts: what and when, how
 * it runs, the flight, the people, and the start. Every change is saved as it
 * is made: a choice that does not get through goes back to what it was, and a
 * text waits in its field for the connection.
 *
 * How it runs is one form, in the order a host decides it: how the wines are
 * judged, what the tasters know, who brings (and bags) the bottles, what is
 * guessed, what the tasters assess (GridSetup) and whether they name the flavours,
 * whether the prices are told, and how the reveal goes. A choice that another one rules out is not shown.
 *
 * Who has no phone is added here too, by name, so their sheets are printed and
 * on the table before the start. `paper` is what is typed in off those sheets
 * (hooks/usePaperEntries): nothing yet, there is no glass before the start.
 */
export default function TastingSetup({ tasting, act, onDeleted, vocabulary, paper }) {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();
  const [starting, setStarting] = useState(false);
  // A choice shows as chosen at once; the server's answer follows.
  const save = (settings) => act(updateTasting(apiFetch, tasting.id, settings), settings);
  // A text is kept by its field until it has got through, so it is said there and nowhere else.
  const saveText = (settings, again) => act(updateTasting(apiFetch, tasting.id, settings), again ? undefined : settings, { kept: true });
  const helper = tasting.tasters.find((taster) => taster.role === 'helper' && taster.state === 'joined');
  const needsHelper = asksForHelper(tasting);
  // Where each taster brings a bottle nobody holds the key, so a blind tasting
  // and a double-blind one come to the same: the one that is on is offered,
  // without the hint that says who holds it.
  const blindKinds = ['blind', 'double_blind'];
  const nobodyHolds = (mode) => tasting.bring && blindKinds.includes(mode);
  const spare = tasting.mode === 'double_blind' ? 'blind' : 'double_blind';
  const modes = MODES.filter((mode) => !(tasting.bring && mode === spare));
  // The server starts no tasting that asks for the price before it has the currency a price is judged in.
  const needsCurrency = tasting.guessFields.some((f) => f.field === 'price') && !tasting.currency;
  const blocked = tasting.counts.wines === 0
    ? t('tastings.setup.needWine', 'Add at least one wine first.')
    : needsHelper && !helper
      ? t('tastings.setup.needHelper', 'Choose a helper who has joined: they hold the key.')
      : needsCurrency
        ? t('tastings.setup.needCurrency', 'Say which currency the prices are in first: the price is one of the things guessed.')
        : '';

  const startExplained = () => {
    if (tasting.mode === 'open') return t('tastings.setup.startOpen', 'Everyone in the tasting can start tasting.');
    if (tasting.bring) return t('tastings.setup.startBring', 'Each wine gets a letter. Everyone sees the letter of the bottle they brought, and nobody the others\'.');
    if (tasting.keyHolder === 'helper') return t('tastings.setup.startHelper', { name: helper?.name, defaultValue: 'Each wine gets a letter. {{name}} sees which letter goes on which bottle; you see only letters.' });
    if (tasting.keyHolder === 'split') return t('tastings.setup.startSplit', { name: helper?.name, defaultValue: 'You get the order to number the bags in, and {{name}} a card that turns each number into a letter.' });
    return t('tastings.setup.startBlind', 'Each wine gets a letter, and you get the key: which letter to write on which bottle.');
  };

  return (
    <div className="tasting-setup">
      <div className="tasting-card">
        <h2>{t('tastings.setup.details', 'The evening')}</h2>
        <SavedField name="name" label={t('tastings.setup.name', 'Name')} stored={tasting.name} maxLength={LIMITS.name} required onSave={(name, again) => saveText({ name }, again)} />
        <SavedDate tasting={tasting} label={t('tastings.setup.when', 'When')} onSave={(date, again) => saveText({ date }, again)} />
        <SavedField name="place" label={t('tastings.setup.place', 'Where')} stored={tasting.place} maxLength={LIMITS.place} onSave={(place, again) => saveText({ place }, again)} />
        <SavedField
          name="theme"
          label={t('tastings.setup.theme', 'Theme')}
          stored={tasting.theme}
          maxLength={LIMITS.theme}
          multiline
          placeholder={t('tastings.setup.themePlaceholder', 'e.g. Nebbiolo under 400 kr, one bottle each')}
          onSave={(theme, again) => saveText({ theme }, again)}
        />
      </div>

      <div className="tasting-card">
        <h2>{t('tastings.setup.how', 'How it runs')}</h2>
        <Choice
          legend={t('tastings.setup.method', 'How it is judged')}
          value={isRanked(tasting) ? 'rank' : 'score'}
          options={METHODS.map((method) => ({ value: method, label: methodText(t, method) }))}
          onChange={(method) => save({ method })}
        />
        {!isRanked(tasting) && (
          <>
            <Choice
              legend={t('tastings.setup.scale', 'Scale')}
              value={tasting.scale}
              options={SCALES.map((scale) => ({ value: scale, label: scaleLabel(scale, t) }))}
              onChange={(scale) => save({ scale })}
            />
            <label className="tasting-switch">
              <input type="checkbox" checked={tasting.ownScale} onChange={(e) => save({ ownScale: e.target.checked })} />
              <span>{t('tastings.setup.ownScale', 'Each taster may score on the scale they are used to')}</span>
            </label>
          </>
        )}
        <fieldset className="tasting-modes">
          <legend>{t('tastings.setup.mode', 'What the tasters know')}</legend>
          {modes.map((mode) => {
            const text = modeText(t, mode);
            return (
              <label key={mode} className={`tasting-mode${tasting.mode === mode ? ' tasting-mode--on' : ''}`}>
                <input type="radio" name="tasting-mode" checked={tasting.mode === mode} onChange={() => save({ mode })} />
                <span className="tasting-mode-name">{text.name}</span>
                {!nobodyHolds(mode) && <span className="tasting-mode-hint">{text.hint}</span>}
              </label>
            );
          })}
        </fieldset>
        <label className="tasting-switch">
          <input type="checkbox" checked={Boolean(tasting.bring)} onChange={(e) => save({ bring: e.target.checked })} />
          <span>{t('tastings.setup.bring', 'Each taster brings a bottle')}</span>
        </label>
        {tasting.bring && tasting.mode !== 'open' && (
          <p className="help-text">
            {tasting.mode === 'semi_blind'
              ? t('tastings.setup.semiBring', 'Until the start you see only whose bottles are there. Then you get the list of wines like everyone, and nobody is told who brought which. Each person gets the letter of their own bottle, and which of the others\' bottles goes in which flight is dealt at the start.')
              : t('tastings.setup.bringHint', 'You do not see what the others bring before you reveal it. Nobody holds the key: each person gets the letter of their own bottle. Which of the others\' bottles goes in which flight is dealt at the start.')}
          </p>
        )}
        {keyHoldersFor(tasting.mode, tasting.bring).length > 1 && (
          <fieldset className="tasting-modes">
            <legend>{t('tastings.setup.keyHolder', 'Who bags the bottles')}</legend>
            {keyHoldersFor(tasting.mode, tasting.bring).map((holder) => {
              const text = keyHolderText(t, holder);
              return (
                <label key={holder} className={`tasting-mode${tasting.keyHolder === holder ? ' tasting-mode--on' : ''}`}>
                  <input type="radio" name="tasting-key" checked={tasting.keyHolder === holder} onChange={() => save({ keyHolder: holder })} />
                  <span className="tasting-mode-name">{text.name}</span>
                  <span className="tasting-mode-hint">{text.hint}</span>
                </label>
              );
            })}
          </fieldset>
        )}
        <GuessSetup tasting={tasting} act={act} save={save} currency={user?.preferences?.currency} />
        <GridSetup tasting={tasting} save={save} />
        <label className="tasting-switch">
          <input type="checkbox" checked={asksForFlavours(tasting)} onChange={(e) => save({ flavourMode: e.target.checked ? 'free' : 'off' })} />
          <span>{flavoursAskedText(t)}</span>
        </label>
        <PriceSetting tasting={tasting} act={act} />
        <Choice
          legend={t('tastings.setup.reveal', 'When you reveal')}
          value={tasting.revealStep}
          // Wines that are ranked are revealed a flight at a time.
          options={REVEAL_STEPS.filter((step) => step !== 'wine' || !isRanked(tasting)).map((step) => ({ value: step, label: revealStepText(t, step) }))}
          onChange={(revealStep) => save({ revealStep })}
        />
      </div>

      <div className="tasting-card">
        <h2>{t('tastings.flight.title', 'The flight')}</h2>
        <p className="help-text">
          {tasting.mode === 'open'
            ? t('tastings.flight.orderOpen', 'In pouring order.')
            : t('tastings.flight.orderBlind', 'The letters are dealt at random when you start, so this order gives nothing away.')}
        </p>
        <FlightEditor tasting={tasting} act={act} vocabulary={vocabulary} />
      </div>

      <div className="tasting-card">
        <h2>{t('tastings.people.title', 'People')}</h2>
        <PeoplePanel tasting={tasting} act={act} />
      </div>
      <PaperPanel tasting={tasting} act={act} entries={paper} vocabulary={vocabulary} />

      <div className="tasting-card tasting-start">
        <button type="button" className="btn btn-primary tasting-wide-btn" disabled={Boolean(blocked)} onClick={() => setStarting(true)}>
          {t('tastings.setup.start', 'Start the tasting')}
        </button>
        {blocked
          ? <p className="help-text">{blocked}</p>
          : <p className="help-text">{t('tastings.setup.startHelp', 'You can start ahead of the evening to bag the bottles; the tasters begin when they sit down.')}</p>}
        <DeleteTasting tasting={tasting} act={act} onDeleted={onDeleted} />
      </div>

      {starting && (
        <ConfirmModal
          title={t('tastings.setup.start', 'Start the tasting')}
          message={startExplained()}
          warning={tasting.guessFields.some((f) => f.field === 'price')
            ? t('tastings.setup.startWarningPrice', 'The mode, how the wines are judged and the currency of the prices cannot change after this.')
            : t('tastings.setup.startWarning', 'The mode and how the wines are judged cannot change after this.')}
          confirmLabel={t('tastings.setup.startYes', 'Start')}
          confirmClass="btn btn-primary btn-small"
          onConfirm={async () => { await act(startTasting(apiFetch, tasting.id)); setStarting(false); }}
          onCancel={() => setStarting(false)}
        />
      )}
    </div>
  );
}

TastingSetup.propTypes = {
  tasting: PropTypes.object.isRequired,
  act: PropTypes.func.isRequired,
  onDeleted: PropTypes.func.isRequired,
  vocabulary: PropTypes.object,
  paper: PropTypes.object,
};
