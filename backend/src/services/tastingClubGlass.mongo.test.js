/**
 * Where a club's evening meets what is found in the glass: a tasting of a group
 * with seats, a waiting list and a write-up, whose tasters fill in a grid and
 * name flavours and one of whose bottles is faulty, through the routers against a
 * REAL MongoDB. Each part has a suite of its own beside its service; here is what
 * neither of two can say alone.
 *
 * WHY THIS TEST EXISTS:
 * The line for a seat stops at the first thing anybody enters, whatever that is;
 * who waits in it is at no table, and at the table in the moment they sit; and a
 * closing is one write that keeps what every part has in the tasting. A page
 * made of a few fields of it has to be made of all the ones its figures hang on.
 *
 * Needs CONTRACT_MONGO_URI; skipped without it. Shares its members and its app
 * with routes/tastings.mongo.test.js (routes/tastings.mongo.fixtures.js).
 */
// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));
jest.mock('./notifications', () => ({
  createNotification: jest.fn(async () => {}),
  createNotifications: jest.fn(async () => {}),
}));
jest.mock('./audit', () => ({
  logAudit: jest.fn(),
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
  onCellarChange: jest.fn(),
}));
jest.mock('./restockChecker', () => ({ checkRestockGap: jest.fn(async () => {}) }));
jest.mock('./tastingNotify', () => jest.requireActual('../routes/tastings.mongo.fixtures')
  .notifyThatCanBeAwaited(jest.requireActual('./tastingNotify')));

const { tastingSuite } = require('../routes/tastings.mongo.fixtures');
const { groupHelpers } = require('../routes/tastingGroups.mongo.fixtures');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_clubglass');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingClubGlass.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('an evening of a club that studies its wines (real MongoDB)', () => {
  const { api, call, HOST, ANNA, BEN, CARL, BAROLO, CHABLIS, clearTastings } = suite;
  const { page, newGroup, newEvening } = groupHelpers(suite);

  let Tasting; let TastingGroup;
  beforeAll(async () => {
    await suite.start();
    ({ Tasting, TastingGroup } = suite.models);
    await TastingGroup.syncIndexes();
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);
  afterEach(() => TastingGroup.deleteMany({}));

  const stored = (id) => Tasting.findById(id).lean();
  const viewOf = async (id, as) => (await api('GET', `/${id}`, as)).body.tasting;
  const glassIn = (view, letter) => view.glasses.find((glass) => glass.letter === letter);
  const rowOf = async (id, user) => (await stored(id)).tasters.find((row) => String(row.user) === String(user)) || null;
  const accept = (id, user) => api('POST', `/${id}/respond`, user, { accept: true });
  const enter = async (id, letter, as, fields) => {
    const res = await api('PUT', `/${id}/entries/${letter}`, as, fields);
    if (res.status !== 200) throw new Error(`not saved: ${res.status} ${JSON.stringify(res.body)}`);
  };
  const markFaulty = (id, letter) => api('PATCH', `/${id}/glasses/${letter}`, HOST, { faulty: true });

  /**
   * An evening of a group of four, for two, that is running: the host and Anna
   * have the seats, Ben waits for one and Carl has not answered. Glass A is the
   * Chablis and B the Barolo, which everyone may read.
   */
  const evening = async (settings = {}) => {
    const group = await newGroup({ joined: [ANNA, BEN, CARL] });
    const id = await newEvening(group, HOST, {
      mode: 'open', seats: 2, gridFields: ['nose', 'acidity'], flavourMode: 'free', wines: [{ wineId: CHABLIS, vintage: '2020' }, { wineId: BAROLO, vintage: '2016' }], ...settings,
    });
    await accept(id, ANNA);
    await accept(id, BEN);
    const started = await api('POST', `/${id}/start`, HOST);
    if (started.status !== 200) throw new Error(`not started: ${JSON.stringify(started.body)}`);
    return { group, id };
  };

  test.each([
    ['a line of the grid', (id) => enter(id, 'A', HOST, { grid: { nose: 'flint' } })],
    ['a step of the grid', (id) => enter(id, 'A', HOST, { grid: { acidity: 4 } })],
    ['a flavour', (id) => enter(id, 'A', HOST, { flavours: ['oyster shell'] })],
    ['a flavour typed in for somebody on paper', async (id) => {
      const { body } = await api('POST', `/${id}/paper-tasters`, HOST, { names: ['Olga'] });
      const olga = body.tasting.tasters.find((taster) => taster.paper);
      // She sat down past the limit. With a chair of her own, Anna's is free when she leaves it.
      await api('PATCH', `/${id}`, HOST, { seats: 3 });
      await enter(id, `A?for=${olga.id}`, HOST, { flavours: ['oyster shell'] });
    }],
  ])('the line for a seat stops moving by itself at the first thing entered, also where that is %s alone', async (_, begin) => {
    const { id } = await evening();
    await begin(id);
    expect((await api('DELETE', `/${id}/me`, ANNA)).status).toBe(200);
    const { seats, tasters } = await stored(id);
    expect(tasters.filter((row) => row.state === 'joined')).toHaveLength(seats - 1);
    expect((await rowOf(id, BEN)).state).toBe('waiting');
  });

  test('who waits for a seat reads nothing of what the table found in a glass, and all of it once they sit', async () => {
    const { id } = await evening();
    for (const user of [HOST, ANNA]) await enter(id, 'A', user, { grid: { nose: 'wet stone', acidity: 5 }, flavours: ['oyster shell'] });
    await api('POST', `/${id}/reveal`, HOST, { letters: ['A'] });

    const waiting = await viewOf(id, BEN);
    expect(waiting).toMatchObject({ me: { state: 'waiting', place: 1 }, glasses: null, calibration: null, leaderboard: null, stats: null });
    expect(JSON.stringify(waiting)).not.toMatch(/wet stone|oyster shell/);
    expect((await api('PUT', `/${id}/entries/B`, BEN, { flavours: ['tar'] })).status).toBe(400);

    expect((await api('PUT', `/${id}/tasters/${(await rowOf(id, BEN))._id}/seat`, HOST)).status).toBe(200);
    const seated = glassIn(await viewOf(id, BEN), 'A');
    expect(seated.levels.acidity).toMatchObject({ counts: [0, 0, 0, 0, 2], answers: 2, mine: null });
    expect(seated.flavours.group).toEqual([{ name: 'oyster shell', count: 2, mine: false }]);
    await enter(id, 'B', BEN, { grid: { acidity: 3 }, flavours: ['tar'] });
  });

  test('closing is one write that keeps the mark of a faulty bottle and empties the line, and how the wines were placed stays when a taster\'s account is erased', async () => {
    const { id } = await evening();
    for (const [user, score] of [[HOST, 90], [ANNA, 92]]) {
      await enter(id, 'A', user, { score, grid: { acidity: 4 }, flavours: ['lemon'] });
      await enter(id, 'B', user, { score: score - 40, grid: { acidity: 2 }, flavours: ['cardboard'] });
    }
    expect((await markFaulty(id, 'B')).status).toBe(200);

    const writes = jest.spyOn(Tasting, 'findOneAndUpdate');
    expect((await api('POST', `/${id}/close`, HOST)).status).toBe(200);
    expect(writes).toHaveBeenCalledTimes(1);
    writes.mockRestore();
    const atOnce = await stored(id);
    expect(atOnce.tasters.map((row) => row.state)).toEqual(['joined', 'joined']);
    expect(atOnce.wines.map((wine) => [wine.letter, wine.faulty, wine.revealedAt instanceof Date, wine.result.levels.acidity, wine.result.flavourTasters]))
      .toEqual([['A', false, true, [0, 0, 0, 2, 0], 2], ['B', true, true, [0, 2, 0, 0, 0], 2]]);

    const figures = async (letter) => {
      const { faulty, result, levels, flavours } = glassIn(await viewOf(id, HOST), letter);
      return [faulty, result.average, result.rank, levels.acidity.counts, flavours.group.map(({ name, count }) => [name, count])];
    };
    const [sound, corked] = [[undefined, 91, 1, [0, 0, 0, 2, 0], [['lemon', 2]]], [true, 51, null, [0, 2, 0, 0, 0], [['cardboard', 2]]]];
    expect([await figures('A'), await figures('B')]).toEqual([sound, corked]);
    await require('./tastingErasure').eraseMemberFromTastings(ANNA);
    expect((await stored(id)).entries).toHaveLength(2);
    expect([await figures('A'), await figures('B')]).toEqual([sound, corked]);
  });

  test('an evening nobody closes is closed by the daily pass in the very same way: with its figures, its mark and nobody who never sat', async () => {
    const { id } = await evening();
    const { guestKey } = await suite.joinGuest(await suite.openLink(id), 'Carla');
    await enter(id, 'A', HOST, { score: 90, grid: { acidity: 4 }, flavours: ['lemon'] });
    await enter(id, 'B', HOST, { score: 50 });
    await markFaulty(id, 'B');
    await api('DELETE', `/${id}/tasters/${(await rowOf(id, CARL))._id}`, HOST);
    expect((await stored(id)).tasters.map((row) => row.state)).toEqual(['joined', 'joined', 'waiting', 'waiting']);

    await Tasting.collection.updateOne({ name: 'Tuesday Club 1' }, { $set: { updatedAt: new Date('2026-01-01T12:00:00Z') } });
    const writes = jest.spyOn(Tasting, 'findOneAndUpdate');
    await require('./tastingRetentionJob').runTastingRetention({ now: new Date('2026-06-01T12:00:00Z').getTime() });
    expect(writes).toHaveBeenCalledTimes(1);
    writes.mockRestore();
    const closed = await stored(id);
    expect(closed).toMatchObject({ status: 'closed', keptOut: [], headToHead: null });
    expect(closed.tasters.map((row) => [row.state, row.waitingSince])).toEqual([['joined', null], ['joined', null]]);
    expect(closed.wines.map(({ letter, faulty, result }) => [letter, faulty, result.average, result.rank, result.levels.acidity])).toEqual([['A', false, 90, 1, [0, 0, 0, 1, 0]], ['B', true, 50, null, [0, 0, 0, 0, 0]]]);
    expect((await suite.guestApi('GET', `/${id}`, guestKey)).status).toBe(404);
  });

  test('a faulty bottle is nothing to earn points on in the record of the group, and has no part in its page either: the one others get is the one its host read', async () => {
    const { group, id } = await evening({ guessFields: [{ field: 'country', points: 10 }] });
    const country = (name) => ({ guess: { country: { name } } });
    await enter(id, 'A', HOST, { score: 90, ...country('France') });
    await enter(id, 'A', ANNA, { score: 90, ...country('Italy') });
    // Nothing the table disagreed on as much as on what was in the corked bottle.
    await enter(id, 'B', HOST, { score: 50, ...country('Italy') });
    await enter(id, 'B', ANNA, { score: 95, ...country('Italy') });
    await markFaulty(id, 'B');
    await api('POST', `/${id}/close`, HOST);

    const { guessers, history } = await page(group, ANNA);
    expect(guessers.map(({ name, points, of }) => [name, points, of])).toEqual([['Hanna Host', 10, 10], ['Anna', 0, 10]]);
    expect(history.rows[0].winners.map(({ wine }) => wine.name)).toEqual(['Chablis Les Clos']);

    const { body } = await api('PUT', `/${id}/writeup`, HOST, { text: 'One was corked', published: true });
    const { token, page: preview } = body.tasting.writeup;
    const { body: open } = await call('GET', `/api/tasting-writeups/${token}`);
    expect(open.page).toEqual(preview);
    expect(open.page.wines.map(({ letter, faulty, rank, average, count, mostDivisive }) => [letter, faulty, rank, average, count, mostDivisive]))
      .toEqual([['A', undefined, 1, 90, 2, false], ['B', true, null, null, null, false]]);
  });

  test('an evening started from a group that has held none has the grid its host gives it, and goes field by field only where it has one', async () => {
    const group = await newGroup();
    expect((await api('POST', '', HOST, { group, drill: true })).status).toBe(400);
    const made = await api('POST', '', HOST, { group, gridFields: ['body'], drill: true, flavourMode: 'free' });
    expect(made).toMatchObject({ status: 201, body: { tasting: { gridFields: ['body'], drill: true, flavourMode: 'free' } } });
  });
});
