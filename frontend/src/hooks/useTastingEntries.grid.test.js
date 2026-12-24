import { renderHook, act } from '@testing-library/react';
import { tastingView, answer, memoryStorage } from '../components/tastings/__fixtures__/tasting';

// The tasting grid among a taster's entries, local first like the rest: each
// step and each line is a field of its own, so what one screen touches never
// takes away what another one chose.

const { default: useTastingEntries } = await import('./useTastingEntries');
const { readUnsent } = await import('../utils/tastingStore');

const NONE = { nose: '', acidity: null, body: null };
let saveEntry;
let onSaved;
// The server's grid for the glass, and what it answers: the patch laid over that.
let grid;
const session = () => ({ by: 'u1', guest: false, saveEntry });
const gridView = (my = {}, over = {}) => {
  const view = tastingView({ gridFields: ['nose', 'acidity', 'body'], ...over });
  return { ...view, glasses: view.glasses.map((g) => (g.revealed ? g : { ...g, my: { score: null, scale: '100', note: '', grid: null, ...my[g.letter] } })) };
};
const setup = (view = gridView()) => renderHook(({ tasting }) => useTastingEntries({ session: session(), tasting, onSaved }), { initialProps: { tasting: view } });
const kept = () => readUnsent('u1', 'tasting1', 't-me');
const tick = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const sent = () => saveEntry.mock.calls.map(([, letter, fields]) => [letter, fields]);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', memoryStorage());
  grid = null;
  onSaved = vi.fn();
  saveEntry = vi.fn(async (id, letter, fields) => {
    if (fields.grid) grid = { ...(grid || NONE), ...fields.grid };
    return answer({ entry: { letter, score: null, note: '', scale: '100', ...fields, grid }, version: 6 });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('a grid is kept on the phone and sent with the entry, and only the steps that were touched', async () => {
  const { result } = setup(gridView({ C: { grid: { nose: 'roses', acidity: 2, body: null } } }));
  expect(result.current.entryOf('C').grid).toEqual({ nose: 'roses', acidity: 2, body: null });
  expect(result.current.stateOf('C')).toBe('saved');
  act(() => { result.current.edit('C', { grid: { body: 4 } }); });
  act(() => { result.current.edit('C', { score: 90 }); });
  act(() => { result.current.edit('C', { grid: { acidity: null } }); });
  // On the screen laid over what the server has, on the phone nothing but the change.
  expect(result.current.entryOf('C')).toMatchObject({ score: 90, grid: { nose: 'roses', acidity: null, body: 4 } });
  expect(kept().C).toMatchObject({ score: 90, grid: { body: 4, acidity: null } });
  expect(kept().C.grid).not.toHaveProperty('nose');
  await tick(900);
  expect(sent()).toEqual([['C', { score: 90, grid: { body: 4, acidity: null } }]]);
  expect(kept()).toEqual({});
});

test('a draft that never touched the grid sends no grid', async () => {
  const { result } = setup();
  act(() => { result.current.edit('C', { note: 'fine' }); });
  expect(result.current.entryOf('C').grid).toBeNull();
  await tick(900);
  expect(sent()).toEqual([['C', { note: 'fine' }]]);
});

test('with no connection it is kept, also when the page is closed, and sent when it is back', async () => {
  saveEntry.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  const first = setup();
  act(() => { first.result.current.edit('C', { grid: { acidity: 5, nose: 'tar' } }); });
  await tick(900);
  expect(first.result.current.stateOf('C')).toBe('waiting');
  saveEntry.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  first.unmount();
  await tick(0);
  const second = setup();
  expect(second.result.current.entryOf('C').grid).toEqual({ acidity: 5, nose: 'tar' });
  await tick(0);
  expect(sent().at(-1)).toEqual(['C', { grid: { acidity: 5, nose: 'tar' } }]);
  expect(kept()).toEqual({});
});

test('two tabs on one seat: a step chosen in the one does not take away the step chosen in the other', async () => {
  saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
  const one = setup();
  const two = setup();
  act(() => { one.result.current.edit('C', { grid: { acidity: 5 } }); });
  await tick(900);
  act(() => { two.result.current.edit('C', { grid: { body: 1 } }); });
  expect(kept().C.grid).toEqual({ acidity: 5, body: 1 });
  saveEntry.mockReset();
  saveEntry.mockImplementation(async (id, letter, fields) => {
    grid = { ...(grid || NONE), ...fields.grid };
    return answer({ entry: { letter, score: null, note: '', scale: '100', grid }, version: 6 });
  });
  await tick(7000);
  expect(grid).toEqual({ nose: '', acidity: 5, body: 1 });
  expect(kept()).toEqual({});
});

test('what is typed in a line stays as it is typed while the server has it trimmed', async () => {
  const { result, rerender } = setup();
  act(() => { result.current.edit('C', { grid: { nose: 'red ' } }); });
  await tick(900);
  // The answer, and then the tasting, say it without the space before the next word.
  rerender({ tasting: gridView({ C: { grid: { nose: 'red', acidity: null, body: null } } }, { version: 6 }) });
  expect(result.current.entryOf('C').grid.nose).toBe('red ');
  // Changed elsewhere it is shown as it is there.
  rerender({ tasting: gridView({ C: { grid: { nose: 'plums', acidity: null, body: null } } }, { version: 7 }) });
  expect(result.current.entryOf('C').grid.nose).toBe('plums');
});

test('a grid the reveal beat is named; one that had arrived is not', async () => {
  saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
  const revealing = (stored) => {
    const view = gridView({ C: { grid: stored } }, { version: 8 });
    return { ...view, glasses: view.glasses.map((g) => (g.letter === 'C' ? { ...g, revealed: true } : g)) };
  };
  const lost = setup();
  act(() => { lost.result.current.edit('C', { grid: { acidity: 5, body: null } }); });
  await tick(900);
  lost.rerender({ tasting: revealing({ nose: '', acidity: 2, body: null }) });
  expect(lost.result.current.refused).toEqual([{ letter: 'C', why: 'late' }]);
  expect(kept()).toEqual({});
  lost.unmount();

  const arrived = setup();
  act(() => { arrived.result.current.edit('C', { grid: { acidity: 5, body: null } }); });
  await tick(900);
  arrived.rerender({ tasting: revealing({ nose: 'roses', acidity: 5, body: null }) });
  expect(arrived.result.current.refused).toEqual([]);
  expect(kept()).toEqual({});
});
