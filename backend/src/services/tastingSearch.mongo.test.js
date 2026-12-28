/**
 * Finding a tasting again, GET /api/tastings?q= (services/tastingView
 * listTastings, services/tastingSearch), through both routers against a REAL
 * MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A search answers "is there a Barolo in it" with yes or no. Asked by a
 * taster of a blind tasting that still runs, it would name the flight one
 * guess at a time. So each case asks as one person in one mode, and the same
 * stored tasting is asked again once the host has revealed a wine.
 *
 * Needs CONTRACT_MONGO_URI; skipped without it. Shares its members and its
 * app with routes/tastings.mongo.test.js (routes/tastings.mongo.fixtures.js).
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
// The real one, counted: it is called once for each tasting a search looks into.
jest.mock('./tastingSearch', () => {
  const actual = jest.requireActual('./tastingSearch');
  return { ...actual, winesNamedIn: jest.fn(actual.winesNamedIn) };
});

const { tastingSuite } = require('../routes/tastings.mongo.fixtures');
const { LIMITS, RATE } = require('../config/tastings');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_search');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingSearch.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('finding a tasting again (real MongoDB)', () => {
  const { api, models, HOST, ANNA, BEN, CARL, OUTSIDER, newTasting, openLink, withHelper, clearTastings } = suite;

  beforeAll(suite.start);
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);

  /** The ids this member finds with that text. */
  const found = async (as, q) => {
    const res = await api('GET', `?q=${encodeURIComponent(q)}`, as);
    expect(res.status).toBe(200);
    return res.body.tastings.map((t) => t.id);
  };
  const joinAs = async (id, ...members) => {
    const code = await openLink(id);
    for (const member of members) await api('POST', '/join', member, { code });
  };
  const start = async (id) => { expect((await api('POST', `/${id}/start`, HOST)).status).toBe(200); };
  /** The letter of the wine with that name, as the one who holds the key reads it. */
  const letterOf = async (id, name, as = HOST) => (await api('GET', `/${id}`, as)).body.tasting.glasses.find((g) => g.wine && g.wine.name === name).letter;
  const reveal = async (id, letters) => { expect((await api('POST', `/${id}/reveal`, HOST, { letters })).status).toBe(200); };

  test('a taster of a running blind tasting does not find it by a wine in it, the host does, and the taster does once that wine is revealed', async () => {
    const id = await newTasting();
    await joinAs(id, ANNA);
    // Neither before the start nor while it runs.
    expect(await found(ANNA, 'barolo')).toEqual([]);
    await start(id);

    for (const text of ['barolo', 'Brovia', 'chablis', 'dauvissat', 'mystery', 'unknown bodega']) {
      expect([text, await found(ANNA, text)]).toEqual([text, []]);
      expect([text, await found(HOST, text)]).toEqual([text, [id]]);
    }

    await reveal(id, [await letterOf(id, 'Barolo Cannubi')]);
    expect(await found(ANNA, 'barolo')).toEqual([id]);
    expect(await found(ANNA, 'brovia')).toEqual([id]);
    // The ones still hidden stay unknown.
    expect(await found(ANNA, 'chablis')).toEqual([]);
    expect(await found(ANNA, 'mystery')).toEqual([]);

    await api('POST', `/${id}/close`, HOST);
    expect(await found(ANNA, 'chablis')).toEqual([id]);
  });

  test('by its name or its place, whatever the case and the accents, and never one the member is not in', async () => {
    const chateau = await newTasting({ name: 'Château night', place: 'Årsta 12' });
    const other = await newTasting({ name: 'Friday flight', place: 'At home' });
    await joinAs(chateau, ANNA);

    expect(await found(HOST, 'chateau')).toEqual([chateau]);
    expect(await found(HOST, 'ARSTA')).toEqual([chateau]);
    expect(await found(HOST, 'at home')).toEqual([other]);
    // A blind taster finds it by what it is called, and is told no more by it.
    const res = await api('GET', '?q=chateau', ANNA);
    expect(res.body.tastings.map((t) => t.id)).toEqual([chateau]);
    expect(JSON.stringify(res.body)).not.toMatch(/Barolo|Brovia|Chablis|Mystery/);

    expect(await found(OUTSIDER, 'chateau')).toEqual([]);
    expect(await found(OUTSIDER, 'barolo')).toEqual([]);
    expect(await found(HOST, 'sauternes')).toEqual([]);
  });

  test('a member who declined does not find it; an invited one finds it by name, and by a wine only where the wines are open', async () => {
    const blind = await newTasting({ name: 'Blind evening' });
    const open = await newTasting({ name: 'Open evening', mode: 'open' });
    for (const id of [blind, open]) await api('POST', `/${id}/invitations`, HOST, { userIds: [String(ANNA), String(BEN)] });
    await api('POST', `/${open}/respond`, BEN, { accept: false });

    expect((await found(ANNA, 'evening')).sort()).toEqual([blind, open].sort());
    expect(await found(ANNA, 'barolo')).toEqual([open]);
    expect(await found(BEN, 'evening')).toEqual([blind]);
    expect(await found(BEN, 'barolo')).toEqual([]);
  });

  test('the wines of a semi-blind line-up are found by everyone who is shown it', async () => {
    const id = await newTasting({ mode: 'semi_blind' });
    await joinAs(id, ANNA);
    await start(id);
    expect(await found(ANNA, 'barolo')).toEqual([id]);
  });

  test('double blind: the helper who holds the key finds a wine once the letters are dealt, another taster does not', async () => {
    const id = await newTasting({ mode: 'double_blind' });
    await withHelper(id);
    await joinAs(id, BEN);
    expect(await found(ANNA, 'barolo')).toEqual([]);
    await start(id);
    expect(await found(ANNA, 'barolo')).toEqual([id]);
    expect(await found(BEN, 'barolo')).toEqual([]);
  });

  test('where each taster brings a bottle the host does not find it by what somebody else brought before they are told that it is there: by the reveal, or by the list a semi-blind one gives everyone with the start', async () => {
    for (const mode of ['blind', 'semi_blind']) {
      const id = await newTasting({ mode, bring: true, wines: [{ name: 'Rioja Alta' }] });
      await joinAs(id, ANNA, BEN);
      await api('POST', `/${id}/my-wines`, ANNA, { wines: [{ name: 'Gran Reserva', producer: 'Tondonia' }] });

      const askAll = async () => ({ host: await found(HOST, 'tondonia'), anna: await found(ANNA, 'tondonia'), ben: await found(BEN, 'tondonia') });
      // Ben reads the wines in the line-up of a semi-blind tasting, and nothing in a blind one.
      const hidden = { host: [], anna: [id], ben: mode === 'semi_blind' ? [id] : [] };
      expect([mode, await askAll()]).toEqual([mode, hidden]);
      await start(id);
      expect([mode, await askAll()]).toEqual([mode, mode === 'semi_blind' ? { ...hidden, host: [id] } : hidden]);
      // Their own bottle the host does find.
      expect(await found(HOST, 'rioja')).toEqual([id]);

      await reveal(id, [await letterOf(id, 'Gran Reserva', ANNA)]);
      expect([mode, await askAll()]).toEqual([mode, { host: [id], anna: [id], ben: [id] }]);
      await clearTastings();
    }
  });

  test('a wine is found as the screens write it, with its vintage, by those who may know it', async () => {
    const id = await newTasting({ name: 'Friday' });
    await joinAs(id, ANNA);
    await start(id);
    for (const text of ['Barolo Cannubi 2016', 'Brovia — Barolo Cannubi 2016', 'cannubi 2016', 'Chablis Les Clos 2020', '2020']) {
      expect([text, await found(HOST, text)]).toEqual([text, [id]]);
      expect([text, await found(ANNA, text)]).toEqual([text, []]);
    }
    // Another year of that wine is another wine.
    expect(await found(HOST, 'Barolo Cannubi 2017')).toEqual([]);
    await reveal(id, [await letterOf(id, 'Barolo Cannubi')]);
    expect(await found(ANNA, 'Barolo Cannubi 2016')).toEqual([id]);
    expect(await found(ANNA, '2020')).toEqual([]);
  });

  test('a search that leaves a tasting out does not claim that older ones were not searched', async () => {
    const barolo = await newTasting({ name: 'Barolo night', wines: [] });
    await newTasting({ name: 'Friday flight', wines: [] });
    const res = await api('GET', '?q=barolo', HOST);
    expect(res.body.tastings.map((t) => t.id)).toEqual([barolo]);
    expect(res.body.truncated).toBe(false);
  });

  test('a search through many tastings lets the others on the server have their turn', async () => {
    const one = await models.Tasting.findById(await newTasting()).lean();
    await models.Tasting.collection.insertMany(Array.from({ length: 120 }, () => ({ ...one, _id: suite.oid() })));
    const { winesNamedIn } = require('./tastingSearch');
    const { listTastings } = require('./tastingView');
    const actual = winesNamedIn.getMockImplementation();
    // How many tastings in a row are looked into before anything else gets to run.
    let inARow = 0;
    let longest = 0;
    winesNamedIn.mockImplementation((view) => {
      inARow += 1;
      longest = Math.max(longest, inARow);
      return actual(view);
    });
    let over = false;
    const somebodyElse = () => { inARow = 0; if (!over) setImmediate(somebodyElse); };
    setImmediate(somebodyElse);
    try {
      expect((await listTastings(HOST, { query: 'nowhere to be found' })).tastings).toEqual([]);
    } finally {
      over = true;
      winesNamedIn.mockImplementation(actual);
    }
    expect(longest).toBeGreaterThan(0);
    expect(longest).toBeLessThanOrEqual(25);
  });

  test('searching has a small budget of its own; past it the plain list and the open tasting still answer', async () => {
    const id = await newTasting();
    await joinAs(id, CARL);
    const statuses = [];
    for (let i = 0; i <= RATE.searchesPerPerson; i += 1) statuses.push((await api('GET', '?q=barolo', CARL)).status);
    expect(new Set(statuses.slice(0, -1))).toEqual(new Set([200]));
    expect(statuses.at(-1)).toBe(429);
    for (const path of ['', '?q=', `/${id}`, `/${id}?v=1`]) expect([path, (await api('GET', path, CARL)).status]).toEqual([path, 200]);
    // Nobody else's search is held up by it.
    expect(await found(HOST, 'barolo')).toEqual([id]);
    // It is worth having only while it is far below what a person may read.
    expect(RATE.searchesPerPerson).toBeLessThanOrEqual(RATE.readsPerPerson / 5);
  });

  test('without a text the list is whole, and a malformed or overlong one breaks nothing', async () => {
    const id = await newTasting();
    for (const query of ['', '?q=', '?q=%20%20', '?q[$gt]=', '?q=a&q=b']) {
      const res = await api('GET', query, HOST);
      expect([query, res.status, res.body.tastings.map((t) => t.id)]).toEqual([query, 200, [id]]);
    }
    expect(await found(HOST, 'x'.repeat(LIMITS.search * 20))).toEqual([]);
  });
});
