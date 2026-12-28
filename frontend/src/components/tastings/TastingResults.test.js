import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tastingView } from './__fixtures__/tasting';

// "Best guessers" puts people in an order, so it is there only where there
// was something to earn, and people with the same points share a place.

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

test('the same points are the same place, and the next place counts everybody before it', () => {
  show(board([['t-me', 20], ['t-ben', 15], ['t-host', 15], ['t-gone', 0]], 30));
  const rows = within(screen.getByText('Best guessers').closest('.tasting-card')).getAllByRole('listitem');
  expect(rows.map((row) => [row.dataset.place, row.textContent])).toEqual([
    ['1', 'Me20 of 30 points'], ['2', 'Ben15 of 30 points'], ['2', 'Hanna15 of 30 points'], ['4', 'A taster0 of 30 points'],
  ]);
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
