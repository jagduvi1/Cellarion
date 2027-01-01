import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { plannedHostView, tastingView, answer, memoryStorage } from './__fixtures__/tasting';

// The same wine in two glasses of a semi-blind tasting. The server makes one
// row of it (backend services/tastingLineup), and wherever the wines are
// listed or picked from there is that one row, followed by "× 2": two rows
// that read the same would leave a taster to guess which of them is meant.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../WinePicker', () => ({ default: () => <input aria-label="wine search" /> }));
vi.mock('./TastingShare', () => ({ default: () => null }));

const { default: TastingRoom } = await import('./TastingRoom');

const BAROLO = { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016' };
const RIOJA = { name: 'Rioja', producer: 'Tondonia', vintage: '2011' };
const LINEUP = [{ id: 'pick-barolo', wine: BAROLO, count: 2 }, { id: 'pick-rioja', wine: RIOJA }];
const TWICE = 'Brovia — Barolo Cannubi 2016 ×\u00a02';
const ONCE = 'Tondonia — Rioja 2011';
const ASKED = { mode: 'semi_blind', guessFields: [{ field: 'wine', points: 10 }] };

let view;
let session;
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('print', vi.fn());
  auth = { user: { id: 'u1' }, apiFetch: vi.fn(async () => answer({})) };
  session = {
    by: 'u1',
    guest: false,
    load: vi.fn(async () => answer({ tasting: view })),
    saveEntry: vi.fn(async (id, letter, fields) => answer({ entry: { letter, score: null, scale: '100', note: '', guess: fields.guess }, version: 5 })),
    vocabulary: vi.fn(async () => answer({ countries: [], regions: [], grapes: [] })),
  };
});
afterEach(() => { vi.unstubAllGlobals(); });
const show = (tasting) => {
  view = tasting;
  return render(<MemoryRouter><TastingRoom session={session} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={() => {}} /></MemoryRouter>);
};
const itemsUnder = (list) => within(list).getAllByRole('listitem').map((li) => li.textContent);
const choices = (select) => [...select.options].map((option) => [option.value, option.textContent]);
const MENU = [['', '–'], ['pick-barolo', TWICE], ['pick-rioja', ONCE]];

/** The host, who holds the key: a row for each of the three bottles in the flight, and the line-up beside it. */
const hosts = (over = {}) => {
  const planned = plannedHostView();
  const bottles = [BAROLO, RIOJA, BAROLO];
  return {
    ...planned,
    ...ASKED,
    lineup: LINEUP,
    flight: planned.flight.map((row, i) => ({ ...row, wine: bottles[i], pick: ['pick-barolo', 'pick-rioja', 'pick-barolo'][i] })),
    ...over,
  };
};
const atTheTable = (over = {}) => ({
  ...hosts(),
  status: 'running',
  me: { ...plannedHostView().me, holdsKey: true },
  can: { ...plannedHostView().can, arrange: false, start: false, reveal: true, score: true },
  glasses: ['A', 'B', 'C'].map((letter, i) => ({ letter, flight: 1, revealed: false, wine: [BAROLO, RIOJA, BAROLO][i], my: null, scoredBy: [], paper: [] })),
  ...over,
});

test('in the lobby and at the table the wines are listed once each, with the letters of the glasses that are revealed', async () => {
  const waiting = show(tastingView({ ...ASKED, status: 'planned', glasses: null, flight: LINEUP }));
  expect(itemsUnder((await screen.findByRole('heading', { name: 'The wines, in no particular order' })).parentElement)).toEqual([TWICE, ONCE]);
  waiting.unmount();

  const listed = async () => itemsUnder((await screen.findByText('The wines, in no particular order')).closest('details'));
  const running = show(tastingView({ ...ASKED, flight: [{ ...LINEUP[0], letters: ['A'] }, LINEUP[1]] }));
  expect(await listed()).toEqual([`A ${TWICE}`, ONCE]);
  running.unmount();
  show(tastingView({ ...ASKED, flight: [{ ...LINEUP[0], letters: ['A', 'C'] }, LINEUP[1]] }));
  expect(await listed()).toEqual([`A, C ${TWICE}`, ONCE]);
});

test('"which wine" offers it once, to a taster and to the host whose flight has both bottles, and sends the row that was picked', async () => {
  const taster = show(tastingView({ ...ASKED, flight: LINEUP }));
  const menu = await screen.findByLabelText('Which wine');
  expect(choices(menu)).toEqual(MENU);
  fireEvent.change(menu, { target: { value: 'pick-barolo' } });
  await waitFor(() => expect(session.saveEntry).toHaveBeenCalledWith('tasting1', 'C', { guess: expect.objectContaining({ wine: 'pick-barolo' }) }), { timeout: 3000 });
  taster.unmount();

  show(atTheTable());
  expect(choices(await screen.findByLabelText('Which wine'))).toEqual(MENU);
  // The bottles are managed one by one all the same.
  fireEvent.click(screen.getByRole('tab', { name: 'Host' }));
  const flight = document.querySelector('.tasting-flight-rows');
  expect(within(flight).getAllByRole('button', { name: /^Remove/ }).map((button) => button.getAttribute('aria-label'))).toEqual(['Remove Brovia — Barolo Cannubi 2016', 'Remove Tondonia — Rioja 2011', 'Remove Brovia — Barolo Cannubi 2016']);
});

test('the sheet of somebody on paper has it once, on the host\'s screen and in print', async () => {
  const olga = { id: 't-olga', name: 'Olga', role: 'taster', state: 'joined', guest: true, me: false, paper: true };
  show(atTheTable({ tasters: [...plannedHostView().tasters, olga] }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
  fireEvent.click(screen.getByRole('button', { name: 'Olga' }));
  const sheet = screen.getByRole('dialog', { name: 'Olga' });
  for (const menu of within(sheet).getAllByLabelText('Which wine')) expect(choices(menu)).toEqual(MENU);
  await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Done' })); });

  fireEvent.click(screen.getByRole('button', { name: 'Print scoring sheets' }));
  const paper = document.querySelector('.tasting-print');
  expect(itemsUnder(paper)).toEqual([TWICE, ONCE]);
  // As many lines to write on as there are glasses.
  expect(within(paper).getAllByRole('row')).toHaveLength(4);
});

test('before the start the host prints the same list, from the bottles they have put in', async () => {
  show(hosts());
  fireEvent.click(await screen.findByRole('button', { name: 'Print scoring sheets' }));
  expect(itemsUnder(document.querySelector('.tasting-print'))).toEqual([TWICE, ONCE]);
});

test('with the results a guess that named it says the wine, for either glass', async () => {
  const [revealed] = tastingView().glasses;
  const guess = { wine: 'pick-barolo', grapes: [], country: null, region: null, appellation: '', vintage: '', producer: '', price: null };
  const glasses = ['A', 'B'].map((letter) => ({
    ...revealed, letter, wine: { ...BAROLO, wineId: null }, answer: {},
    scores: [{ taster: 't-ben', score: 84, scale: '100', note: '', guess, points: { points: 10, of: 10, fields: {} } }],
  }));
  show(tastingView({ ...ASKED, status: 'revealed', flight: [{ ...LINEUP[0], letters: ['A', 'B'] }, LINEUP[1]], glasses, leaderboard: [{ taster: 't-ben', points: 20, of: 20 }] }));
  await screen.findByText('Best guessers');
  expect([...document.querySelectorAll('.tasting-ranked-guess')].map((line) => line.textContent)).toEqual(Array(2).fill('Guess: Brovia — Barolo Cannubi 2016 (10 of 10 points)'));
});
