import { render, screen, fireEvent, act } from '@testing-library/react';
import { plannedHostView, answer } from './__fixtures__/tasting';

// Setting a tasting up: the date is saved when the host leaves the field,
// never half-typed, and a year always has its four digits.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../WinePicker', () => ({ default: () => <input aria-label="wine search" /> }));

const { default: TastingSetup } = await import('./TastingSetup');

let saved;
// The page's act: runs the request; the settings it was given are what the test reads.
const run = vi.fn(async (call, shownNow) => { saved.push(shownNow); await call; return {}; });
const renderSetup = (view) => render(<TastingSetup tasting={view} act={run} onDeleted={() => {}} vocabulary={null} />);
const when = () => screen.getByLabelText('When');

beforeEach(() => {
  saved = [];
  run.mockClear();
  auth = { user: { id: 'u1', preferences: {} }, apiFetch: vi.fn(async () => answer({})) };
});

test('the date is saved when the host leaves the field, not at every key', () => {
  renderSetup(plannedHostView({ date: '2026-11-20T18:00:00.000Z' }));
  act(() => { when().focus(); });
  // A desktop browser reports a whole date after each digit of the year.
  for (const text of ['0002-11-20T19:00', '0020-11-20T19:00', '0202-11-20T19:00', '2027-11-20T19:00']) {
    fireEvent.change(when(), { target: { value: text } });
  }
  expect(when().value).toBe('2027-11-20T19:00');
  expect(run).not.toHaveBeenCalled();

  act(() => { when().blur(); });
  expect(run).toHaveBeenCalledTimes(1);
  expect(saved[0]).toEqual({ date: new Date('2027-11-20T19:00').toISOString() });
});

test('a date left as it was is not saved again', () => {
  renderSetup(plannedHostView({ date: '2026-11-20T18:00:00.000Z' }));
  act(() => { when().focus(); });
  act(() => { when().blur(); });
  expect(run).not.toHaveBeenCalled();
});

test('a field the host only looked into saves nothing over what another screen has set since', () => {
  const { rerender } = renderSetup(plannedHostView({ name: 'Friday flight', date: '2026-11-20T18:00:00.000Z' }));
  const elsewhere = plannedHostView({ name: 'Barolo night', date: '2026-12-04T18:00:00.000Z' });
  // The first field called that: the others are a wine's.
  const name = () => screen.getAllByLabelText('Name')[0];
  for (const field of [name, when]) {
    rerender(<TastingSetup tasting={plannedHostView({ name: 'Friday flight', date: '2026-11-20T18:00:00.000Z' })} act={run} onDeleted={() => {}} vocabulary={null} />);
    act(() => { field().focus(); });
    rerender(<TastingSetup tasting={elsewhere} act={run} onDeleted={() => {}} vocabulary={null} />);
    act(() => { field().blur(); });
  }
  expect(run).not.toHaveBeenCalled();
  expect(name().value).toBe('Barolo night');
});

test('a date picked without the field ever having the focus is saved at once', () => {
  renderSetup(plannedHostView());
  fireEvent.change(when(), { target: { value: '2027-01-15T19:00' } });
  expect(saved).toEqual([{ date: new Date('2027-01-15T19:00').toISOString() }]);
});

test('an emptied date is saved as no date', () => {
  renderSetup(plannedHostView({ date: '2026-11-20T18:00:00.000Z' }));
  act(() => { when().focus(); });
  fireEvent.change(when(), { target: { value: '' } });
  act(() => { when().blur(); });
  expect(saved).toEqual([{ date: null }]);
});

test('where the price is guessed, the start waits for the currency the prices are in', () => {
  const price = [{ field: 'price', points: 10 }];
  const start = () => screen.getByRole('button', { name: 'Start the tasting' });
  const first = renderSetup(plannedHostView({ guessFields: price, currency: null }));
  expect(start().disabled).toBe(true);
  expect(screen.getByText('Say which currency the prices are in first: the price is one of the things guessed.')).toBeTruthy();
  first.unmount();

  const second = renderSetup(plannedHostView({ guessFields: price, currency: 'SEK' }));
  expect(start().disabled).toBe(false);
  second.unmount();
  // No price to guess: no currency is asked for.
  renderSetup(plannedHostView({ guessFields: [{ field: 'grape', points: 10 }], currency: null }));
  expect(start().disabled).toBe(false);
});

describe('how it runs is one form', () => {
  /** What the form asks, top to bottom: the legends of its groups and the switches that stand alone. */
  const asked = () => [...screen.getByText('How it runs').closest('.tasting-card').querySelectorAll('legend, .tasting-switch')]
    .filter((el) => el.tagName === 'LEGEND' || !el.closest('fieldset')).map((el) => el.textContent);

  test('in the order a host decides it: how it is judged, what the tasters know, who brings, what is guessed, the prices, the grid, the flavours, the reveal', () => {
    renderSetup(plannedHostView({ mode: 'double_blind', keyHolder: 'helper' }));
    expect(asked()).toEqual([
      'How it is judged', 'Scale', 'Each taster may score on the scale they are used to', 'What the tasters know', 'Each taster brings a bottle', 'Who bags the bottles',
      'What the tasters guess', 'Show the wines\' prices with the results', 'Tasting grid', 'The tasters name the flavours of each wine', 'When you reveal',
    ]);
  });

  test('a choice another one rules out is not there, and no setting is asked about twice', () => {
    renderSetup(plannedHostView({ method: 'rank', revealStep: 'flight', mode: 'double_blind', keyHolder: 'bringers', bring: true, currency: 'SEK', guessFields: [{ field: 'price', points: 10 }] }));
    // Ranked: no scale. Everyone brings: nobody bags for the host. The price is guessed: the reveal tells it, and its currency is asked for once.
    expect(asked()).toEqual(['How it is judged', 'What the tasters know', 'Each taster brings a bottle', 'What the tasters guess', 'Tasting grid', 'The tasters name the flavours of each wine', 'When you reveal']);
    expect(screen.queryByRole('button', { name: 'After each wine' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Which wine' })).toBeNull();
    expect(screen.getAllByLabelText('Prices are in')).toHaveLength(1);
  });

  test('the prices are asked about here and not once more under the flight', () => {
    renderSetup(plannedHostView({ showPrices: true, currency: 'SEK' }));
    expect(screen.getAllByRole('checkbox', { name: 'Show the wines\' prices with the results' })).toHaveLength(1);
    expect(screen.getAllByLabelText('Prices are in')).toHaveLength(1);
  });
});

test('the switch saves flavourMode, and one that is on is turned off', () => {
  const flavours = () => screen.getByRole('checkbox', { name: 'The tasters name the flavours of each wine' });
  const off = renderSetup(plannedHostView());
  expect(flavours().checked).toBe(false);
  fireEvent.click(flavours());
  off.unmount();
  renderSetup(plannedHostView({ flavourMode: 'free' }));
  expect(flavours().checked).toBe(true);
  fireEvent.click(flavours());
  expect(saved).toEqual([{ flavourMode: 'free' }, { flavourMode: 'off' }]);
  expect(JSON.parse(auth.apiFetch.mock.calls[0][1].body)).toEqual({ flavourMode: 'free' });
});

describe('each taster brings a bottle', () => {
  const bringing = (over = {}) => plannedHostView({ mode: 'double_blind', keyHolder: 'bringers', bring: true, ...over });

  test('one switch turns it on, and it is saved as chosen', () => {
    renderSetup(plannedHostView({ mode: 'blind' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Each taster brings a bottle' }));
    expect(saved).toEqual([{ bring: true }]);
    expect(JSON.parse(auth.apiFetch.mock.calls[0][1].body)).toEqual({ bring: true });
  });

  test('nobody holds the key then: there is no helper to choose, and the start does not wait for one', () => {
    renderSetup(bringing());
    expect(screen.queryByText('Who bags the bottles')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Make helper' })).toBeNull();
    expect(screen.queryByText(/Choose a helper/)).toBeNull();
    // No hint that says the host or a helper holds it.
    expect(screen.queryByText(/You hold the key|a helper holds the key/)).toBeNull();
    expect(screen.getByText(/You do not see what the others bring before you reveal it/)).toBeTruthy();
    const start = screen.getByRole('button', { name: 'Start the tasting' });
    expect(start.disabled).toBe(false);
    fireEvent.click(start);
    expect(screen.getByText(/Everyone sees the letter of the bottle they brought/)).toBeTruthy();
  });

  test('semi-blind: the host is told that the list comes with the start, for them as for everyone, and that it never says whose', () => {
    renderSetup(bringing({ mode: 'semi_blind', guessFields: [{ field: 'wine', points: 10 }] }));
    expect(screen.getByText('Everyone knows which wines are poured, not which glass is which.')).toBeTruthy();
    expect(screen.getByText(/^Until the start you see only whose bottles are there\. Then you get the list of wines like everyone, and nobody is told who brought which\./)).toBeTruthy();
    // Nothing else says otherwise.
    expect(screen.queryByText(/You do not see what the others bring|You do not see the list|not asked/)).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Which wine' }).checked).toBe(true);
  });

  test('nobody holds the key, so blind and double blind come to the same: the one that is on is offered, not both', () => {
    const modes = () => screen.getAllByRole('radio').map((radio) => [radio.closest('label').querySelector('.tasting-mode-name').textContent, radio.checked]);
    const first = renderSetup(bringing({ mode: 'blind' }));
    expect(modes()).toEqual([['Open', false], ['Semi-blind', false], ['Blind', true]]);
    first.unmount();
    const second = renderSetup(bringing({ mode: 'double_blind' }));
    expect(modes()).toEqual([['Open', false], ['Semi-blind', false], ['Double blind', true]]);
    second.unmount();
    renderSetup(plannedHostView({ mode: 'blind' }));
    expect(modes()).toHaveLength(4);
  });

  test('the host is told that the start deals which of the others\' bottles goes in which flight', () => {
    renderSetup(bringing());
    expect(screen.getByText(/Which of the others' bottles goes in which flight is dealt at the start\.$/)).toBeTruthy();
  });

  test('in an open tasting everyone sees every wine, so nothing is said to be hidden', () => {
    renderSetup(bringing({ mode: 'open', keyHolder: 'host' }));
    expect(screen.getByRole('checkbox', { name: 'Each taster brings a bottle' }).checked).toBe(true);
    expect(screen.queryByText(/You do not see what the others bring/)).toBeNull();
  });
});

test('a year is written with four digits, so an early year does not blank the field', () => {
  const early = new Date(2026, 0, 15, 19, 0);
  early.setFullYear(2);
  renderSetup(plannedHostView({ date: early.toISOString() }));
  expect(when().value).toMatch(/^0002-01-1\dT\d\d:\d\d$/);
});
