import { renderHook, act } from '@testing-library/react';
import { tastingView, answer, memoryStorage, blockedStorage, deferred } from '../components/tastings/__fixtures__/tasting';

// A taster's entries, local first: what is entered is on the phone before it
// is on the server, survives a reload and a dead connection, and is dropped
// (and named) only when the server refuses it for good.

const { default: useTastingEntries } = await import('./useTastingEntries');
const { readUnsent, keepUnsent } = await import('../utils/tastingStore');
const { memberSession } = await import('../utils/tastingSession');

let saveEntry;
let onSaved;
const setup = (tasting = tastingView(), session = {}) => renderHook(
  ({ view }) => useTastingEntries({ session: { by: 'u1', guest: false, ...session, saveEntry }, tasting: view, onSaved }),
  { initialProps: { view: tasting } },
);
const stored = (by = 'u1') => readUnsent(by, 'tasting1', 't-me');
const tick = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
// The tasting with the taster's own entry for one glass replaced: what the page shows once the server stored it.
const withMy = (view, letter, my, over = {}) => ({ ...view, ...over, glasses: view.glasses.map((g) => (g.letter === letter ? { ...g, my } : g)) });
const withGlass = (view, letter, change) => ({ ...view, version: view.version + 1, glasses: view.glasses.map((g) => (g.letter === letter ? { ...g, ...change } : g)) });
const GUESS = { wine: null, grapes: [], country: null, region: null, appellation: '', vintage: '', producer: '', price: null };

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
  // On its way, not "kept for want of a connection": that is said only after a send failed.
  expect(result.current.stateOf('C')).toBe('saving');
  expect(stored().C).toMatchObject({ score: 90 });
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
  expect(stored().C.score).toBe(91);

  await act(async () => { window.dispatchEvent(new Event('online')); await vi.advanceTimersByTimeAsync(0); });
  expect(saveEntry).toHaveBeenCalledTimes(2);
  expect(stored()).toEqual({});
  expect(result.current.stateOf('C')).not.toBe('waiting');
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
  expect(saveEntry).toHaveBeenLastCalledWith('tasting1', 'C', { score: 82 });
  expect(stored()).toEqual({});
});

test('where each taster chooses a scale, the scale travels with the score', async () => {
  const view = tastingView({ ownScale: true });
  const { result } = setup(view);
  act(() => { result.current.edit('C', { scale: '5', score: null }); });
  act(() => { result.current.edit('C', { score: 4.5 }); });
  await tick(900);
  expect(saveEntry).toHaveBeenLastCalledWith('tasting1', 'C', { score: 4.5, scale: '5' });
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

describe('what a taster types is never replaced under their hands', () => {
  test('a note the server trimmed keeps showing as it was typed, trailing space included', async () => {
    saveEntry = vi.fn(async (id, letter, fields) => answer({ entry: { letter, score: null, scale: '100', note: fields.note.trim(), guess: null }, version: 5 }));
    const view = tastingView();
    const { result, rerender } = setup(view);
    act(() => { result.current.edit('C', { note: 'Great nose. ' }); });
    await tick(900);
    const saved = onSaved.mock.calls[0][1];
    expect(saved.note).toBe('Great nose.');
    // The page puts what the server stored into the tasting, and the next poll brings it again.
    rerender({ view: withMy(view, 'C', saved) });
    expect(result.current.entryOf('C').note).toBe('Great nose. ');
    rerender({ view: withMy(view, 'C', { ...saved }, { version: 6 }) });
    expect(result.current.entryOf('C').note).toBe('Great nose. ');
    // A change to something else on the glass leaves the note as typed.
    act(() => { result.current.edit('C', { score: 90 }); });
    expect(result.current.entryOf('C').note).toBe('Great nose. ');
  });

  test('a comparison of two glasses stays as it was typed, in a note as in a line of the grid, and is not named as lost when the reveal comes before the answer', async () => {
    const view = tastingView({ gridFields: ['nose'] });
    const { result, rerender, unmount } = setup(view);
    act(() => { result.current.edit('B', { note: 'A<B, and more', grid: { nose: 'flint<smoke' } }); });
    await tick(900);
    const kept = { score: 87, scale: '100', note: 'A < B, and more', grid: { nose: 'flint < smoke' } };
    rerender({ view: withMy(view, 'B', kept) });
    expect(result.current.entryOf('B')).toMatchObject({ note: 'A<B, and more', grid: { nose: 'flint<smoke' } });
    unmount();

    saveEntry.mockImplementationOnce(() => { throw new TypeError('Failed to fetch'); });
    const again = setup(view);
    act(() => { again.result.current.edit('B', { note: 'A<B, and more', grid: { nose: 'flint<smoke' } }); });
    await tick(900);
    again.rerender({ view: withGlass(view, 'B', { my: kept, revealed: true }) });
    expect(again.result.current.refused).toEqual([]);
    expect(stored()).toEqual({});
  });

  test('a note the server truly holds otherwise is shown as the server has it', async () => {
    saveEntry = vi.fn(async (id, letter, fields) => answer({ entry: { letter, score: null, scale: '100', note: fields.note.trim(), guess: null }, version: 5 }));
    const view = tastingView();
    const { result, rerender } = setup(view);
    act(() => { result.current.edit('C', { note: 'Great nose. ' }); });
    await tick(900);
    rerender({ view: withMy(view, 'C', { score: null, scale: '100', note: 'Closed at first' }, { version: 6 }) });
    expect(result.current.entryOf('C').note).toBe('Closed at first');
  });

  test('the text of a guess is kept as typed the same way', async () => {
    const view = tastingView({ guessFields: [{ field: 'appellation', points: 10 }, { field: 'producer', points: 10 }] });
    saveEntry = vi.fn(async (id, letter, fields) => answer({
      entry: { letter, score: null, scale: '100', note: '', guess: { ...fields.guess, appellation: fields.guess.appellation.trim(), producer: fields.guess.producer.trim() } },
      version: 5,
    }));
    const { result, rerender } = setup(view);
    act(() => { result.current.edit('C', { guess: { ...GUESS, appellation: 'Côte ' } }); });
    await tick(900);
    const saved = onSaved.mock.calls[0][1];
    expect(saved.guess.appellation).toBe('Côte');
    rerender({ view: withMy(view, 'C', saved) });
    expect(result.current.entryOf('C').guess.appellation).toBe('Côte ');
  });

  test('a poll that finds the server holding the same text, trimmed, has nothing left to send and changes nothing on screen', async () => {
    const view = withMy(tastingView(), 'C', { score: null, scale: '100', note: 'Great nose.' });
    const { result, rerender } = setup(view);
    act(() => { result.current.edit('C', { note: 'Great nose. ' }); });
    rerender({ view: { ...view, version: 6 } });
    expect(result.current.entryOf('C').note).toBe('Great nose. ');
    expect(stored()).toEqual({});
    await tick(900);
    expect(saveEntry).not.toHaveBeenCalled();
  });
});

test('a draft sends only what the taster changed, so a screen that is behind writes no old score back', async () => {
  // This screen still shows 87 for B: the taster corrected it on another one, which this one has not heard of.
  const { result } = setup();
  act(() => { result.current.edit('B', { note: 'Lifted' }); });
  expect(result.current.entryOf('B')).toMatchObject({ score: 87, note: 'Lifted' });
  expect(stored().B).not.toHaveProperty('score');
  await tick(900);
  expect(saveEntry).toHaveBeenCalledTimes(1);
  expect(saveEntry).toHaveBeenCalledWith('tasting1', 'B', { note: 'Lifted' });
});

describe('where each taster chooses their scale', () => {
  const ownScales = () => tastingView({
    ownScale: true,
    glasses: [...tastingView().glasses, { letter: 'D', flight: 1, revealed: false, wine: null, my: null }],
  });

  test('a scale picked sticks at once: it is sent alone, a poll does not take it back, and every unscored glass shows it', async () => {
    // The server remembers a scale sent with no score; no entry comes back.
    saveEntry = vi.fn(async () => answer({ entry: null, version: 6 }));
    const view = ownScales();
    const { result, rerender } = setup(view);
    act(() => { result.current.edit('C', { scale: '20', score: null }); });
    // A poll brings the tasting again before the scale has been sent.
    rerender({ view: { ...view, tasters: [...view.tasters] } });
    expect(result.current.entryOf('C').scale).toBe('20');
    expect(stored().C).toMatchObject({ scale: '20', score: null });

    await tick(900);
    expect(saveEntry).toHaveBeenCalledTimes(1);
    expect(saveEntry).toHaveBeenCalledWith('tasting1', 'C', { score: null, scale: '20' });
    expect(stored()).toEqual({});
    // The tasting on screen still says 100 until the next poll; the taster's choice shows already.
    expect(result.current.entryOf('C').scale).toBe('20');
    expect(result.current.entryOf('D').scale).toBe('20');
    // A score given earlier stays on the scale it was given on.
    expect(result.current.entryOf('B')).toMatchObject({ score: 87, scale: '100' });

    rerender({ view: { ...view, version: 6, me: { ...view.me, scale: '20' } } });
    expect(result.current.entryOf('D').scale).toBe('20');
  });

  test('a score is sent with the scale the glass shows', async () => {
    saveEntry = vi.fn(async () => answer({ entry: null, version: 6 }));
    const view = ownScales();
    const { result } = setup(view);
    act(() => { result.current.edit('C', { scale: '20', score: null }); });
    await tick(900);
    saveEntry.mockImplementation(async (id, letter, fields) => answer({ entry: { letter, note: '', guess: null, ...fields }, version: 7 }));
    act(() => { result.current.edit('D', { score: 16.5 }); });
    await tick(900);
    expect(saveEntry).toHaveBeenLastCalledWith('tasting1', 'D', { score: 16.5, scale: '20' });
  });

  test('where the host set one scale, no scale is sent', async () => {
    const { result } = setup();
    act(() => { result.current.edit('C', { score: 90 }); });
    await tick(900);
    expect(saveEntry).toHaveBeenCalledWith('tasting1', 'C', { score: 90 });
  });
});

describe('a score that did not get there is named, never dropped silently', () => {
  test('a kept score whose wine was revealed before it could be sent', async () => {
    saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
    const view = tastingView();
    const { result, rerender } = setup(view);
    act(() => { result.current.edit('C', { score: 90 }); });
    await tick(900);
    expect(result.current.stateOf('C')).toBe('waiting');
    rerender({ view: withGlass(view, 'C', { revealed: true }) });
    expect(result.current.refused).toEqual([{ letter: 'C', why: 'late' }]);
    expect(stored()).toEqual({});
  });

  test('nothing is said about a draft the server already has', async () => {
    saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
    const view = tastingView();
    const { result, rerender } = setup(view);
    act(() => { result.current.edit('B', { score: 87 }); });
    rerender({ view: withGlass(view, 'B', { revealed: true }) });
    expect(result.current.refused).toEqual([]);
    expect(stored()).toEqual({});
  });

  test('nothing is said of a score that arrived, its answer lost, when the wine was revealed meanwhile', async () => {
    const onItsWay = deferred();
    const tooLate = async () => answer({ error: 'revealed', code: 'tasting_wine_revealed' }, 409);
    const counted = { revealed: true, my: { score: 90, scale: '100', note: 'bright', guess: null } };
    // The reveal is read while the score is still on its way.
    saveEntry.mockImplementationOnce(() => onItsWay.promise).mockImplementation(tooLate);
    const view = tastingView();
    const first = setup(view);
    act(() => { first.result.current.edit('C', { score: 90, note: 'bright ' }); });
    await tick(900);
    first.rerender({ view: withGlass(view, 'C', counted) });
    await act(async () => { onItsWay.reject(new TypeError('Failed to fetch')); await vi.advanceTimersByTimeAsync(0); });
    await tick(6000);
    expect(first.result.current.refused).toEqual([]);
    expect(stored()).toEqual({});
    expect(saveEntry).toHaveBeenCalledTimes(1);
    first.unmount();
    await tick(0);

    // The refusal comes before the reveal is read: which of the two it was is said when it is.
    for (const [change, named] of [[counted, []], [{ revealed: true, my: null }, [{ letter: 'C', why: 'late' }]]]) {
      saveEntry.mockReset();
      saveEntry.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockImplementation(tooLate);
      const next = setup(view);
      act(() => { next.result.current.edit('C', { score: 90 }); });
      await tick(900);
      await tick(6000);
      expect(saveEntry).toHaveBeenCalledTimes(2);
      expect(next.result.current.refused).toEqual([]);
      next.rerender({ view: withGlass(view, 'C', change) });
      expect(next.result.current.refused).toEqual(named);
      expect(stored()).toEqual({});
      next.unmount();
      await tick(0);
    }
  });

  test('a wine the host took out is named as taken out, not as revealed', async () => {
    saveEntry.mockResolvedValue(answer({ error: 'This tasting has no wine C.', code: 'tasting_no_such_glass', letter: 'C' }, 404));
    const { result } = setup();
    act(() => { result.current.edit('C', { score: 88 }); });
    await tick(900);
    expect(result.current.refused).toEqual([{ letter: 'C', why: 'gone' }]);
    expect(stored()).toEqual({});
  });

  test('and so it is when the poll says the wine is gone before the send does', async () => {
    saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
    const view = tastingView();
    const { result, rerender } = setup(view);
    act(() => { result.current.edit('C', { score: 88 }); });
    rerender({ view: { ...view, version: 6, glasses: view.glasses.filter((g) => g.letter !== 'C') } });
    expect(result.current.refused).toEqual([{ letter: 'C', why: 'gone' }]);
  });

  test('a score that was not accepted as it was is named as that', async () => {
    saveEntry.mockResolvedValue(answer({ error: 'That score does not fit the 100-point scale.', code: 'tasting_score_invalid', scale: '100' }, 400));
    const { result } = setup();
    act(() => { result.current.edit('C', { score: 12 }); });
    await tick(900);
    expect(result.current.refused).toEqual([{ letter: 'C', why: 'invalid' }]);
  });
});

describe('a seat that is no longer reached this way', () => {
  test('keeps what was entered on the phone, says nothing, and sends nothing more from here', async () => {
    // The answer a guest's old key gets once the seat went to an account.
    saveEntry.mockResolvedValue(answer({ error: 'Tasting not found', code: 'tasting_not_found' }, 404));
    const { result, unmount } = setup(tastingView(), { guest: true });
    act(() => { result.current.edit('C', { score: 91 }); });
    await tick(900);
    expect(saveEntry).toHaveBeenCalledTimes(1);
    expect(result.current.refused).toEqual([]);
    expect(stored().C.score).toBe(91);
    await tick(6000);
    expect(saveEntry).toHaveBeenCalledTimes(1);
    unmount();
    await tick(0);
    expect(stored().C.score).toBe(91);
  });

  test('a page that was left takes out of the phone only what it got through itself', async () => {
    const onItsWay = deferred();
    saveEntry.mockImplementationOnce(() => onItsWay.promise);
    const first = setup();
    act(() => { first.result.current.edit('C', { score: 80 }); });
    first.unmount(); // sends on the way out
    expect(saveEntry).toHaveBeenCalledTimes(1);
    // The page opened next holds a newer score for C and one for B.
    keepUnsent('u1', 'tasting1', 't-me', 'B', { score: 70, at: 1 });
    keepUnsent('u1', 'tasting1', 't-me', 'C', { score: 85, at: Date.now() + 5000 });
    await act(async () => {
      onItsWay.resolve(answer({ entry: { letter: 'C', score: 80, note: '', scale: '100' }, version: 6 }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(stored()).toMatchObject({ B: { score: 70 }, C: { score: 85 } });
  });

  test('a member whose session ran out keeps the score and tries again', async () => {
    saveEntry.mockResolvedValueOnce(answer({ error: 'Unauthorized' }, 401));
    const { result } = setup();
    act(() => { result.current.edit('C', { score: 88 }); });
    await tick(900);
    expect(result.current.refused).toEqual([]);
    expect(stored().C.score).toBe(88);
    await tick(6000);
    expect(saveEntry).toHaveBeenCalledTimes(2);
    expect(stored()).toEqual({});
  });
});

describe('two pages open on the same seat', () => {
  const offline = async () => { throw new TypeError('Failed to fetch'); };

  test('each keeps its own entries on the phone, beside the other\'s', async () => {
    saveEntry.mockImplementation(offline);
    const one = setup();
    const two = setup();
    act(() => { one.result.current.edit('C', { score: 90 }); });
    act(() => { two.result.current.edit('B', { note: 'tar' }); });
    await tick(7000);
    expect(stored()).toMatchObject({ C: { score: 90 }, B: { note: 'tar' } });
    // One of them is closed: what it held is still there for the next visit.
    one.unmount();
    act(() => { two.result.current.edit('B', { note: 'tar and roses' }); });
    await tick(7000);
    expect(stored()).toMatchObject({ C: { score: 90 }, B: { note: 'tar and roses' } });
  });

  test('a score the other page has changed or sent since is not sent from here as it was', async () => {
    saveEntry.mockImplementation(offline);
    const one = setup();
    act(() => { one.result.current.edit('C', { score: 85 }); });
    await tick(1000);
    // Opened now, it picks up the 85 that waits.
    const two = setup();
    await tick(1000);
    act(() => { one.result.current.edit('C', { score: 90 }); });
    saveEntry.mockClear();
    saveEntry.mockImplementation(async (id, letter, fields) => answer({ entry: { letter, note: '', ...fields, scale: '100' }, version: 6 }));
    await act(async () => { await two.result.current.flush(); });
    expect(saveEntry.mock.calls.map(([, letter, fields]) => [letter, fields])).toEqual([['C', { score: 90 }]]);
    await act(async () => { await one.result.current.flush(); });
    expect(saveEntry).toHaveBeenCalledTimes(1);
    expect(stored()).toEqual({});
  });

  const sent = () => saveEntry.mock.calls.map(([, letter, fields]) => [letter, fields]);
  const online = () => {
    saveEntry.mockClear();
    saveEntry.mockImplementation(async (id, letter, fields) => answer({ entry: { letter, note: '', ...fields, scale: '100' }, version: 6 }));
  };

  test('a score in one and a note in the other for the same glass are one entry, and both arrive', async () => {
    saveEntry.mockImplementation(offline);
    const one = setup();
    const two = setup();
    act(() => { one.result.current.edit('C', { score: 90 }); });
    act(() => { two.result.current.edit('C', { note: 'tar' }); });
    expect(stored().C).toMatchObject({ score: 90, note: 'tar' });
    // What is written there now stands beside the score here too.
    expect(two.result.current.entryOf('C')).toMatchObject({ score: 90, note: 'tar' });
    act(() => { one.result.current.edit('C', { score: 91 }); });
    expect(stored().C).toMatchObject({ score: 91, note: 'tar' });
    await tick(1000);
    online();
    await act(async () => { await one.result.current.flush(); await two.result.current.flush(); });
    expect(sent()).toEqual([['C', { score: 91, note: 'tar' }]]);
    expect(stored()).toEqual({});
  });

  test('a note does not take along a score that the other page has put right and sent since', async () => {
    saveEntry.mockImplementation(offline);
    const one = setup();
    act(() => { one.result.current.edit('C', { score: 85 }); });
    await tick(1000);
    const two = setup();
    await tick(1000);
    online();
    act(() => { one.result.current.edit('C', { score: 90 }); });
    await act(async () => { await one.result.current.flush(); });
    act(() => { two.result.current.edit('C', { note: 'tar' }); });
    await act(async () => { await two.result.current.flush(); });
    expect(sent()).toEqual([['C', { score: 90 }], ['C', { note: 'tar' }]]);
  });

  test('where each taster chooses a scale, a score is on the one its own page showed', async () => {
    saveEntry.mockImplementation(offline);
    const own = tastingView({ ownScale: true });
    const one = setup(own);
    const two = setup(own);
    act(() => { one.result.current.edit('C', { scale: '20', score: null }); });
    act(() => { one.result.current.edit('C', { score: 17 }); });
    expect(two.result.current.entryOf('C').scale).toBe('100');
    act(() => { two.result.current.edit('C', { score: 90 }); });
    expect(stored().C).toMatchObject({ score: 90, scale: '100' });
  });
});

test('another account on the same phone neither reads nor replaces what the first one left', async () => {
  saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
  const first = setup();
  act(() => { first.result.current.edit('C', { score: 93 }); });
  await tick(900);
  first.unmount();
  const second = setup(tastingView(), { by: 'u2' });
  expect(second.result.current.entryOf('C').score).toBeNull();
  act(() => { second.result.current.edit('C', { score: 60 }); });
  await tick(900);
  expect([stored('u1').C.score, stored('u2').C.score]).toEqual([93, 60]);
});

test('flush answers when everything on its way has an answer, also what an earlier flush sent', async () => {
  const onItsWay = deferred();
  saveEntry.mockImplementationOnce(() => onItsWay.promise);
  const { result } = setup();
  act(() => { result.current.edit('C', { score: 80 }); });
  await tick(900);
  let done = false;
  act(() => { result.current.flush().then(() => { done = true; }); });
  await tick(0);
  expect(done).toBe(false);
  await act(async () => {
    onItsWay.resolve(answer({ entry: { letter: 'C', score: 80, note: '', scale: '100' }, version: 6 }));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(done).toBe(true);
  expect(saveEntry).toHaveBeenCalledTimes(1);
});

describe('an answer that does not come whole', () => {
  // The server's side of a saved entry, through the member's own fetch.
  const storing = async (url, options) => {
    const letter = url.split('/').pop();
    return answer({ entry: { letter, note: '', guess: null, ...JSON.parse(options.body), scale: '100' }, version: 6 });
  };

  test('a body that never arrives is given up, and the sending goes on: that score and the next one both get there', async () => {
    // The headers are in; the signal drops before the body.
    const apiFetch = vi.fn().mockImplementationOnce(async () => ({ ...answer({}), json: () => new Promise(() => {}) })).mockImplementation(storing);
    saveEntry = memberSession(apiFetch).saveEntry;
    const { result } = setup();
    act(() => { result.current.edit('C', { score: 90 }); });
    await tick(900);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(result.current.stateOf('C')).toBe('saving');
    await tick(15100);
    expect(result.current.stateOf('C')).toBe('waiting');
    expect(stored().C.score).toBe(90);

    act(() => { result.current.edit('B', { score: 88 }); });
    await tick(7000);
    const sentTo = apiFetch.mock.calls.map(([url]) => url.split('/').pop());
    expect(sentTo).toEqual(expect.arrayContaining(['B', 'C']));
    expect(sentTo.filter((letter) => letter === 'C').length).toBeGreaterThanOrEqual(2);
    expect(stored()).toEqual({});
    expect(result.current.stateOf('B')).not.toBe('saving');
  });

  test('a body lost on the way is a send that did not get through: the score is kept and sent again', async () => {
    const apiFetch = vi.fn()
      .mockImplementationOnce(async () => ({ ...answer({}), json: async () => { throw new TypeError('network error'); } }))
      .mockImplementation(storing);
    saveEntry = memberSession(apiFetch).saveEntry;
    const { result } = setup();
    act(() => { result.current.edit('C', { score: 90 }); });
    await tick(900);
    expect(result.current.stateOf('C')).toBe('waiting');
    expect(onSaved).not.toHaveBeenCalled();
    await tick(6000);
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(onSaved).toHaveBeenCalledWith('C', expect.objectContaining({ score: 90 }));
    expect(stored()).toEqual({});
  });

  test('an answer that is no JSON at all is read as an answer without a body, as a refusal with only a status is', async () => {
    const apiFetch = vi.fn().mockImplementationOnce(async () => ({ ...answer({}, 429), json: async () => { throw new SyntaxError('Unexpected token <'); } })).mockImplementation(storing);
    saveEntry = memberSession(apiFetch).saveEntry;
    const { result } = setup();
    act(() => { result.current.edit('C', { score: 90 }); });
    await tick(900);
    expect(result.current.refused).toEqual([]);
    expect(stored().C.score).toBe(90);
    await tick(6000);
    expect(stored()).toEqual({});
  });
});

test('on the way out the send is one the browser may finish after the page is gone', async () => {
  const { result } = setup();
  act(() => { result.current.edit('C', { score: 90 }); });
  await act(async () => { window.dispatchEvent(new Event('pagehide')); await vi.advanceTimersByTimeAsync(0); });
  expect(saveEntry).toHaveBeenCalledWith('tasting1', 'C', { score: 90 }, { keepalive: true });
});

test('with site storage blocked, what is entered is still kept for as long as the page is open', async () => {
  vi.stubGlobal('localStorage', blockedStorage());
  saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
  const first = setup();
  act(() => { first.result.current.edit('C', { score: 93 }); });
  await tick(900);
  first.unmount();
  await tick(0);

  saveEntry.mockReset();
  saveEntry.mockImplementation(async (id, letter, fields) => answer({ entry: { letter, note: '', ...fields, scale: '100' }, version: 7 }));
  const second = setup();
  expect(second.result.current.entryOf('C').score).toBe(93);
  await tick(0);
  expect(saveEntry).toHaveBeenCalledWith('tasting1', 'C', { score: 93 });
  expect(stored()).toEqual({});
});

test('a taster who leaves the tasting leaves nothing they entered on the phone', async () => {
  saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
  const { result, unmount } = setup();
  act(() => { result.current.edit('C', { score: 90, note: 'mine' }); });
  await tick(900);
  expect(stored().C.note).toBe('mine');
  act(() => { result.current.discard(); });
  expect(stored()).toEqual({});
  // Nor does what a field still says as it goes off the screen.
  act(() => { result.current.edit('C', { note: 'mine, and more' }); });
  expect(stored()).toEqual({});
  saveEntry.mockClear();
  unmount();
  await tick(0);
  expect(saveEntry).not.toHaveBeenCalled();
  expect(stored()).toEqual({});
});
