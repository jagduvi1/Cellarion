import { render, screen, fireEvent, act } from '@testing-library/react';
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

describe('the question stays about what it was opened for', () => {
  const view = (over = {}) => ({ ...running([]), revealStep: 'wine', ...over });
  /** The same tasting a moment later: these letters revealed, and what else moved. */
  const later = (before, letters, over = {}) => ({
    ...before, version: before.version + 1,
    glasses: before.glasses.map((g) => (letters.includes(g.letter) ? { ...tastingView().glasses[0], letter: g.letter, flight: g.flight } : g)),
    ...over,
  });
  const show = (tasting) => <HostPanel tasting={tasting} act={vi.fn(async () => ({}))} vocabulary={null} lookAgain={lookAgain} />;
  const sentReveals = () => auth.apiFetch.mock.calls.filter(([path]) => path.endsWith('/reveal')).map(([, options]) => JSON.parse(options.body));

  test('a wine that is revealed meanwhile closes it, and it does not become one about the next wine', () => {
    const { rerender } = render(show(view()));
    fireEvent.click(screen.getByRole('button', { name: 'Reveal wine B' }));
    expect(screen.getByRole('dialog', { name: 'Reveal wine B' })).toBeTruthy();
    rerender(show(later(view(), ['B'])));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Reveal wine C' })).toBeTruthy();
    expect(sentReveals()).toEqual([]);
  });

  test('a flight, likewise; and a bottle that joins it late does not bring the question back', () => {
    const flights = view({ revealStep: 'flight', counts: { ...running([]).counts, flights: 2 } });
    flights.glasses = flights.glasses.map((g) => (g.letter === 'C' ? { ...g, flight: 2 } : g));
    const { rerender } = render(show(flights));
    fireEvent.click(screen.getByRole('button', { name: 'Reveal flight 1' }));
    const revealed = later(flights, ['B']);
    rerender(show(revealed));
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(show({ ...revealed, version: revealed.version + 1, glasses: [...revealed.glasses, { ...flights.glasses[1], letter: 'D' }] }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('"all" is about whatever is still hidden', async () => {
    const { rerender } = render(show(view({ revealStep: 'end' })));
    fireEvent.click(screen.getByRole('button', { name: 'Reveal all wines' }));
    rerender(show(later(view(), ['B'])));
    expect(screen.getByRole('dialog', { name: 'Reveal all wines' }).textContent).toContain('C: not scored yet');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reveal' })); });
    expect(sentReveals()).toEqual([{ all: true }]);
  });

  test('its list keeps the room it opened with, so its buttons do not move away from the thumb', () => {
    const tall = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function height() { return 20 * this.querySelectorAll('.tasting-confirm-line').length; });
    const twoWait = view({ revealStep: 'end' });
    twoWait.glasses = twoWait.glasses.map((g) => (g.letter === 'B' ? { ...g, scoredBy: [] } : g));
    const { rerender } = render(show(twoWait));
    for (const [button, dialog] of [['Reveal all wines', 'Reveal all wines'], ['Close the tasting', 'Close the tasting']]) {
      rerender(show(twoWait));
      fireEvent.click(screen.getByRole('button', { name: button }));
      const list = screen.getByRole('dialog', { name: dialog }).querySelector('.tasting-confirm-list');
      expect(list.children).toHaveLength(2);
      const everyone = ['t-host', 't-me', 't-ben'];
      rerender(show({ ...twoWait, version: 9, glasses: twoWait.glasses.map((g) => (g.revealed ? g : { ...g, scoredBy: everyone })) }));
      expect([list.children.length, list.style.minHeight]).toEqual([0, '40px']);
      fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    }
    tall.mockRestore();
  });
});

describe('whoever waits for a seat drops out untold when the results come out', () => {
  const inLine = (id, name, place) => ({ id, name, place, role: 'taster', state: 'waiting', guest: false, me: false });
  const view = (line, over = {}) => ({ ...running([]), seats: 3, revealStep: 'wine', ...over, tasters: [...running([]).tasters, ...line] });
  const [LEA, GUS] = [inLine('t-lea', 'Lea Waits', 2), inLine('t-gus', 'Gus', 1)];
  const show = (tasting) => <HostPanel tasting={tasting} act={vi.fn(async () => ({}))} vocabulary={null} lookAgain={lookAgain} />;
  const ask = (button) => { fireEvent.click(screen.getByRole('button', { name: button })); return screen.getByRole('dialog', { name: button }); };

  test('so the question before the last reveal names them, the first in line first, as the line is now', () => {
    const { rerender } = render(show(view([LEA, GUS])));
    const question = ask('Reveal all wines');
    expect(question.textContent).toContain('Waiting list: Gus, Lea Waits');
    // Gus is given a seat on another screen while the host reads it, and then Lea is.
    rerender(show(view([LEA])));
    expect(question.textContent).toContain('Waiting list: Lea Waits');
    rerender(show(view([])));
    expect(question.textContent).not.toContain('Waiting list');
  });

  test('also where one wine is the last; a reveal that leaves another hidden ends no line and names nobody', () => {
    const { rerender } = render(show(view([LEA])));
    expect(ask('Reveal wine B').textContent).not.toContain('Waiting list');
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    rerender(show(view([LEA], { glasses: running([]).glasses.map((g) => (g.letter === 'C' ? { ...tastingView().glasses[0], letter: 'C' } : g)) })));
    expect(ask('Reveal wine B').textContent).toContain('Waiting list: Lea Waits');
  });

  test('and so does the question before the closing', () => {
    render(show(view([LEA])));
    expect(ask('Close the tasting').textContent).toContain('Waiting list: Lea Waits');
  });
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
