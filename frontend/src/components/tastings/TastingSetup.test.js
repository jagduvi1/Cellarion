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

  test('semi-blind: the host is not told that everyone knows the wines, but that the others do and "which wine" is not theirs to guess', () => {
    const first = renderSetup(bringing({ mode: 'semi_blind' }));
    expect(screen.queryByText('Everyone knows which wines are poured, not which glass is which.')).toBeNull();
    expect(screen.getByText(/^The others know which wines are poured.*You do not see the list, so you are not asked which wine is which\.$/)).toBeTruthy();
    first.unmount();
    renderSetup(plannedHostView({ mode: 'semi_blind' }));
    expect(screen.getByText('Everyone knows which wines are poured, not which glass is which.')).toBeTruthy();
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
