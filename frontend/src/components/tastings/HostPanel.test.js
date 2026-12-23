import { render, screen, fireEvent } from '@testing-library/react';
import { plannedHostView, tastingView, answer } from './__fixtures__/tasting';

// The host's side of a running tasting: the reveal dialog speaks of the
// table as it is now, not as it was when the dialog opened.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../WinePicker', () => ({ default: () => <input aria-label="wine search" /> }));

const { default: HostPanel } = await import('./HostPanel');

const running = (scoredC) => plannedHostView({
  status: 'running',
  me: { ...plannedHostView().me, holdsKey: true },
  can: { ...plannedHostView().can, arrange: false, start: false, reveal: true, score: true },
  flight: plannedHostView().flight.map((row, i) => ({ ...row, letter: 'ABC'[i], revealed: i === 0 })),
  glasses: tastingView().glasses.map((g) => (g.revealed ? g : {
    ...g,
    wine: { name: 'Rioja', producer: 'Tondonia', vintage: '2011' },
    scoredBy: g.letter === 'B' ? ['t-host', 't-me', 't-ben'] : scoredC,
  })),
});

let lookAgain;
beforeEach(() => {
  lookAgain = vi.fn();
  auth = { user: { id: 'u1' }, apiFetch: vi.fn(async () => answer({})) };
});

test('the reveal dialog names who has not scored as the table is now, not as it was when it opened', () => {
  const act = vi.fn(async () => ({}));
  const { rerender } = render(<HostPanel tasting={running([])} act={act} vocabulary={null} lookAgain={lookAgain} />);
  fireEvent.click(screen.getByRole('button', { name: 'Reveal all wines' }));
  expect(screen.getByText('C: not scored yet by Hanna, Me, Ben')).toBeTruthy();

  // Two more tasters score C while the host reads the dialog.
  rerender(<HostPanel tasting={{ ...running(['t-host', 't-me']), version: 6 }} act={act} vocabulary={null} lookAgain={lookAgain} />);
  expect(screen.getByText('C: not scored yet by Ben')).toBeTruthy();
  expect(screen.queryByText('C: not scored yet by Hanna, Me, Ben')).toBeNull();
});

test('a reveal that is no longer there to make closes its dialog', () => {
  const act = vi.fn(async () => ({}));
  const view = running([]);
  const { rerender } = render(<HostPanel tasting={view} act={act} vocabulary={null} lookAgain={lookAgain} />);
  fireEvent.click(screen.getByRole('button', { name: 'Reveal all wines' }));
  expect(screen.getByRole('button', { name: 'Reveal' })).toBeTruthy();
  // Somebody else revealed the rest meanwhile.
  rerender(<HostPanel tasting={{ ...view, version: 6, status: 'revealed', can: { ...view.can, reveal: false }, glasses: view.glasses.map((g) => ({ ...g, revealed: true, result: tastingView().glasses[0].result, scores: [] })) }} act={act} vocabulary={null} lookAgain={lookAgain} />);
  expect(screen.queryByRole('button', { name: 'Reveal' })).toBeNull();
});
