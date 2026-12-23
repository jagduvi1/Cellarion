import { render, screen, fireEvent, within } from '@testing-library/react';
import { plannedHostView, tastingView } from './__fixtures__/tasting';

// What a tasting prints: scoring sheets for people without a phone, and the
// results. The sheet lies on the table for all to read, so in a blind
// tasting it has the letters and nothing else, whoever prints it.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({}) }));

const { default: TastingPrint } = await import('./TastingPrint');

const WINES = [
  { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016' },
  { name: 'Chablis Les Clos', producer: 'Dauvissat', vintage: '2020' },
  { name: 'Rioja', producer: 'Tondonia', vintage: '2011' },
];
const ANY_WINE = /Barolo|Brovia|Chablis|Dauvissat|Rioja|Tondonia/;
/** The host who holds the key of a running tasting: every glass on their screen is named. */
const holdingTheKey = (over = {}) => plannedHostView({
  status: 'running',
  me: { ...plannedHostView().me, holdsKey: true },
  glasses: tastingView().glasses.map((g, i) => ({ ...g, wine: WINES[i] })),
  ...over,
});
const sheets = () => fireEvent.click(screen.getByRole('button', { name: 'Print scoring sheets' }));
const results = () => fireEvent.click(screen.getByRole('button', { name: 'Print the results' }));
const paper = () => document.querySelector('.tasting-print');
const rowsOf = (table) => within(table).getAllByRole('row').map((row) => [...row.children].map((c) => c.textContent));
const tables = () => [...paper().querySelectorAll('table')];

let onPaperWhenPrinted;
beforeEach(() => {
  onPaperWhenPrinted = null;
  vi.stubGlobal('print', vi.fn(() => { onPaperWhenPrinted = paper() && paper().textContent; }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('the scoring sheet', () => {
  test('has the tasting\'s name and date, a line for a name, and a row for each glass, and is there when the browser prints', () => {
    render(<TastingPrint tasting={tastingView({ date: '2027-01-15T18:00:00.000Z', place: 'Storgatan 5' })} />);
    // Nothing of it is on the page until it is asked for.
    expect(paper()).toBeNull();
    sheets();
    expect(window.print).toHaveBeenCalledTimes(1);
    expect(onPaperWhenPrinted).toBe(paper().textContent);
    expect(within(paper()).getByRole('heading').textContent).toBe('Friday flight');
    expect(paper().textContent).toContain('2027');
    expect(paper().textContent).toContain('Storgatan 5');
    expect(paper().textContent).toContain('Name:');
    expect(rowsOf(tables()[0])).toEqual([['', 'Score (50–100)', 'Notes'], ['A', '', ''], ['B', '', ''], ['C', '', '']]);
    // Who writes on paper is told what everyone else is told on their screen.
    expect(paper().textContent).toContain('shown to everyone in the tasting when the host reveals it');
  });

  test('who writes on it reads that their name, scores and notes are kept, for how long, and whom to ask to delete them', () => {
    render(<TastingPrint tasting={tastingView()} />);
    sheets();
    expect(paper().textContent).toMatch(/Your name, scores and notes are kept with the tasting/);
    expect(paper().textContent).toMatch(/deleted 30 days after it closes, or sooner if you ask the host/);
    // Before the glasses: a long flight takes what stands below it to a second page.
    const told = [...paper().querySelectorAll('p')].find((p) => /are kept with the tasting/.test(p.textContent));
    expect(told.compareDocumentPosition(tables()[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('the rest of the page is told to stay off the paper before the browser prints, and only for as long as there is something to print', () => {
    const told = () => document.body.classList.contains('tasting-printing');
    const { unmount } = render(<TastingPrint tasting={tastingView()} />);
    expect(told()).toBe(false);
    let whenPrinted = null;
    window.print.mockImplementation(() => { whenPrinted = told(); });
    sheets();
    expect(whenPrinted).toBe(true);
    unmount();
    expect(told()).toBe(false);
  });

  test.each(['semi_blind', 'blind', 'double_blind'])('in a %s tasting it has letters only, also when the one who prints it holds the key and a wine is revealed', (mode) => {
    render(<TastingPrint tasting={holdingTheKey({ mode })} />);
    sheets();
    expect(paper().textContent).not.toMatch(ANY_WINE);
    expect(rowsOf(tables()[0]).slice(1).map((row) => row[0])).toEqual(['A', 'B', 'C']);
  });

  test('in an open tasting each row names its wine', () => {
    render(<TastingPrint tasting={holdingTheKey({ mode: 'open' })} />);
    sheets();
    expect(rowsOf(tables()[0]).slice(1).map((row) => row[0])).toEqual([
      'ABrovia — Barolo Cannubi 2016', 'BDauvissat — Chablis Les Clos 2020', 'CTondonia — Rioja 2011',
    ]);
  });

  test('it has a column for each thing guessed, the price in its currency', () => {
    render(<TastingPrint tasting={tastingView({ guessFields: [{ field: 'grape', points: 10 }, { field: 'price', points: 10 }], currency: 'SEK', scale: '20' })} />);
    sheets();
    expect(rowsOf(tables()[0])[0]).toEqual(['', 'Score (1–20)', 'Grape', 'Price (SEK)', 'Notes']);
    expect(rowsOf(tables()[0])[1]).toHaveLength(5);
  });

  test('before the start it has the letters the start will deal: no name in a blind tasting, the pouring order in an open one', () => {
    const planned = plannedHostView({ mode: 'blind' });
    const { rerender } = render(<TastingPrint tasting={planned} />);
    sheets();
    expect(rowsOf(tables()[0]).slice(1).map((row) => row[0])).toEqual(['A', 'B', 'C']);
    expect(paper().textContent).not.toMatch(ANY_WINE);

    // The first wine is poured last, in a second flight.
    const flight = planned.flight.map((row, i) => ({ ...row, flight: i === 0 ? 2 : 1 }));
    rerender(<TastingPrint tasting={{ ...planned, mode: 'open', flight }} />);
    expect(rowsOf(tables()[0]).slice(1).map((row) => row[0])).toEqual([
      'ADauvissat — Chablis Les Clos 2020', 'BTondonia — Rioja 2011', 'CBrovia — Barolo Cannubi 2016',
    ]);
  });

  test('without a wine there is nothing to print', () => {
    render(<TastingPrint tasting={plannedHostView({ flight: [], counts: { wines: 0, flights: 0, tasters: 1, revealed: 0 } })} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('the results', () => {
  const [first] = tastingView().glasses;
  const revealedGlass = (letter, wine, rank, average, scores) => ({
    ...first, letter, wine, result: { ...first.result, rank, average, count: scores.length },
    scores: scores.map(([taster, score, scale = '100']) => ({ taster, score, scale, note: '' })),
  });

  test('are offered once a wine is revealed', () => {
    const hidden = tastingView().glasses.filter((g) => !g.revealed);
    const { rerender } = render(<TastingPrint tasting={tastingView({ glasses: hidden })} />);
    expect(screen.queryByRole('button', { name: 'Print the results' })).toBeNull();
    rerender(<TastingPrint tasting={tastingView()} />);
    expect(screen.getByRole('button', { name: 'Print the results' })).toBeTruthy();
  });

  test('list the revealed wines best first with average and count, then every taster\'s score for each', () => {
    render(<TastingPrint tasting={tastingView({ glasses: [
      revealedGlass('A', WINES[0], 2, 85, [['t-me', 84], ['t-ben', 86]]),
      revealedGlass('B', WINES[1], 1, 91, [['t-me', 91], ['t-gone', 4.5, '5']]),
      { letter: 'C', flight: 1, revealed: false, wine: null, my: { score: 60, scale: '100', note: 'corked?' } },
    ] })} />);
    results();
    expect(onPaperWhenPrinted).toBe(paper().textContent);
    const [ranking, scores] = tables();
    expect(rowsOf(ranking)).toEqual([
      ['1', 'BDauvissat — Chablis Les Clos 2020', '91pts', '2 scores'],
      ['2', 'ABrovia — Barolo Cannubi 2016', '85pts', '2 scores'],
    ]);
    // A score given on another scale says so; somebody who is no longer named is still counted.
    expect(rowsOf(scores)).toEqual([['', 'A', 'B'], ['Me', '84', '91'], ['Ben', '86', '–'], ['A taster', '–', '4.5★']]);
    // Nothing of the wine still hidden, the asker's own entry for it included.
    expect(paper().textContent).not.toMatch(/60|corked/);
  });

  test('a long flight is printed in tables a sheet of paper has room for', () => {
    const glasses = Array.from({ length: 14 }, (_, i) => revealedGlass('ABCDEFGHIJKLMN'[i], WINES[0], i + 1, 80, [['t-me', 80]]));
    render(<TastingPrint tasting={tastingView({ glasses })} />);
    results();
    const [, one, two] = tables();
    expect(rowsOf(one)[0]).toHaveLength(13);
    expect(rowsOf(two)).toEqual([['', 'M', 'N'], ['Me', '80', '80']]);
  });
});
