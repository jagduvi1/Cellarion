import { useId, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import Icon from '../Icon';
import { cleanFlavour, flavourId, foldFlavour } from '../../utils/flavourText';
import { LIMITS, flavoursText } from '../../config/tastings';

const OFFERED = 6;
// Whatever else is typed never enters the field: a flavour is made of these, and
// of ones that can be seen (utils/flavourText), and a comma or a semicolon ends one.
const NOT_TYPED = /[^\p{L}\p{M} '’,;-]|\p{Default_Ignorable_Code_Point}/gu;
const ENDS_ONE = /[,;]/;
// A key that is held down is pressed again sooner than a finger could. A keyboard
// says that it is held (`repeat`), but some on a phone send press after press.
const HELD_MS = 120;

/**
 * The words that begin with this text, or have a word in them that does. The
 * lists are gone through in their order, each word is offered once, and one that
 * is `chosen` already is not.
 */
function suggestions(text, lists, chosen) {
  const asked = foldFlavour(text);
  if (asked.length < 2) return [];
  const taken = new Set(chosen.map(flavourId));
  const rows = [];
  for (const { words, lang } of lists) {
    const folded = words.map((word) => ({ word, reads: foldFlavour(word.name) }));
    const found = [...folded.filter(({ reads }) => reads.startsWith(asked)), ...folded.filter(({ reads }) => reads.includes(` ${asked}`))];
    for (const { word } of found) {
      if (taken.has(flavourId(word))) continue;
      taken.add(flavourId(word));
      rows.push({ name: word.name, lang });
      if (rows.length === OFFERED) return rows;
    }
  }
  return rows;
}

/**
 * The flavours a taster gives one glass: up to LIMITS.flavours words of their
 * own. A word they gave another glass is one tap (`own`, most used first); any
 * other is typed, and taken as it was typed at Enter, a comma, or leaving the
 * field. While they type, the words that begin like it are offered: their own,
 * the ones the table gave wines that are revealed (`table`), and the registry's
 * (`words`, hooks/useTastingVocabulary). Nobody here is told which glass or wine
 * the words are for, and no key that is pressed leaves the phone, so what is
 * offered can say nothing about either.
 *
 * What is typed and is no flavour stays in the field, marked. The field goes with
 * its glass, so `onTyped` hears what is in it, and `typed` is what was left there.
 *
 * `onChange` hands on the whole list. Where the field's name stands above it
 * already (`named`) it is said to a screen reader alone. Nothing in it scrolls
 * sideways: at the table that is the way to the next glass.
 */
export default function FlavourPick({ value, own = [], table = [], words = null, typed = '', onChange, onTyped, onLeave, named = false }) {
  const { t } = useTranslation();
  const nameId = useId();
  const listId = useId();
  const [text, setText] = useState(typed);
  const [open, setOpen] = useState(false);
  // The suggestion the arrow keys are on, or -1.
  const [at, setAt] = useState(-1);
  // What stands in the field cannot be a flavour, and was left there to be put right.
  const [misfit, setMisfit] = useState(() => Boolean(typed.trim()) && !cleanFlavour(typed).name);
  // What is in the field now, for the blur that follows a choice in the same breath.
  const current = useRef(typed);
  // When Backspace was last pressed.
  const erased = useRef(0);
  const head = useRef(null);
  const max = LIMITS.flavours;
  const full = value.length >= max;

  const isChosen = (word) => value.some((one) => flavourId(one) === flavourId(word));
  const found = suggestions(text, [{ words: own }, { words: table }, { words: words?.words || [], lang: words?.lang }], value);
  const { name: whole } = cleanFlavour(text);
  const rows = [
    ...found,
    ...(whole && !isChosen({ name: whole }) && !found.some((row) => flavourId(row) === flavourId({ name: whole })) ? [{ name: whole, typed: true }] : []),
  ];
  const quick = text ? [] : own.filter((word) => !isChosen(word)).slice(0, OFFERED);
  const showing = open && foldFlavour(text).length >= 2 && rows.length > 0;
  const on = showing && at >= 0 && at < rows.length ? rows[at] : null;
  const optionId = (i) => `${listId}-${i}`;

  const write = (next) => {
    current.current = next;
    setText(next);
    setAt(-1);
    setMisfit(false);
    if (onTyped) onTyped(next);
  };
  const close = () => { setOpen(false); setAt(-1); };
  // What had the focus is gone with the change: without this it would be nowhere.
  const holdFocus = () => head.current.focus({ preventScroll: true });
  /** Take these as words of the glass, each once and as many as there is room for. → the ones that are none */
  const add = (names, { leaving = false } = {}) => {
    const next = [...value];
    const none = [];
    for (const raw of names.filter((one) => one.trim())) {
      const { name } = cleanFlavour(raw);
      if (!name) none.push(raw);
      else if (next.length < max && !next.some((one) => flavourId(one) === flavourId({ name }))) next.push({ name });
    }
    if (next.length > value.length) onChange(next);
    if (next.length >= max && !leaving) { write(''); holdFocus(); }
    return none;
  };
  const pick = (name) => { write(''); close(); add([name]); };
  // What was typed, as it was typed. What cannot be a flavour stays in the field.
  const take = (options) => {
    const said = current.current;
    write('');
    const [none] = add([said], options);
    if (none) { write(none); setMisfit(true); }
  };
  // While a phone's keyboard is still working on the word (`composing`) the field
  // holds what it is given: an accent typed before its letter is a sign on its own
  // until the letter comes. What cannot be in a flavour goes at the end of that.
  const type = (raw, { composing = false } = {}) => {
    setOpen(true);
    if (composing) { write(raw); return; }
    const parts = raw.replace(NOT_TYPED, '').split(ENDS_ONE);
    const rest = parts.pop().trimStart();
    write('');
    const none = add(parts);
    write(rest || none.at(-1) || '');
  };
  const remove = (word) => onChange(value.filter((one) => one !== word));
  const onKeyDown = (e) => {
    // A key the keyboard still needs for the letter it is putting together is no command.
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const n = rows.length;
      if (!n || foldFlavour(text).length < 2) return;
      e.preventDefault();
      const down = e.key === 'ArrowDown';
      setOpen(true);
      setAt((was) => (!showing || was < 0 ? (down ? 0 : n - 1) : (was + (down ? 1 : -1) + n) % n));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (on) pick(on.name); else { close(); take(); }
    } else if (e.key === 'Tab') {
      if (on) pick(on.name);
    } else if (e.key === 'Escape' && showing) {
      // The list's alone: a dialog around the form closes on the next one.
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Backspace') {
      // Held down to clear the field, it does not go on to the words.
      const held = e.repeat || Date.now() - erased.current < HELD_MS;
      erased.current = Date.now();
      if (held || text || !value.length) return;
      e.preventDefault();
      remove(value[value.length - 1]);
    }
  };
  const label = t('tastings.flavours.add', 'Add a flavour');

  return (
    <div className="tasting-flavours" role="group" aria-labelledby={nameId}>
      <p className="tasting-flavours-head" ref={head} tabIndex={-1}>
        <span id={nameId} className={named ? 'tasting-sr' : undefined}>{flavoursText(t)}</span>
        <span className="tasting-flavours-count">{value.length}/{max}</span>
      </p>
      {value.length > 0 && (
        <ul className="tasting-chosen">
          {value.map((word) => (
            <li key={word.name}>
              {word.name}
              <button type="button" onClick={() => { remove(word); holdFocus(); }} aria-label={t('tastings.facts.remove', { name: word.name, defaultValue: 'Remove {{name}}' })}>
                <Icon icon={X} size="sm" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {!full && quick.length > 0 && (
        <div className="tasting-choice-row">
          {quick.map((word) => (
            <button key={word.name} type="button" className="tasting-chip" onClick={() => { add([word.name]); holdFocus(); }}>{word.name}</button>
          ))}
        </div>
      )}
      {!full && (
        <div className="tasting-pick">
          <input
            className="input"
            type="text"
            role="combobox"
            value={text}
            maxLength={LIMITS.flavourText}
            placeholder={label}
            aria-label={label}
            aria-autocomplete="list"
            aria-expanded={showing}
            aria-controls={listId}
            aria-activedescendant={on ? optionId(at) : undefined}
            aria-invalid={misfit || undefined}
            autoComplete="off"
            autoCapitalize="none"
            enterKeyHint="done"
            // In the middle of the screen, so that the list under it is above the keyboard.
            onFocus={(e) => e.target.scrollIntoView?.({ block: 'center' })}
            onChange={(e) => type(e.target.value, { composing: e.nativeEvent.isComposing })}
            onCompositionEnd={(e) => type(e.target.value)}
            onKeyDown={onKeyDown}
            onBlur={() => { close(); take({ leaving: true }); if (onLeave) onLeave(); }}
          />
          {showing && (
            <ul className="tasting-pick-found" role="listbox" id={listId} aria-label={label}>
              {rows.map((row, i) => (
                <li
                  key={flavourId(row)}
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === at}
                  className={i === at ? 'on' : undefined}
                  lang={row.lang}
                  // The field keeps the focus: leaving it would take the half-typed text as a word first.
                  onMouseDown={(e) => e.preventDefault()}
                  // At the end of the tap, not at its start: what then stands under the finger is not tapped too.
                  onClick={() => pick(row.name)}
                >
                  {row.typed ? t('tastings.flight.addTyped', { name: row.name, defaultValue: 'Add “{{name}}” as typed' }) : row.name}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

const flavours = PropTypes.arrayOf(PropTypes.shape({ name: PropTypes.string.isRequired }));
FlavourPick.propTypes = {
  value: flavours.isRequired,
  own: flavours,
  table: flavours,
  words: PropTypes.shape({ lang: PropTypes.string, words: flavours }),
  typed: PropTypes.string,
  onChange: PropTypes.func.isRequired,
  onTyped: PropTypes.func,
  onLeave: PropTypes.func,
  named: PropTypes.bool,
};
