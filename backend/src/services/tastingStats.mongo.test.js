/**
 * What an evening adds up to (services/tastingStats) and what its wines cost,
 * through both routers and the MCP tools against a REAL MongoDB: a flight
 * scored by a member, a guest and the host, revealed wine by wine, with the
 * prices shown only once the host says so.
 *
 * WHY THIS TEST EXISTS:
 * What a bottle cost is somebody's purchase data. Whether it leaves the
 * host's screen hangs on a setting that can change while people look at the
 * results, and on a guarded write that lets a price through after the reveal
 * and nothing else. Only the whole way through shows who reads what.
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

const { tastingSuite } = require('../routes/tastings.mongo.fixtures');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_stats');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingStats.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('what an evening adds up to (real MongoDB)', () => {
  const { api, guestApi, HOST, ANNA, newTasting, newBottle, openLink, joinGuest, beforeNextWrite, clearTastings } = suite;

  let Tasting; let audit;

  beforeAll(async () => {
    await suite.start();
    ({ Tasting } = suite.models);
    audit = require('./audit');
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);

  const PRICE = 98765;
  /**
   * A running tasting in SEK, open so that the letters follow the flight:
   * A is a bottle of the host's that cost PRICE, B, C and D are typed in.
   * Anna and a guest are at the table.
   */
  const table = async (settings = {}) => {
    const bottle = await newBottle({ price: PRICE, currency: 'SEK' });
    const id = await newTasting({
      mode: 'open', currency: 'SEK', wines: [{ bottleId: String(bottle) }, { name: 'Bravo' }, { name: 'Charlie' }, { name: 'Delta' }], ...settings,
    });
    const code = await openLink(id);
    await api('POST', '/join', ANNA, { code });
    const { guestKey } = await joinGuest(code, 'Carla');
    await api('POST', `/${id}/start`, HOST);
    const { flight } = (await api('GET', `/${id}`, HOST)).body.tasting;
    return { id, guestKey, wineIds: Object.fromEntries(flight.map((row) => [row.letter, row.id])) };
  };
  const scoreAll = async ({ id, guestKey }) => {
    const scores = { host: [82, 91, 75, 70], anna: [80, 92, 75, 72], guest: [91, 82, 60, 85] };
    for (const [i, letter] of ['A', 'B', 'C', 'D'].entries()) {
      await api('PUT', `/${id}/entries/${letter}`, HOST, { score: scores.host[i] });
      await api('PUT', `/${id}/entries/${letter}`, ANNA, { score: scores.anna[i] });
      await guestApi('PUT', `/${id}/entries/${letter}`, guestKey, { score: scores.guest[i] });
    }
  };
  const viewOf = async (id, as) => (await api('GET', `/${id}`, as)).body.tasting;
  const guestViewOf = async (id, guestKey) => (await guestApi('GET', `/${id}`, guestKey)).body.tasting;
  const setPrice = (id, wineId, price) => api('PATCH', `/${id}/wines/${wineId}`, HOST, { answer: { price } });

  test('the numbers of the evening come with the last reveal, not before, and a guest reads the same as a member', async () => {
    const evening = await table({ showPrices: true });
    const { id, guestKey, wineIds } = evening;
    expect((await setPrice(id, wineIds.B, 400)).body.tasting.flight[1].answer).toMatchObject({ price: 400, currency: 'SEK' });
    await scoreAll(evening);

    for (const letter of ['A', 'B', 'C']) {
      await api('POST', `/${id}/reveal`, HOST, { letters: [letter] });
      for (const view of [await viewOf(id, HOST), await viewOf(id, ANNA), await guestViewOf(id, guestKey)]) expect([letter, view.stats]).toEqual([letter, null]);
    }
    await api('POST', `/${id}/reveal`, HOST, { next: true });

    const anna = await viewOf(id, ANNA);
    const idOf = Object.fromEntries(anna.tasters.map((t) => [t.name, t.id]));
    expect(anna.stats).toEqual({
      // Averages 88.33 and 84.33: the host and Anna had B ahead, the guest A.
      winner: { first: 'B', second: 'A', forFirst: 2, forSecond: 1, undecided: 0, clear: true },
      value: [{ letter: 'B', price: 400, currency: 'SEK', perPoint: 5.85 }, { letter: 'A', price: PRICE, currency: 'SEK', perPoint: expect.any(Number) }],
      palates: {
        mine: {
          closest: { taster: idOf['Hanna Host'], difference: 1.25, wines: 4 },
          furthest: { taster: idOf.Carla, difference: 12.25, wines: 4 },
        },
        closestPair: { a: idOf['Hanna Host'], b: idOf.Anna, difference: 1.25, wines: 4 },
      },
    });
    const guest = await guestViewOf(id, guestKey);
    expect({ ...guest.stats, palates: guest.stats.palates.closestPair }).toEqual({ ...anna.stats, palates: anna.stats.palates.closestPair });
    expect(guest.stats.palates.mine.closest.taster).toBe(idOf['Hanna Host']);
  });

  test('what a bottle cost stays with its host until they show the prices, also on screens that are open; and it can be taken back', async () => {
    const evening = await table();
    const { id, guestKey } = evening;
    await scoreAll(evening);
    await api('POST', `/${id}/reveal`, HOST, { all: true });
    const others = async () => JSON.stringify([await viewOf(id, ANNA), await guestViewOf(id, guestKey)]);
    expect(await others()).not.toContain(String(PRICE));
    const host = await viewOf(id, HOST);
    expect(host).toMatchObject({ showPrices: false, stats: { value: null } });
    expect(host.flight[0].answer).toMatchObject({ price: PRICE, currency: 'SEK' });

    // Every wine is out, and the host decides now. A screen that asks whether anything moved is told.
    const { version } = await viewOf(id, ANNA);
    expect((await api('PATCH', `/${id}`, HOST, { showPrices: true })).body.tasting.showPrices).toBe(true);
    const poll = (await api('GET', `/${id}?v=${version}`, ANNA)).body.tasting;
    expect(poll.glasses.map((g) => g.answer)).toEqual([{ price: PRICE, currency: 'SEK' }, ...['B', 'C', 'D'].map(() => ({ price: null, currency: null }))]);
    expect((await guestViewOf(id, guestKey)).glasses[0].answer).toEqual({ price: PRICE, currency: 'SEK' });

    await api('PATCH', `/${id}`, HOST, { showPrices: false });
    expect(await others()).not.toContain(String(PRICE));
  });

  test('showing the prices is the host\'s to say, yes or no, until the tasting is closed', async () => {
    const { id } = await table();
    expect((await api('PATCH', `/${id}`, ANNA, { showPrices: true })).status).toBe(403);
    for (const showPrices of ['true', 1, null]) expect([showPrices, (await api('PATCH', `/${id}`, HOST, { showPrices })).status]).toEqual([showPrices, 400]);
    expect((await Tasting.findById(id).lean()).showPrices).toBe(false);
    await api('PATCH', `/${id}`, HOST, { showPrices: true });
    const rows = audit.logAudit.mock.calls.filter((c) => c[1] === 'tasting.update');
    expect(rows.map((c) => [String(c[2].id), c[3]])).toEqual([[id, { via: 'rest', fields: ['showPrices'] }]]);
    await api('POST', `/${id}/close`, HOST);
    expect(await api('PATCH', `/${id}`, HOST, { showPrices: false })).toMatchObject({ status: 409, body: { code: 'tasting_closed' } });
  });

  test('a price nobody guesses at can be put right after the reveal, nothing else of a wine can, and no price once the tasting is closed', async () => {
    const evening = await table({ showPrices: true });
    const { id, wineIds } = evening;
    await scoreAll(evening);
    await api('POST', `/${id}/reveal`, HOST, { all: true });
    expect((await setPrice(id, wineIds.B, 400)).body.tasting.flight[1].answer).toMatchObject({ price: 400, currency: 'SEK' });
    expect((await viewOf(id, ANNA)).stats.value.map((row) => row.letter)).toEqual(['B', 'A']);
    for (const answer of [{ vintage: '2011' }, { price: 1, vintage: '2011' }]) {
      expect(await api('PATCH', `/${id}/wines/${wineIds.B}`, HOST, { answer })).toMatchObject({ status: 409, body: { code: 'tasting_wine_revealed' } });
    }
    expect((await Tasting.findById(id).lean()).wines[1].answer).toMatchObject({ price: 400, vintage: '' });

    // A price on its way when the tasting is closed does not land in the record.
    beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/close`, HOST));
    expect(await setPrice(id, wineIds.B, 1)).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
    expect(await setPrice(id, wineIds.B, 1)).toMatchObject({ status: 409, body: { code: 'tasting_closed' } });
    expect((await Tasting.findById(id).lean()).wines[1].answer.price).toBe(400);
  });

  test('a price that is guessed is fixed by the reveal, whatever the setting says: the guesses were judged against it', async () => {
    const { id, wineIds } = await table({ showPrices: true, guessFields: [{ field: 'price', points: 10 }] });
    await api('POST', `/${id}/reveal`, HOST, { letters: ['A'] });
    expect(await setPrice(id, wineIds.A, 1)).toMatchObject({ status: 409, body: { code: 'tasting_wine_revealed' } });
    expect((await setPrice(id, wineIds.B, 400)).status).toBe(200);
  });

  test('closed, and the guest gone with their scores: the winner and the value read as they did, and the palates are those of who is left', async () => {
    const evening = await table({ showPrices: true });
    const { id, guestKey, wineIds } = evening;
    await setPrice(id, wineIds.B, 400);
    await scoreAll(evening);
    await api('POST', `/${id}/close`, HOST);
    const before = (await viewOf(id, ANNA)).stats;
    await guestApi('DELETE', `/${id}/me`, guestKey);

    const after = (await viewOf(id, ANNA)).stats;
    // Without the guest the averages would be others; the evening's were frozen.
    expect(after.value).toEqual(before.value);
    expect(after.winner).toEqual({ first: 'B', second: 'A', forFirst: 2, forSecond: 0, undecided: 0, clear: false });
    expect(after.palates.closestPair).toEqual(before.palates.closestPair);
    expect(after.palates.mine.furthest).toEqual(after.palates.mine.closest);
  });

  test('a member\'s export says what their screen does of the prices, and nothing of who judged like whom', async () => {
    const { tastingExportRow } = require('./tastingErasure');
    const evening = await table({ showPrices: true });
    await scoreAll(evening);
    await api('POST', `/${evening.id}/reveal`, HOST, { all: true });
    const row = tastingExportRow(await Tasting.findById(evening.id).lean(), String(ANNA));
    expect(row.showPrices).toBe(true);
    expect(row.glasses[0].answer).toEqual({ price: PRICE, currency: 'SEK' });
    expect(row).not.toHaveProperty('stats');
    expect(JSON.stringify(row)).not.toMatch(/closest|Carla|Hanna/);
    await api('PATCH', `/${evening.id}`, HOST, { showPrices: false });
    expect(JSON.stringify(tastingExportRow(await Tasting.findById(evening.id).lean(), String(ANNA)))).not.toContain(String(PRICE));
  });

  test('an assistant sets it up and reads it as the app does, with the tasters by name', async () => {
    require('../mcp/tools/tastings');
    const { allTools } = require('../mcp/registry');
    const run = async (name, user, args) => {
      const ctx = { user: { id: String(user) }, req: { user: { id: String(user) }, headers: {} }, scopes: ['read', 'write'] };
      return JSON.parse((await allTools().find((t) => t.name === name).handler(args, ctx)).content[0].text);
    };
    const evening = await table();
    const { id, wineIds } = evening;
    await scoreAll(evening);
    const set = await run('update_tasting', HOST, { tasting_id: id, show_prices: true, answers: [{ wine_entry_id: wineIds.B, price: 400 }] });
    expect(set.data).toMatchObject({ show_prices: true, currency: 'SEK', applied: { settings: ['showPrices'], answers_set: 1 } });
    expect(set.data.flight.map((row) => row.answer?.price)).toEqual([PRICE, 400, undefined, undefined]);
    expect((await run('tasting_results', ANNA, { tasting_id: id })).data.statistics).toBeNull();

    await api('POST', `/${id}/reveal`, HOST, { all: true });
    const { data } = await run('tasting_results', ANNA, { tasting_id: id });
    expect(data.currency).toBe('SEK');
    expect(data.wines.map((w) => [w.letter, w.answer?.price])).toEqual([['B', 400], ['A', PRICE], ['D', undefined], ['C', undefined]]);
    expect(data.statistics).toMatchObject({
      winner: { first: 'B', second: 'A', for_first: 2, for_second: 1, undecided: 0, clear: true },
      value: [{ letter: 'B', price: 400, currency: 'SEK', per_point: 5.85 }, { letter: 'A', price: PRICE, currency: 'SEK' }],
      palates: {
        mine: { closest: { taster: 'Hanna Host', difference: 1.25, wines: 4 }, furthest: { taster: 'Carla', difference: 12.25, wines: 4 } },
        closest_pair: { a: 'Hanna Host', b: 'Anna', difference: 1.25, wines: 4 },
      },
    });
  });
});
