import { renderHook, act } from '@testing-library/react';
import { tastingView, answer, memoryStorage } from '../components/tastings/__fixtures__/tasting';

// A taster's entries, local first: what is entered is on the phone before it
// is on the server, survives a reload and a dead connection, and is dropped
// (and named) only when the server refuses it for good.

const { default: useTastingEntries } = await import('./useTastingEntries');
const { readDrafts } = await import('../utils/tastingStore');

let saveEntry;
let onSaved;
const setup = (tasting = tastingView()) => renderHook(
  ({ view }) => useTastingEntries({ session: { saveEntry }, tasting: view, onSaved }),
  { initialProps: { view: tasting } },
);
const stored = () => readDrafts('tasting1', 't-me');
const tick = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', memoryStorage());
  onSaved = vi.fn();
  saveEntry = vi.fn(async (id, letter, fields) => answer({ entry: { letter, ...fields, scale: '100' }, version: 6 }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('what the server has is shown until the taster changes it', () => {
  const { result } = setup();
  expect(result.current.entryOf('B')).toMatchObject({ score: 87, note: '' });
  expect(result.current.entryOf('C')).toMatchObject({ score: null, note: '', scale: '100' });
  expect(result.current.stateOf('B')).toBe('saved');
  expect(result.current.stateOf('C')).toBe('empty');
});

test('an edit is on the phone at once, and on the server a moment after the taster stops', async () => {
  const { result } = setup();
  act(() => { result.current.edit('C', { score: 90 }); });
  expect(result.current.entryOf('C').score).toBe(90);
  expect(result.current.stateOf('C')).toBe('waiting');
  expect(stored().C).toMatchObject({ score: 90, note: '' });
  expect(saveEntry).not.toHaveBeenCalled();

  act(() => { result.current.edit('C', { note: 'bright' }); });
  await tick(900);
  expect(saveEntry).toHaveBeenCalledTimes(1);
  expect(saveEntry).toHaveBeenCalledWith('tasting1', 'C', { score: 90, note: 'bright' });
  expect(onSaved).toHaveBeenCalledWith('C', expect.objectContaining({ score: 90, note: 'bright' }));
  expect(stored()).toEqual({});
});

test('with no connection the score is kept, shown as kept, and sent when the connection is back', async () => {
  saveEntry.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  const { result } = setup();
  act(() => { result.current.edit('C', { score: 91 }); });
  await tick(900);
  expect(saveEntry).toHaveBeenCalledTimes(1);
  expect(result.current.stateOf('C')).toBe('waiting');
  expect(result.current.unsent).toBe(1);
  expect(stored().C.score).toBe(91);

  await act(async () => { window.dispatchEvent(new Event('online')); await vi.advanceTimersByTimeAsync(0); });
  expect(saveEntry).toHaveBeenCalledTimes(2);
  expect(stored()).toEqual({});
  expect(result.current.unsent).toBe(0);
});

test('a score left unsent is still there after the page was closed and opened again', async () => {
  saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
  const first = setup();
  act(() => { first.result.current.edit('C', { score: 93, note: 'kept' }); });
  await tick(900);
  first.unmount();

  saveEntry.mockReset();
  saveEntry.mockImplementation(async (id, letter, fields) => answer({ entry: { letter, ...fields, scale: '100' }, version: 7 }));
  const second = setup();
  expect(second.result.current.entryOf('C')).toMatchObject({ score: 93, note: 'kept' });
  await tick(0);
  expect(saveEntry).toHaveBeenCalledWith('tasting1', 'C', { score: 93, note: 'kept' });
});

test('a score the host\'s reveal beat is dropped and named, never silently lost', async () => {
  saveEntry.mockResolvedValue(answer({ error: 'revealed', code: 'tasting_wine_revealed' }, 409));
  const { result } = setup();
  act(() => { result.current.edit('C', { score: 88 }); });
  await tick(900);
  expect(result.current.refused).toEqual([{ letter: 'C', why: 'late' }]);
  expect(stored()).toEqual({});
  act(() => { result.current.clearRefused(); });
  expect(result.current.refused).toEqual([]);
});

test('a refusal that may pass (too many requests, a server error) keeps the score and tries again', async () => {
  saveEntry.mockResolvedValueOnce(answer({ error: 'slow down' }, 429));
  const { result } = setup();
  act(() => { result.current.edit('C', { score: 88 }); });
  await tick(900);
  expect(result.current.refused).toEqual([]);
  expect(stored().C.score).toBe(88);
  await tick(6000);
  expect(saveEntry).toHaveBeenCalledTimes(2);
  expect(stored()).toEqual({});
});

test('a change made while the last one was on its way goes out too', async () => {
  let release;
  saveEntry.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(answer({ entry: { letter: 'C', score: 80, note: '', scale: '100' }, version: 6 })); }));
  const { result } = setup();
  act(() => { result.current.edit('C', { score: 80 }); });
  await tick(900);
  expect(result.current.stateOf('C')).toBe('saving');
  act(() => { result.current.edit('C', { score: 82 }); });
  await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
  expect(stored().C.score).toBe(82);
  await tick(900);
  expect(saveEntry).toHaveBeenLastCalledWith('tasting1', 'C', { score: 82, note: '' });
  expect(stored()).toEqual({});
});

test('where each taster chooses a scale, the scale travels with the score', async () => {
  const view = tastingView({ ownScale: true });
  const { result } = setup(view);
  act(() => { result.current.edit('C', { scale: '5', score: null }); });
  act(() => { result.current.edit('C', { score: 4.5 }); });
  await tick(900);
  expect(saveEntry).toHaveBeenLastCalledWith('tasting1', 'C', { score: 4.5, note: '', scale: '5' });
});

test('a draft whose wine the host revealed meanwhile has nothing left to send', async () => {
  saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
  const view = tastingView();
  const { result, rerender } = setup(view);
  act(() => { result.current.edit('C', { score: 90 }); });
  const revealed = { ...view, version: 6, glasses: view.glasses.map((g) => (g.letter === 'C' ? { ...g, revealed: true } : g)) };
  rerender({ view: revealed });
  expect(stored()).toEqual({});
});
