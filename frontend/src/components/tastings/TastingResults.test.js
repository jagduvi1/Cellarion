import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tastingView } from './__fixtures__/tasting';

// "Best guessers" puts people in an order, so it is there only where there
// was something to earn and somebody did, and people with the same share of it share a place.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('./TastingShare', () => ({ default: () => null }));

const { default: TastingResults } = await import('./TastingResults');

const board = (rows, of) => rows.map(([taster, points]) => ({ taster, points, of }));
// The revealed wine has no country on record.
const glasses = tastingView().glasses.map((g) => (g.revealed ? { ...g, answer: { country: null } } : g));
const show = (leaderboard) => render(
  <MemoryRouter><TastingResults tasting={tastingView({ guessFields: [{ field: 'country', points: 10 }], glasses, leaderboard })} answers={null} /></MemoryRouter>,
);

test('nobody is ranked by their guesses while no revealed wine has an answer to guess at', () => {
  show(board([['t-host', 0], ['t-me', 0], ['t-ben', 0]], 0));
  expect(screen.queryByText('Best guessers')).toBeNull();
  // The wine itself says that there was none.
  expect(screen.getByText('No answer on record')).toBeTruthy();
});

test('a list where nobody has a point is not shown: everybody in it would be the best guesser', () => {
  show(board([['t-me', 0], ['t-ben', 0]], 30));
  expect(screen.queryByText('Best guessers')).toBeNull();
});

test('the same points are the same place, and the next place counts everybody before it', () => {
  show(board([['t-me', 20], ['t-ben', 15], ['t-host', 15], ['t-gone', 0]], 30));
  const rows = within(screen.getByText('Best guessers').closest('.tasting-card')).getAllByRole('listitem');
  expect(rows.map((row) => [row.dataset.place, row.textContent])).toEqual([
    ['1', 'Me20 of 30 points'], ['2', 'Ben15 of 30 points'], ['2', 'Hanna15 of 30 points'], ['4', 'A taster0 of 30 points'],
  ]);
});

test('a place goes by the share of what there was to earn, which is less for who brought a bottle', () => {
  show([['t-host', 20, 20], ['t-ben', 30, 40], ['t-me', 20, 30], ['t-gone', 10, 15]].map(([taster, points, of]) => ({ taster, points, of })));
  const rows = within(screen.getByText('Best guessers').closest('.tasting-card')).getAllByRole('listitem');
  expect(rows.map((row) => [row.dataset.place, row.textContent])).toEqual([
    ['1', 'Hanna20 of 20 points'], ['2', 'Ben30 of 40 points'], ['3', 'Me20 of 30 points'], ['3', 'A taster10 of 15 points'],
  ]);
});

test('a bottle marked as drunk is said to have moved to the history, also when its question was the last; one that is kept, or was not marked, is not', async () => {
  const MOVED = 'Moved to your history. You can move a bottle back from there for two days.';
  const after = async (button, answered) => {
    // The server stops asking about a bottle once it is answered.
    const evening = (askDrunk) => tastingView({ status: 'revealed', glasses: [{ ...tastingView().glasses[0], askDrunk }] });
    const answers = { notes: vi.fn(), bottle: vi.fn(async () => answered) };
    const results = (askDrunk) => <MemoryRouter><TastingResults tasting={evening(askDrunk)} answers={answers} /></MemoryRouter>;
    const { rerender, unmount } = render(results(true));
    expect(screen.getByText(/^“Drunk” moves a bottle to your history.*“Keep” leaves it in your cellar\.$/)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: button })); });
    rerender(results(false));
    expect(screen.queryByText('Mark your bottles as drunk?')).toBeNull();
    const line = screen.queryByText(MOVED);
    const said = line && line.getAttribute('role');
    unmount();
    return said;
  };
  expect(await after('Drunk', { drunk: true, bottleId: 'b1' })).toBe('status');
  expect(await after('Keep', { drunk: false, bottleId: 'b1' })).toBeNull();
  // Given away since, or refused.
  expect(await after('Drunk', { drunk: false, bottleId: 'b1', gone: true })).toBeNull();
  expect(await after('Drunk', null)).toBeNull();
});

test('"Saved to your journal" is said where something was saved, or had been before, and not where there was nothing to save', async () => {
  const said = async (answered) => {
    const answers = { notes: vi.fn(async () => answered), bottle: vi.fn() };
    const { unmount } = render(<MemoryRouter><TastingResults tasting={tastingView({ status: 'revealed', prompts: { notes: true, notesSaved: false } })} answers={answers} /></MemoryRouter>);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save my notes' })); });
    const shown = screen.queryByText('Saved to your journal.') !== null;
    unmount();
    return shown;
  };
  expect(await said({ saved: true, journalEntries: ['j1'], bottlesRated: 0 })).toBe(true);
  expect(await said({ saved: true, journalEntries: [], bottlesRated: 0, already: true })).toBe(true);
  expect(await said({ saved: true, journalEntries: [], bottlesRated: 0 })).toBe(false);
});
