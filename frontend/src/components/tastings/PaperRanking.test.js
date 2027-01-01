import { render, renderHook, screen, fireEvent, act, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { plannedHostView, tastingView, answer, memoryStorage } from './__fixtures__/tasting';

// Where the wines are ranked, a sheet holds places. The host types them into
// the same grid as scores: a flight is sent once each of its places is given to
// one wine, and until then it is on the phone, marked as not complete.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../WinePicker', () => ({ default: () => <input aria-label="wine search" /> }));

const { default: TastingRoom } = await import('./TastingRoom');
const { default: usePaperEntries } = await import('../../hooks/usePaperEntries');
const { memberSession } = await import('../../utils/tastingSession');
const { announceSignOut } = await import('../../utils/signedOut');
const { countUnsent, forgetAccountsUnsent, readUnsent } = await import('../../utils/tastingStore');

const OLGA = { id: 't-olga', name: 'Olga', role: 'taster', state: 'joined', guest: true, me: false, paper: true };
const PER = { ...OLGA, id: 't-per', name: 'Per' };
const wine = (letter) => ({ name: `Wine called ${letter}`, producer: '', vintage: '' });
const hidden = (letter, flight = 1) => ({ letter, flight, revealed: false, wine: null, my: null, scoredBy: [], paper: [] });
/** The host's running, ranked tasting with Olga and Per on paper: A, B and C in one flight, D and E in the next. */
const running = (over = {}) => {
  const planned = plannedHostView();
  return {
    ...planned, method: 'rank', status: 'running', flight: [],
    can: { ...planned.can, arrange: false, start: false, reveal: true, score: true },
    counts: { wines: 5, flights: 2, tasters: 5, revealed: 0 },
    tasters: [...planned.tasters, OLGA, PER],
    glasses: [hidden('A'), hidden('B'), hidden('C'), hidden('D', 2), hidden('E', 2)],
    ...over,
  };
};

// The tasting as the server has it, and whether it is reached at all.
let view;
let online;
let sent;
let page;
/** The server stores an order as services/tastingRanking does: whole, on the wines that are there. */
const store = (taster, flight, order) => {
  view = {
    ...view,
    version: view.version + 1,
    glasses: view.glasses.map((g) => (g.flight === flight && !g.revealed
      ? { ...g, paper: [...g.paper.filter((e) => e.taster !== taster), ...(order.length ? [{ taster, score: null, scale: '100', note: '', rank: order.indexOf(g.letter) + 1 }] : [])] }
      : g)),
  };
};
const tick = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const openTab = async (name) => { fireEvent.click(screen.getByRole('tab', { name })); await tick(0); };
const openPage = async (by = 'u1') => {
  page = render(
    <MemoryRouter>
      <TastingRoom session={memberSession(auth.apiFetch, by)} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={vi.fn()} />
    </MemoryRouter>,
  );
  await tick(0);
  await openTab('Host');
};
const field = (name) => screen.getByRole('textbox', { name });
const placesOf = (name, letters = 'ABC') => [...letters].map((letter) => field(`${name}, wine ${letter}`).value);
const marked = () => screen.getAllByRole('textbox', { name: /, wine [A-Z]$/ }).filter((input) => input.classList.contains('tasting-paper-score--open')).map((input) => input.getAttribute('aria-label'));
const type = async (name, value) => {
  const input = field(name);
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value } });
  await act(async () => { fireEvent.blur(input); await vi.advanceTimersByTimeAsync(0); });
};
const onPhone = () => localStorage.keys().map((key) => localStorage.getItem(key)).join();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', memoryStorage());
  view = running();
  online = true;
  sent = [];
  auth = {
    user: { id: 'u1' },
    apiFetch: vi.fn(async (path, options = {}) => {
      if (!online) throw new TypeError('Failed to fetch');
      if (options.method === 'PUT') {
        const taster = /\/ranking\?for=(.+)$/.exec(path)?.[1];
        const { flight, order } = JSON.parse(options.body);
        const letters = view.glasses.filter((g) => g.flight === flight && !g.revealed).map((g) => g.letter);
        if (!letters.length) return answer({ error: 'revealed', code: 'tasting_wine_revealed' }, 409);
        if (order.length && [...order].sort().join() !== letters.join()) return answer({ error: 'changed', code: 'tasting_changed' }, 409);
        sent.push([taster, flight, order.join('')]);
        store(taster, flight, order);
        return answer({ ranking: { flight, order }, version: view.version });
      }
      if (options.method === 'POST') { sent.push(path.split('/').pop()); return answer({ tasting: view }); }
      const held = /[?&]v=(\d+)/.exec(path);
      return held && Number(held[1]) === view.version ? answer({ unchanged: true }) : answer({ tasting: view });
    }),
  };
});
afterEach(() => { page.unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the order of a sheet', () => {
  test('is sent once its flight holds every place once, and is marked as not complete until then, never as wrong', async () => {
    await openPage();
    await type('Olga, wine B', '1');
    await type('Olga, wine A', '3');
    await tick(10000);
    expect(sent).toEqual([]);
    // Only the flight that was begun, only of that taster; and it is no error.
    expect(marked()).toEqual(['Olga, wine A', 'Olga, wine B', 'Olga, wine C']);
    expect(field('Olga, wine A').getAttribute('aria-invalid')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    const why = screen.getByText('Not complete yet: Olga. A flight is saved once each wine in it has its own place, 1 for the best.');
    expect(field('Olga, wine A').getAttribute('aria-describedby')).toBe(why.id);

    // The same place twice is no order either.
    await type('Olga, wine C', '3');
    expect(sent).toEqual([]);
    await type('Olga, wine C', '2');
    expect(sent).toEqual([['t-olga', 1, 'BCA']]);
    expect(marked()).toEqual([]);
    expect(screen.queryByText(/Not complete yet/)).toBeNull();
    expect(placesOf('Olga')).toEqual(['3', '1', '2']);
    expect(onPhone()).toBe('');
  });

  test('goes flight by flight: each has its own first, and one that is whole does not wait for the other', async () => {
    await openPage();
    const [head] = screen.getAllByRole('row');
    expect(within(head).getAllByRole('columnheader').map((th) => [th.textContent, th.colSpan])).toEqual([['Flight 1', 3], ['Flight 2', 2]]);
    await type('Per, wine A', '1');
    await type('Per, wine E', '1');
    await type('Per, wine D', '2');
    expect(sent).toEqual([['t-per', 2, 'ED']]);
    expect(marked()).toEqual(['Per, wine A', 'Per, wine B', 'Per, wine C']);
    expect(placesOf('Per', 'ABCDE')).toEqual(['1', '', '', '2', '1']);
  });

  test('is corrected by two places that change, and sent when they are both there; emptied, it is taken back', async () => {
    store('t-olga', 1, ['A', 'B', 'C']);
    await openPage();
    expect(placesOf('Olga')).toEqual(['1', '2', '3']);
    await type('Olga, wine A', '2');
    expect(sent).toEqual([]);
    expect(marked()).toHaveLength(3);
    await type('Olga, wine B', '1');
    expect(sent).toEqual([['t-olga', 1, 'BAC']]);
    for (const letter of ['A', 'B', 'C']) await type(`Olga, wine ${letter}`, '');
    expect(sent[1]).toEqual(['t-olga', 1, '']);
    expect(placesOf('Olga')).toEqual(['', '', '']);
    // A field left as it was sends nothing.
    await type('Per, wine A', '');
    expect(sent).toHaveLength(2);
  });

  test('a place is a number: nothing else gets into the field', async () => {
    await openPage();
    await type('Olga, wine A', 'x1.');
    expect(field('Olga, wine A').value).toBe('1');
  });
});

describe('kept on the phone first', () => {
  test('half a flight is still there after another tab and after the page was closed, and is finished then', async () => {
    await openPage();
    await type('Olga, wine B', '1');
    await openTab('Results');
    await openTab('Host');
    expect(placesOf('Olga')).toEqual(['', '1', '']);
    page.unmount();
    await openPage();
    expect(placesOf('Olga')).toEqual(['', '1', '']);
    expect(marked()).toHaveLength(3);
    await type('Olga, wine A', '2');
    await type('Olga, wine C', '3');
    expect(sent).toEqual([['t-olga', 1, 'BAC']]);
    expect(onPhone()).toBe('');
  });

  test('a flight that was whole when the phone dropped the page is sent on the next visit, not only shown', async () => {
    await openPage();
    await type('Olga, wine A', '2');
    await type('Olga, wine B', '1');
    // The last place is typed, and nobody leaves its field.
    fireEvent.change(field('Olga, wine C'), { target: { value: '3' } });
    page.unmount();
    expect(sent).toEqual([]);
    await openPage();
    await tick(1000);
    expect(sent).toEqual([['t-olga', 1, 'BAC']]);
    expect(placesOf('Olga')).toEqual(['2', '1', '3']);
    expect(onPhone()).toBe('');
  });

  test('it is sent when the phone is locked with the last field still open, and half a flight is not', async () => {
    const locked = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    await openPage();
    await type('Per, wine A', '1');
    await type('Olga, wine A', '2');
    await type('Olga, wine B', '1');
    fireEvent.change(field('Olga, wine C'), { target: { value: '3' } });
    locked.mockReturnValue(true);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(0); });
    expect(sent).toEqual([['t-olga', 1, 'BAC']]);
    // The way out of the page takes a send with it only when the browser is told to finish it.
    expect(auth.apiFetch.mock.calls.find(([, options]) => options && options.method === 'PUT')[1].keepalive).toBe(true);
    expect(placesOf('Per')).toEqual(['1', '', '']);
  });

  test('half a flight is the host\'s: another account that opens the tasting on this device does not see it', async () => {
    await openPage();
    await type('Olga, wine B', '1');
    page.unmount();
    expect(readUnsent('u1', 'tasting1', 'paper-places')).toMatchObject({ 't-olga/1': { places: { 't-olga/B': '1' } } });
    await openPage('u2');
    expect(placesOf('Olga')).toEqual(['', '', '']);
    page.unmount();
    await openPage();
    expect(placesOf('Olga')).toEqual(['', '1', '']);
  });

  test('once the host has signed out in another tab nothing of it is put back, nor sent, when the page is hidden', async () => {
    const locked = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    await openPage();
    await type('Per, wine A', '1');
    // Olga's flight is whole, in a field nobody has left.
    await type('Olga, wine A', '2');
    await type('Olga, wine B', '1');
    fireEvent.change(field('Olga, wine C'), { target: { value: '3' } });
    await act(async () => { forgetAccountsUnsent(); announceSignOut(); await vi.advanceTimersByTimeAsync(0); });
    locked.mockReturnValue(true);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(1000); });
    expect([countUnsent(), sent]).toEqual([0, []]);
  });

  test('a whole flight that finds no connection waits, marked as that, and is sent when it is back', async () => {
    await openPage();
    online = false;
    for (const [letter, place] of [['A', '3'], ['B', '2'], ['C', '1']]) await type(`Olga, wine ${letter}`, place);
    expect(sent).toEqual([]);
    expect(field('Olga, wine A').classList.contains('tasting-paper-score--waiting')).toBe(true);
    expect(marked()).toEqual([]);
    expect(screen.getByText('Kept on this phone. It is sent as soon as there is a connection.')).toBeTruthy();
    online = true;
    await act(async () => { window.dispatchEvent(new Event('online')); await vi.advanceTimersByTimeAsync(0); });
    expect(sent).toEqual([['t-olga', 1, 'CBA']]);
    expect(placesOf('Olga')).toEqual(['3', '2', '1']);
  });
});

describe('typed in on two pages on the host\'s one phone', () => {
  const session = memberSession((...args) => auth.apiFetch(...args), 'u1');
  const nothing = () => {};
  const open = () => renderHook(({ tasting }) => usePaperEntries({ session, tasting, onSaved: nothing, onRanked: nothing }), { initialProps: { tasting: view } });
  const put = (one, taster, letter, place) => act(() => { one.result.current.typePlace(taster, letter, place); });
  const onThePhone = () => Object.fromEntries(Object.entries(readUnsent('u1', 'tasting1', 'paper-places')).map(([flight, { places }]) => [flight, places]));

  test('the places of a flight add up, and neither page puts back what it held of another flight', async () => {
    page = open();
    const other = open();
    put(page, 't-olga', 'A', '1');
    put(page, 't-per', 'D', '1');
    put(other, 't-olga', 'B', '2');
    const both = { 't-olga/A': '1', 't-olga/B': '2' };
    expect(onThePhone()).toEqual({ 't-olga/1': both, 't-per/2': { 't-per/D': '1' } });

    // This page still holds one place of Olga's flight. It writes about Per's only, whether a place is typed or one is lost.
    put(page, 't-per', 'A', '3');
    expect(onThePhone()).toEqual({ 't-olga/1': both, 't-per/1': { 't-per/A': '3' }, 't-per/2': { 't-per/D': '1' } });
    view = { ...view, version: view.version + 1, glasses: view.glasses.map((g) => (g.letter === 'D' ? { ...g, revealed: true, scores: [] } : g)) };
    page.rerender({ tasting: view });
    expect(onThePhone()).toEqual({ 't-olga/1': both, 't-per/1': { 't-per/A': '3' } });

    // The last place makes the flight whole, and the page it is typed on sends all of it.
    put(page, 't-olga', 'C', '3');
    await act(async () => { page.result.current.leavePlace('t-olga', 'C'); await vi.advanceTimersByTimeAsync(0); });
    expect(sent).toEqual([['t-olga', 1, 'ABC']]);
    other.unmount();
  });
});

describe('typed in on two phones of the host\'s', () => {
  test('an order that is whole on one takes the place of what was only begun on the other, and nothing is called missing', async () => {
    await openPage();
    await type('Olga, wine A', '1');
    await type('Per, wine A', '1');
    // On the other phone the whole of Olga's sheet is typed in.
    store('t-olga', 1, ['B', 'A', 'C']);
    await tick(4100);
    expect(placesOf('Olga')).toEqual(['2', '1', '3']);
    expect(screen.getByText(/^Not complete yet: Per\./)).toBeTruthy();
    expect(onPhone()).not.toContain('t-olga');

    // The reveal then has nothing of hers to name.
    view = { ...view, version: view.version + 1, glasses: view.glasses.map((g) => (g.flight === 1
      ? { ...g, revealed: true, wine: wine(g.letter), paper: undefined, scoredBy: undefined, scores: g.paper, result: { ...tastingView().glasses[0].result, average: 1, count: 1 } } : g)) };
    await tick(4100);
    expect(screen.getByRole('alert').textContent).toMatch(/^Your last change to wine A \(Per\) came after it was revealed/);
    expect(sent).toEqual([]);
  });

  test('a correction that was begun gives way to the order given meanwhile, also when the page was closed in between', async () => {
    store('t-olga', 1, ['A', 'B', 'C']);
    await openPage();
    await type('Olga, wine A', '3');
    page.unmount();
    store('t-olga', 1, ['B', 'C', 'A']);
    await openPage();
    await tick(1000);
    expect(placesOf('Olga')).toEqual(['3', '1', '2']);
    expect(marked()).toEqual([]);
    expect(sent).toEqual([]);
  });

  test('this phone\'s own order, stored while the next correction is being typed, takes nothing away', async () => {
    store('t-olga', 1, ['A', 'B', 'C']);
    await openPage();
    const answers = auth.apiFetch.getMockImplementation();
    let letThrough;
    auth.apiFetch.mockImplementation(async (path, options = {}) => {
      if (options.method === 'PUT') await new Promise((resolve) => { letThrough = resolve; });
      return answers(path, options);
    });
    await type('Olga, wine A', '2');
    await type('Olga, wine B', '1');
    // On its way; and the next correction is begun.
    await type('Olga, wine C', '2');
    await act(async () => { letThrough(); await vi.advanceTimersByTimeAsync(0); });
    await tick(4100);
    expect(sent).toEqual([['t-olga', 1, 'BAC']]);
    expect(placesOf('Olga')).toEqual(['2', '1', '2']);
    expect(marked()).toHaveLength(3);
  });

  test('nor does an older one of this phone\'s, answered while a newer one waits its turn', async () => {
    store('t-olga', 1, ['A', 'B', 'C']);
    await openPage();
    const answers = auth.apiFetch.getMockImplementation();
    const held = [];
    auth.apiFetch.mockImplementation(async (path, options = {}) => {
      if (options.method === 'PUT') await new Promise((resolve) => { held.push(resolve); });
      return answers(path, options);
    });
    const letOneThrough = () => act(async () => { held.shift()(); await vi.advanceTimersByTimeAsync(0); });
    // Two whole orders one after the other, and a third begun before either has its answer.
    for (const [letter, place] of [['A', '2'], ['B', '1'], ['C', '2'], ['A', '3'], ['B', '2']]) await type(`Olga, wine ${letter}`, place);
    await letOneThrough();
    expect(sent).toEqual([['t-olga', 1, 'BAC']]);
    expect(placesOf('Olga')).toEqual(['3', '2', '2']);
    await letOneThrough();
    expect(sent[1]).toEqual(['t-olga', 1, 'BCA']);
    expect(placesOf('Olga')).toEqual(['3', '2', '2']);
  });

  test('a poll that still has the old order does not undo what is typed on the way to a new one', async () => {
    store('t-olga', 1, ['A', 'B', 'C']);
    await openPage();
    await type('Olga, wine A', '2');
    // Something else moved: a name was added on another screen.
    view = { ...view, version: view.version + 1, place: 'At home' };
    await tick(4100);
    expect(placesOf('Olga')).toEqual(['2', '2', '3']);
    await type('Olga, wine B', '1');
    expect(sent).toEqual([['t-olga', 1, 'BAC']]);
  });
});

describe('before what cannot be undone', () => {
  const dialogText = () => screen.getByRole('dialog').textContent;
  const progress = () => [...document.querySelectorAll('.tasting-progress li')].map((li) => li.textContent);
  /** Everybody with a phone has ranked everything; the server says who. */
  const allRanked = () => {
    view = { ...view, glasses: view.glasses.map((g) => ({ ...g, scoredBy: ['t-host', 't-me', 't-ben', 't-per', 't-olga'] })) };
  };

  test('a sheet whose order is not complete here is named on the list, before a reveal of its flight and before the closing', async () => {
    store('t-olga', 1, ['A', 'B', 'C']);
    allRanked();
    await openPage();
    expect(progress()[0]).toBe('A5 of 5 done');
    // Being corrected: until the other place changes too, the new order is on this phone alone.
    await type('Olga, wine A', '2');
    expect(progress()).toEqual(['A4 of 5 doneWaiting for Olga', 'B4 of 5 doneWaiting for Olga', 'C4 of 5 doneWaiting for Olga', 'D5 of 5 done', 'E5 of 5 done']);
    fireEvent.click(screen.getByRole('button', { name: 'Reveal flight 1' }));
    expect(dialogText()).toContain('A: Waiting for OlgaB: Waiting for OlgaC: Waiting for Olga');
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close the tasting' }));
    expect(dialogText()).toContain('A: Waiting for OlgaB: Waiting for OlgaC: Waiting for Olga');
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));

    await type('Olga, wine B', '1');
    expect(progress()[0]).toBe('A5 of 5 done');
    fireEvent.click(screen.getByRole('button', { name: 'Reveal flight 1' }));
    expect(dialogText()).not.toContain('Waiting');
  });
});

describe('while the tasting goes on', () => {
  test('a flight that is revealed before it is complete is named with whose it was, and a whole one is sent before the reveal', async () => {
    await openPage();
    await type('Olga, wine A', '1');
    // Per's flight becomes whole in a field that still has the focus when the host reveals.
    await type('Per, wine A', '1');
    await type('Per, wine B', '2');
    fireEvent.change(field('Per, wine C'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reveal flight 1' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reveal' })); await vi.advanceTimersByTimeAsync(0); });
    expect(sent).toEqual([['t-per', 1, 'ABC'], 'reveal']);

    view = {
      ...view, version: view.version + 1,
      glasses: view.glasses.map((g) => (g.flight === 1
        ? { ...g, revealed: true, wine: wine(g.letter), paper: undefined, scoredBy: undefined, scores: g.paper, result: { ...tastingView().glasses[0].result, average: 1, count: 1 } }
        : g)),
    };
    await tick(4100);
    expect(screen.getByRole('alert').textContent).toMatch(/^Your last change to wine A \(Olga\) came after it was revealed/);
    // What is revealed is the server's to tell, and takes no more.
    expect(screen.queryByRole('textbox', { name: 'Per, wine A' })).toBeNull();
    const per = screen.getByRole('row', { name: /^Per/ });
    expect(within(per).getAllByRole('cell').slice(0, 3).map((td) => td.textContent)).toEqual(['1', '2', '3']);
    expect(onPhone()).toBe('');
  });

  test('a bottle that joins the flight late stands beside its flight without a place; the order given stays until it has one', async () => {
    store('t-olga', 1, ['A', 'B', 'C']);
    await openPage();
    view = { ...view, version: view.version + 1, counts: { ...view.counts, wines: 6 }, glasses: [...view.glasses, hidden('F')] };
    await tick(4100);
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['Flight 1', 'Flight 2', 'A', 'B', 'C', 'F', 'D', 'E']);
    expect(placesOf('Olga', 'ABCF')).toEqual(['1', '2', '3', '']);
    expect(marked()).toEqual([]);
    // Moved up without a place for the new one: it waits.
    await type('Olga, wine A', '2');
    await type('Olga, wine B', '1');
    await tick(10000);
    expect(sent).toEqual([]);
    expect(marked()).toEqual(['Olga, wine A', 'Olga, wine B', 'Olga, wine C', 'Olga, wine F']);
    await type('Olga, wine F', '4');
    expect(sent).toEqual([['t-olga', 1, 'BACF']]);
  });

  test('a whole order that had not got through when a bottle joined the flight waits for its place, marked as not complete', async () => {
    await openPage();
    online = false;
    for (const [letter, place] of [['A', '3'], ['B', '2'], ['C', '1']]) await type(`Olga, wine ${letter}`, place);
    view = { ...view, version: view.version + 1, counts: { ...view.counts, wines: 6 }, glasses: [...view.glasses, hidden('F')] };
    online = true;
    await tick(10000);
    expect(sent).toEqual([]);
    expect(placesOf('Olga', 'ABCF')).toEqual(['3', '2', '1', '']);
    expect(marked()).toEqual(['Olga, wine A', 'Olga, wine B', 'Olga, wine C', 'Olga, wine F']);
    expect(screen.getByText(/^Not complete yet: Olga\./)).toBeTruthy();
    await type('Olga, wine F', '4');
    expect(sent).toEqual([['t-olga', 1, 'CBAF']]);
  });

  test('what was typed for somebody who is taken out does not stay on the phone, and is not named', async () => {
    await openPage();
    await type('Olga, wine A', '1');
    expect(onPhone()).toContain('t-olga');
    view = { ...view, version: view.version + 1, tasters: view.tasters.filter((t) => t.id !== 't-olga') };
    await tick(4100);
    expect(onPhone()).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('the notes of a sheet go their own way, and take no place along', async () => {
    store('t-olga', 1, ['A', 'B', 'C']);
    const answers = auth.apiFetch.getMockImplementation();
    auth.apiFetch.mockImplementation(async (path, options = {}) => {
      if (options.method !== 'PUT' || !path.includes('/entries/')) return answers(path, options);
      const letter = /entries\/(\w+)\?for=t-olga$/.exec(path)[1];
      sent.push([letter, JSON.parse(options.body)]);
      return answer({ entry: { letter, score: null, scale: '100', guess: null, rank: 1, ...JSON.parse(options.body) }, version: view.version });
    });
    await openPage();
    fireEvent.click(screen.getByRole('button', { name: 'Olga' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Olga' }));
    fireEvent.change(sheet.getAllByLabelText('Notes')[0], { target: { value: 'cherries' } });
    await act(async () => { fireEvent.click(sheet.getByRole('button', { name: 'Done' })); await vi.advanceTimersByTimeAsync(0); });
    expect(sent).toEqual([['A', { note: 'cherries' }]]);
    expect(placesOf('Olga')).toEqual(['1', '2', '3']);
  });
});
