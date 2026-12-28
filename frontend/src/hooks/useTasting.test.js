import { renderHook, act } from '@testing-library/react';
import { tastingView, answer, deferred } from '../components/tastings/__fixtures__/tasting';

// One tasting kept fresh by ONE polling loop: never two requests at once, a
// request that hangs is given up, and what the page shows ahead of the server
// cannot outlive a request that never got there.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('../components/tastings/__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

const { default: useTasting } = await import('./useTasting');
const { memberSession } = await import('../utils/tastingSession');

let view;
let session;
const setup = () => renderHook(() => useTasting(session, 'tasting1'));
const tick = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
// The server: the whole tasting, or "nothing moved" for a screen that holds the version it has.
const serve = async (id, { version } = {}) => (version === view.version ? answer({ unchanged: true, version }) : answer({ tasting: view }));
const askedFor = (version) => ['tasting1', expect.objectContaining({ version })];

beforeEach(() => {
  vi.useFakeTimers();
  view = tastingView();
  session = { guest: false, load: vi.fn(serve) };
});
afterEach(() => { vi.useRealTimers(); });

test('the tasting is asked for whole first, then only for what moved', async () => {
  const { result } = setup();
  await tick(0);
  expect(result.current.tasting.id).toBe('tasting1');
  expect(session.load).toHaveBeenLastCalledWith(...askedFor(undefined));
  await tick(4000);
  expect(session.load).toHaveBeenCalledTimes(2);
  expect(session.load).toHaveBeenLastCalledWith(...askedFor(5));
});

describe('one loop', () => {
  test('the connection coming back or the page becoming visible during a load starts no second request, and no second loop', async () => {
    const first = deferred();
    session.load.mockImplementationOnce(() => first.promise);
    setup();
    act(() => {
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(session.load).toHaveBeenCalledTimes(1);
    await act(async () => { first.resolve(answer({ tasting: view })); await vi.advanceTimersByTimeAsync(0); });
    expect(session.load).toHaveBeenCalledTimes(1);
    // One request for every four seconds from here on, not two.
    await tick(4000);
    expect(session.load).toHaveBeenCalledTimes(2);
    await tick(4000);
    expect(session.load).toHaveBeenCalledTimes(3);
    await tick(4000);
    expect(session.load).toHaveBeenCalledTimes(4);
  });

  test('a reload asked for while a poll is on its way waits its turn, then asks for the whole tasting', async () => {
    const { result } = setup();
    await tick(0);
    const slow = deferred();
    session.load.mockImplementationOnce(() => slow.promise);
    await tick(4000);
    expect(session.load).toHaveBeenCalledTimes(2);
    let done = false;
    act(() => { result.current.reload().then(() => { done = true; }); });
    act(() => { result.current.reload(); });
    expect(session.load).toHaveBeenCalledTimes(2);
    await act(async () => { slow.resolve(answer({ unchanged: true, version: 5 })); await vi.advanceTimersByTimeAsync(0); });
    expect(session.load).toHaveBeenCalledTimes(3);
    expect(session.load).toHaveBeenLastCalledWith(...askedFor(undefined));
    expect(done).toBe(true);
  });

  test('a poll that hangs is given up after 15 seconds, the page says so, and the loop goes on', async () => {
    const apiFetch = vi.fn(async () => answer({ tasting: view }));
    session = memberSession(apiFetch);
    const { result } = setup();
    await tick(0);
    expect(result.current.tasting).not.toBeNull();
    apiFetch.mockImplementation(() => new Promise(() => {}));
    await tick(4000);
    expect(apiFetch).toHaveBeenCalledTimes(2);
    await tick(14000);
    expect(result.current.offline).toBe(false);
    await tick(1100);
    expect(result.current.offline).toBe(true);
    apiFetch.mockImplementation(async () => answer({ unchanged: true, version: 5 }));
    await tick(4000);
    expect(apiFetch).toHaveBeenCalledTimes(3);
    expect(result.current.offline).toBe(false);
  });

  test('an answer whose body never arrives is given up the same way: the page says so, and the loop goes on', async () => {
    const apiFetch = vi.fn(async () => answer({ tasting: view }));
    session = memberSession(apiFetch);
    const { result } = setup();
    await tick(0);
    expect(result.current.tasting).not.toBeNull();
    // The headers are in; the signal drops before the body.
    apiFetch.mockImplementation(async () => ({ ...answer({}), json: () => new Promise(() => {}) }));
    await tick(4000);
    expect(apiFetch).toHaveBeenCalledTimes(2);
    await tick(14000);
    expect(result.current.offline).toBe(false);
    await tick(1100);
    expect(result.current.offline).toBe(true);
    apiFetch.mockImplementation(async () => answer({ unchanged: true, version: 5 }));
    await tick(4000);
    expect(apiFetch).toHaveBeenCalledTimes(3);
    expect(result.current.offline).toBe(false);
  });

  test('a first load that hangs ends in the ordinary error, to try again', async () => {
    const apiFetch = vi.fn(() => new Promise(() => {}));
    session = memberSession(apiFetch);
    const { result } = setup();
    await tick(14000);
    expect(result.current.error).toBeNull();
    await tick(1100);
    expect(result.current.error).toMatch(/could not be reached/);
    expect(result.current.gone).toBe(false);
  });

  test('once the tasting is gone nothing more is asked', async () => {
    session.load = vi.fn(async () => answer({ error: 'Tasting not found', code: 'tasting_not_found' }, 404));
    const { result } = setup();
    await tick(0);
    expect(result.current.gone).toBe(true);
    await tick(30000);
    act(() => { window.dispatchEvent(new Event('online')); });
    await tick(0);
    expect(session.load).toHaveBeenCalledTimes(1);
  });

  test('a closed tasting that was asked for without a connection is asked for until it answers, so the page does not go on saying there is none', async () => {
    view = tastingView({ status: 'closed' });
    const { result } = setup();
    await tick(0);
    session.load.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
    await act(async () => { await result.current.reload(); });
    expect(result.current.offline).toBe(true);
    session.load.mockImplementation(serve);
    await tick(6000);
    expect(result.current.offline).toBe(false);
    session.load.mockClear();
    await tick(60000);
    expect(session.load).not.toHaveBeenCalled();
  });

  test('a closed tasting is not polled, and not loaded again when the page becomes visible', async () => {
    view = tastingView({ status: 'closed' });
    setup();
    await tick(0);
    await tick(60000);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await tick(0);
    expect(session.load).toHaveBeenCalledTimes(1);
  });
});

describe('a session that ran out is not a tasting that is gone', () => {
  test('a member with the tasting on screen keeps it', async () => {
    const { result } = setup();
    await tick(0);
    session.load = vi.fn(async () => answer({ error: 'Unauthorized' }, 401));
    await tick(4000);
    expect(result.current.gone).toBe(false);
    expect(result.current.tasting).not.toBeNull();
    expect(result.current.offline).toBe(true);
  });

  test('a member with nothing on screen yet gets the ordinary error, to try again', async () => {
    session.load = vi.fn(async () => answer({ error: 'Unauthorized' }, 401));
    const { result } = setup();
    await tick(0);
    expect(result.current.gone).toBe(false);
    expect(result.current.error).toBe('Unauthorized');
  });

  test('for a guest a 401 means the key is no good: the seat is gone', async () => {
    session = { guest: true, load: vi.fn(async () => answer({ error: 'A guest key is required' }, 401)) };
    const { result } = setup();
    await tick(0);
    expect(result.current.gone).toBe(true);
    expect(result.current.seatGone).toBe(true);
  });

  test('the tasting\'s own "not found" says the seat is gone', async () => {
    session = { guest: true, load: vi.fn(async () => answer({ error: 'Tasting not found', code: 'tasting_not_found' }, 404)) };
    const { result } = setup();
    await tick(0);
    expect(result.current.gone).toBe(true);
    expect(result.current.seatGone).toBe(true);
  });

  test('a server that has tastings switched off answers "not there" without saying the seat is gone', async () => {
    session = { guest: true, load: vi.fn(async () => answer({ error: 'Route not found' }, 404)) };
    const { result } = setup();
    await tick(0);
    expect(result.current.gone).toBe(true);
    expect(result.current.seatGone).toBe(false);
  });
});

describe('what the page shows ahead of the server', () => {
  test('until a whole tasting has arrived, every poll asks for the whole tasting', async () => {
    const { result } = setup();
    await tick(0);
    act(() => { result.current.show({ mode: 'open' }, { unconfirmed: true }); });
    expect(result.current.tasting.mode).toBe('open');
    // The request that carried the change never got there, and neither does the next poll.
    session.load.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await tick(4000);
    expect(session.load).toHaveBeenLastCalledWith(...askedFor(undefined));
    expect(result.current.tasting.mode).toBe('open');
    await tick(4000);
    expect(session.load).toHaveBeenLastCalledWith(...askedFor(undefined));
    expect(result.current.tasting.mode).toBe('blind');
    await tick(4000);
    expect(session.load).toHaveBeenLastCalledWith(...askedFor(5));
  });

  test('an entry the server stored is shown without asking for everything again', async () => {
    const { result } = setup();
    await tick(0);
    act(() => { result.current.show((tasting) => ({ glasses: tasting.glasses.map((g) => (g.letter === 'C' ? { ...g, my: { score: 90, scale: '100', note: '' } } : g)) })); });
    expect(result.current.tasting.glasses[2].my.score).toBe(90);
    await tick(4000);
    expect(session.load).toHaveBeenLastCalledWith(...askedFor(5));
  });

  test('putting a field back is skipped once the server\'s own tasting has arrived', async () => {
    const { result } = setup();
    await tick(0);
    act(() => { result.current.show({ mode: 'open' }, { unconfirmed: true }); });
    act(() => { result.current.apply({ ...view, mode: 'semi_blind', version: 6 }); });
    act(() => { result.current.show({ mode: 'blind' }, { unconfirmed: true, at: 5 }); });
    expect(result.current.tasting.mode).toBe('semi_blind');
  });
});
