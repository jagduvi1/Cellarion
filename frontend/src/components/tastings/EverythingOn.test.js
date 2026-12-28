import { useState } from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { plannedHostView, tastingView, answer } from './__fixtures__/tasting';

// A tasting with everything switched on: a grid, flavours, guesses, prices, a
// faulty bottle, people on paper, a line for the seats, a cost, a write-up. What
// each part looks like alone has its own tests; here that they stand together:
// the parts of a glass in one order wherever a glass is shown, the host's cards at
// the stages where they can do something, and nothing on the results that is empty.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../utils/featureFlags', () => ({ useFeature: () => true }));
vi.mock('../WinePicker', () => ({ default: () => <input aria-label="wine search" /> }));

const { default: HostPanel } = await import('./HostPanel');
const { default: PaperSheet } = await import('./PaperSheet');
const { default: TastingPrint } = await import('./TastingPrint');
const { default: TastingResults } = await import('./TastingResults');
const { default: TastingTable } = await import('./TastingTable');

const ON = {
  gridFields: ['nose', 'acidity'], flavourMode: 'free', currency: 'SEK', showPrices: true,
  guessFields: [{ field: 'vintage', points: 10 }, { field: 'price', points: 10 }],
};
const GRID = { nose: 'tar', acidity: 4 };
const levels = (answers) => ({ acidity: { counts: [0, 0, 0, answers, 0], answers, average: answers ? 4 : null, mine: null } });

beforeEach(() => { auth = { user: { id: 'u1' }, apiFetch: vi.fn(async () => answer({})) }; });

describe('the parts of a glass stand in one order', () => {
  const GRIDDED = ['grid', 'flavours', 'guess', 'score', 'note'];
  const PLAIN = ['score', 'flavours', 'note', 'guess'];
  /** The parts by the order their elements stand in the page. */
  const inOrder = (root, selectors) => Object.entries(selectors)
    .map(([part, selector]) => [part, root.querySelector(selector)]).filter(([, el]) => el)
    .sort(([, a], [, b]) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)).map(([part]) => part);

  function Table({ tasting }) {
    const [typed, setTyped] = useState('');
    const entries = {
      entryOf: () => ({ score: null, note: '', guess: null, grid: null, flavours: [], scale: '100' }), edit: vi.fn(), stateOf: () => 'empty',
      flavourTextOf: () => typed, keepFlavourText: (letter, text) => setTyped(text), rankingOf: () => ({ order: [], rest: [], state: 'empty' }), flush: vi.fn(async () => {}),
    };
    return <TastingTable tasting={tasting} entries={entries} onShowResults={() => {}} />;
  }
  const FIELDS = { grid: '.tasting-grid', flavours: '.tasting-flavours', guess: '.tasting-facts', score: '.tasting-score', note: 'textarea' };

  test.each([['with a grid', ON, GRIDDED], ['without one', { ...ON, gridFields: [] }, PLAIN]])('%s: at the table and on the sheet the host types in from', (_, over, order) => {
    const table = render(<Table tasting={tastingView(over)} />);
    expect(inOrder(document.querySelector('.tasting-glass-entry'), FIELDS)).toEqual(order.filter((part) => part !== 'grid' || over.gridFields.length));
    table.unmount();

    const entries = { entryOf: () => ({ flavours: [] }), edit: vi.fn(), flush: vi.fn(), flavourTextOf: () => '', keepFlavourText: vi.fn() };
    render(<PaperSheet tasting={tastingView(over)} taster={{ id: 't-olga', name: 'Olga' }} entries={entries} onClose={() => {}} />);
    // The score stands in the table the sheet is opened from.
    expect(inOrder(screen.getByRole('group', { name: 'Wine B' }), FIELDS)).toEqual(order.filter((part) => part !== 'score' && (part !== 'grid' || over.gridFields.length)));
  });

  test('on a printed sheet with a grid, which is filled in from the top', () => {
    vi.stubGlobal('print', vi.fn());
    render(<TastingPrint tasting={tastingView(ON)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Print scoring sheets' }));
    const [boxes, fields] = document.querySelectorAll('.tasting-print-sheet tbody tr');
    expect(boxes.textContent).toMatch(/^AAroma \/ Nose:.*Acidity.*Flavours:$/);
    expect(fields.children).toHaveLength(4);
    expect([...document.querySelectorAll('.tasting-print-sheet thead th')].map((head) => head.textContent)).toEqual(['Vintage', 'Price (SEK)', 'Score (50–100)', 'Notes']);
    vi.unstubAllGlobals();
  });

  test('and in what the results tell of each taster, whose score stands by their name', () => {
    const TOLD = { score: '.tasting-ranked-score', grid: '.tasting-grid-summary', flavours: '.tasting-ranked-flavours', guess: '.tasting-ranked-guess', note: '.tasting-ranked-note' };
    const bens = { taster: 't-ben', score: 84, scale: '100', note: 'A bit closed', grid: GRID, flavours: [{ name: 'tar' }], guess: { vintage: '2015' }, points: { points: 5, of: 20 } };
    for (const [over, order] of [[ON, ['score', 'grid', 'flavours', 'guess', 'note']], [{ ...ON, gridFields: [] }, ['score', 'flavours', 'note', 'guess']]]) {
      const glass = { ...tastingView().glasses[0], scores: [{ ...bens, grid: over.gridFields.length ? GRID : undefined }], levels: over.gridFields.length ? levels(1) : undefined };
      const page = render(<MemoryRouter><TastingResults tasting={tastingView({ ...over, glasses: [glass] })} answers={null} /></MemoryRouter>);
      expect(inOrder(screen.getByText('Ben').closest('li'), TOLD)).toEqual(order);
      page.unmount();
    }
  });
});

describe('the host\'s side', () => {
  const cost = { total: 2940, gone: 0, heads: 3, share: 980, mine: { inSplit: true, paid: false }, people: [] };
  const page = { name: 'Friday flight', date: null, mode: 'blind', method: 'score', scale: '100', text: '', wines: [] };
  const paper = {
    entryOf: () => ({ score: null, scale: '100', flavours: [] }), stateOf: () => 'empty', scoreField: () => null, unfinished: () => false, unplaced: [], misfit: null, waiting: false, flush: vi.fn(async () => {}),
  };
  const reference = { levels: { acidity: { from: 4, to: 4, source: 'ai' } } };
  /** What the host of an evening with everything on is sent at this stage (backend services/tastingView). */
  const evening = (status, over = {}) => {
    const [running, closed] = [status === 'running', status === 'closed'];
    const glasses = tastingView().glasses.map((g) => (running && !g.revealed
      ? { ...g, wine: { name: 'Rioja', producer: 'Tondonia', vintage: '2011' }, scoredBy: [], faulty: g.letter === 'C' }
      : { ...tastingView().glasses[0], letter: g.letter }));
    return plannedHostView({
      ...ON, guessFields: [{ field: 'vintage', points: 10 }], status, seats: 3, cost, glasses,
      me: { ...plannedHostView().me, holdsKey: true },
      can: { ...plannedHostView().can, arrange: false, start: false, edit: !closed, addWines: running, invite: running, seat: running, reveal: running, markFaulty: !closed, close: !closed, cost: true, writeup: closed, publish: closed, makeGroup: true },
      tasters: [...plannedHostView().tasters, { id: 't-olga', name: 'Olga', role: 'taster', state: 'joined', guest: true, paper: true }],
      flight: plannedHostView().flight.map((row, i) => ({ ...row, letter: 'ABC'[i], revealed: glasses[i].revealed, reference })),
      ...(closed ? { writeup: { published: false, token: null, publishedAt: null, text: '', editedAt: null, takenDown: false, page }, guestsDeletedAt: '2027-02-09T20:00:00.000Z' } : {}),
      ...over,
    });
  };
  const show = (tasting) => render(
    <MemoryRouter><HostPanel tasting={tasting} act={vi.fn(async () => ({}))} by="u1" vocabulary={null} paper={paper} lookAgain={vi.fn()} onDeleted={() => {}} /></MemoryRouter>,
  );
  const cards = () => screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);

  test.each([
    ['running', ['Reveal', 'The key', 'People without a phone', 'People', 'Faulty bottle, leave it out of the results', 'The flight', 'Tasting grid', 'Cost of the evening', 'Close the tasting']],
    ['revealed', ['Cost of the evening', 'Faulty bottle, leave it out of the results', 'The flight', 'People', 'Close the tasting']],
    ['closed', ['Write-up', 'Cost of the evening', 'People']],
  ])('%s: the cards that can do something then, what is needed first ahead', (status, expected) => {
    show(evening(status));
    expect(cards()).toEqual(expected);
    expect(screen.getByRole('button', { name: 'Delete this tasting' })).toBeTruthy();
  });

  test('with the results in the flight is there for the prices, and not where the reveal has told them because they were guessed', () => {
    show(evening('revealed', { guessFields: [{ field: 'price', points: 10 }] }));
    expect(cards()).toEqual(['Cost of the evening', 'Faulty bottle, leave it out of the results', 'People', 'Close the tasting']);
  });

  test('no card is without something to do: of a closed tasting whose guests are gone and that is in a group already the people are not listed', () => {
    const members = evening('closed').tasters.filter((taster) => !taster.guest);
    show(evening('closed', { tasters: members, can: { ...evening('closed').can, makeGroup: false } }));
    expect(cards()).toEqual(['Write-up', 'Cost of the evening']);
  });

  test('every card has something in it to press or to fill in', () => {
    for (const status of ['running', 'revealed', 'closed']) {
      const shown = show(evening(status));
      // The key is read off the screen and written on the bags.
      const idle = [...document.querySelectorAll('.tasting-host .tasting-card')].filter((card) => !card.querySelector('button, input, textarea, summary')).map((card) => card.textContent);
      expect([status, idle]).toEqual([status, []]);
      shown.unmount();
    }
  });
});

describe('the results open on nothing that is empty', () => {
  const glassA = (over) => ({ ...tastingView().glasses[0], flavours: null, levels: levels(0), reference: null, ...over });
  const show = (over) => render(<MemoryRouter><TastingResults tasting={tastingView({ ...ON, guessFields: [], calibration: [], leaderboard: [], glasses: [glassA(over)] })} answers={null} /></MemoryRouter>);
  const rowsOpen = () => [...document.querySelectorAll('.tasting-ranked summary')].map((one) => one.textContent);
  const nobody = { my: null, scores: [], result: { average: null, low: null, high: null, spread: null, count: 0, rank: null, mostDivisive: false, myDelta: null } };

  test('a wine nobody entered anything for has no list of scores and no structure to open', () => {
    show(nobody);
    expect(rowsOpen()).toEqual([]);
    expect(document.querySelectorAll('.tasting-card')).toHaveLength(0);
  });

  test('one that has a profile to look at still opens on that', () => {
    show({ ...nobody, reference: { levels: { acidity: { from: 4, to: 5, source: 'ai' } } } });
    expect(rowsOpen()).toEqual(['Structure']);
  });

  test('the words of one taster alone are by their score and are no block of the group\'s', () => {
    show({ flavours: { tasters: 1, group: [], mine: [], profile: null } });
    expect(rowsOpen()).toEqual(['Everyone\'s scores and notes']);
    expect(within(document.querySelector('.tasting-ranked')).queryByText('Flavours')).toBeNull();
  });

  test('after a guest\'s entries are deleted a wine opens only on what is kept of it', () => {
    show({ ...nobody, flavours: { tasters: 1, group: [], mine: [], profile: null } });
    expect(rowsOpen()).toEqual([]);
    document.body.innerHTML = '';
    show({ ...nobody, flavours: { tasters: 3, group: [{ name: 'tar', count: 2, mine: false }], mine: [], profile: null } });
    expect(rowsOpen()).toEqual(['Everyone\'s scores and notes']);
  });
});
