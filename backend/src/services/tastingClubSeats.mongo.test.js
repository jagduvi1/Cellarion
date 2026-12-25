/**
 * Coming into an evening through its group, and what somebody who waits for a
 * seat has of it: the seats and the waiting list (services/tastingSeats) where
 * they meet the groups, the grid and the flavours, the cost and people on paper.
 * Through the routers against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * Each of these parts has a way in, or something to show, of its own. A second
 * door that does not know of the line lets people past it, and a screen that asks
 * "are they in the tasting" where it means "do they have a seat" shows a table to
 * somebody who is not at it.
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
const { LIMITS } = require('../config/tastings');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_clubseats');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingClubSeats.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('a seat in an evening of a group, and who waits for one (real MongoDB)', () => {
  const { api, guestApi, groupApi, HOST, ANNA, BEN, CARL, OUTSIDER, CHABLIS, BAROLO, newTasting, openLink, joinGuest, beforeNextWrite, clearTastings } = suite;
  const { page, newGroup, newEvening, crowd } = groupHelpers(suite);

  let Tasting; let TastingGroup; let logAudit;
  beforeAll(async () => {
    await suite.start();
    ({ Tasting, TastingGroup } = suite.models);
    ({ logAudit } = require('./audit'));
    await TastingGroup.syncIndexes();
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);
  afterEach(() => TastingGroup.deleteMany({}));

  const stored = (id) => Tasting.findById(id).lean();
  const viewOf = async (id, as) => (await api('GET', `/${id}`, as)).body.tasting;
  const guestView = async (id, key) => (await guestApi('GET', `/${id}`, key)).body.tasting;
  const accept = (id, user) => api('POST', `/${id}/respond`, user, { accept: true });
  const comeIn = (id, user) => api('POST', `/${id}/seat`, user);
  const rowOf = async (id, user) => (await stored(id)).tasters.find((row) => String(row.user) === String(user)) || null;
  const giveSeat = async (id, user) => api('PUT', `/${id}/tasters/${(await rowOf(id, user))._id}/seat`, HOST);
  const onPage = async (group, id, as) => (await page(group, as)).history.rows.find((row) => row.id === id);
  /** Carl comes into the group once its evening has been made: nobody has invited him to that. */
  const carlComesLater = async (group) => {
    await groupApi('POST', `/${group}/invitations`, HOST, { userIds: [String(CARL)] });
    await groupApi('POST', `/${group}/respond`, CARL, { accept: true });
  };

  describe('coming in through the group', () => {
    test('the page says before the tap whether a yes is a seat or a place in the line, and the yes is just that', async () => {
      const group = await newGroup();
      const id = await newEvening(group, HOST, { seats: 2 });
      await carlComesLater(group);
      expect(await onPage(group, id, CARL)).toMatchObject({ mine: null, canJoin: true, offer: 'seat' });

      // Anna takes the last seat, by her invitation. From then on every way in is the end of one line.
      await accept(id, ANNA);
      expect(await onPage(group, id, CARL)).toMatchObject({ canJoin: true, offer: 'waiting' });
      expect(await onPage(group, id, BEN)).toMatchObject({ mine: 'invited', canJoin: true, offer: 'waiting' });
      expect((await viewOf(id, BEN)).me.offer).toBe('waiting');
      logAudit.mockClear();
      expect(await comeIn(id, CARL)).toMatchObject({ status: 200, body: { waiting: true, tasting: { me: { state: 'waiting', place: 1, role: 'taster' }, counts: { tasters: 2 } } } });
      expect(await comeIn(id, BEN)).toMatchObject({ status: 200, body: { waiting: true, tasting: { me: { state: 'waiting', place: 2 } } } });
      expect(logAudit.mock.calls.filter(([, action]) => action === 'tasting.join').map(([, , , detail]) => detail))
        .toEqual([1, 2].map(() => ({ by: 'group', waiting: true, via: 'rest' })));

      // The page: to each their own place, and to nobody that anybody waits.
      expect(await onPage(group, id, CARL)).toMatchObject({ mine: 'waiting', canJoin: false });
      expect(await onPage(group, id, ANNA)).toMatchObject({ mine: 'joined', canJoin: false, tasters: 2 });
      for (const user of [HOST, ANNA]) expect(JSON.stringify(await page(group, user))).not.toMatch(/waiting|offer|"seats"/);

      // Anna's seat goes to the first of them.
      await api('DELETE', `/${id}/me`, ANNA);
      expect((await viewOf(id, CARL)).me).toMatchObject({ state: 'joined', place: null });
      expect((await viewOf(id, BEN)).me).toMatchObject({ state: 'waiting', place: 1 });
    });

    test('a seat that is free while people wait for it is not taken past them', async () => {
      const group = await newGroup();
      const id = await newEvening(group, HOST, { mode: 'open', seats: 2, wines: [{ name: 'One' }] });
      await accept(id, ANNA);
      await accept(id, BEN);
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, HOST, { score: 90 });
      await api('DELETE', `/${id}/me`, ANNA);
      // Something is entered, so the free seat waits for the host, and Ben for the host's word.
      expect((await stored(id)).tasters.map((row) => row.state)).toEqual(['joined', 'waiting']);
      expect((await onPage(group, id, ANNA)).offer).toBe('waiting');
      expect((await comeIn(id, ANNA)).body.tasting.me).toMatchObject({ state: 'waiting', place: 2 });
    });

    test('of two who reach for the last seat in one moment, one through the group and one by the link, one sits and the other is in line', async () => {
      const group = await newGroup();
      const id = await newEvening(group, HOST, { seats: 2 });
      const code = await openLink(id);
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('POST', '/join', OUTSIDER, { code }), (filter) => (filter.$and || []).some((clause) => 'group' in clause));
      expect(await comeIn(id, ANNA)).toMatchObject({ status: 200, body: { waiting: true, tasting: { me: { state: 'waiting', place: 1 } } } });
      expect([waylaid.used, (await rowOf(id, OUTSIDER)).state]).toEqual([true, 'joined']);
    });

    test('somebody who said no can come after all, and goes to the end of the line like everybody', async () => {
      const group = await newGroup();
      const id = await newEvening(group, HOST, { seats: 1 });
      await api('POST', `/${id}/respond`, ANNA, { accept: false });
      await comeIn(id, BEN);
      expect(await onPage(group, id, ANNA)).toMatchObject({ mine: null, canJoin: true, offer: 'waiting' });
      expect((await comeIn(id, ANNA)).body.tasting.me).toMatchObject({ state: 'waiting', place: 2 });
      expect((await stored(id)).tasters.filter((row) => String(row.user) === String(ANNA))).toHaveLength(1);
    });

    test('where the line is full there is no Join for a newcomer, and none is let in; who was invited may always wait', async () => {
      const group = await newGroup();
      const id = await newEvening(group, HOST, { seats: 1 });
      await carlComesLater(group);
      const people = await crowd(LIMITS.waiting);
      await Tasting.updateOne({ _id: id }, { $push: { tasters: { $each: people.map((user, i) => ({ user, role: 'taster', state: 'waiting', waitingSince: new Date(2026, 0, 1, 12, i) })) } } });
      const row = await onPage(group, id, CARL);
      expect([row.canJoin, 'offer' in row]).toEqual([false, false]);
      expect(await comeIn(id, CARL)).toMatchObject({ status: 409, body: { code: 'tasting_full' } });
      expect(await rowOf(id, CARL)).toBeNull();
      expect(await onPage(group, id, ANNA)).toMatchObject({ canJoin: true, offer: 'waiting' });
      expect((await comeIn(id, ANNA)).body.tasting.me.place).toBe(LIMITS.waiting + 1);
    });

    test('a helper the host had chosen before they answered is a taster again in the line', async () => {
      const group = await newGroup();
      const id = await newEvening(group, HOST, { mode: 'double_blind', keyHolder: 'helper', seats: 1 });
      await api('PUT', `/${id}/helper`, HOST, { tasterId: String((await rowOf(id, ANNA))._id) });
      await comeIn(id, ANNA);
      expect(await rowOf(id, ANNA)).toMatchObject({ state: 'waiting', role: 'taster' });
    });
  });

  describe('who waited and never sat has not taken part', () => {
    test('not in the evenings a member attended, not among the people the organiser is offered, not among those a founding invites', async () => {
      const group = await newGroup();
      const id = await newEvening(group, HOST, { mode: 'open', seats: 2, wines: [{ name: 'One' }] });
      await accept(id, ANNA);
      await accept(id, BEN);
      const code = await openLink(id);
      await api('POST', '/join', OUTSIDER, { code });
      expect((await rowOf(id, OUTSIDER)).state).toBe('waiting');
      expect((await page(group, HOST)).candidates).toEqual([]);

      await api('POST', `/${id}/start`, HOST);
      await api('POST', `/${id}/close`, HOST);
      const { members, candidates } = await page(group, HOST);
      expect(Object.fromEntries(members.map((row) => [row.name, row.tastings]))).toEqual({ 'Hanna Host': 1, Anna: 1, Ben: 0 });
      expect(candidates).toEqual([]);

      const other = await newTasting({ seats: 2 });
      const link = await openLink(other);
      for (const user of [ANNA, BEN]) await api('POST', '/join', user, { code: link });
      const founded = await groupApi('POST', '', HOST, { fromTasting: other });
      expect(founded.body).toMatchObject({ invited: 1, skipped: [] });
      expect(founded.body.group.members.map((row) => row.name)).toEqual(['Hanna Host', 'Anna']);
    });
  });

  describe('the next evening', () => {
    const STUDY = { mode: 'blind', gridFields: ['nose', 'acidity'], drill: true, flavourMode: 'free' };

    test('has the grid, one field at a time and the flavours of the one before it, and the page of the group tells of none of them', async () => {
      const group = await newGroup();
      await newEvening(group, HOST, STUDY);
      expect(await stored(await newEvening(group, ANNA))).toMatchObject(STUDY);
      // Each is checked as when a host sets it: no field to go through one at a time, no drill.
      expect(await stored(await newEvening(group, ANNA, { gridFields: [] }))).toMatchObject({ gridFields: [], drill: false, flavourMode: 'free' });
      expect(await stored(await newEvening(group, HOST, { copyFrom: await newEvening(group, HOST, STUDY), flavourMode: 'off' }))).toMatchObject({ gridFields: STUDY.gridFields, drill: true, flavourMode: 'off' });
      expect(JSON.stringify(await page(group, ANNA))).not.toMatch(/grid|drill|flavour/i);
    });

    test('has as many seats only where this member chose that number: it says how many somebody\'s own table holds', async () => {
      const group = await newGroup({ joined: [ANNA, BEN, CARL] });
      const first = await newEvening(group, HOST, { seats: 2, showPrices: true, currency: 'SEK' });
      const seatsOf = async (host, body) => (await stored(await newEvening(group, host, body))).seats;
      expect(await seatsOf(ANNA, { copyFrom: first })).toBeNull();
      expect(await seatsOf(ANNA, { copyFrom: first, seats: 3 })).toBe(3);
      const again = await newEvening(group, HOST, { copyFrom: first });
      const next = await stored(again);
      // Two seats, and the whole group is asked: an invitation holds none.
      expect([next.seats, next.tasters.map((row) => row.state)]).toEqual([2, ['joined', 'invited', 'invited', 'invited']]);
      // One that came to them with an erased account is not one they chose.
      await Tasting.updateOne({ _id: again }, { $set: { hostInherited: true } });
      expect(await seatsOf(HOST, { copyFrom: again })).toBeNull();
    });

    test('knows nothing of what the one before it cost, who shared that or who waited', async () => {
      const group = await newGroup();
      const id = await newEvening(group, HOST, { seats: 2, currency: 'SEK' });
      await accept(id, ANNA);
      await accept(id, BEN);
      await api('PATCH', `/${id}/cost`, HOST, { total: 7777, people: [{ id: String((await rowOf(id, ANNA))._id), paid: true }] });
      const next = await stored(await newEvening(group, HOST));
      expect(next).toMatchObject({ cost: { total: null, gone: 0 }, scoringBegun: false, keptOut: [] });
      expect(next.tasters.every((row) => !row.costPaid && row.waitingSince === null)).toBe(true);
      expect(JSON.stringify(await page(group, HOST))).not.toMatch(/\b7777\b|cost|paid/i);
    });

    test('nor that there is a cost at all: a currency only the host reads goes to no other host\'s evening, however that is made', async () => {
      const group = await newGroup();
      const id = await newEvening(group, HOST, { mode: 'blind', wines: [{ name: 'One' }] });
      await accept(id, ANNA);
      const currencyOf = async (host, body) => (await stored(await newEvening(group, host, body))).currency;
      await api('PATCH', `/${id}/cost`, HOST, { total: 8640, currency: 'SEK' });
      expect([(await viewOf(id, ANNA)).currency, (await viewOf(id, HOST)).currency]).toEqual([null, 'SEK']);
      // Anna sits at it, Ben has not even answered.
      for (const user of [ANNA, BEN]) expect([user, await currencyOf(user, { copyFrom: id })]).toEqual([user, null]);
      // The one who chose it has it again, and where the prices were shown everybody knew it.
      expect(await currencyOf(HOST, { copyFrom: id })).toBe('SEK');
      await api('PATCH', `/${id}`, HOST, { showPrices: true });
      expect(await currencyOf(ANNA, { copyFrom: id })).toBe('SEK');
    });
  });

  describe('somebody who waits', () => {
    /** A running evening of a group with everything on: the host and Anna at the table, Ben and the guest Carla in line, Olga on paper. */
    const evening = async (settings = {}) => {
      const group = await newGroup();
      const id = await newEvening(group, HOST, {
        mode: 'semi_blind', seats: 3, currency: 'SEK', showPrices: true, guessFields: ['wine', 'country'], gridFields: ['nose', 'acidity'], flavourMode: 'free',
        wines: [{ wineId: String(CHABLIS), vintage: '2020' }, { wineId: String(BAROLO), vintage: '2016' }], ...settings,
      });
      await accept(id, ANNA);
      const olga = (await api('POST', `/${id}/paper-tasters`, HOST, { names: ['Olga'] })).body.tasting.tasters.find((row) => row.paper).id;
      await accept(id, BEN);
      const { guestKey } = await joinGuest(await openLink(id), 'Carla');
      await api('PATCH', `/${id}/cost`, HOST, { total: 1000 });
      const started = await api('POST', `/${id}/start`, HOST);
      if (started.status !== 200) throw new Error(`not started: ${JSON.stringify(started.body)}`);
      return { group, id, olga, guestKey };
    };

    test('is at no table: no glass, no letter, nothing anybody entered, no share of the cost and nobody else in line, while the wines are being revealed', async () => {
      const { id, guestKey } = await evening();
      for (const user of [HOST, ANNA]) await api('PUT', `/${id}/entries/A`, user, { score: 91, note: 'wet stone', grid: { nose: 'flinty', acidity: 5 }, flavours: ['oyster shell'] });
      await api('POST', `/${id}/reveal`, HOST, { letters: ['A'] });
      const [ben, carla] = [await viewOf(id, BEN), await guestView(id, guestKey)];
      expect([ben.me.place, carla.me.place]).toEqual([1, 2]);
      for (const view of [ben, carla]) {
        expect(view).toMatchObject({ me: { state: 'waiting' }, glasses: null, myWines: [], leaderboard: null, stats: null, calibration: null, card: null, cost: null, join: null, writeup: null });
        expect(view.counts).not.toHaveProperty('waiting');
        expect(view.tasters.map((row) => [row.role, row.me])).toEqual([['host', false], ['taster', true]]);
        expect(view.flight.some((row) => row.letters)).toBe(false);
        expect(Object.entries(view.can).filter(([, yes]) => yes).map(([name]) => name)).toEqual(['leave']);
        expect(JSON.stringify(view)).not.toMatch(/wet stone|flinty|oyster shell|"letter"|\b1000\b|Olga/);
      }
      // Their own export says as much, and where in the line they stand.
      const row = require('./tastingErasure').tastingExportRow(await stored(id), String(BEN));
      expect(row).toMatchObject({ state: 'waiting', placeInLine: 1, glasses: null, myEntries: [], cost: null });
    });

    test('enters nothing, is nobody the host types in for, and is in no split', async () => {
      const { id, guestKey } = await evening();
      const view = await viewOf(id, HOST);
      const carla = view.tasters.find((row) => row.name === 'Carla');
      expect(view.cost.people.map((one) => view.tasters.find((row) => row.id === one.id).name).sort()).toEqual(['Anna', 'Hanna Host', 'Olga']);
      for (const fields of [{ score: 90 }, { note: 'tar' }, { guess: { country: { name: 'France' } } }, { grid: { acidity: 3 } }, { flavours: ['tar'] }]) {
        expect((await api('PUT', `/${id}/entries/A`, BEN, fields)).status).toBe(400);
        expect((await guestApi('PUT', `/${id}/entries/A`, guestKey, fields)).status).toBe(400);
      }
      expect((await api('PUT', `/${id}/entries/A?for=${carla.id}`, HOST, { score: 90 })).status).toBe(400);
      expect(await stored(id)).toMatchObject({ entries: [], scoringBegun: false });
    });

    test('has all a taster has at once when they get a seat in the running tasting, a member and a guest alike', async () => {
      const { id, guestKey } = await evening();
      for (const user of [HOST, ANNA]) await api('PUT', `/${id}/entries/A`, user, { score: 91, grid: { nose: 'flinty', acidity: 5 }, flavours: ['oyster shell'] });
      await api('POST', `/${id}/reveal`, HOST, { letters: ['A'] });
      const before = (await viewOf(id, BEN)).version;
      await giveSeat(id, BEN);
      const carla = (await viewOf(id, HOST)).tasters.find((row) => row.name === 'Carla');
      await api('PUT', `/${id}/tasters/${carla.id}/seat`, HOST);

      // Their next poll brings it: the version has moved.
      const polled = (await api('GET', `/${id}?v=${before}`, BEN)).body;
      expect(polled.unchanged).toBeUndefined();
      for (const view of [polled.tasting, await guestView(id, guestKey)]) {
        expect(view).toMatchObject({ me: { state: 'joined', place: null }, can: { score: true } });
        const [a, b] = view.glasses;
        expect(a).toMatchObject({ letter: 'A', revealed: true, result: { average: 91, count: 2 }, levels: { acidity: { counts: [0, 0, 0, 0, 2], mine: null } }, flavours: { group: [{ name: 'oyster shell', count: 2 }] } });
        expect(b).toMatchObject({ letter: 'B', revealed: false, my: null, wine: null });
      }
      const all = { score: 88, note: 'tar', guess: { country: { name: 'Italy' } }, grid: { nose: 'roses', acidity: 4 }, flavours: ['tar'] };
      expect((await api('PUT', `/${id}/entries/B`, BEN, all)).body.entry).toMatchObject({ score: 88, grid: { nose: 'roses', acidity: 4 }, flavours: [{ name: 'tar' }] });
      expect((await guestApi('PUT', `/${id}/entries/B`, guestKey, all)).status).toBe(200);
      expect((await viewOf(id, HOST)).cost.heads).toBe(5);
    });
  });

  describe('from the first thing entered on, a seat that comes free is the host\'s to give', () => {
    const onPaper = async (id) => (await stored(id)).tasters.find((row) => row.paper)._id;
    const score = (fields) => (id) => api('PUT', `/${id}/entries/A`, HOST, fields);
    const typedIn = (fields) => async (id) => api('PUT', `/${id}/entries/A?for=${await onPaper(id)}`, HOST, fields);
    const guess = { guess: { country: { name: 'France' } } };
    test.each([
      ['a score', score({ score: 90 })],
      ['a note', score({ note: 'flinty' })],
      ['a guess', score(guess)],
      ['a step of the grid', score({ grid: { acidity: 4 } })],
      ['a line of the grid', score({ grid: { nose: 'flint' } })],
      ['a flavour', score({ flavours: ['flint'] })],
      ['an order', (id) => api('PUT', `/${id}/ranking`, HOST, { flight: 1, order: ['A', 'B'] }), { method: 'rank' }],
      ['a score from a sheet', typedIn({ score: 90 })],
      ['a note from a sheet', typedIn({ note: 'flinty' })],
      ['a guess from a sheet', typedIn(guess)],
      ['a step from a sheet', typedIn({ grid: { acidity: 4 } })],
      ['a flavour from a sheet', typedIn({ flavours: ['flint'] })],
      ['an order from a sheet', async (id) => api('PUT', `/${id}/ranking?for=${await onPaper(id)}`, HOST, { flight: 1, order: ['A', 'B'] }), { method: 'rank' }],
    ])('%s', async (_, enter, settings = {}) => {
      const id = await newTasting({
        mode: 'open', seats: 3, guessFields: ['country'], gridFields: ['nose', 'acidity'], flavourMode: 'free', wines: [{ name: 'One' }, { name: 'Two' }], ...settings,
      });
      await api('POST', `/${id}/paper-tasters`, HOST, { names: ['Olga'] });
      const code = await openLink(id);
      for (const user of [ANNA, BEN]) await api('POST', '/join', user, { code });
      await api('POST', `/${id}/start`, HOST);
      expect((await stored(id)).scoringBegun).toBe(false);
      expect((await enter(id)).status).toBe(200);
      expect((await stored(id)).scoringBegun).toBe(true);
      await api('DELETE', `/${id}/me`, ANNA);
      expect((await rowOf(id, BEN)).state).toBe('waiting');
    });
  });

  test('a faulty bottle is never the winner of a group\'s evening nor among its best wines, whatever the table gave it', async () => {
    const group = await newGroup();
    const id = await newEvening(group, HOST, { mode: 'open', wines: [{ wineId: String(CHABLIS), vintage: '2020' }, { wineId: String(BAROLO), vintage: '2016' }] });
    for (const user of [ANNA, BEN]) await accept(id, user);
    await api('POST', `/${id}/start`, HOST);
    for (const user of [HOST, ANNA, BEN]) {
      await api('PUT', `/${id}/entries/A`, user, { score: 80 });
      await api('PUT', `/${id}/entries/B`, user, { score: 99 });
    }
    await api('PATCH', `/${id}/glasses/B`, HOST, { faulty: true });
    await api('POST', `/${id}/close`, HOST);
    const { best, history } = await page(group, ANNA);
    expect(best.map((row) => [row.wine.name, row.average, row.scores])).toEqual([['Chablis Les Clos', 80, 3]]);
    expect(history.rows[0].winners.map((row) => row.wine.name)).toEqual(['Chablis Les Clos']);
  });
});
