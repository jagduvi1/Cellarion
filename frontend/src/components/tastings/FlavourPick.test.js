import { useState } from 'react';
import { render, screen, fireEvent, act, within } from '@testing-library/react';

// The field a taster gives a glass its flavours in: a tap for a word they have
// used, a few letters for one that is known, and anything else as it is typed.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

const { default: FlavourPick } = await import('./FlavourPick');

const words = (...names) => names.map((name) => ({ name }));
let changes;
function Glass({ start = [], ...props }) {
  const [value, setValue] = useState(start);
  return <><FlavourPick value={value} onChange={(next) => { changes.push(next.map((word) => word.name)); setValue(next); }} {...props} /><textarea aria-label="note" /></>;
}
const show = (props = {}) => render(<Glass {...props} />);
const field = () => screen.queryByRole('combobox');
const type = (text) => fireEvent.change(field(), { target: { value: text } });
const press = (key) => fireEvent.keyDown(field(), { key });
const offered = () => screen.queryAllByRole('option').map((row) => row.textContent);
const chosen = () => [...document.querySelectorAll('.tasting-chosen li')].map((li) => li.textContent);
const quick = () => [...document.querySelectorAll('.tasting-chip')].map((chip) => chip.textContent);
/** A tap, as a browser makes one: what is pressed takes the focus from the field, unless it says no to that. */
const tap = (element) => {
  if (fireEvent.mouseDown(element) && document.activeElement !== element) act(() => { document.activeElement.blur(); });
  fireEvent.click(element);
};
const EIGHT = words('one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight');

beforeEach(() => { changes = []; });

test('own words first, then the table\'s, then the registry\'s, each once, and a word that begins like it before one that has it inside', () => {
  show({
    start: words('charcoal'),
    own: words('tar', 'cherries', 'dark cherry'),
    table: words('Cherry', 'chalk'),
    words: { lang: 'en', words: words('charcoal', 'cherry blossom', 'black cherry', 'cheese', 'cedar', 'chestnut') },
  });
  type('ch');
  expect(offered().slice(0, -1)).toEqual(['cherries', 'dark cherry', 'chalk', 'cherry blossom', 'cheese', 'chestnut']);
  // The registry's are English whatever language the page is in.
  expect(screen.getAllByRole('option').map((row) => row.lang)).toEqual(['', '', '', 'en', 'en', 'en', '']);
  type('chERr');
  expect(offered().slice(0, -1)).toEqual(['cherries', 'dark cherry', 'cherry blossom', 'black cherry']);
  // One letter is not enough to offer anything for.
  type('c');
  expect(offered()).toEqual([]);
});

test('what is offered does not change with the glass: it is told of none, and says nothing to anyone while it is typed in', () => {
  // All it gets is lists of words, and what was left in its own field. The two lists that depend on what was poured are made of what is on the screen already.
  expect(Object.keys(FlavourPick.propTypes).sort()).toEqual(['named', 'onChange', 'onLeave', 'onTyped', 'own', 'table', 'typed', 'value', 'words']);
  const asked = vi.fn();
  vi.stubGlobal('fetch', asked);
  const lists = { words: { lang: 'en', words: words('cherry', 'chalk') } };
  const read = (start) => {
    const page = show({ start, ...lists });
    type('ch');
    const rows = offered();
    page.unmount();
    return rows;
  };
  expect(read([])).toEqual(read(words('tar', 'rose')));
  expect([asked.mock.calls, changes]).toEqual([[], []]);
  vi.unstubAllGlobals();
});

test('"cherry, tar" adds two, typed or pasted, and Enter or leaving the field takes the word that is there', () => {
  const onLeave = vi.fn();
  show({ onLeave });
  type('cherry,');
  expect([chosen(), field().value]).toEqual([['cherry'], '']);
  type(' tar');
  press('Enter');
  expect(chosen()).toEqual(['cherry', 'tar']);
  type('våt ull; rose, plum');
  expect([chosen(), field().value]).toEqual([['cherry', 'tar', 'våt ull', 'rose'], 'plum']);
  fireEvent.blur(field());
  expect([chosen().at(-1), field().value, onLeave.mock.calls.length]).toEqual(['plum', '', 1]);
  expect(changes.at(-1)).toEqual(['cherry', 'tar', 'våt ull', 'rose', 'plum']);
});

test('a digit never enters, nor any sign a flavour cannot have', () => {
  show();
  type('5 sp1ce @<b>');
  expect(field().value).toBe('spce b');
  type('crème brûlée');
  expect(field().value).toBe('crème brûlée');
  // Nor a letter that draws nothing: the word would be refused, and nobody could see why.
  type('tar\u3164\u115f');
  expect(field().value).toBe('tar');
});

test('an accent that is typed before its letter is left alone until the letter has come', () => {
  show();
  fireEvent.compositionStart(field());
  fireEvent.input(field(), { target: { value: 'ros´' }, isComposing: true });
  expect(field().value).toBe('ros´');
  // A key pressed meanwhile is the keyboard's own.
  fireEvent.keyDown(field(), { key: 'Enter', isComposing: true });
  expect(chosen()).toEqual([]);
  fireEvent.compositionEnd(field(), { target: { value: 'rosé' } });
  expect(field().value).toBe('rosé');
  press('Enter');
  expect(chosen()).toEqual(['rosé']);
});

test('what cannot be a flavour stays in the field, marked, and is never taken for one', () => {
  show();
  for (const text of ['x', 'notes of very dark cherry']) {
    type(text);
    press('Enter');
    expect([text, field().value, field().getAttribute('aria-invalid'), chosen()]).toEqual([text, text, 'true', []]);
    expect(offered()).toEqual([]);
  }
  type('dark cherry');
  expect(field().getAttribute('aria-invalid')).toBeNull();
  type('x,');
  expect([field().value, changes]).toEqual(['x', []]);
});

test('what was left in the field is there when it comes back, marked when it can be no flavour', () => {
  const left = [];
  const first = show({ onTyped: (text) => left.push(text) });
  type('lite rök och våt sten');
  press('Enter');
  expect(left.at(-1)).toBe('lite rök och våt sten');
  first.unmount();
  const second = show({ typed: left.at(-1), onTyped: (text) => left.push(text) });
  expect([field().value, field().getAttribute('aria-invalid'), chosen()]).toEqual(['lite rök och våt sten', 'true', []]);
  // Put right, it is taken, and nothing is left.
  type('våt sten');
  press('Enter');
  expect([chosen(), field().getAttribute('aria-invalid'), left.at(-1)]).toEqual([['våt sten'], null, '']);
  second.unmount();
  show({ typed: 'plum' });
  expect([field().value, field().getAttribute('aria-invalid')]).toEqual(['plum', null]);
});

test('no field at 8: neither it nor a quick word is there until one is taken away, and the focus is not lost', () => {
  show({ start: EIGHT.slice(0, 7), own: words('tar') });
  expect(document.querySelector('.tasting-flavours-count').textContent).toBe('7/8');
  act(() => { field().focus(); });
  type('rose, plum');
  expect([chosen().length, chosen().at(-1), field(), quick()]).toEqual([8, 'rose', null, []]);
  // What was typed beyond the eighth took nothing's place.
  expect(changes).toEqual([[...EIGHT.slice(0, 7).map((word) => word.name), 'rose']]);
  expect(document.activeElement).toBe(document.querySelector('.tasting-flavours-head'));
  fireEvent.click(screen.getByRole('button', { name: 'Remove one' }));
  expect([chosen().length, document.activeElement]).toEqual([7, document.querySelector('.tasting-flavours-head')]);
  // And is there still, for the place that is free now.
  expect(field().value).toBe('plum');
  type('');
  expect(quick()).toEqual(['tar']);
});

test('a tap on a suggestion does not also add the half-typed text', () => {
  show({ words: { lang: 'en', words: words('cherry') } });
  act(() => { field().focus(); });
  type('che');
  tap(screen.getByRole('option', { name: 'cherry' }));
  expect([changes, field().value, offered()]).toEqual([[['cherry']], '', []]);
  // Leaving the field some other way does add it.
  type('tar');
  tap(screen.getByRole('textbox', { name: 'note' }));
  expect(changes.at(-1)).toEqual(['cherry', 'tar']);
});

test('the last row takes the word as it is typed, unless a row says the same or it is there already', () => {
  show({ start: words('tar'), words: { lang: 'en', words: words('cherry') } });
  type('våt ull');
  expect(offered()).toEqual(['Add “våt ull” as typed']);
  tap(screen.getByRole('option'));
  expect(chosen()).toEqual(['tar', 'våt ull']);
  type('cherries');
  expect(offered()).toEqual(['Add “cherries” as typed']);
  type('cherr');
  expect(offered()).toEqual(['cherry', 'Add “cherr” as typed']);
  type('Cherry');
  expect(offered()).toEqual(['cherry']);
  type('Tar');
  expect(offered()).toEqual([]);
  // The same word again is no second one.
  press('Enter');
  expect([chosen(), field().value]).toEqual([['tar', 'våt ull'], '']);
});

test('a word from another glass is one tap while nothing is typed: up to six, without the ones this glass has', () => {
  show({ start: words('Tar'), own: words('tar', 'rose', 'plum', 'leather', 'smoke', 'oak', 'mint', 'hay') });
  expect(quick()).toEqual(['rose', 'plum', 'leather', 'smoke', 'oak', 'mint']);
  type('h');
  expect(quick()).toEqual([]);
  type('');
  fireEvent.click(screen.getByRole('button', { name: 'plum' }));
  expect([changes, quick()]).toEqual([[['Tar', 'plum']], ['rose', 'leather', 'smoke', 'oak', 'mint', 'hay']]);
});

test('from the keyboard: the arrows go over the rows, Enter and Tab take one, Escape closes only the list, Backspace takes the last word back', () => {
  const onKeyDown = vi.fn();
  render(<div onKeyDown={onKeyDown}><Glass words={{ lang: 'en', words: words('cherry', 'chalk') }} /></div>);
  type('ch');
  press('ArrowDown');
  press('ArrowDown');
  expect(screen.getAllByRole('option').map((row) => row.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
  expect(document.getElementById(field().getAttribute('aria-activedescendant')).textContent).toBe('chalk');
  press('Enter');
  expect(chosen()).toEqual(['chalk']);
  type('ch');
  press('ArrowUp');
  press('ArrowUp');
  press('Tab');
  expect(chosen()).toEqual(['chalk', 'cherry']);
  type('pl');
  onKeyDown.mockClear();
  press('Escape');
  expect([offered(), field().value, onKeyDown.mock.calls]).toEqual([[], 'pl', []]);
  type('');
  press('Backspace');
  expect(chosen()).toEqual(['chalk']);
});

test('a Backspace that is held down to clear the field goes no further than the field', () => {
  vi.useFakeTimers();
  try {
    show({ start: words('tar', 'plum', 'rose', 'oak') });
    const down = (repeat) => fireEvent.keyDown(field(), { key: 'Backspace', repeat });
    type('che');
    down(false);
    type('ch');
    for (const rest of ['c', '']) { down(true); type(rest); }
    for (let i = 0; i < 10; i++) down(true);
    expect([chosen(), changes]).toEqual([['tar', 'plum', 'rose', 'oak'], []]);
    // Pressed again, on purpose, it takes one word back.
    vi.advanceTimersByTime(300);
    down(false);
    expect(chosen()).toEqual(['tar', 'plum', 'rose']);
    // A phone's keyboard can send a held key as one press after another: they are one as well.
    for (let i = 0; i < 10; i++) { vi.advanceTimersByTime(50); down(false); }
    expect(chosen()).toEqual(['tar', 'plum', 'rose']);
    vi.advanceTimersByTime(200);
    down(false);
    expect(chosen()).toEqual(['tar', 'plum']);
  } finally { vi.useRealTimers(); }
});

test('it is one group with its name, said to a screen reader alone where the name stands above it', () => {
  const first = show();
  const group = screen.getByRole('group', { name: 'Flavours' });
  expect(within(group).getByRole('combobox', { name: 'Add a flavour' }).placeholder).toBe('Add a flavour');
  expect(group.querySelector('.tasting-sr')).toBeNull();
  first.unmount();
  show({ named: true });
  expect(screen.getByRole('group', { name: 'Flavours' }).querySelector('.tasting-sr').textContent).toBe('Flavours');
});
