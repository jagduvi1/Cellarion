import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { answer, deferred, memoryStorage, plannedHostView, tastingView } from './__fixtures__/tasting';
import { hiddenGlass, rankedView } from './__fixtures__/ranking';

// A bottle that turned out faulty: the host marks its glass, everybody reads
// so on that glass, and in the results, in print and in the picture to share it
// has no place among the others.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../WinePicker', () => ({ default: () => <input aria-label="wine search" /> }));
vi.mock('html-to-image', () => ({ toBlob: vi.fn(async () => new Blob(['png'], { type: 'image/png' })) }));

const { default: TastingRoom } = await import('./TastingRoom');
const { toBlob } = await import('html-to-image');

const LABEL = 'Faulty bottle, not counted';
const SWITCHES = 'Faulty bottle, leave it out of the results';

let view;
let session;
const renderRoom = () => render(
  <MemoryRouter>
    <TastingRoom session={session} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={() => {}} />
  </MemoryRouter>,
);
/** The same tasting with these glasses marked, a version on. */
const marking = (tasting, ...letters) => ({
  ...tasting, version: tasting.version + 1, glasses: tasting.glasses.map(({ faulty, ...g }) => (letters.includes(g.letter) ? { ...g, faulty: true } : g)),
});
const hosted = (over = {}) => tastingView({
  me: { tasterId: 't-host', role: 'host', state: 'joined', guest: false, name: 'Hanna', scale: '100', holdsKey: false },
  mode: 'double_blind', keyHolder: 'helper',
  can: { ...plannedHostView().can, arrange: false, start: false, reveal: true, score: true, markFaulty: true },
  flight: plannedHostView().flight.map((row) => ({ ...row, revealed: false })),
  join: { open: false, code: null },
  ...over,
});
const WINES = { A: 'Barolo', B: 'Chablis', C: 'Rioja' };
const revealed = (letter, rank, average, over = {}) => ({
  letter, flight: 1, revealed: true, wine: { name: WINES[letter], producer: '', vintage: '' }, my: null, askDrunk: false,
  result: { average, low: 60, high: 97, spread: 3, count: 3, rank, mostDivisive: false, myDelta: null },
  scores: [{ taster: 't-ben', score: average, scale: '100', note: '' }],
  ...over,
});
// The best-scored wine of the evening came out of a faulty bottle.
const finished = (over = {}) => tastingView({
  status: 'revealed', counts: { wines: 3, flights: 1, tasters: 3, revealed: 3 },
  glasses: [revealed('A', null, 97, { faulty: true }), revealed('B', 2, 80), revealed('C', 1, 90)],
  ...over,
});

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  view = tastingView();
  auth = { user: { id: 'u1', preferences: {} }, apiFetch: vi.fn(async () => answer({ tasting: view })) };
  session = {
    by: 'u1', guest: false,
    load: vi.fn(async () => answer({ tasting: view })),
    saveEntry: vi.fn(), saveRanking: vi.fn(), leave: vi.fn(),
  };
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('the host', () => {
  const switches = () => screen.getByRole('group', { name: SWITCHES });
  const switchOf = (letter) => within(switches()).getByRole('checkbox', { name: `Wine ${letter}` });
  const sent = () => auth.apiFetch.mock.calls.filter(([, options]) => options?.method === 'PATCH').map(([path, options]) => [path, JSON.parse(options.body)]);
  // Results that are in turn the page to themselves, in an effect of their own (TastingRoom). A tap that gets in
  // before that has run is undone by it, so the tab is tapped until it is the one that is open.
  const openHostTab = async () => {
    const page = renderRoom();
    const tab = await screen.findByRole('tab', { name: 'Host' });
    await waitFor(() => {
      fireEvent.click(tab);
      expect(tab.getAttribute('aria-selected')).toBe('true');
    });
    return page;
  };

  test('has a switch for each glass, by its letter alone, which marks it at once and takes the mark away again', async () => {
    view = hosted();
    await openHostTab();
    expect(within(switches()).getAllByRole('checkbox').map((box) => box.checked)).toEqual([false, false, false]);
    // No wine is named beside a letter: this host does not hold the key.
    expect(switches().textContent).toBe(`${SWITCHES}Wine AWine BWine C`);

    const slow = deferred();
    auth.apiFetch.mockImplementationOnce(() => slow.promise);
    fireEvent.click(switchOf('B'));
    // Shown as chosen while the answer is still on its way.
    expect(switchOf('B').checked).toBe(true);
    view = marking(view, 'B');
    slow.resolve(answer({ tasting: view }));
    await waitFor(() => expect(sent()).toEqual([['/api/tastings/tasting1/glasses/B', { faulty: true }]]));
    await waitFor(() => expect([switchOf('A').checked, switchOf('B').checked]).toEqual([false, true]));

    view = marking(view);
    fireEvent.click(switchOf('B'));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toEqual(['/api/tastings/tasting1/glasses/B', { faulty: false }]);
    await waitFor(() => expect(switchOf('B').checked).toBe(false));
  });

  test('is told when it did not get through, and the switch goes back', async () => {
    view = hosted();
    await openHostTab();
    auth.apiFetch.mockImplementationOnce(async () => answer({ error: 'This tasting is closed.' }, 409));
    fireEvent.click(switchOf('B'));
    expect(await screen.findByText('This tasting is closed.')).toBeTruthy();
    expect(switchOf('B').checked).toBe(false);
  });

  test('may tap twice in a hurry: both go out, one after the other, and the last one stands', async () => {
    view = hosted();
    await openHostTab();
    const first = deferred();
    auth.apiFetch.mockImplementationOnce(() => first.promise);
    fireEvent.click(switchOf('C'));
    fireEvent.click(switchOf('C'));
    expect([switchOf('C').checked, sent().length]).toEqual([false, 1]);
    const done = marking(view, 'C');
    view = marking(done);
    first.resolve(answer({ tasting: done }));
    await waitFor(() => expect(sent().map(([, body]) => body.faulty)).toEqual([true, false]));
    await waitFor(() => expect(switchOf('C').checked).toBe(false));
  });

  test('still has them when the results are in, and not once the tasting is closed', async () => {
    view = hosted({ ...finished(), me: hosted().me, can: { ...hosted().can, reveal: false, invite: false }, flight: [] });
    const { unmount } = await openHostTab();
    expect(switchOf('A').checked).toBe(true);
    unmount();
    view = { ...view, status: 'closed', can: { ...view.can, markFaulty: false, close: false } };
    await openHostTab();
    // Still on the host's side, where the rest of it stands.
    expect(screen.getByRole('button', { name: 'Delete this tasting' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: SWITCHES })).toBeNull();
  });

  describe('before a reveal', () => {
    const OLGA = { id: 't-olga', name: 'Olga', role: 'taster', state: 'joined', guest: true, me: false, paper: true };
    /** A, which is faulty, B and C, all hidden; who is done with each. */
    const waiting = (over = {}, doneWith = { A: ['t-host'], B: ['t-host', 't-me'], C: [] }) => hosted({
      can: { ...hosted().can, close: true }, counts: { wines: 3, flights: 1, tasters: 3, revealed: 0 },
      glasses: Object.entries(doneWith).map(([letter, scoredBy]) => hiddenGlass(letter, 1, null, { scoredBy, paper: [], ...(letter === 'A' ? { faulty: true } : {}) })),
      ...over,
    });
    const progress = () => [...document.querySelectorAll('.tasting-progress li')].map((row) => row.textContent);
    /** What the question behind this button says of the glasses somebody is not done with. */
    const askedBefore = (button) => {
      fireEvent.click(screen.getByRole('button', { name: button }));
      const lines = [...screen.getByRole('dialog').querySelectorAll('.tasting-confirm-line')].map((line) => line.textContent);
      fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
      return lines;
    };

    test('is not told to wait for anybody at a glass that is not counted, neither in the list nor in the questions', async () => {
      view = waiting();
      await openHostTab();
      expect(progress()).toEqual([`A1 of 3 done${LABEL}`, 'B2 of 3 doneWaiting for Ben', 'C0 of 3 done']);
      for (const button of ['Reveal all wines', 'Close the tasting']) {
        expect(askedBefore(button)).toEqual(['B: not scored yet by Ben', 'C: not scored yet by Hanna, Me, Ben']);
      }
    });

    test('is still told whose sheet holds a score that could not be saved, which the reveal would lose', async () => {
      view = waiting({ tasters: [...hosted().tasters, OLGA] }, { A: [], B: ['t-host', 't-me', 't-ben', 't-olga'] });
      await openHostTab();
      expect(askedBefore('Reveal all wines')).toEqual([]);
      const field = screen.getByRole('textbox', { name: 'Olga, wine A' });
      fireEvent.change(field, { target: { value: '888' } });
      fireEvent.blur(field);
      expect(askedBefore('Reveal all wines')).toEqual(['A: not scored yet by Olga']);
    });

    test('where the wines are ranked it is waited for like the others, since every order has to place it', async () => {
      view = waiting({ method: 'rank' }, { A: ['t-host', 't-me'], B: ['t-host', 't-me'] });
      await openHostTab();
      expect(progress()).toEqual([`A2 of 3 done${LABEL}Waiting for Ben`, 'B2 of 3 doneWaiting for Ben']);
      expect(askedBefore('Reveal all wines')).toEqual(['A: Waiting for Ben', 'B: Waiting for Ben']);
    });
  });
});

describe('everyone at the table', () => {
  test('reads on the glass, hidden or revealed, that its bottle was faulty; it can still be scored; and no other glass says so', async () => {
    view = marking(tastingView(), 'A', 'B');
    renderRoom();
    const glassNow = async (letter) => { fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^Wine ${letter}(,|$)`) })); };
    await glassNow('B');
    expect(screen.getByText(LABEL)).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Your note' })).toBeTruthy();
    // It says nothing of which wine that is.
    expect(screen.getByText('Served blind')).toBeTruthy();
    await glassNow('A');
    expect(screen.getByText(LABEL)).toBeTruthy();
    await glassNow('C');
    expect(screen.queryByText(LABEL)).toBeNull();
    // The switches are the host's.
    expect(screen.queryByRole('group', { name: SWITCHES })).toBeNull();
  });

  test('the page opens on the next glass to score, not on a faulty one that was left alone; in a ranked tasting on that one too', async () => {
    const opensOn = async (tasting) => {
      view = tasting;
      const { unmount } = renderRoom();
      await screen.findByRole('list', { name: 'All wines' });
      const { textContent } = document.querySelector('.tasting-glass-letter');
      unmount();
      return textContent;
    };
    const scoredGlass = (letter) => hiddenGlass(letter, 1, null, { my: { score: 88, scale: '100', note: '' } });
    const corked = hiddenGlass('B', 1, null, { faulty: true });
    expect(await opensOn(tastingView({ glasses: [scoredGlass('A'), corked, hiddenGlass('C')] }))).toBe('Wine C');
    // With nothing else to do it starts over, as it does without a faulty glass.
    expect(await opensOn(tastingView({ glasses: [scoredGlass('A'), corked, scoredGlass('C')] }))).toBe('Wine A');
    expect(await opensOn(rankedView({ glasses: [hiddenGlass('A', 1, 1), corked, hiddenGlass('C')] }))).toBe('Wine B');
  });

  test('where the wines are ranked, also in the order of the flight, which it still has to stand in', async () => {
    view = marking(rankedView({ glasses: [hiddenGlass('A', 1, 1), hiddenGlass('B', 1, 2), hiddenGlass('C', 1, 3)] }), 'B');
    renderRoom();
    const rows = within(await screen.findByRole('region', { name: /^Rank the flight/ })).getAllByRole('listitem');
    expect(rows.map((row) => [row.querySelector('strong').textContent, row.textContent.includes(LABEL)])).toEqual([['A', false], ['B', true], ['C', false]]);
  });
});

describe('the results', () => {
  const rowsShown = () => [...document.querySelectorAll('.tasting-ranked')].map((row) => [row.querySelector('.tasting-ranked-letter').textContent, row.querySelector('.count').textContent, row.textContent.includes(LABEL)]);

  test('list the faulty wine after the ones that have a place, whatever it scored, with its figures and the reason', async () => {
    view = finished();
    renderRoom();
    await screen.findByText('Barolo');
    expect(rowsShown()).toEqual([['C', '1', false], ['B', '2', false], ['A', '–', true]]);
    expect(document.querySelectorAll('.tasting-ranked')[2].querySelector('.tasting-ranked-average').textContent).toBe('97');
    expect(document.querySelectorAll('.tasting-ranked--first')).toHaveLength(1);
  });

  test('draw the others\' scores as if the faulty wine were not there, and no line for it', async () => {
    // Where each wine's average stands on its line, by letter.
    const drawn = () => Object.fromEntries([...document.querySelectorAll('.tasting-ranked')]
      .map((row) => [row.querySelector('.tasting-ranked-letter').textContent, row.querySelector('.tasting-spread-mean')?.style.left ?? null]));
    const corked = revealed('A', null, 52, { faulty: true });
    view = finished({ glasses: [corked, ...finished().glasses.slice(1)] });
    const { unmount } = renderRoom();
    await screen.findByText('Barolo');
    const beside = drawn();
    unmount();
    view = finished({ glasses: finished().glasses.slice(1) });
    renderRoom();
    await waitFor(() => expect(document.querySelectorAll('.tasting-ranked')).toHaveLength(2));
    expect(beside).toEqual({ ...drawn(), A: null });
  });

  test('show what was guessed for it without points, which there were none of', async () => {
    const italy = { country: { id: null, name: 'Italy' }, grapes: [] };
    const guessed = (points, of) => [{ taster: 't-ben', score: 90, scale: '100', note: '', guess: italy, points: { points, of, fields: {} } }, { taster: 't-me', score: 88, scale: '100', note: '', guess: null, points: { points: 0, of, fields: {} } }];
    view = finished({
      guessFields: [{ field: 'country', points: 10 }],
      glasses: [revealed('A', null, 97, { faulty: true, scores: guessed(0, 0) }), revealed('B', 1, 80, { scores: guessed(10, 10) })],
    });
    renderRoom();
    await screen.findByText('Barolo');
    const guesses = [...document.querySelectorAll('.tasting-ranked')].map((row) => [...row.querySelectorAll('.tasting-ranked-guess')].map((one) => one.textContent));
    expect(guesses).toEqual([['10 of 10 points: Italy', '0 of 10 points'], ['Italy']]);
  });

  test('on paper the wine is last, with no place and the reason beside its name', async () => {
    vi.stubGlobal('print', vi.fn());
    view = finished();
    renderRoom();
    fireEvent.click(await screen.findByRole('button', { name: 'Print the results' }));
    const [ranking] = document.querySelectorAll('.tasting-print table');
    expect(within(ranking).getAllByRole('row').map((row) => [...row.children].slice(0, 2).map((cell) => cell.textContent)))
      .toEqual([['1', 'CRioja'], ['2', 'BChablis'], ['–', `ABarolo${LABEL}`]]);
  });

  test('the picture to share has the first three of the others', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    view = finished();
    renderRoom();
    fireEvent.click(await screen.findByRole('button', { name: 'Share the result' }));
    await waitFor(() => expect(toBlob).toHaveBeenCalled());
    const card = toBlob.mock.calls[0][0];
    expect([...card.querySelectorAll('li')].map((li) => li.textContent)).toEqual([expect.stringMatching(/^1.*Rioja/), expect.stringMatching(/^2.*Chablis/)]);
    expect(card.textContent).not.toMatch(/Barolo|Faulty/);
    click.mockRestore();
    delete URL.createObjectURL;
    delete URL.revokeObjectURL;
  });
});
