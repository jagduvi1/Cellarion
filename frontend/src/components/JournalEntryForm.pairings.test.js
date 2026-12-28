/**
 * Removing a pairing row must leave every remaining row showing its OWN wine.
 *
 * WinePicker copies its `value` into local state once, at mount. Rows keyed by
 * their position would hand the removed row's picker to the next row, which
 * then showed the removed row's wine (and whose Clear wiped the wrong row).
 * The real WinePicker is rendered on purpose: that is where the state lives.
 */

import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../api/journal', () => ({ createJournalEntry: vi.fn(), updateJournalEntry: vi.fn() }));
vi.mock('../api/recommendations', () => ({ searchFriends: vi.fn() }));
vi.mock('../api/wines', () => ({ identifyWineByText: vi.fn() }));

// WinePicker's debounced registry search: always an empty result set.
const findsNothing = async () => ({ ok: true, json: async () => ({ bottles: [], wines: [] }) });
const apiFetch = vi.fn(findsNothing);
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ apiFetch: (...a) => apiFetch(...a), user: { _id: 'u1' } }) }));

vi.mock('react-i18next', () => {
  const t = (key, fallback) => (typeof fallback === 'string' ? fallback : key);
  return { useTranslation: () => ({ t }) };
});

const { createJournalEntry, updateJournalEntry } = await import('../api/journal');
const JournalEntryForm = (await import('./JournalEntryForm')).default;

const EXISTING = {
  _id: 'e1',
  date: '2026-10-01T00:00:00.000Z',
  title: 'Dinner',
  occasion: 'dinner',
  pairings: [
    { _id: 'p1', dish: 'Osso buco', bottle: null, wine: 'w1', wineName: 'Barolo', vintage: '', notes: 'first' },
    { _id: 'p2', dish: 'Oysters', bottle: null, wine: 'w2', wineName: 'Chablis', vintage: '', notes: 'second' },
    { _id: 'p3', dish: 'Lamb', bottle: null, wine: 'w3', wineName: 'Rioja', vintage: '', notes: 'third' },
  ],
};

const wineInputs = () => screen.getAllByPlaceholderText('Search wine...').map(el => el.value);
const dishInputs = () => screen.getAllByPlaceholderText('Dish (e.g. Osso buco)').map(el => el.value);
const removeButtons = () => document.querySelectorAll('.journal-form__pairing-remove');

beforeEach(() => {
  vi.clearAllMocks();
  const ok = { ok: true, json: async () => ({ entry: { _id: 'e1' } }) };
  createJournalEntry.mockResolvedValue(ok);
  updateJournalEntry.mockResolvedValue(ok);
  apiFetch.mockImplementation(findsNothing);
});

test('removing the middle pairing of an existing entry keeps each remaining row\'s own wine', () => {
  render(<JournalEntryForm existing={EXISTING} onClose={() => {}} onSaved={() => {}} />);
  expect(wineInputs()).toEqual(['Barolo', 'Chablis', 'Rioja']);

  fireEvent.click(removeButtons()[1]);

  expect(dishInputs()).toEqual(['Osso buco', 'Lamb']);
  expect(wineInputs()).toEqual(['Barolo', 'Rioja']);
});

test('saving after the removal sends the two surviving pairings and no client-only key', async () => {
  render(<JournalEntryForm existing={EXISTING} onClose={() => {}} onSaved={() => {}} />);
  fireEvent.click(removeButtons()[1]);
  fireEvent.click(screen.getByText('Update'));

  await waitFor(() => expect(updateJournalEntry).toHaveBeenCalledTimes(1));
  const payload = updateJournalEntry.mock.calls[0][2];
  expect(payload.pairings).toEqual([
    { dish: 'Osso buco', bottle: null, wine: 'w1', wineName: 'Barolo', vintage: '', notes: 'first', grid: null },
    { dish: 'Lamb', bottle: null, wine: 'w3', wineName: 'Rioja', vintage: '', notes: 'third', grid: null },
  ]);
  for (const p of payload.pairings) expect(p).not.toHaveProperty('_key');
});

test('an edit keeps each pairing\'s grid', async () => {
  const grid = { appearance: '', nose: 'roses', sweetness: 1, acidity: 5, tannin: null, alcohol: null, body: null, intensity: null, finish: null };
  const [first, second, third] = EXISTING.pairings;
  render(<JournalEntryForm existing={{ ...EXISTING, pairings: [first, { ...second, grid }, third] }} onClose={() => {}} onSaved={() => {}} />);
  // The row above it goes, and it is still the Chablis that was assessed.
  fireEvent.click(removeButtons()[0]);
  fireEvent.click(screen.getByText('Update'));
  await waitFor(() => expect(updateJournalEntry).toHaveBeenCalledTimes(1));
  expect(updateJournalEntry.mock.calls[0][2].pairings.map((p) => [p.wineName, p.grid])).toEqual([['Chablis', grid], ['Rioja', null]]);
});

test('an entry edited as the server sent it, its bottle and its wine in full, goes back with their ids: the line keeps its links', async () => {
  // As GET /api/journal hands an entry out (backend routes/journal.js).
  const barolo = { _id: 'w1', name: 'Barolo Cannubi', producer: 'Brovia', type: 'red' };
  const sent = [
    { _id: 'p1', dish: '', bottle: { _id: 'b1', vintage: '2016', wineDefinition: barolo }, wine: barolo, wineName: 'Brovia — Barolo Cannubi', vintage: '2016', notes: '91/100' },
    { _id: 'p2', dish: 'Oysters', bottle: null, wine: null, wineName: 'Typed in', vintage: '', notes: '' },
  ];
  render(<JournalEntryForm existing={{ ...EXISTING, pairings: sent }} onClose={() => {}} onSaved={() => {}} />);
  fireEvent.change(screen.getAllByPlaceholderText('Dish (e.g. Osso buco)')[0], { target: { value: 'Risotto' } });
  fireEvent.click(screen.getByText('Update'));
  await waitFor(() => expect(updateJournalEntry).toHaveBeenCalledTimes(1));
  expect(updateJournalEntry.mock.calls[0][2].pairings.map(({ dish, bottle, wine, wineName }) => [dish, bottle, wine, wineName])).toEqual([
    ['Risotto', 'b1', 'w1', 'Brovia — Barolo Cannubi'], ['Oysters', null, null, 'Typed in'],
  ]);
});

describe('a grid belongs to the wine it was filled in for', () => {
  const GRID = { appearance: '', nose: 'tar and roses', sweetness: null, acidity: null, tannin: 5, alcohol: null, body: null, intensity: null, finish: null };
  const BAROLO = { _id: 'w1', name: 'Barolo Cannubi', producer: 'Brovia' };
  const FOUND = {
    bottles: [{ _id: 'b7', vintage: '2019', wine: BAROLO }, { _id: 'b8', vintage: '2016', wine: BAROLO }],
    wines: [{ _id: 'w2', name: 'Chablis', producer: 'Dauvissat' }, BAROLO],
  };
  /** The form on one saved row, with a search that finds the wines above; as the journal page hands it over, its wine in full. */
  const open = (over = {}) => {
    apiFetch.mockImplementation(async () => ({ ok: true, json: async () => FOUND }));
    const row = { _id: 'p1', dish: '', bottle: null, wine: BAROLO, wineName: 'Brovia — Barolo Cannubi', vintage: '2016', notes: '91/100', grid: GRID, ...over };
    render(<JournalEntryForm existing={{ ...EXISTING, pairings: [row] }} onClose={() => {}} onSaved={() => {}} />);
  };
  const input = () => screen.getByPlaceholderText('Search wine...');
  const type = (value) => fireEvent.change(input(), { target: { value } });
  const pick = async (index) => {
    type('some wine');
    await screen.findByText('Wine register');
    fireEvent.click(document.querySelectorAll('.wine-picker__option')[index]);
  };
  const shown = () => screen.queryByText('tar and roses');
  const saved = async () => {
    fireEvent.click(screen.getByText('Update'));
    await waitFor(() => expect(updateJournalEntry).toHaveBeenCalledTimes(1));
    const [row] = updateJournalEntry.mock.calls[0][2].pairings;
    return [row.wineName, row.vintage, row.grid];
  };
  // As they stand in the list: the two bottles, then the registry's wines.
  const [OTHER_VINTAGE, SAME_VINTAGE, CHABLIS, SAME_WINE] = [0, 1, 2, 3];

  test('another wine chosen for the row leaves the grid behind, and the form shows that it goes', async () => {
    open();
    expect(shown()).toBeTruthy();
    await pick(CHABLIS);
    expect(shown()).toBeNull();
    expect(await saved()).toEqual(['Dauvissat Chablis', '', null]);
  });

  test('so does another vintage of the same wine', async () => {
    open();
    await pick(OTHER_VINTAGE);
    expect(await saved()).toEqual(['Brovia Barolo Cannubi', '2019', null]);
  });

  test('the same wine chosen again keeps it, from the registry or as the member\'s own bottle', async () => {
    open();
    await pick(CHABLIS);
    await pick(SAME_WINE);
    expect(shown()).toBeTruthy();
    await pick(SAME_VINTAGE);
    expect(await saved()).toEqual(['Brovia Barolo Cannubi', '2016', GRID]);
  });

  test('a name typed in its place is another wine, until it is the old one again', async () => {
    open();
    type('Some Chablis');
    expect(shown()).toBeNull();
    type('Brovia — Barolo Cannubi');
    expect(shown()).toBeTruthy();
    expect((await saved())[2]).toEqual(GRID);
  });

  test('a wine that was only typed in keeps it when its name is put right, not when a wine is chosen or the name taken away', async () => {
    open({ wine: null, wineName: 'Mystery Riocha', vintage: '' });
    type('Mystery Rioja');
    expect(shown()).toBeTruthy();
    type('');
    expect(shown()).toBeNull();
    await pick(CHABLIS);
    expect(shown()).toBeNull();
    type('Mystery Rioja');
    expect(await saved()).toEqual(['Mystery Rioja', '', GRID]);
  });
});

test('removing the middle of three newly added pairings keeps each remaining row\'s typed wine', async () => {
  render(<JournalEntryForm onClose={() => {}} onSaved={() => {}} />);
  fireEvent.click(screen.getByText(/Add pairing/));
  fireEvent.click(screen.getByText(/Add pairing/));

  const inputs = screen.getAllByPlaceholderText('Search wine...');
  fireEvent.change(inputs[0], { target: { value: 'Barolo' } });
  fireEvent.change(inputs[1], { target: { value: 'Chablis' } });
  fireEvent.change(inputs[2], { target: { value: 'Rioja' } });

  fireEvent.click(removeButtons()[1]);
  expect(wineInputs()).toEqual(['Barolo', 'Rioja']);

  fireEvent.click(screen.getByText('Save Entry'));
  await waitFor(() => expect(createJournalEntry).toHaveBeenCalledTimes(1));
  const payload = createJournalEntry.mock.calls[0][1];
  expect(payload.pairings.map(p => p.wineName)).toEqual(['Barolo', 'Rioja']);
  for (const p of payload.pairings) expect(p).not.toHaveProperty('_key');
});
