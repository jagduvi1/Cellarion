import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import ConfirmModal from '../ConfirmModal';
import FlightEditor from './FlightEditor';
import PeoplePanel from './PeoplePanel';
import PriceSetting, { CurrencyField } from './PriceSetting';
import { useAuth } from '../../contexts/AuthContext';
import { deleteTasting, startTasting, updateTasting } from '../../api/tastings';
import { scaleLabel } from '../../utils/ratingUtils';
import {
  GUESS_FIELDS, GUESS_POINTS, LIMITS, METHODS, MODES, REVEAL_STEPS, SCALES,
  guessFieldText, isRanked, keyHoldersFor, keyHolderText, methodText, modeText, needsHelper as asksForHelper, revealStepText,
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

/** A text field that saves when the host leaves it, and follows the tasting while they are elsewhere. */
function SavedField({ label, value, maxLength, onSave, multiline = false, placeholder }) {
  const [text, setText] = useState(value || '');
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (!editing) setText(value || ''); }, [value, editing]);
  const done = () => {
    setEditing(false);
    if (text.trim() !== (value || '')) onSave(text.trim());
  };
  const props = {
    className: 'input', value: text, maxLength, placeholder,
    onFocus: () => setEditing(true), onChange: (e) => setText(e.target.value), onBlur: done,
  };
  return (
    <label className="tasting-field">
      <span>{label}</span>
      {multiline ? <textarea rows={2} {...props} /> : <input type="text" {...props} />}
    </label>
  );
}
SavedField.propTypes = {
  label: PropTypes.string.isRequired, value: PropTypes.string, maxLength: PropTypes.number, onSave: PropTypes.func.isRequired,
  multiline: PropTypes.bool, placeholder: PropTypes.string,
};

/**
 * The date and time, saved when the host leaves the field: while a year is
 * being typed the field holds a whole date after every digit, and none of
 * those is the date meant. A date picked without the field ever having the
 * focus (a picker some browsers open beside it) is saved at once, and one
 * still in the field when the page is put away is saved then.
 */
function SavedDate({ label, value, onSave }) {
  const [text, setText] = useState(toLocalInput(value));
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (!editing) setText(toLocalInput(value)); }, [value, editing]);
  const save = (next) => { if (next !== toLocalInput(value)) onSave(fromLocalInput(next)); };
  const saveShown = useRef(() => {});
  saveShown.current = () => save(text);
  useEffect(() => {
    const onHide = () => { if (document.hidden) saveShown.current(); };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      saveShown.current();
    };
  }, []);
  return (
    <label className="tasting-field">
      <span>{label}</span>
      <input
        className="input"
        type="datetime-local"
        value={text}
        onFocus={() => setEditing(true)}
        onChange={(e) => {
          setText(e.target.value);
          if (document.activeElement !== e.target) save(e.target.value);
        }}
        onBlur={() => { setEditing(false); save(text); }}
      />
    </label>
  );
}
SavedDate.propTypes = { label: PropTypes.string.isRequired, value: PropTypes.string, onSave: PropTypes.func.isRequired };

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
function GuessSetup({ tasting, save, currency }) {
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
      {on.has('price') && <CurrencyField tasting={tasting} save={save} />}
    </fieldset>
  );
}
GuessSetup.propTypes = { tasting: PropTypes.object.isRequired, save: PropTypes.func.isRequired, currency: PropTypes.string };

/**
 * Setting a tasting up, for its host, before it starts: what and when, how
 * it runs, the flight, the people, and the start. Every change is saved as it
 * is made.
 *
 * How it runs is one form, in the order a host decides it: how the wines are
 * judged, what the tasters know, who brings (and bags) the bottles, what is
 * guessed, whether the prices are told, and how the reveal goes. A choice that
 * another one rules out is not shown.
 */
export default function TastingSetup({ tasting, act, onDeleted, vocabulary }) {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();
  const [starting, setStarting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // A choice shows as chosen at once; the server's answer follows.
  const save = (settings) => act(updateTasting(apiFetch, tasting.id, settings), settings);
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
        <SavedField label={t('tastings.setup.name', 'Name')} value={tasting.name} maxLength={LIMITS.name} onSave={(name) => name && save({ name })} />
        <SavedDate label={t('tastings.setup.when', 'When')} value={tasting.date} onSave={(date) => save({ date })} />
        <SavedField label={t('tastings.setup.place', 'Where')} value={tasting.place} maxLength={LIMITS.place} onSave={(place) => save({ place })} />
        <SavedField
          label={t('tastings.setup.theme', 'Theme')}
          value={tasting.theme}
          maxLength={LIMITS.theme}
          multiline
          placeholder={t('tastings.setup.themePlaceholder', 'e.g. Nebbiolo under 400 kr, one bottle each')}
          onSave={(theme) => save({ theme })}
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
        <GuessSetup tasting={tasting} save={save} currency={user?.preferences?.currency} />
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

      <div className="tasting-card tasting-start">
        <button type="button" className="btn btn-primary tasting-wide-btn" disabled={Boolean(blocked)} onClick={() => setStarting(true)}>
          {t('tastings.setup.start', 'Start the tasting')}
        </button>
        {blocked
          ? <p className="help-text">{blocked}</p>
          : <p className="help-text">{t('tastings.setup.startHelp', 'You can start ahead of the evening to bag the bottles; the tasters begin when they sit down.')}</p>}
        <button type="button" className="tasting-link-btn tasting-danger-link" onClick={() => setDeleting(true)}>{t('tastings.setup.delete', 'Delete this tasting')}</button>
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
      {deleting && (
        <ConfirmModal
          title={t('tastings.setup.delete', 'Delete this tasting')}
          message={t('tastings.setup.deleteConfirm', 'The tasting and everything in it is deleted for everyone. Bottles in your cellar are not touched.')}
          onConfirm={async () => { const body = await act(deleteTasting(apiFetch, tasting.id)); setDeleting(false); if (body) onDeleted(); }}
          onCancel={() => setDeleting(false)}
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
};
