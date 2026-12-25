/**
 * What guests can ask for at once (services/wineListForGuests). The public menu
 * needs no sign-in, and in a big cellar one reading of a list is heavy.
 */
jest.mock('./wineListData', () => ({ loadWineMap: jest.fn() }));
jest.mock('./wineListFieldValues', () => ({ loadOwnFields: jest.fn(async () => 'fields') }));

const { loadWineMap } = require('./wineListData');
const { loadForGuests, MAX_AT_ONCE, MAX_WAITING } = require('./wineListForGuests');

const cellar = { _id: 'c1', user: 'u1', members: [] };
const listOf = (_id, over = {}) => ({ _id, __v: 0, updatedAt: new Date(1000), ...over });
const settled = () => new Promise((resolve) => { setImmediate(resolve); });

let running; // the readings at work: { id, resolve, reject }
beforeEach(() => {
  jest.clearAllMocks();
  running = [];
  loadWineMap.mockImplementation((list) => new Promise((resolve, reject) => { running.push({ id: list._id, resolve, reject }); }));
});
const atWork = () => running.map((r) => r.id);
/** The oldest reading of the list ends: with `wines`, or with an error. */
const end = async (id, wines) => {
  const [reading] = running.splice(running.findIndex((r) => r.id === id), 1);
  if (wines instanceof Error) reading.reject(wines); else reading.resolve(wines);
  await settled();
};

test('guests who open one list together get one reading of it; the next guest gets a new one', async () => {
  const together = Array.from({ length: 20 }, () => loadForGuests(listOf('a'), cellar));
  await settled();
  expect(loadWineMap).toHaveBeenCalledTimes(1);
  await end('a', 'wines');
  expect(await Promise.all(together)).toEqual(Array(20).fill({ wineMap: 'wines', ownFields: 'fields' }));

  const later = loadForGuests(listOf('a'), cellar);
  await settled();
  expect(loadWineMap).toHaveBeenCalledTimes(2);
  await end('a', 'wines now');
  expect((await later).wineMap).toBe('wines now');
});

test('a list that was saved meanwhile is another reading', async () => {
  const guests = [listOf('a'), listOf('a', { __v: 1 }), listOf('a', { updatedAt: new Date(2000) })].map((list) => loadForGuests(list, cellar));
  await settled();
  for (const wines of ['1', '2', '3']) await end('a', wines);
  expect((await Promise.all(guests)).map((r) => r.wineMap)).toEqual(['1', '2', '3']);
});

test('only so many lists are read together, the others in their turn, and a reading that fails gives its turn on', async () => {
  const guests = ['a', 'b', 'c', 'd'].map((id) => loadForGuests(listOf(id), cellar).catch((err) => err.message));
  await settled();
  expect(MAX_AT_ONCE).toBe(2);
  expect(atWork()).toEqual(['a', 'b']);
  await end('a', new Error('mongo went away'));
  expect(atWork()).toEqual(['b', 'c']);
  await end('c', 'c');
  expect(atWork()).toEqual(['b', 'd']);
  await end('b', 'b');
  await end('d', 'd');
  expect((await Promise.all(guests)).map((r) => r.wineMap || r)).toEqual(['mongo went away', 'b', 'c', 'd']);
});

test('past the end of the line a guest is told to come back, and the line works on', async () => {
  const guests = Array.from({ length: MAX_AT_ONCE + MAX_WAITING }, (_, i) => loadForGuests(listOf(`l${i}`), cellar));
  await expect(loadForGuests(listOf('one more'), cellar)).rejects.toMatchObject({ code: 'busy' });
  // One who opens a list that is being read already waits with the others.
  guests.push(loadForGuests(listOf('l0'), cellar));
  await settled();
  for (let i = 0; i < MAX_AT_ONCE + MAX_WAITING; i++) await end(`l${i}`, 'wines');
  expect(await Promise.all(guests)).toHaveLength(MAX_AT_ONCE + MAX_WAITING + 1);

  const next = loadForGuests(listOf('z'), cellar);
  await settled();
  await end('z', 'wines');
  expect((await next).wineMap).toBe('wines');
});
