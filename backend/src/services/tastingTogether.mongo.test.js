/**
 * Where the parts of a tasting meet: a tasting each taster brings a bottle to
 * whose wines are ranked, or whose prices the host shows, and people who taste
 * on paper in either, through both routers against a REAL MongoDB. Each part
 * has a suite of its own beside its service; here is what neither of two can
 * say alone.
 *
 * WHY THIS TEST EXISTS:
 * One rule is held by a write of another part: a bottle somebody brings goes
 * through the bringing, and that it joins no flight which is revealed is the
 * ranking's rule. Only both on one stored document show that it holds.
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

const suite = tastingSuite('cellarion_contract_tastings_together');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingTogether.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('the parts of a tasting together (real MongoDB)', () => {
  const { api, guestApi, HOST, ANNA, newTasting, openLink, joinGuest, beforeNextWrite, clearTastings } = suite;

  let Tasting;
  beforeAll(async () => {
    await suite.start();
    ({ Tasting } = suite.models);
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);

  const stored = (id) => Tasting.findById(id).lean();
  const viewOf = async (id, as) => (await api('GET', `/${id}`, as)).body.tasting;
  const bring = (id, as, wines) => api('POST', `/${id}/my-wines`, as, { wines });
  const rank = (id, as, order, flight = 1) => api('PUT', `/${id}/ranking`, as, { flight, order });
  const wineIn = async (id, name) => (await stored(id)).wines.find((w) => w.label.name === name);

  /** A tasting each taster brings a bottle to, blind: one of the host's, one of Anna's and one of the guest Carla's. */
  const table = async (settings = {}) => {
    const id = await newTasting({ mode: 'blind', bring: true, wines: [{ name: 'Alfa' }], ...settings });
    const code = await openLink(id);
    await api('POST', '/join', ANNA, { code });
    const { guestKey } = await joinGuest(code, 'Carla');
    await bring(id, ANNA, [{ name: 'Bravo' }]);
    await guestApi('POST', `/${id}/my-wines`, guestKey, { wines: [{ name: 'Charlie' }] });
    return { id, guestKey };
  };

  describe('each taster brings a bottle, and the wines are ranked', () => {
    test('a member and a guest rank the flight they brought, and the reveal names who brought the first', async () => {
      const { id, guestKey } = await table({ method: 'rank' });
      await api('POST', `/${id}/start`, HOST);
      const letters = Object.fromEntries((await stored(id)).wines.map((w) => [w.label.name, w.letter]));
      const order = [letters.Bravo, letters.Alfa, letters.Charlie];
      expect((await rank(id, ANNA, order)).status).toBe(200);
      expect((await guestApi('PUT', `/${id}/ranking`, guestKey, { flight: 1, order })).status).toBe(200);
      // Who has ranked a glass is told to the host, and still not whose glass it is.
      const host = await viewOf(id, HOST);
      expect(host.glasses.map((g) => g.scoredBy.length)).toEqual([2, 2, 2]);
      expect(host.flight.filter((row) => 'broughtBy' in row)).toEqual([
        { revealed: false, letter: null, wine: null, broughtBy: 'Anna' }, { revealed: false, letter: null, wine: null, broughtBy: 'Carla' },
      ]);

      await api('POST', `/${id}/reveal`, HOST, { all: true });
      const first = (await viewOf(id, HOST)).glasses.find((g) => g.result.rank === 1);
      expect(first).toMatchObject({ letter: letters.Bravo, broughtBy: 'Anna', wine: { name: 'Bravo' }, result: { average: 1, count: 2 } });
    });

    test('a flight that is revealed takes no bottle from a taster either, also one that lands in the moment of its reveal', async () => {
      const { id } = await table({ method: 'rank', wines: [{ name: 'Alfa' }, { name: 'Delta', flight: 2 }] });
      await api('POST', `/${id}/start`, HOST);
      // The bottles they brought are in the last flight, which is where the next one goes.
      const racing = beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/reveal`, HOST, { flight: 2 }), (filter) => filter.lettersDealt !== undefined);
      expect((await bring(id, ANNA, [{ name: 'Too late' }])).status).toBe(400);
      expect(racing.used).toBe(true);
      expect((await bring(id, ANNA, [{ name: 'Later still' }])).status).toBe(400);
      expect((await stored(id)).wines.map((w) => w.label.name).sort()).toEqual(['Alfa', 'Bravo', 'Charlie', 'Delta']);
    });
  });

  describe('each taster brings a bottle, and the host shows the prices', () => {
    test('the table reads what the bringer said it cost and nothing where they said nothing; the host reads it with them and does not set it', async () => {
      const { id, guestKey } = await table({ showPrices: true, currency: 'SEK' });
      const bravo = String((await wineIn(id, 'Bravo'))._id);
      const answer = { price: 450.25 };
      expect((await api('PATCH', `/${id}/my-wines/${bravo}`, ANNA, { answer })).status).toBe(200);
      await api('POST', `/${id}/start`, HOST);
      for (const view of [await viewOf(id, HOST), (await guestApi('GET', `/${id}`, guestKey)).body.tasting]) {
        expect(JSON.stringify(view)).not.toContain('450.25');
      }

      await api('POST', `/${id}/reveal`, HOST, { all: true });
      for (const view of [await viewOf(id, HOST), (await guestApi('GET', `/${id}`, guestKey)).body.tasting]) {
        const priceOf = Object.fromEntries(view.glasses.map((g) => [g.wine.name, g.answer]));
        expect(priceOf).toEqual({ Alfa: { price: null, currency: null }, Bravo: { price: 450.25, currency: 'SEK' }, Charlie: { price: null, currency: null } });
      }
      expect((await viewOf(id, HOST)).flight.find((row) => row.broughtBy === 'Anna').answer).toEqual({ price: 450.25, currency: 'SEK' });

      // Nobody guessed it, so it can still be put right: by the one who said it.
      expect((await api('PATCH', `/${id}/wines/${bravo}`, HOST, { answer: { price: 1 } })).status).toBe(400);
      expect((await api('PATCH', `/${id}/my-wines/${bravo}`, ANNA, { answer: { price: 400 } })).status).toBe(200);
      expect((await wineIn(id, 'Bravo')).answer).toMatchObject({ price: 400, currency: 'SEK' });
      expect((await api('PATCH', `/${id}/my-wines/${bravo}`, ANNA, { answer: { producer: 'Another' } })).body.code).toBe('tasting_wine_revealed');
    });
  });

  describe('people who taste on paper', () => {
    const typeIn = (id, letter, tasterId, body) => api('PUT', `/${id}/entries/${letter}?for=${tasterId}`, HOST, body);
    const addOnPaper = async (id, name) => (await api('POST', `/${id}/paper-tasters`, HOST, { names: [name] })).body.tasting.tasters.find((t) => t.name === name).id;

    test('where the wines are ranked their notes are typed in and a score is not; the host reads the note back with no rank', async () => {
      const id = await newTasting({ mode: 'open', method: 'rank', wines: [{ name: 'Alfa' }, { name: 'Bravo' }] });
      const olga = await addOnPaper(id, 'Olga');
      await api('POST', `/${id}/start`, HOST);
      expect((await typeIn(id, 'A', olga, { score: 90 })).status).toBe(400);
      expect(await typeIn(id, 'A', olga, { note: 'cherries' })).toMatchObject({ status: 200, body: { entry: { score: null, rank: null, note: 'cherries' } } });
      const [a] = (await viewOf(id, HOST)).glasses;
      expect(a.paper).toEqual([{ taster: olga, score: null, scale: '100', rank: null, note: 'cherries' }]);
      // A note alone is not a glass they are done with.
      expect(a.scoredBy).toEqual([]);
    });

    test('where each taster brings a bottle the host types in for them and is told nothing more of the bottles; taken out, they leave no wine without its bringer', async () => {
      const { id } = await table({ guessFields: [{ field: 'producer', points: 10 }] });
      const olga = await addOnPaper(id, 'Olga');
      await api('POST', `/${id}/start`, HOST);
      const [{ letter }] = (await stored(id)).wines.filter((w) => w.label.name === 'Bravo');
      const saved = await typeIn(id, letter, olga, { score: 88, guess: { producer: 'Brovia' } });
      expect(saved.status).toBe(200);
      const host = await viewOf(id, HOST);
      expect(host.glasses.find((g) => g.letter === letter)).toMatchObject({ wine: null, scoredBy: [olga], paper: [{ taster: olga, score: 88, guess: { producer: 'Brovia' } }] });
      expect(JSON.stringify([saved.body, host])).not.toMatch(/Bravo|Charlie/);

      await api('DELETE', `/${id}/tasters/${olga}`, HOST);
      const doc = await stored(id);
      expect(doc.wines.filter((w) => !w.broughtBy)).toEqual([]);
      expect(doc.entries).toEqual([]);
    });
  });
});
