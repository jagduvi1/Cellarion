import { useId, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import Icon from '../Icon';
import { appLocale, formatPrice } from '../../utils/appLocale';
import { leaveOnEnter } from './leaveOnEnter';
import { guessFieldText, isVintage, lineupLine, typedVintage, wholeVintage, wineLine } from '../../config/tastings';

const fold = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
const SUGGESTIONS = 6;
// What is typed must have this many letters to be taken for the one name that begins with it.
const CLEAR_FROM = 3;

/** The names an option goes by, as they are compared. */
const namesOf = (option) => [option.name, ...(option.synonyms || [])].map(fold);
const calledExactly = (options, name) => options.find((option) => namesOf(option).includes(fold(name)));
/** Is this a name of the tasters' own, which the list does not have? Nobody can say while there is no list. */
const isUnlisted = (options, row) => !row.id && options.length > 0 && !calledExactly(options, row.name);

/** A country's name in the app's language, from its ISO code, else as the taxonomy has it. */
function countryName(country, locale) {
  try {
    return (country.code && new Intl.DisplayNames([locale], { type: 'region' }).of(country.code)) || country.name;
  } catch {
    return country.name;
  }
}

/**
 * Type to find a region or a grape: the taxonomy's names are offered as you
 * type, a synonym finds its variety ("Shiraz" finds Syrah), and what is not
 * on the list can still be entered as typed.
 *
 * The field is a combobox and the suggestions its list: the arrow keys move
 * over them, Enter or Tab chooses the one they are on, Escape closes the
 * list. With no suggestion chosen, Enter and leaving the field take what was
 * typed: as the one name that begins with it, where there is only one.
 */
function NamedPick({ label, options, onPick, placeholder }) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  // The suggestion the arrow keys are on, or -1.
  const [at, setAt] = useState(-1);
  // What is in the field now, for the blur that follows a choice in the same breath.
  const current = useRef('');
  const listId = useId();
  const found = useMemo(() => {
    const q = fold(text);
    if (q.length < 2) return [];
    const starts = options.filter((o) => namesOf(o).some((name) => name.startsWith(q)));
    const holds = options.filter((o) => !starts.includes(o) && namesOf(o).some((name) => name.includes(q)));
    return [...starts, ...holds].slice(0, SUGGESTIONS);
  }, [text, options]);
  const showing = open && found.length > 0;
  const on = showing && at >= 0 && at < found.length ? found[at] : null;
  const optionId = (i) => `${listId}-${i}`;

  const write = (next) => { current.current = next; setText(next); setAt(-1); };
  const close = () => { setOpen(false); setAt(-1); };
  const pick = (option) => { onPick(option); write(''); close(); };
  const typed = () => {
    const name = current.current.trim();
    if (!name) return;
    const begun = fold(name).length < CLEAR_FROM ? [] : options.filter((o) => namesOf(o).some((one) => one.startsWith(fold(name))));
    pick(calledExactly(options, name) || (begun.length === 1 ? begun[0] : { id: null, name }));
  };
  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const n = found.length;
      if (!n) return;
      e.preventDefault();
      const down = e.key === 'ArrowDown';
      setOpen(true);
      // From the field onto the first (or last) suggestion, then round the list.
      setAt((was) => (!showing || was < 0 ? (down ? 0 : n - 1) : (was + (down ? 1 : -1) + n) % n));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (on) pick(on); else typed();
    } else if (e.key === 'Tab') {
      // Focus moves on as it would; the suggestion goes with it.
      if (on) pick(on);
    } else if (e.key === 'Escape' && showing) {
      // The list's alone: a dialog around the form closes on the next one (components/Modal listens on the document).
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  return (
    <div className="tasting-pick">
      <input
        className="input"
        type="text"
        role="combobox"
        value={text}
        placeholder={placeholder}
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={showing}
        aria-controls={listId}
        aria-activedescendant={on ? optionId(at) : undefined}
        autoComplete="off"
        onChange={(e) => { write(e.target.value); setOpen(true); }}
        onKeyDown={onKeyDown}
        onBlur={() => { typed(); close(); }}
      />
      {showing && (
        <ul className="tasting-pick-found" role="listbox" id={listId} aria-label={label}>
          {found.map((option, i) => (
            <li
              key={option.id}
              id={optionId(i)}
              role="option"
              aria-selected={i === at}
              className={i === at ? 'on' : undefined}
              // The field keeps the focus: leaving it would take the half-typed text first.
              onMouseDown={(e) => e.preventDefault()}
              // At the end of the tap, not at its start, which may be a finger that scrolls.
              onClick={() => pick(option)}
            >
              {option.name}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
NamedPick.propTypes = { label: PropTypes.string.isRequired, options: PropTypes.array.isRequired, onPick: PropTypes.func.isRequired, placeholder: PropTypes.string };

// Half a year ("201") is not a vintage: the field keeps what is being typed to
// itself and hands on only a whole one, or nothing. When it is left it shows
// what was handed on.
function VintageField({ value, onChange }) {
  const [text, setText] = useState(value);
  const [shown, setShown] = useState(value);
  // The value changed from outside (another glass, the server's answer): show that.
  if (value !== shown) { setShown(value); setText(value); }
  return (
    <input
      className="input"
      type="text"
      inputMode="numeric"
      maxLength={4}
      value={text}
      autoComplete="off"
      onChange={(e) => {
        const next = typedVintage(e.target.value);
        setText(next);
        const whole = isVintage(next) ? next : '';
        setShown(whole);
        if (whole !== value) onChange(whole);
      }}
      onKeyDown={leaveOnEnter}
      onBlur={() => {
        if (text === value) return;
        const whole = wholeVintage(text);
        setText(whole);
        setShown(whole);
        if (whole !== value) onChange(whole);
      }}
    />
  );
}
VintageField.propTypes = { value: PropTypes.string.isRequired, onChange: PropTypes.func.isRequired };

// A price, with a point or a comma for its decimals. The field keeps the
// text being typed ("12." on the way to "12.5") and hands on the number, or
// nothing while the text is not one.
const priceText = (value) => (value === null || value === undefined ? '' : String(value));
const priceOf = (text) => {
  const number = Number(text.replace(',', '.'));
  return text === '' || !Number.isFinite(number) ? null : number;
};
function PriceField({ value, onChange, describedBy }) {
  const [text, setText] = useState(priceText(value));
  const [shown, setShown] = useState(value);
  // The value changed from outside (another wine, the server's answer): show that.
  if (value !== shown) { setShown(value); setText(priceText(value)); }
  return (
    <input
      className="input"
      type="text"
      inputMode="decimal"
      maxLength={9}
      value={text}
      autoComplete="off"
      aria-describedby={describedBy}
      onChange={(e) => {
        const next = e.target.value.replace(/[^0-9.,]/g, '');
        setText(next);
        const price = priceOf(next);
        setShown(price);
        if (price !== value) onChange(price);
      }}
      onKeyDown={leaveOnEnter}
    />
  );
}
PriceField.propTypes = { value: PropTypes.number, onChange: PropTypes.func.isRequired, describedBy: PropTypes.string };

/**
 * What a wine is, field by field: a taster's guess for a glass, and the
 * host's answer for a wine, are the same form. Only the `fields` asked for
 * are shown, in the tasting's fixed order.
 *
 * `value` and what `onChange` hands back have the server's shape: { wine,
 * grapes: [{ id, name }], country, region, appellation, vintage, producer,
 * price }. `lineup` is the wines a glass can be matched to (semi-blind,
 * config/tastings lineupOf): a guess names one by the id of its row.
 * `priceNote` is a line shown under the price, for what the field alone
 * cannot say (a price on record in another currency).
 */
export default function WineFacts({ fields, value, onChange, vocabulary, lineup = [], currency, priceNote = '', maxGrapes = 3 }) {
  const { t } = useTranslation();
  const locale = appLocale();
  const priceNoteId = useId();
  const v = value || {};
  const set = (patch) => onChange({
    wine: v.wine ?? null, grapes: v.grapes || [], country: v.country ?? null, region: v.region ?? null,
    appellation: v.appellation || '', vintage: v.vintage || '', producer: v.producer || '', price: v.price ?? null, ...patch,
  });
  const vocab = vocabulary || { countries: [], regions: [], grapes: [] };
  const countries = useMemo(
    () => vocab.countries.map((c) => ({ ...c, shown: countryName(c, locale) })).sort((a, b) => a.shown.localeCompare(b.shown, locale)),
    [vocab.countries, locale],
  );
  // With a country chosen, its regions are the ones offered.
  const regions = v.country?.id ? vocab.regions.filter((r) => r.country === v.country.id) : vocab.regions;
  const grapes = v.grapes || [];
  const label = (field) => guessFieldText(t, field);
  const matched = v.wine ? lineup.find((row) => row.id === v.wine) : null;
  const notListed = (row) => (
    <span key={`unlisted-${row.name}`} className="help-text">{t('tastings.facts.notListed', { name: row.name, defaultValue: '“{{name}}” is not on the list.' })}</span>
  );

  return (
    <div className="tasting-facts">
      {fields.includes('wine') && (
        <>
          <label className="tasting-field">
            <span>{label('wine')}</span>
            <select className="input" value={v.wine || ''} onChange={(e) => set({ wine: e.target.value || null })}>
              <option value="">–</option>
              {lineup.map((row) => <option key={row.id} value={row.id}>{lineupLine(row)}</option>)}
            </select>
          </label>
          {/* A phone cuts a long name off in the field, and its year with it. The field has said it to a screen reader. */}
          {matched && <p className="help-text tasting-field-note" aria-hidden="true">{lineupLine(matched)}</p>}
        </>
      )}
      {fields.includes('grape') && (
        <div className="tasting-field">
          <span>{label('grape')}</span>
          {grapes.length > 0 && (
            <ul className="tasting-chosen">
              {grapes.map((grape, i) => (
                <li key={grape.id || grape.name}>
                  {grape.name}
                  <button type="button" onClick={() => set({ grapes: grapes.filter((_, at) => at !== i) })} aria-label={t('tastings.facts.remove', { name: grape.name, defaultValue: 'Remove {{name}}' })}>
                    <Icon icon={X} size="sm" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {grapes.filter((grape) => isUnlisted(vocab.grapes, grape)).map(notListed)}
          {grapes.length < maxGrapes && (
            <NamedPick
              label={label('grape')}
              options={vocab.grapes.filter((g) => !grapes.some((chosen) => chosen.id === g.id))}
              onPick={(grape) => set({ grapes: [...grapes, { id: grape.id, name: grape.name }] })}
              placeholder={t('tastings.facts.type', 'Type to search')}
            />
          )}
        </div>
      )}
      {fields.includes('country') && (
        <label className="tasting-field">
          <span>{label('country')}</span>
          <select
            className="input"
            value={v.country?.id || ''}
            onChange={(e) => {
              const country = countries.find((c) => c.id === e.target.value);
              set({ country: country ? { id: country.id, name: country.name } : null });
            }}
          >
            <option value="">–</option>
            {countries.map((c) => <option key={c.id} value={c.id}>{c.shown}</option>)}
          </select>
        </label>
      )}
      {fields.includes('region') && (
        <div className="tasting-field">
          <span>{label('region')}</span>
          {v.region ? (
            <>
              <ul className="tasting-chosen">
                <li>
                  {v.region.name}
                  <button type="button" onClick={() => set({ region: null })} aria-label={t('tastings.facts.remove', { name: v.region.name, defaultValue: 'Remove {{name}}' })}>
                    <Icon icon={X} size="sm" />
                  </button>
                </li>
              </ul>
              {isUnlisted(vocab.regions, v.region) && notListed(v.region)}
            </>
          ) : (
            <NamedPick label={label('region')} options={regions} onPick={(region) => set({ region: { id: region.id, name: region.name } })} placeholder={t('tastings.facts.type', 'Type to search')} />
          )}
        </div>
      )}
      {fields.includes('appellation') && (
        <label className="tasting-field">
          <span>{label('appellation')}</span>
          <input className="input" type="text" maxLength={200} value={v.appellation || ''} onChange={(e) => set({ appellation: e.target.value })} onKeyDown={leaveOnEnter} autoComplete="off" />
        </label>
      )}
      {fields.includes('vintage') && (
        <label className="tasting-field">
          <span>{label('vintage')}</span>
          <VintageField value={v.vintage || ''} onChange={(vintage) => set({ vintage })} />
        </label>
      )}
      {fields.includes('producer') && (
        <label className="tasting-field">
          <span>{label('producer')}</span>
          <input className="input" type="text" maxLength={200} value={v.producer || ''} onChange={(e) => set({ producer: e.target.value })} onKeyDown={leaveOnEnter} autoComplete="off" />
        </label>
      )}
      {fields.includes('price') && (
        <>
          <label className="tasting-field">
            <span>{currency ? `${label('price')} (${currency})` : label('price')}</span>
            <PriceField value={v.price ?? null} onChange={(price) => set({ price })} describedBy={priceNote ? priceNoteId : undefined} />
          </label>
          {priceNote && <p className="help-text tasting-field-note" id={priceNoteId}>{priceNote}</p>}
        </>
      )}
    </div>
  );
}

WineFacts.propTypes = {
  fields: PropTypes.arrayOf(PropTypes.string).isRequired,
  value: PropTypes.object,
  onChange: PropTypes.func.isRequired,
  vocabulary: PropTypes.object,
  lineup: PropTypes.array,
  currency: PropTypes.string,
  priceNote: PropTypes.string,
  maxGrapes: PropTypes.number,
};

/** A guess or an answer on one line, for the fields asked: "Nebbiolo · Piedmont · 2016". */
export function factsLine(facts, fields, { lineup = [], currency } = {}) {
  if (!facts) return '';
  const parts = [];
  for (const field of fields) {
    if (field === 'wine' && facts.wine) parts.push(wineLine(lineup.find((row) => row.id === facts.wine)?.wine) || '');
    if (field === 'grape' && facts.grapes?.length) parts.push(facts.grapes.map((g) => g.name).join(', '));
    if (field === 'country' && facts.country) parts.push(facts.country.name);
    if (field === 'region' && facts.region) parts.push(facts.region.name);
    if (field === 'appellation' && facts.appellation) parts.push(facts.appellation);
    if (field === 'vintage' && facts.vintage) parts.push(facts.vintage);
    if (field === 'producer' && facts.producer) parts.push(facts.producer);
    if (field === 'price' && facts.price !== null && facts.price !== undefined) parts.push([formatPrice(facts.price), facts.currency || currency].filter(Boolean).join(' '));
  }
  return parts.filter(Boolean).join(' · ');
}
