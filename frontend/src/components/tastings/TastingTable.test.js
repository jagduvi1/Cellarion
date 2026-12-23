import { useState } from 'react';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { tastingView } from './__fixtures__/tasting';
import { rankedView } from './__fixtures__/ranking';

// The tasting grid at the table: all its fields at once, or one at a time. What
// is entered goes through hooks/useTastingEntries, which has its own tests; here
// a stand-in keeps it.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

const { default: TastingTable } = await import('./TastingTable');

const FIELDS = ['nose', 'acidity', 'body'];
let edits;
let flush;
/** The table with entries that are kept as they are made, as the hook does. `mine`: { C: { grid, … } }. */
function Table({ tasting, mine }) {
  const [held, setHeld] = useState(mine);
  const entries = {
    entryOf: (letter) => ({ score: null, note: '', guess: null, grid: null, scale: '100', ...tasting.glasses.find((g) => g.letter === letter)?.my, ...held[letter] }),
    edit: (letter, patch) => {
      edits.push([letter, patch]);
      setHeld((now) => ({ ...now, [letter]: { ...now[letter], ...patch, ...(patch.grid ? { grid: { ...now[letter]?.grid, ...patch.grid } } : {}) } }));
    },
    stateOf: () => 'empty',
    rankingOf: () => ({ order: [], rest: ['B', 'C'], state: 'empty' }),
    flush,
  };
  return <TastingTable tasting={tasting} entries={entries} onShowResults={() => {}} />;
}
const show = (over = {}, mine = {}) => render(<Table tasting={tastingView({ gridFields: FIELDS, ...over })} mine={mine} />);
const radios = () => screen.queryAllByRole('radio');
const letter = () => document.querySelector('.tasting-glass-letter').textContent;
const cardName = () => document.querySelector('.tasting-grid-card h3').textContent;
const dots = () => [...document.querySelectorAll('.tasting-grid-dot')].map((dot) => [dot.getAttribute('aria-label'), dot.className.includes('--done'), dot.getAttribute('aria-current')]);
const button = (name) => screen.queryByRole('button', { name });
const after = (ms) => act(() => { vi.advanceTimersByTime(ms); });

beforeEach(() => {
  edits = [];
  flush = vi.fn(async () => {});
});
afterEach(() => { vi.useRealTimers(); });

test('a tasting without grid fields shows no grid control, and its page is in the order it always was', () => {
  show({ gridFields: [], drill: true, guessFields: [{ field: 'vintage', points: 10 }] });
  expect(radios()).toEqual([]);
  expect(screen.queryByText('Tasting grid')).toBeNull();
  const entry = document.querySelector('.tasting-glass-entry');
  expect([...entry.children].map((el) => el.className.split(' ')[0])).toEqual(['tasting-score', 'tasting-note', 'help-text', 'tasting-guess', 'tasting-save-state']);
});

test('with a grid the glass goes from what is found in it to what is concluded: grid, guess, score, note', () => {
  show({ guessFields: [{ field: 'vintage', points: 10 }] });
  const places = ['.tasting-grid', '.tasting-guess', '.tasting-score', '.tasting-note'].map((selector) => document.querySelector(selector));
  for (const [i, place] of places.slice(1).entries()) expect(places[i].compareDocumentPosition(place) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getAllByRole('radiogroup').map((group) => group.getAttribute('aria-labelledby') && document.getElementById(group.getAttribute('aria-labelledby')).textContent)).toEqual(['Acidity', 'Body']);
});

test('each touch hands on that field alone, for the glass it was made at; the hint goes with the first step', () => {
  show({}, { B: {} });
  expect(letter()).toBe('Wine C');
  expect(screen.getByText('Tap a step. Tap it again to clear it.')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: 'Aroma / Nose' }), { target: { value: 'roses' } });
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Acidity' })).getByRole('radio', { name: '4 medium+' }));
  expect(screen.queryByText('Tap a step. Tap it again to clear it.')).toBeNull();
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Acidity' })).getByRole('radio', { name: '4 medium+' }));
  expect(edits).toEqual([['C', { grid: { nose: 'roses' } }], ['C', { grid: { acidity: 4 } }], ['C', { grid: { acidity: null } }]]);
  const nose = screen.getByRole('textbox', { name: 'Aroma / Nose' });
  expect([nose.maxLength, nose.placeholder]).toEqual([160, 'What do you smell?']);
  fireEvent.blur(nose);
  expect(flush).toHaveBeenCalled();
});

test('a glass with every level placed counts as done: the table opens on the next one, and its dot says so', () => {
  const full = { grid: { nose: '', acidity: 4, body: 2 } };
  const glasses = tastingView().glasses.map((g) => (g.letter === 'B' ? { ...g, my: { score: null, scale: '100', note: '', ...full } } : g));
  const { unmount } = show({ glasses });
  expect(letter()).toBe('Wine C');
  expect(button('Wine B, scored')).toBeTruthy();
  expect(button('Wine C')).toBeTruthy();
  unmount();
  // Half of it is not all of it.
  show({ glasses: glasses.map((g) => (g.letter === 'B' ? { ...g, my: { ...g.my, grid: { ...full.grid, body: null } } } : g)) });
  expect(letter()).toBe('Wine B');
  expect(button('Wine B, scored')).toBeNull();
});

describe('one field at a time', () => {
  const drill = (over = {}, mine) => {
    vi.useFakeTimers();
    return show({ drill: true, guessFields: [{ field: 'vintage', points: 10 }], ...over }, mine);
  };

  test('with the drill on one field shows at a time and a level moves on by itself', () => {
    drill();
    expect([cardName(), radios()]).toEqual(['Aroma / Nose', []]);
    // Not focused by itself: a phone would open its keyboard over the card.
    expect(document.activeElement.tagName).not.toBe('INPUT');
    fireEvent.click(button('Next'));
    expect(cardName()).toBe('Acidity');
    expect(radios().map((one) => one.textContent)).toEqual(['1 · low', '2 · medium-', '3 · medium', '4 · medium+', '5 · high']);
    fireEvent.click(radios()[3]);
    expect(edits).toEqual([['C', { grid: { acidity: 4 } }]]);
    // Long enough to see what was tapped, and then on.
    expect([cardName(), radios()[3].getAttribute('aria-checked')]).toEqual(['Acidity', 'true']);
    after(250);
    expect(cardName()).toBe('Body');
    // Whoever does not see it hears where they are.
    expect(document.activeElement).toBe(document.querySelector('.tasting-grid-card h3'));
    fireEvent.click(button('Next'));
    expect([cardName(), screen.getAllByRole('textbox').length]).toEqual(['Vintage', 1]);
    fireEvent.click(button('Next'));
    // The last card is what a glass without a grid shows, and the way to the next glass.
    expect(cardName()).toBe('Your score');
    expect(screen.getByRole('slider')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Your note' })).toBeTruthy();
    expect(button('Next')).toBeNull();
  });

  test('another step tapped in time is the one that counts, and a tap on the chosen one clears it and stays', () => {
    drill({}, { C: { grid: { nose: 'roses' } } });
    expect(cardName()).toBe('Acidity');
    fireEvent.click(radios()[3]);
    after(200);
    fireEvent.click(radios()[4]);
    after(200);
    expect(cardName()).toBe('Acidity');
    after(50);
    expect(cardName()).toBe('Body');
    fireEvent.click(button('Back'));
    fireEvent.click(radios()[4]);
    after(1000);
    expect([cardName(), radios()[4].getAttribute('aria-checked')]).toEqual(['Acidity', 'false']);
    expect(edits.at(-1)).toEqual(['C', { grid: { acidity: null } }]);
    // A tap that is still to move on does not move the card somebody has gone to since.
    fireEvent.click(radios()[0]);
    fireEvent.click(button('Back'));
    after(1000);
    expect(cardName()).toBe('Aroma / Nose');
  });

  test('a dot for each field says which are filled in and leads there; a glass opens at its first empty field', () => {
    drill({}, { C: { grid: { nose: 'roses', acidity: 2 }, guess: { vintage: '2016' } } });
    expect(cardName()).toBe('Body');
    expect(dots()).toEqual([['Aroma / Nose', true, null], ['Acidity', true, null], ['Body', false, 'step'], ['Vintage', true, null], ['Your score', false, null]]);
    fireEvent.click(document.querySelectorAll('.tasting-grid-dot')[0]);
    expect(screen.getByRole('textbox', { name: 'Aroma / Nose' }).value).toBe('roses');
    // On the next glass it starts from the top; the first card has nothing before it.
    fireEvent.click(screen.getByRole('button', { name: 'Wine B, scored' }));
    expect([letter(), cardName(), button('Back').disabled]).toEqual(['Wine B', 'Aroma / Nose', true]);
  });

  test('the last card leads to the next wine, and on the last wine to none', () => {
    const glasses = tastingView().glasses.map((g) => (g.revealed ? g : { ...g, my: null }));
    drill({ glasses, gridFields: ['acidity'], guessFields: [] });
    expect(letter()).toBe('Wine B');
    fireEvent.click(radios()[0]);
    after(250);
    fireEvent.click(screen.getAllByRole('button', { name: 'Next wine' }).at(-1));
    expect([letter(), cardName()]).toEqual(['Wine C', 'Acidity']);
    fireEvent.click(button('Next'));
    // Only the arrow above the glass is left of that name, and it is off.
    expect(screen.getAllByRole('button', { name: 'Next wine' }).map((one) => one.disabled)).toEqual([true]);
  });

  test('a grape that is being typed is the taster\'s, whatever they press next', () => {
    drill({ gridFields: ['acidity'], guessFields: [{ field: 'grape', points: 10 }] }, { C: { grid: { acidity: 2 } } });
    expect(cardName()).toBe('Grape');
    const field = screen.getByRole('combobox');
    act(() => { field.focus(); });
    fireEvent.change(field, { target: { value: 'Nebbiolo' } });
    fireEvent.click(button('Next'));
    expect(edits.at(-1)).toEqual(['C', { guess: expect.objectContaining({ grapes: [{ id: null, name: 'Nebbiolo' }] }) }]);
    expect(cardName()).toBe('Your score');
  });

  test('the host turns it off, and the glass shows all of its fields at once, with what was filled in', () => {
    vi.useFakeTimers();
    const mine = { C: { grid: { nose: 'roses', acidity: 2 } } };
    const { rerender } = render(<Table tasting={tastingView({ gridFields: FIELDS, drill: true })} mine={mine} />);
    expect(cardName()).toBe('Body');
    rerender(<Table tasting={tastingView({ gridFields: FIELDS, drill: false, version: 6 })} mine={mine} />);
    expect(document.querySelector('.tasting-grid-card')).toBeNull();
    expect(screen.getByRole('radio', { name: '2 medium-', checked: true })).toBeTruthy();
    expect(screen.getAllByRole('radiogroup')).toHaveLength(2);
  });

  test('where the wines are ranked the last card is the note, and the order stands under the glass', () => {
    vi.useFakeTimers();
    render(<Table tasting={rankedView({ gridFields: ['acidity'], drill: true })} mine={{}} />);
    fireEvent.click(radios()[1]);
    after(250);
    expect(cardName()).toBe('Your note');
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Your note' })).toBeTruthy();
    expect(document.querySelector('.tasting-order')).toBeTruthy();
  });
});
