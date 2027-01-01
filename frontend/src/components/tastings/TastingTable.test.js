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
  expect([...entry.children].map((el) => el.className.split(' ')[0])).toEqual(['tasting-score', 'help-text', 'tasting-note', 'help-text', 'tasting-guess', 'tasting-save-state']);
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

test('the words on how to give a score stand under the slider they are about until there is a score, and keep their room after it', () => {
  show({ gridFields: [], guessFields: [{ field: 'vintage', points: 10 }] });
  const how = screen.getByText('Drag, tap − and +, or type a score.');
  expect(how.previousElementSibling.className).toMatch(/^tasting-score/);
  expect(how).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Higher' }));
  expect(how).toBeInTheDocument();
  expect(how).not.toBeVisible();
});

test('each of the two lines in their own words says what to look for, one field at a time too', () => {
  for (const drill of [false, true]) {
    const { unmount } = show({ gridFields: ['appearance', 'nose'], drill });
    expect(screen.getByRole('textbox', { name: 'Appearance' }).placeholder).toBe('What colour is it, and how deep?');
    if (drill) fireEvent.click(button('Next'));
    expect(screen.getByRole('textbox', { name: 'Aroma / Nose' }).placeholder).toBe('What do you smell?');
    unmount();
  }
});

test('a glass whose levels are all placed still has its score to come: the table opens on it, and its dot does not say that it is scored', () => {
  const my = { score: null, scale: '100', note: '', grid: { nose: 'roses', acidity: 4, body: 2 } };
  const withB = (more) => tastingView().glasses.map((g) => (g.letter === 'B' ? { ...g, my: { ...my, ...more } } : g));
  const { unmount } = show({ glasses: withB({}), guessFields: [{ field: 'vintage', points: 10 }] });
  expect(letter()).toBe('Wine B');
  expect([button('Wine B, scored'), Boolean(button('Wine B'))]).toEqual([null, true]);
  unmount();
  show({ glasses: withB({ score: 90 }) });
  expect(letter()).toBe('Wine C');
  expect(button('Wine B, scored')).toBeTruthy();
});

describe('who reads what is entered', () => {
  const SHOWN = 'What you enter for a wine is shown to everyone in the tasting when the host reveals it.';
  const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  test('a taster is told before the first field of the grid that everyone is shown it, and once', () => {
    show();
    expect(before(screen.getByText(SHOWN), document.querySelector('.tasting-grid'))).toBe(true);
    // The note is described by it too, though it stands further up.
    expect(document.getElementById(screen.getByRole('textbox', { name: 'Your note' }).getAttribute('aria-describedby')).textContent).toBe(SHOWN);
  });

  test('one field at a time, it is there from the first card to the last', () => {
    show({ drill: true, gridFields: ['nose', 'acidity'] });
    for (const card of ['Aroma / Nose', 'Acidity', 'Your score']) {
      expect([cardName(), before(screen.getByText(SHOWN), document.querySelector('.tasting-grid-card'))]).toEqual([card, true]);
      if (button('Next')) fireEvent.click(button('Next'));
    }
  });

  test('where the wines are ranked too, beside what a ranking is', () => {
    render(<Table tasting={rankedView({ gridFields: FIELDS })} mine={{}} />);
    expect(before(screen.getByText(SHOWN), document.querySelector('.tasting-grid'))).toBe(true);
    expect(screen.getByText(/Your ranking and notes are shown to everyone/)).toBeTruthy();
    const said = screen.getByRole('textbox', { name: 'Your note' }).getAttribute('aria-describedby').split(' ').map((id) => document.getElementById(id).textContent);
    expect(said).toEqual([SHOWN, expect.stringMatching(/^You put the wines of each flight in order/)]);
  });
});

describe('a tasting that is not open, on the screen of whoever holds the key', () => {
  const NAMED = { B: { name: 'Chablis Les Clos', producer: 'Dauvissat', vintage: '2020' }, C: { name: 'Gran Reserva', producer: 'Tondonia', vintage: '2011' } };
  /** As the server answers them: with every wine by name. `mark` says that there are others who taste. */
  const holding = (mark, over = {}) => ({
    gridFields: [], guessFields: [{ field: 'vintage', points: 10 }],
    me: { ...tastingView().me, tasterId: 't-host', role: 'host', holdsKey: true },
    glasses: tastingView().glasses.map((g) => ({ ...g, ...(mark ? { noGuess: true } : {}), wine: NAMED[g.letter] || g.wine })),
    ...over,
  });
  const named = () => document.querySelector('.tasting-glass-wine').textContent;

  test('no name stands above a wine to score until it is revealed, whether others taste or not, and one field at a time neither', () => {
    for (const mark of [true, false]) {
      for (const drilled of [{}, { gridFields: FIELDS, drill: true }]) {
        const { unmount } = show(holding(mark, drilled));
        expect([letter(), named()]).toEqual(['Wine C', 'Served blind']);
        expect(document.body.textContent).not.toMatch(/Tondonia|Gran Reserva|Chablis/);
        fireEvent.click(button('Wine A, revealed'));
        expect(named()).toMatch(/Barolo Cannubi/);
        unmount();
      }
    }
  });

  test('where the wines are open the name is there, for them as for everybody', () => {
    show(holding(false, { mode: 'open' }));
    expect(named()).toMatch(/Gran Reserva/);
  });

  test('they are asked for no guess while others taste, and for one when they taste alone', () => {
    const { unmount } = show(holding(true));
    expect(screen.queryByText('Your guess')).toBeNull();
    expect(screen.getByRole('slider')).toBeTruthy();
    unmount();
    show(holding(false));
    expect(screen.getByText('Your guess')).toBeTruthy();
  });
});

test('nobody is asked to guess at the bottle they brought, all at once or one field at a time, and its name stays: it is their own', () => {
  const glasses = tastingView().glasses.map((g) => (g.letter === 'C' ? { ...g, noGuess: true, wine: { name: 'Gran Reserva', producer: 'Tondonia', vintage: '2011' } } : { ...g, my: null }));
  const bringing = { glasses, bring: true, keyHolder: 'bringers', guessFields: [{ field: 'vintage', points: 10 }], gridFields: ['acidity'] };
  const at = (one) => fireEvent.click(button(one));
  const { unmount } = show(bringing);
  at('Wine C');
  expect([document.querySelector('.tasting-glass-wine').textContent.includes('Gran Reserva'), screen.queryByText('Your guess')]).toEqual([true, null]);
  at('Wine B');
  expect(screen.getByText('Your guess')).toBeTruthy();
  unmount();
  show({ ...bringing, drill: true });
  at('Wine C');
  expect(dots().map(([name]) => name)).toEqual(['Acidity', 'Your score']);
  at('Wine B');
  expect(dots().map(([name]) => name)).toEqual(['Acidity', 'Your guess: Vintage', 'Your score']);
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
    expect([cardName(), screen.getAllByRole('textbox').length]).toEqual(['Your guess: Vintage', 1]);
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
    expect(dots()).toEqual([['Aroma / Nose', true, null], ['Acidity', true, null], ['Body', false, 'step'], ['Your guess: Vintage', true, null], ['Your score', false, null]]);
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

  test('"Next wine" takes the focus along to the first card of the next glass, which says which glass it is', () => {
    const glasses = tastingView().glasses.map((g) => (g.revealed ? g : { ...g, my: null }));
    drill({ glasses, gridFields: ['acidity'], guessFields: [] });
    // Nobody led here: the focus is where it was.
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(button('Next'));
    const next = screen.getAllByRole('button', { name: 'Next wine' }).at(-1);
    act(() => { next.focus(); });
    fireEvent.click(next);
    const heading = document.querySelector('.tasting-grid-card h3');
    expect([letter(), heading.textContent, document.activeElement]).toEqual(['Wine C', 'Acidity', heading]);
    expect(document.getElementById(heading.getAttribute('aria-describedby')).textContent).toBe('Wine C');
    // The dots stay on the page, and so does the focus on them.
    const dot = button('Wine B');
    act(() => { dot.focus(); });
    fireEvent.click(dot);
    expect([letter(), document.activeElement]).toEqual(['Wine B', dot]);
  });

  test('where the next glass is revealed already the focus goes to its letter, not to the top of the page', () => {
    const [a, b, c] = tastingView().glasses;
    drill({ glasses: [{ ...b, letter: 'A', my: null }, { ...a, letter: 'B' }, c], gridFields: ['acidity'], guessFields: [] });
    fireEvent.click(button('Next'));
    const next = screen.getAllByRole('button', { name: 'Next wine' }).at(-1);
    act(() => { next.focus(); });
    fireEvent.click(next);
    const title = document.querySelector('.tasting-glass-title');
    expect([letter(), document.activeElement]).toEqual(['Wine B', title]);
  });

  test('what is entered on the card a glass opened at leaves the taster on it', () => {
    drill();
    fireEvent.change(screen.getByRole('textbox', { name: 'Aroma / Nose' }), { target: { value: 'r' } });
    after(1000);
    expect([cardName(), screen.getByRole('textbox', { name: 'Aroma / Nose' }).value]).toEqual(['Aroma / Nose', 'r']);
  });

  test('a grape that is being typed is the taster\'s, whatever they press next', () => {
    drill({ gridFields: ['acidity'], guessFields: [{ field: 'grape', points: 10 }] }, { C: { grid: { acidity: 2 } } });
    expect(cardName()).toBe('Your guess: Grape');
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

  test('when the guess goes, since somebody else has joined whoever holds the key, they stay on the card they are on', () => {
    vi.useFakeTimers();
    const alone = { gridFields: ['acidity'], drill: true, guessFields: [{ field: 'vintage', points: 10 }, { field: 'price', points: 10 }] };
    const joined = { ...alone, glasses: tastingView().glasses.map((g) => ({ ...g, noGuess: true })), version: 6 };
    const at = (dot) => {
      const shown = render(<Table tasting={tastingView(alone)} mine={{}} />);
      fireEvent.click(document.querySelectorAll('.tasting-grid-dot')[dot]);
      const before = cardName();
      shown.rerender(<Table tasting={tastingView(joined)} mine={{}} />);
      const after = cardName();
      shown.unmount();
      return [before, after];
    };
    expect(at(3)).toEqual(['Your score', 'Your score']);
    expect(at(0)).toEqual(['Acidity', 'Acidity']);
    // A card that is gone gives way to the first one with nothing in it.
    expect(at(1)).toEqual(['Your guess: Vintage', 'Acidity']);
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
