/**
 * How the wine list editor saves: a moment after the last change, one save at a
 * time, each on the version the one before it answered. The server here keeps a
 * list as the real one does: it refuses a save made on an older version, and
 * answers one that changes nothing with the version it has.
 */
import { act, renderHook } from '@testing-library/react';

const { apiFetch, updateWineList } = vi.hoisted(() => ({ apiFetch: () => {}, updateWineList: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ apiFetch }) }));
vi.mock('../api/wineLists', () => ({ updateWineList }));

const { default: useWineListAutosave, AUTOSAVE_DELAY, savedOnClosing } = await import('./useWineListAutosave');

const answer = (status, body) => ({ ok: status < 400, status, json: async () => body });
const text = (name) => JSON.stringify({ name });

let server; // { name, version }
/** What the server does with a save, and its answer. */
const serve = ({ name, expectVersion }) => {
  if (name === server.name) return answer(200, { __v: server.version });
  if (expectVersion !== server.version) return answer(409, { error: 'x', code: 'wine_list_changed' });
  server = { name, version: server.version + 1 };
  return answer(200, { __v: server.version });
};
/** A save the server carries out, whose answer never arrives. */
const loseAnswer = async (_fetch, _id, data) => { serve(data); throw new TypeError('Failed to fetch'); };
/** A save that is on its way until it is let go. */
const held = () => {
  let go;
  const wait = new Promise((resolve) => { go = resolve; });
  updateWineList.mockImplementationOnce(async (_fetch, _id, data) => { await wait; return serve(data); });
  return () => act(async () => { go(); });
};
const sent = () => updateWineList.mock.calls.map(([, id, { name, expectVersion }]) => [id, name, expectVersion]);

const onLost = vi.fn();
const open = () => {
  const view = renderHook(({ payload }) => useWineListAutosave('l1', payload, onLost), { initialProps: { payload: null } });
  act(() => { view.result.current.loaded(text('Spring'), 4); });
  view.rerender({ payload: text('Spring') });
  return {
    ...view,
    type: (name) => view.rerender({ payload: text(name) }),
    now: () => view.result.current,
  };
};
const wait = (ms = AUTOSAVE_DELAY) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  server = { name: 'Spring', version: 4 };
  updateWineList.mockReset().mockImplementation(async (_fetch, _id, data) => serve(data));
});
afterEach(() => { vi.useRealTimers(); });

test('saves once after the last change, on the version that was read, and then on the version each save answered', async () => {
  const { type, now } = open();
  await wait();
  expect(sent()).toEqual([]);

  type('Summ');
  await wait(AUTOSAVE_DELAY - 1);
  type('Summer');
  expect(now().saveState).toBe('unsaved');
  await wait();
  type('Autumn');
  await wait();
  expect(sent()).toEqual([['l1', 'Summer', 4], ['l1', 'Autumn', 5]]);
  expect(now()).toMatchObject({ saveState: 'saved', failure: null, ended: false });
});

test('what is typed while a save is on its way is saved after it, never beside it', async () => {
  const { type, now } = open();
  const go = held();
  type('Summer');
  await wait();
  type('Autumn');
  await wait(10 * AUTOSAVE_DELAY);
  act(() => { now().save(text('Autumn')); });
  expect(sent()).toEqual([['l1', 'Summer', 4]]);

  await go();
  await wait();
  expect(sent()).toEqual([['l1', 'Summer', 4], ['l1', 'Autumn', 5]]);
  expect(now().saveState).toBe('saved');
});

describe('somebody else changed the list', () => {
  test('one refusal ends the saving: nothing typed after it is sent, and the member is told why', async () => {
    const { type, now } = open();
    server = { name: 'Winter', version: 5 };
    type('Summer');
    await wait();
    expect(now()).toMatchObject({ saveState: 'error', ended: true });
    expect(now().failure.body.code).toBe('wine_list_changed');

    type('Summer menu');
    await wait(10 * AUTOSAVE_DELAY);
    act(() => { now().save(text('Summer menu')); });
    await wait();
    expect(sent()).toEqual([['l1', 'Summer', 4]]);
    expect(now()).toMatchObject({ saveState: 'error', ended: true });
    expect(server.name).toBe('Winter');
  });

  test('once the newer list is loaded, saving goes on from its version', async () => {
    const { type, now } = open();
    server = { name: 'Winter', version: 9 };
    type('Summer');
    await wait();
    act(() => { now().loaded(text('Winter'), 9); });
    type('Winter');
    expect(now()).toMatchObject({ saveState: 'saved', failure: null, ended: false });
    type('Winter menu');
    await wait();
    expect(sent().at(-1)).toEqual(['l1', 'Winter menu', 9]);
    expect(server).toEqual({ name: 'Winter menu', version: 10 });
  });
});

test.each([[403, 'wine_list_read_only'], [404, 'wine_list_not_found']])('a member who lost their rights (%i) is not asked for a save again', async (status, code) => {
  const { type, now } = open();
  updateWineList.mockImplementation(async () => answer(status, { error: 'x', code }));
  type('Summer');
  await wait();
  type('Autumn');
  await wait(10 * AUTOSAVE_DELAY);
  expect(sent()).toHaveLength(1);
  expect(now()).toMatchObject({ saveState: 'error', ended: true });
});

test('any other refusal stops only that text: the next change is saved', async () => {
  const { type, now } = open();
  updateWineList.mockResolvedValueOnce(answer(400, { error: 'Invalid wine list data' }));
  type('');
  await wait(10 * AUTOSAVE_DELAY);
  expect(sent()).toHaveLength(1);
  expect(now()).toMatchObject({ saveState: 'error', ended: false });
  type('Summer');
  await wait();
  expect(sent().at(-1)).toEqual(['l1', 'Summer', 4]);
  expect(now()).toMatchObject({ saveState: 'saved', failure: null });
});

describe('a save without an answer', () => {
  test('is sent again before anything newer, so the member’s own save is not taken for somebody else’s change', async () => {
    const { type, now } = open();
    updateWineList.mockImplementationOnce(loseAnswer);
    type('Summer');
    await wait(10 * AUTOSAVE_DELAY);
    expect(sent()).toHaveLength(1); // no hammering a broken connection
    expect(now()).toMatchObject({ saveState: 'error', ended: false });
    expect(now().failure.status).toBeUndefined();

    type('Autumn');
    await wait();
    expect(sent()).toEqual([['l1', 'Summer', 4], ['l1', 'Summer', 4], ['l1', 'Autumn', 5]]);
    expect(server).toEqual({ name: 'Autumn', version: 6 });
    expect(now()).toMatchObject({ saveState: 'saved', failure: null });
  });

  test('is undone too, when the member goes back to what was saved before it', async () => {
    const { type, now } = open();
    updateWineList.mockImplementationOnce(loseAnswer);
    type('Summer');
    await wait();
    type('Spring');
    await wait();
    expect(server.name).toBe('Spring');
    expect(now().saveState).toBe('saved');
  });

  test('an answer from in between, and one that breaks off, count as none', async () => {
    for (const lost of [answer(502, null), { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end'); } }]) {
      server = { name: 'Spring', version: 4 };
      updateWineList.mockClear().mockImplementationOnce(async (_fetch, _id, data) => { serve(data); return lost; });
      const { type, now, unmount } = open();
      type('Summer');
      await wait();
      type('Autumn');
      await wait();
      expect(server).toEqual({ name: 'Autumn', version: 6 });
      expect(now()).toMatchObject({ saveState: 'saved', ended: false });
      unmount();
    }
  });

  test.each([
    ['no answer again', () => { throw new TypeError('Failed to fetch'); }],
    ['a server that is still starting', () => answer(502, null)],
    ['too many requests', () => answer(429, { error: 'Too many requests' })],
    ['a sign-in that ran out', () => answer(401, { error: 'Token expired' })],
  ])('as long as the repeat does not say what became of it (%s), the newer text waits', async (_what, repeat) => {
    const { type, now } = open();
    updateWineList.mockImplementationOnce(loseAnswer).mockImplementationOnce(async () => repeat());
    type('Summer');
    await wait();
    type('Autumn');
    await wait(10 * AUTOSAVE_DELAY);
    expect(sent()).toEqual([['l1', 'Summer', 4], ['l1', 'Summer', 4]]);
    expect(now()).toMatchObject({ saveState: 'error', ended: false });

    act(() => { now().save(text('Autumn')); });
    await wait(0);
    expect(sent().slice(2)).toEqual([['l1', 'Summer', 4], ['l1', 'Autumn', 5]]);
    expect(now()).toMatchObject({ saveState: 'saved', failure: null });
  });

  test('a repeat that is refused for what it holds was never written, and the newer text goes', async () => {
    const { type, now } = open();
    updateWineList.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(answer(400, { error: 'Invalid wine list data' }));
    type('');
    await wait();
    type('Autumn');
    await wait();
    expect(sent()).toEqual([['l1', '', 4], ['l1', '', 4], ['l1', 'Autumn', 4]]);
    expect(now()).toMatchObject({ saveState: 'saved', ended: false });
  });
});

describe('leaving the editor', () => {
  const leave = (unmount) => act(async () => { unmount(); });

  test('saves what was typed last at once', async () => {
    const { type, unmount } = open();
    type('Summer');
    await leave(unmount);
    expect(sent()).toEqual([['l1', 'Summer', 4]]);
    expect(onLost).not.toHaveBeenCalled();
  });

  test('waits for the save on its way, and saves on the version that one answers', async () => {
    const { type, unmount } = open();
    const go = held();
    type('Summer');
    await wait();
    type('Autumn');
    await leave(unmount);
    expect(sent()).toHaveLength(1);
    await go();
    expect(sent()).toEqual([['l1', 'Summer', 4], ['l1', 'Autumn', 5]]);
    expect(server).toEqual({ name: 'Autumn', version: 6 });
    expect(onLost).not.toHaveBeenCalled();
  });

  test('sends nothing when nothing is unsaved', async () => {
    const { type, unmount } = open();
    type('Summer');
    await wait();
    await leave(unmount);
    expect(sent()).toHaveLength(1);
  });

  test('a save that was on its way and is refused is said, and so is a refused last one', async () => {
    const onItsWay = open();
    const go = held();
    onItsWay.type('Summer');
    await wait();
    server = { name: 'Winter', version: 5 };
    await leave(onItsWay.unmount);
    await go();
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(onLost.mock.calls[0][0].body.code).toBe('wine_list_changed');

    const last = open();
    last.type('Summer');
    await leave(last.unmount);
    expect(onLost).toHaveBeenCalledTimes(2);
  });

  test('tries a save that got no answer once more', async () => {
    const { type, unmount } = open();
    updateWineList.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    type('Summer');
    await wait();
    await leave(unmount);
    expect(server.name).toBe('Summer');
    expect(onLost).not.toHaveBeenCalled();
  });

  test.each([[429, 'Too many requests'], [401, 'Token expired'], [400, 'Invalid wine list data']])('tries a save that was refused (%i) once more, and says so when it is refused again', async (status, error) => {
    const over = open();
    updateWineList.mockResolvedValueOnce(answer(status, { error }));
    over.type('Summer');
    await wait();
    await leave(over.unmount);
    expect(server.name).toBe('Summer');
    expect(onLost).not.toHaveBeenCalled();

    const still = open();
    updateWineList.mockResolvedValue(answer(status, { error }));
    still.type('Autumn');
    await wait();
    await leave(still.unmount);
    expect(sent().slice(2)).toEqual([['l1', 'Autumn', 4], ['l1', 'Autumn', 4]]);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(onLost.mock.calls[0][0].status).toBe(status);
  });

  test('is over for the next editor of the list once the last save is, and not before', async () => {
    const { type, unmount } = open();
    const go = held();
    type('Summer');
    await leave(unmount);
    const over = vi.fn();
    savedOnClosing('l1').then(over);
    await wait();
    expect(over).not.toHaveBeenCalled();
    await go();
    expect(over).toHaveBeenCalled();
    expect(savedOnClosing('l1')).toBeUndefined();
  });

  test('says and sends nothing more when the member already read that saving ended', async () => {
    const { type, unmount } = open();
    server = { name: 'Winter', version: 5 };
    type('Summer');
    await wait();
    type('Summer menu');
    await leave(unmount);
    expect(sent()).toHaveLength(1);
    expect(onLost).not.toHaveBeenCalled();
  });
});
