import { renderHook, act } from '@testing-library/react';
import { answer, deferred, memoryStorage } from '../components/tastings/__fixtures__/tasting';
import { hiddenGlass, rankedView } from '../components/tastings/__fixtures__/ranking';

// Where a tasting is ranked: the order a taster gives a flight, local first
// like everything else they enter. It is on the phone before it is on the
// server, goes out whole, survives a dead connection and a reload, and is
// dropped and named only when it cannot count any more.

const { default: useTastingEntries } = await import('./useTastingEntries');
const { readUnsent } = await import('../utils/tastingStore');

let saveRanking;
let saveEntry;
let onRanked;
const setup = (tasting = rankedView(), session = {}) => renderHook(
  ({ view }) => useTastingEntries({ session: { by: 'u1', guest: false, ...session, saveEntry, saveRanking }, tasting: view, onSaved: () => {}, onRanked }),
  { initialProps: { view: tasting } },
);
const stored = () => readUnsent('u1', 'tasting1', 't-me');
const tick = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const noConnection = () => { throw new TypeError('Failed to fetch'); };
const moved = (view, glasses) => ({ ...view, version: view.version + 1, glasses });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', memoryStorage());
  onRanked = vi.fn();
  saveRanking = vi.fn(async (id, flight, order) => answer({ ranking: { flight, order }, version: 6 }));
  saveEntry = vi.fn(async (id, letter, fields) => answer({ entry: { letter, score: null, note: '', guess: null, ...fields, scale: '100' }, version: 6 }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('nothing is ranked until the taster says so; then the order is on the phone at once and on the server a moment later, whole', async () => {
  const { result } = setup();
  expect(result.current.rankingOf(1)).toEqual({ order: [], rest: ['A', 'B', 'C'], state: 'empty' });

  act(() => { result.current.rank(1, ['B', 'A', 'C']); });
  expect(result.current.rankingOf(1)).toEqual({ order: ['B', 'A', 'C'], rest: [], state: 'saving' });
  expect(stored()).toEqual({ 'flight-1': { order: ['B', 'A', 'C'], at: expect.any(Number) } });
  expect(saveRanking).not.toHaveBeenCalled();
  // Several moves in a row are one send.
  act(() => { result.current.rank(1, ['B', 'C', 'A']); });
  await tick(900);
  expect(saveRanking).toHaveBeenCalledTimes(1);
  expect(saveRanking).toHaveBeenCalledWith('tasting1', 1, ['B', 'C', 'A']);
  expect(onRanked).toHaveBeenCalledWith(1, ['B', 'C', 'A']);
  expect(stored()).toEqual({});
});

test('a ranking whose send failed is kept, said to be kept, and sent again until it is through', async () => {
  saveRanking.mockImplementationOnce(noConnection).mockImplementationOnce(async () => answer({ error: 'slow down' }, 429));
  const { result } = setup();
  act(() => { result.current.rank(1, ['C', 'A', 'B']); });
  await tick(900);
  expect(result.current.rankingOf(1)).toEqual({ order: ['C', 'A', 'B'], rest: [], state: 'waiting' });
  expect(stored()['flight-1'].order).toEqual(['C', 'A', 'B']);
  await tick(6000);
  expect(saveRanking).toHaveBeenCalledTimes(2);
  expect(stored()['flight-1'].order).toEqual(['C', 'A', 'B']);
  expect(result.current.refused).toEqual([]);
  await tick(6000);
  expect(saveRanking).toHaveBeenCalledTimes(3);
  expect(saveRanking).toHaveBeenLastCalledWith('tasting1', 1, ['C', 'A', 'B']);
  expect(stored()).toEqual({});
});

test('a ranking left unsent is still there after the page was closed and opened again', async () => {
  saveRanking.mockImplementation(noConnection);
  const first = setup();
  act(() => { first.result.current.rank(1, ['C', 'A', 'B']); });
  await tick(900);
  first.unmount();
  await tick(0);

  saveRanking.mockReset();
  saveRanking.mockImplementation(async (id, flight, order) => answer({ ranking: { flight, order }, version: 7 }));
  const second = setup();
  expect(second.result.current.rankingOf(1).order).toEqual(['C', 'A', 'B']);
  await tick(0);
  expect(saveRanking).toHaveBeenCalledWith('tasting1', 1, ['C', 'A', 'B']);
  expect(stored()).toEqual({});
});

test('a ranking the host\'s reveal beat is dropped and named wine by wine, whoever says so first', async () => {
  saveRanking.mockResolvedValue(answer({ error: 'revealed', code: 'tasting_wine_revealed' }, 409));
  const { result } = setup();
  act(() => { result.current.rank(1, ['C', 'A', 'B']); });
  await tick(900);
  expect(result.current.refused).toEqual(['C', 'A', 'B'].map((letter) => ({ letter, why: 'late' })));
  expect(stored()).toEqual({});

  // The poll says it before the send does.
  saveRanking.mockImplementation(noConnection);
  const view = rankedView();
  const other = setup(view);
  act(() => { other.result.current.rank(1, ['A', 'B', 'C']); });
  await tick(900);
  other.rerender({ view: moved(view, view.glasses.map((g) => ({ ...g, revealed: true }))) });
  expect(other.result.current.refused).toEqual(['A', 'B', 'C'].map((letter) => ({ letter, why: 'late' })));
  expect(stored()).toEqual({});
});

test('nothing is said of a ranking that did arrive though its answer was lost', async () => {
  saveRanking.mockImplementation(noConnection);
  const view = rankedView();
  const { result, rerender } = setup(view);
  act(() => { result.current.rank(1, ['B', 'A', 'C']); });
  await tick(900);
  rerender({ view: moved(view, [hiddenGlass('A', 1, 2), hiddenGlass('B', 1, 1), hiddenGlass('C', 1, 3)].map((g) => ({ ...g, revealed: true }))) });
  expect(result.current.refused).toEqual([]);
  expect(stored()).toEqual({});
});

describe('a ranking that arrived, its answer lost, and then revealed', () => {
  const revealedAs = (ranks) => Object.entries(ranks).map(([letter, rank]) => hiddenGlass(letter, 1, rank, { revealed: true }));
  const tooLate = async () => answer({ error: 'revealed', code: 'tasting_wine_revealed' }, 409);

  test('is not named as lost when the reveal was read while it was still on its way', async () => {
    const onItsWay = deferred();
    saveRanking.mockImplementationOnce(() => onItsWay.promise).mockImplementation(tooLate);
    const view = rankedView();
    const { result, rerender } = setup(view);
    act(() => { result.current.rank(1, ['B', 'A', 'C']); });
    await tick(900);
    rerender({ view: moved(view, revealedAs({ A: 2, B: 1, C: 3 })) });
    await act(async () => { onItsWay.reject(new TypeError('Failed to fetch')); await vi.advanceTimersByTimeAsync(0); });
    await tick(6000);
    expect(result.current.refused).toEqual([]);
    expect(stored()).toEqual({});
    // The results on screen have it: there is nothing to send again.
    expect(saveRanking).toHaveBeenCalledTimes(1);
  });

  test('is not named as lost because one of its wines, from a faulty bottle, has no place any more', async () => {
    saveRanking.mockImplementationOnce(noConnection);
    const faulty = (over) => ({ ...over, ...(over.letter === 'A' ? { faulty: true } : {}) });
    const view = rankedView();
    const { result, rerender } = setup({ ...view, glasses: view.glasses.map(faulty) });
    act(() => { result.current.rank(1, ['B', 'A', 'C']); });
    await tick(900);
    // The order had arrived: of the two that count B is first and C second.
    rerender({ view: moved(view, revealedAs({ A: null, B: 1, C: 2 }).map(faulty)) });
    expect(result.current.refused).toEqual([]);
    expect(stored()).toEqual({});
  });

  test('is not named as lost when the reveal was read while the second try was on its way', async () => {
    const secondTry = deferred();
    saveRanking.mockImplementationOnce(noConnection).mockImplementationOnce(() => secondTry.promise);
    const view = rankedView();
    const { result, rerender } = setup(view);
    act(() => { result.current.rank(1, ['B', 'A', 'C']); });
    await tick(900);
    await tick(6000);
    rerender({ view: moved(view, revealedAs({ A: 2, B: 1, C: 3 })) });
    await act(async () => { secondTry.resolve(await tooLate()); await vi.advanceTimersByTimeAsync(0); });
    expect(saveRanking).toHaveBeenCalledTimes(2);
    expect(result.current.refused).toEqual([]);
    expect(stored()).toEqual({});
  });

  test('is not named as lost when it is refused before the reveal was read, and one that did not arrive is named once it was', async () => {
    for (const [ranks, named] of [[{ A: 2, B: 1, C: 3 }, []], [{ A: null, B: null, C: null }, ['B', 'A', 'C']]]) {
      saveRanking.mockReset();
      saveRanking.mockImplementationOnce(noConnection).mockImplementation(tooLate);
      const view = rankedView();
      const { result, rerender, unmount } = setup(view);
      act(() => { result.current.rank(1, ['B', 'A', 'C']); });
      await tick(900);
      await tick(6000);
      expect(saveRanking).toHaveBeenCalledTimes(2);
      // The screen does not know yet what the reveal counted.
      expect(result.current.refused).toEqual([]);
      expect(stored()['flight-1'].order).toEqual(['B', 'A', 'C']);
      rerender({ view: moved(view, revealedAs(ranks)) });
      expect(result.current.refused).toEqual(named.map((letter) => ({ letter, why: 'late' })));
      expect(stored()).toEqual({});
      unmount();
      await tick(0);
    }
  });
});

test('after a send whose answer was lost, an order that goes back to what the screen shows is sent all the same', async () => {
  // The screen shows A first. C first was sent, and may have arrived: only its answer is known to be missing.
  const view = rankedView({ glasses: [hiddenGlass('A', 1, 1), hiddenGlass('B', 1, 2), hiddenGlass('C', 1, 3)] });
  saveRanking.mockImplementationOnce(noConnection);
  const { result, rerender } = setup(view);
  act(() => { result.current.rank(1, ['C', 'A', 'B']); });
  await tick(900);
  act(() => { result.current.rank(1, ['A', 'B', 'C']); });
  rerender({ view: { ...view, tasters: [...view.tasters] } });
  await tick(900);
  expect(saveRanking).toHaveBeenLastCalledWith('tasting1', 1, ['A', 'B', 'C']);
  expect(stored()).toEqual({});
});

describe('a flight that changes under a ranking', () => {
  test('a wine that joined it is not placed for the taster: the order waits on the phone until they have, and is sent then', async () => {
    saveRanking.mockImplementation(noConnection);
    const view = rankedView();
    const { result, rerender } = setup(view);
    act(() => { result.current.rank(1, ['C', 'A', 'B']); });
    await tick(900);
    saveRanking.mockReset();
    saveRanking.mockImplementation(async (id, flight, order) => answer({ ranking: { flight, order }, version: 8 }));
    rerender({ view: moved(view, [...view.glasses, hiddenGlass('D')]) });
    // Shown in the taster's order, and as one the server does not have.
    expect(result.current.rankingOf(1)).toEqual({ order: ['C', 'A', 'B'], rest: ['D'], state: 'held' });
    await tick(15000);
    expect(saveRanking).not.toHaveBeenCalled();
    expect(stored()['flight-1'].order).toEqual(['C', 'A', 'B']);

    act(() => { result.current.rank(1, ['C', 'D', 'A', 'B']); });
    await tick(900);
    expect(saveRanking).toHaveBeenCalledWith('tasting1', 1, ['C', 'D', 'A', 'B']);
    expect(stored()).toEqual({});
  });

  test('when the wine it waited for is taken out again, the order goes out by itself', async () => {
    const view = rankedView({ glasses: [...rankedView().glasses, hiddenGlass('D')] });
    const { result, rerender } = setup(view);
    act(() => { result.current.rank(1, ['C', 'A', 'B']); });
    await tick(900);
    expect(saveRanking).not.toHaveBeenCalled();
    rerender({ view: moved(view, view.glasses.slice(0, 3)) });
    await tick(0);
    expect(saveRanking).toHaveBeenCalledWith('tasting1', 1, ['C', 'A', 'B']);
  });

  test('an order the server has is not held back for a wine that joined: there is nothing in it to save', async () => {
    const view = rankedView({ glasses: [hiddenGlass('A', 1, 2), hiddenGlass('B', 1, 1), hiddenGlass('C')] });
    const { result } = setup(view);
    expect(result.current.rankingOf(1)).toEqual({ order: ['B', 'A'], rest: ['C'], state: 'empty' });
    act(() => { result.current.rank(1, ['A', 'B']); });
    expect(result.current.rankingOf(1).state).toBe('held');
    // And back again.
    act(() => { result.current.rank(1, ['B', 'A']); });
    expect(result.current.rankingOf(1).state).toBe('empty');
    await tick(900);
    expect(stored()).toEqual({});
    expect(saveRanking).not.toHaveBeenCalled();
  });

  test('an order that waits for a wine gives way to one that has it, given on another screen meanwhile', async () => {
    const view = rankedView({ glasses: [hiddenGlass('A', 1, 2), hiddenGlass('B', 1, 1), hiddenGlass('C')] });
    const { result, rerender } = setup(view);
    act(() => { result.current.rank(1, ['A', 'B']); });
    await tick(900);
    rerender({ view: moved(view, [hiddenGlass('A', 1, 2), hiddenGlass('B', 1, 3), hiddenGlass('C', 1, 1)]) });
    expect(result.current.rankingOf(1)).toEqual({ order: ['C', 'A', 'B'], rest: [], state: 'saved' });
    expect(stored()).toEqual({});
    expect(result.current.refused).toEqual([]);
    await tick(15000);
    expect(saveRanking).not.toHaveBeenCalled();
  });

  test('a wine that was taken out leaves the order, and the rest is sent without it', async () => {
    saveRanking.mockResolvedValueOnce(answer({ error: 'This tasting has no wine A.', code: 'tasting_no_such_glass', letter: 'A' }, 404));
    const view = rankedView();
    const { result, rerender } = setup(view);
    act(() => { result.current.rank(1, ['C', 'A', 'B']); });
    await tick(900);
    // Not dropped, and nobody is told that a ranking was lost: the next poll says what changed.
    expect(result.current.refused).toEqual([]);
    rerender({ view: moved(view, view.glasses.filter((g) => g.letter !== 'A')) });
    expect(result.current.rankingOf(1)).toMatchObject({ order: ['C', 'B'], rest: [] });
    await tick(6000);
    expect(saveRanking).toHaveBeenLastCalledWith('tasting1', 1, ['C', 'B']);
    expect(stored()).toEqual({});
  });
});

test('a flight is ranked beside the notes of its wines and beside another flight: each goes its own way', async () => {
  const view = rankedView({ glasses: [hiddenGlass('A'), hiddenGlass('B'), hiddenGlass('C', 2), hiddenGlass('D', 2)] });
  // The server is reached, and stumbles over this one alone.
  saveRanking.mockImplementationOnce(async () => answer({ error: 'Something went wrong' }, 500));
  const { result } = setup(view);
  act(() => { result.current.rank(1, ['B', 'A']); });
  act(() => { result.current.edit('A', { note: 'tar' }); });
  act(() => { result.current.rank(2, ['D', 'C']); });
  await tick(900);
  expect(saveEntry).toHaveBeenCalledWith('tasting1', 'A', { note: 'tar' });
  expect(saveRanking).toHaveBeenLastCalledWith('tasting1', 2, ['D', 'C']);
  // The one that did not get through is all that is left.
  expect(Object.keys(stored())).toEqual(['flight-1']);
  expect(result.current.rankingOf(1)).toMatchObject({ order: ['B', 'A'], state: 'waiting' });
});

test('without a connection one send finds that out for the notes and the other flight too; an order that waits for a wine still says for what', async () => {
  const view = rankedView({ glasses: [hiddenGlass('A'), hiddenGlass('B'), hiddenGlass('C', 2), hiddenGlass('D', 2), hiddenGlass('E', 3), hiddenGlass('F', 3)] });
  saveRanking.mockImplementationOnce(noConnection);
  const { result, rerender } = setup(view);
  act(() => { result.current.rank(1, ['B', 'A']); });
  act(() => { result.current.edit('A', { note: 'tar' }); });
  act(() => { result.current.rank(2, ['D', 'C']); });
  act(() => { result.current.rank(3, ['F', 'E']); });
  // A bottle joins the third flight before its order is sent.
  const joined = moved(view, [...view.glasses, hiddenGlass('G', 3)]);
  rerender({ view: joined });
  await tick(900);
  expect(saveRanking).toHaveBeenCalledTimes(1);
  expect(saveEntry).not.toHaveBeenCalled();
  expect([result.current.rankingOf(1).state, result.current.stateOf('A'), result.current.rankingOf(2).state, result.current.rankingOf(3).state])
    .toEqual(['waiting', 'waiting', 'waiting', 'held']);

  await tick(6000);
  expect(saveEntry).toHaveBeenCalledWith('tasting1', 'A', { note: 'tar' });
  expect(saveRanking.mock.calls.slice(1)).toEqual([['tasting1', 1, ['B', 'A']], ['tasting1', 2, ['D', 'C']]]);
  expect(Object.keys(stored())).toEqual(['flight-3']);
  act(() => { result.current.rank(3, ['F', 'G', 'E']); });
  await tick(900);
  expect(saveRanking).toHaveBeenLastCalledWith('tasting1', 3, ['F', 'G', 'E']);
  expect(stored()).toEqual({});
});

test('an order changed while the last one was on its way goes out too, and an empty one clears the ranking', async () => {
  const onItsWay = deferred();
  saveRanking.mockImplementationOnce(() => onItsWay.promise);
  const { result } = setup();
  act(() => { result.current.rank(1, ['A', 'B', 'C']); });
  await tick(900);
  expect(result.current.rankingOf(1).state).toBe('saving');
  act(() => { result.current.rank(1, []); });
  await act(async () => { onItsWay.resolve(answer({ ranking: { flight: 1, order: ['A', 'B', 'C'] }, version: 6 })); await vi.advanceTimersByTimeAsync(0); });
  expect(result.current.rankingOf(1)).toMatchObject({ order: [], state: 'saving' });
  await tick(900);
  expect(saveRanking).toHaveBeenLastCalledWith('tasting1', 1, []);
  expect(stored()).toEqual({});
});

test('on the way out the ranking is a send the browser may finish; a taster who leaves the tasting leaves no ranking on the phone', async () => {
  const { result } = setup();
  act(() => { result.current.rank(1, ['A', 'B', 'C']); });
  await act(async () => { window.dispatchEvent(new Event('pagehide')); await vi.advanceTimersByTimeAsync(0); });
  expect(saveRanking).toHaveBeenCalledWith('tasting1', 1, ['A', 'B', 'C'], { keepalive: true });

  act(() => { result.current.rank(1, ['C', 'B', 'A']); });
  act(() => { result.current.discard(); });
  expect(stored()).toEqual({});
});
