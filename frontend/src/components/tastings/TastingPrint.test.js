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

  test('who writes on it reads that their name and what they write are kept, for how long, and whom to ask to delete them', () => {
    render(<TastingPrint tasting={tastingView()} />);
    sheets();
    expect(paper().textContent).toMatch(/Your name and what you write are kept with the tasting/);
    expect(paper().textContent).toMatch(/deleted 30 days after it closes, or sooner if you ask the host/);
    // By whom, and where to read more: a sheet has no link to tap.
    expect(paper().textContent).toMatch(/types in what you write here, in Cellarion/);
    expect(paper().textContent).toContain(`More: ${window.location.host}/privacy`);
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

  describe('of a semi-blind tasting where something is guessed', () => {
    const asked = (over = {}) => ({ mode: 'semi_blind', guessFields: [{ field: 'wine', points: 10 }, { field: 'vintage', points: 10 }], ...over });
    const listed = () => [...paper().querySelectorAll('li')].map((li) => li.textContent);
    const IN_ORDER = ['Brovia — Barolo Cannubi 2016', 'Dauvissat — Chablis Les Clos 2020', 'Tondonia — Rioja 2011'];
    // The host's rows stand in the order the wines are poured in, with the letters of the ones that are revealed.
    const poured = (view) => [2, 0, 1].map((i, at) => ({ ...view.flight[i], letter: 'ABC'[at], revealed: at === 0 }));

    test('it names the wines there are to choose from, by name and with no letter beside one, whoever prints it', () => {
      const host = holdingTheKey(asked());
      const { rerender } = render(<TastingPrint tasting={{ ...host, flight: poured(host), lineup: WINES.map((wine, i) => ({ id: `pick-${i}`, wine })) }} />);
      sheets();
      expect(within(paper()).getByRole('heading', { name: 'The wines, in no particular order' })).toBeTruthy();
      expect(listed()).toEqual(IN_ORDER);
      expect(rowsOf(tables()[0])).toEqual([['', 'Score (50–100)', 'Which wine', 'Vintage', 'Notes'], ['A', '', '', '', ''], ['B', '', '', '', ''], ['C', '', '', '', '']]);

      // A taster's own line-up, where the row of a revealed wine says its letter.
      const lineup = [WINES[1], WINES[2], WINES[0]].map((wine, i) => ({ id: `pick-${i}`, wine, ...(i === 0 ? { letters: ['B'] } : {}) }));
      rerender(<TastingPrint tasting={tastingView(asked({ flight: lineup }))} />);
      expect(listed()).toEqual(IN_ORDER);
    });

    test('where each taster brings a bottle the host\'s has the list once they are sent it, and before the start not a part of one', () => {
      const planned = plannedHostView(asked({ bring: true, keyHolder: 'bringers' }));
      planned.flight = [planned.flight[0], { id: 'w-b', bag: 2, flight: 1, revealed: false, letter: null, wine: null, broughtBy: 'Anna' }, planned.flight[2]];
      const { rerender } = render(<TastingPrint tasting={planned} />);
      sheets();
      expect(listed()).toEqual([]);
      expect(paper().textContent).not.toMatch(/no particular order|Barolo|Anna/);
      rerender(<TastingPrint tasting={{ ...holdingTheKey(asked({ bring: true, keyHolder: 'bringers' })), flight: planned.flight, lineup: WINES.map((wine) => ({ wine })) }} />);
      expect(listed()).toEqual(IN_ORDER);
    });

    test('nothing of the wines is on the sheet of a blind one', () => {
      for (const mode of ['blind', 'double_blind']) {
        const shown = render(<TastingPrint tasting={holdingTheKey(asked({ mode, guessFields: [{ field: 'vintage', points: 10 }] }))} />);
        sheets();
        expect(paper().textContent).not.toMatch(ANY_WINE);
        shown.unmount();
      }
    });
  });

  test('it is offered for as long as something can be entered: once every wine is revealed only the results are', () => {
    const offered = () => screen.queryAllByRole('button').map((button) => button.textContent);
    const done = tastingView().glasses.map((g) => ({ ...tastingView().glasses[0], letter: g.letter }));
    for (const status of ['revealed', 'closed']) {
      const shown = render(<TastingPrint tasting={tastingView({ status, glasses: done })} />);
      expect([status, offered()]).toEqual([status, ['Print the results']]);
      shown.unmount();
    }
    render(<TastingPrint tasting={tastingView()} />);
    expect(offered()).toEqual(['Print scoring sheets', 'Print the results']);
  });

  test('without a wine there is nothing to print', () => {
    render(<TastingPrint tasting={plannedHostView({ flight: [], counts: { wines: 0, flights: 0, tasters: 1, revealed: 0 } })} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('where the wines are ranked', () => {
  const [first] = tastingView().glasses;
  const hidden = (letter, flight) => ({ letter, flight, revealed: false, wine: null, my: null });
  const ranked = (over = {}) => tastingView({ method: 'rank', counts: { wines: 3, flights: 1, tasters: 3, revealed: 0 }, glasses: ['A', 'B', 'C'].map((letter) => hidden(letter, 1)), ...over });
  const flights = () => [...paper().querySelectorAll('h2')].map((h) => h.textContent);
  const twoFlights = (over = {}) => ranked({ counts: { wines: 5, flights: 2, tasters: 3, revealed: 0 }, glasses: [hidden('A', 1), hidden('B', 1), hidden('C', 2), hidden('D', 2), hidden('E', 1)], ...over });

  test('the sheet has a column for the place in the score\'s stead, and says what a place is', () => {
    render(<TastingPrint tasting={ranked({ guessFields: [{ field: 'vintage', points: 10 }] })} />);
    sheets();
    expect(rowsOf(tables()[0])).toEqual([['', 'Ranking (1–3)', 'Vintage', 'Notes'], ['A', '', '', ''], ['B', '', '', ''], ['C', '', '', '']]);
    expect(paper().textContent).not.toMatch(/Score|50–100/);
    expect(paper().textContent).toContain('You put the wines of each flight in order, best first.');
    expect(flights()).toEqual([]);
  });

  test('it goes flight by flight, a late bottle with its own flight, and each flight has its own places', () => {
    render(<TastingPrint tasting={twoFlights()} />);
    sheets();
    expect(flights()).toEqual(['Flight 1', 'Flight 2']);
    expect(tables().map((table) => rowsOf(table).map((row) => row[0] || row[1]))).toEqual([['Ranking (1–3)', 'A', 'B', 'E'], ['Ranking (1–2)', 'C', 'D']]);
  });

  test('before the start the host prints the flights as arranged; who is not told how many wines are in each gets the sheet with the start', () => {
    const planned = plannedHostView({ method: 'rank', mode: 'blind', counts: { wines: 3, flights: 2, tasters: 3, revealed: 0 } });
    const { rerender } = render(<TastingPrint tasting={{ ...planned, flight: planned.flight.map((row, i) => ({ ...row, flight: i === 0 ? 2 : 1 })) }} />);
    sheets();
    expect(tables().map((table) => rowsOf(table).slice(1).map((row) => row[0]))).toEqual([['A', 'B'], ['C']]);
    expect(paper().textContent).not.toMatch(ANY_WINE);

    const taster = ranked({ status: 'planned', glasses: null, counts: { wines: 3, flights: 2, tasters: 3, revealed: 0 } });
    rerender(<TastingPrint tasting={taster} />);
    expect(screen.queryByRole('button', { name: 'Print scoring sheets' })).toBeNull();
    // With one flight there is nothing to be told.
    rerender(<TastingPrint tasting={{ ...taster, counts: { ...taster.counts, flights: 1 } }} />);
    expect(screen.getByRole('button', { name: 'Print scoring sheets' })).toBeTruthy();
  });

  const done = (letter, flight, i, rank, average, ranks) => ({
    ...first, letter, flight, wine: WINES[i], my: null, result: { ...first.result, rank, average, count: ranks.length },
    scores: ranks.map(([taster, place]) => ({ taster, score: null, scale: '100', rank: place, note: '' })),
  });

  test('the results are a flight at a time, the lowest average rank first, with each taster\'s rank, and no unit after either', () => {
    render(<TastingPrint tasting={twoFlights({ glasses: [
      done('A', 1, 0, 2, 1.67, [['t-host', 2], ['t-me', 1], ['t-ben', 2]]),
      done('B', 1, 1, 1, 1.33, [['t-host', 1], ['t-me', 2], ['t-ben', 1]]),
      done('C', 2, 2, 1, 1, [['t-me', 1]]),
    ] })} />);
    results();
    expect(flights()).toEqual(['Flight 1', 'Flight 2']);
    const [one, ranksOfOne, two, ranksOfTwo] = tables();
    // Nobody left a wine out, so there is no column for how many ranked it.
    expect(rowsOf(one)).toEqual([['1', 'BDauvissat — Chablis Les Clos 2020', 'Average rank 1.33'], ['2', 'ABrovia — Barolo Cannubi 2016', 'Average rank 1.67']]);
    expect(rowsOf(ranksOfOne)).toEqual([['', 'A', 'B'], ['Hanna', '2', '1'], ['Me', '1', '2'], ['Ben', '2', '1']]);
    expect(rowsOf(two)).toEqual([['1', 'CTondonia — Rioja 2011', 'Average rank 1']]);
    expect(rowsOf(ranksOfTwo)).toEqual([['', 'C'], ['Me', '1']]);
    expect(paper().textContent).not.toMatch(/pts|scores/);
  });

  test('a wine that fewer ranked than the others of its flight says by how many', () => {
    render(<TastingPrint tasting={ranked({ glasses: [
      done('A', 1, 0, 1, 1, [['t-me', 1], ['t-ben', 1]]), done('B', 1, 1, 2, 2, [['t-me', 2]]),
    ] })} />);
    results();
    expect(rowsOf(tables()[0]).map((row) => row[3])).toEqual(['', 'Ranked by 1 of 2']);
  });
});

test('what the evening cost is on no paper, whoever prints it and at whatever stage', () => {
  const cost = { total: 4242, heads: 3, share: 1414, gone: 0, mine: { inSplit: true, paid: false }, people: [{ id: 't-host', inSplit: true, paid: false }] };
  const { rerender } = render(<TastingPrint tasting={tastingView({ currency: 'SEK', cost })} />);
  sheets();
  expect(paper().textContent).toContain('Friday flight');
  expect(paper().textContent).not.toMatch(/4.?242|1.?414|SEK|cost/i);
  rerender(<TastingPrint tasting={tastingView({ status: 'closed', currency: 'SEK', cost, glasses: tastingView().glasses.slice(0, 1) })} />);
  results();
  expect(paper().textContent).toContain('Barolo Cannubi');
  expect(paper().textContent).not.toMatch(/4.?242|1.?414|SEK|cost/i);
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
