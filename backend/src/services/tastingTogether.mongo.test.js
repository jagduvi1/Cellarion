/**
 * Where the parts of a tasting meet: a tasting each taster brings a bottle to
 * whose wines are ranked, or whose prices the host shows, people who taste on
 * paper in either, and what the results, the export and the 30 days make of
 * all of it, through both routers against a REAL MongoDB. Each part has a
 * suite of its own beside its service; here is what neither of two can say
 * alone.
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

const mongoose = require('mongoose');
const { tastingSuite } = require('../routes/tastings.mongo.fixtures');
const { GUEST_RETENTION_DAYS } = require('../config/tastings');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_together');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingTogether.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('the parts of a tasting together (real MongoDB)', () => {
  const { oid, api, guestApi, HOST, ANNA, BEN, newTasting, newBottle, openLink, joinGuest, beforeNextWrite, clearTastings } = suite;
  const DAY = 24 * 60 * 60 * 1000;

  let Tasting; let audit;
  // Anna's own cellar, which the host may look into.
  const ANNAS_CELLAR = oid();
  beforeAll(async () => {
    await suite.start();
    ({ Tasting } = suite.models);
    audit = require('./audit');
    await mongoose.connection.collection('cellars').insertOne({
      _id: ANNAS_CELLAR, user: ANNA, name: 'Anna\'s', members: [{ user: HOST, role: 'editor' }], deletedAt: null,
    });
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
  const lettersOf = async (id) => Object.fromEntries((await stored(id)).wines.map((w) => [w.label.name, w.letter]));
  /** Add somebody without a phone; their row's id. */
  const addOnPaper = async (id, name) => (await api('POST', `/${id}/paper-tasters`, HOST, { names: [name] })).body.tasting.tasters.find((t) => t.name === name).id;
  const typeIn = (id, letter, tasterId, body) => api('PUT', `/${id}/entries/${letter}?for=${tasterId}`, HOST, body);
  const typeInOrder = (id, tasterId, order, flight = 1, as = HOST) => api('PUT', `/${id}/ranking?for=${tasterId}`, as, { flight, order });
  const glassOf = (view, letter) => view.glasses.find((g) => g.letter === letter);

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

    const flightOf = async (id, name) => (await wineIn(id, name)).flight;

    test('a late bottle joins the last flight that is still hidden, also where the last one is revealed while it is on its way', async () => {
      const { id } = await table({ method: 'rank', wines: [{ name: 'Alfa' }, { name: 'Delta', flight: 2 }] });
      await api('POST', `/${id}/start`, HOST);
      await bring(id, ANNA, [{ name: 'In time' }]);
      expect(await flightOf(id, 'In time')).toBe(2);
      const racing = beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/reveal`, HOST, { flight: 2 }), (filter) => filter.lettersDealt !== undefined);
      expect((await bring(id, ANNA, [{ name: 'Late' }])).body).toMatchObject({ added: 1 });
      expect(racing.used).toBe(true);
      expect((await bring(id, ANNA, [{ name: 'Later' }])).body).toMatchObject({ added: 1 });
      expect([await flightOf(id, 'Late'), await flightOf(id, 'Later')]).toEqual([1, 1]);
    });

    test('where no flight is hidden any more it is refused, in words of its own', async () => {
      const { id, guestKey } = await table({ method: 'rank' });
      await api('POST', `/${id}/start`, HOST);
      // Every wine is out and the tasting is not called revealed yet: the moment between those two writes.
      await Tasting.updateOne({ _id: id }, { $set: { 'wines.$[].revealedAt': new Date() } });
      const refused = { status: 409, body: { code: 'tasting_flight_revealed' } };
      expect(await bring(id, ANNA, [{ name: 'Too late' }])).toMatchObject(refused);
      expect(await guestApi('POST', `/${id}/my-wines`, guestKey, { wines: [{ name: 'Too late' }] })).toMatchObject(refused);
      expect((await stored(id)).wines).toHaveLength(3);
    });

    test('an order given before a late bottle stands without it, and is not changed until the new wine has a place in it', async () => {
      const { id } = await table({ method: 'rank' });
      const olga = await addOnPaper(id, 'Olga');
      await api('POST', `/${id}/start`, HOST);
      const three = Object.values(await lettersOf(id)).sort();
      await rank(id, BEN, three);
      await rank(id, ANNA, three);
      await typeInOrder(id, olga, three);
      const late = (await bring(id, ANNA, [{ name: 'Late' }])).body.tasting.myWines.find((w) => w.wine.name === 'Late').letter;
      const ranksOf = (view) => view.glasses.map((g) => (g.my ? g.my.rank : null));
      expect(ranksOf(await viewOf(id, ANNA))).toEqual([1, 2, 3, null]);
      for (const res of [await rank(id, ANNA, [...three].reverse()), await typeInOrder(id, olga, [...three].reverse())]) {
        expect(res).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      }
      expect((await rank(id, ANNA, [late, ...three])).status).toBe(200);
      expect((await typeInOrder(id, olga, [...three, late])).status).toBe(200);
      expect(ranksOf(await viewOf(id, ANNA))).toEqual([2, 3, 4, 1]);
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

  describe('what a brought bottle cost its owner', () => {
    test('never comes out by itself, also where the host shows the prices: not to the host, not at the reveal, not in the statistics', async () => {
      const PAID = 98765;
      const bottle = await newBottle({ user: ANNA, cellar: ANNAS_CELLAR, price: PAID, currency: 'SEK' });
      const { id } = await table({ showPrices: true, currency: 'SEK' });
      await bring(id, ANNA, [{ bottleId: String(bottle) }]);
      // Nor along another way in: the host puts the same bottle, which they may open, in the flight as their own.
      await api('POST', `/${id}/wines`, HOST, { wines: [{ bottleId: String(bottle) }] });
      expect((await stored(id)).wines.map((w) => w.answer.price)).toEqual(Array(5).fill(null));
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, ANNA, { score: 90 });
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      // As a number of its own: the same digits can stand inside an id.
      for (const as of [HOST, ANNA]) expect(JSON.stringify(await viewOf(id, as))).not.toMatch(new RegExp(`\\b${PAID}\\b`));
      expect((await viewOf(id, HOST)).stats.value).toBeNull();
    });
  });

  describe('a semi-blind tasting each taster brings a bottle to, once it runs', () => {
    test('a late bottle adds its wine to everyone\'s list, and nothing tells the host whose it was: not even that a row of somebody\'s came with it', async () => {
      const { id } = await table({ mode: 'semi_blind', guessFields: [{ field: 'wine', points: 10 }] });
      await api('POST', '/join', BEN, { code: (await viewOf(id, HOST)).join.code });
      const before = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      expect(before.flight.slice(1).map((row) => row.broughtBy)).toEqual(['Anna', 'Carla']);
      await bring(id, BEN, [{ name: 'Late Syrah' }]);
      const host = await viewOf(id, HOST);
      expect(host.lineup.map((row) => row.wine.name)).toEqual(['Alfa', 'Bravo', 'Charlie', 'Late Syrah']);
      expect(host.flight.slice(1).map((row) => row.broughtBy)).toEqual([null, 'Anna', 'Carla']);
      expect((await viewOf(id, ANNA)).flight).toEqual(host.lineup.map((row) => ({ ...row, wine: { ...row.wine, mine: row.wine.name === 'Bravo' } })));
      // With the reveal it is told like any other.
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      const { glasses } = await viewOf(id, HOST);
      expect(glasses.find((g) => g.wine.name === 'Late Syrah').broughtBy).toBe('Ben');
    });

    test('where nobody is given a list the host is told no more of a late bottle: that it is there, not whose it is, since its glass came with it', async () => {
      const { id } = await table();
      await api('POST', `/${id}/start`, HOST);
      await bring(id, ANNA, [{ name: 'Late Syrah' }]);
      const host = await viewOf(id, HOST);
      expect(host.lineup).toBeNull();
      expect(host.flight.slice(1).map((row) => row.broughtBy)).toEqual([null, 'Anna', 'Carla']);
      expect(JSON.stringify(host)).not.toContain('Syrah');
    });
  });

  describe('people who taste on paper', () => {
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

    describe('the order they wrote down', () => {
      /** A running ranked tasting of three wines, Anna and the guest Carla with a phone, Olga on paper. */
      const ranked = async (settings = {}) => {
        const id = await newTasting({ mode: 'open', method: 'rank', wines: [{ name: 'Alfa' }, { name: 'Bravo' }, { name: 'Charlie' }], ...settings });
        const code = await openLink(id);
        await api('POST', '/join', ANNA, { code });
        const { guestKey } = await joinGuest(code, 'Carla');
        const olga = await addOnPaper(id, 'Olga');
        await api('POST', `/${id}/start`, HOST);
        return { id, guestKey, olga };
      };
      const entriesOf = async (id) => (await stored(id)).entries.map((e) => [String(e.taster), e.rank]);

      test('is typed in by the host, counts like anyone\'s, and leaves the host\'s own order alone', async () => {
        const { id, olga } = await ranked();
        await typeIn(id, 'B', olga, { note: 'cherries' });
        await rank(id, HOST, ['A', 'B', 'C']);
        expect(await typeInOrder(id, olga, ['c', 'b', 'a'])).toMatchObject({ status: 200, body: { ranking: { flight: 1, order: ['C', 'B', 'A'] } } });
        // The host reads it back, to check and correct; their own is theirs still.
        const host = await viewOf(id, HOST);
        expect(host.glasses.map((g) => [g.my.rank, g.paper[0].rank, g.paper[0].note])).toEqual([[1, 3, ''], [2, 2, 'cherries'], [3, 1, '']]);
        expect(host.glasses.map((g) => g.scoredBy.includes(olga))).toEqual([true, true, true]);
        await typeInOrder(id, olga, ['C', 'A', 'B']);
        // A correction reaches the host's other screens.
        const poll = (await api('GET', `/${id}?v=${host.version}`, HOST)).body;
        expect(poll.tasting.glasses.map((g) => g.paper[0].rank)).toEqual([2, 3, 1]);

        await api('POST', `/${id}/reveal`, HOST, { all: true });
        const { glasses, tasters } = await viewOf(id, ANNA);
        expect(glasses.map((g) => [g.result.average, g.result.count])).toEqual([[1.5, 2], [2.5, 2], [2, 2]]);
        expect(glasses[1].scores.find((s) => s.taster === olga)).toMatchObject({ rank: 3, note: 'cherries' });
        expect(tasters.find((t) => t.id === olga).name).toBe('Olga');
      });

      test('is nobody else\'s to send, and for nobody who ranks on a screen of their own', async () => {
        const { id, guestKey, olga } = await ranked();
        expect(await typeInOrder(id, olga, ['A', 'B', 'C'], 1, ANNA)).toMatchObject({ status: 403, body: { code: 'tasting_host_only' } });
        // The guest router knows only the guest's own order, whatever the address asks for.
        await guestApi('PUT', `/${id}/ranking?for=${olga}`, guestKey, { flight: 1, order: ['C', 'B', 'A'] });
        const { tasters } = await stored(id);
        const carla = String(tasters.find((t) => t.guestName === 'Carla')._id);
        for (const seat of tasters.filter((t) => !t.paper)) {
          expect((await typeInOrder(id, seat._id, ['A', 'B', 'C'])).status).toBe(400);
          expect((await typeInOrder(id, seat._id, [])).status).toBe(400);
        }
        for (const nobody of [String(oid()), '', 'olga']) {
          expect((await typeInOrder(id, nobody, ['A', 'B', 'C'])).body.code).toBe('tasting_changed');
        }
        expect((await entriesOf(id)).sort()).toEqual([[carla, 1], [carla, 2], [carla, 3]]);
      });

      test('goes by everyone\'s rules: whole flights, and nothing once the flight is revealed, also in the same moment', async () => {
        const { id, olga } = await ranked({ wines: [{ name: 'Alfa' }, { name: 'Bravo' }, { name: 'Charlie', flight: 2 }] });
        expect((await typeInOrder(id, olga, ['A'])).body.code).toBe('tasting_changed');
        expect((await typeInOrder(id, olga, ['A', 'C'])).status).toBe(400);
        expect((await typeInOrder(id, olga, ['C'], 2)).status).toBe(200);
        const racing = beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/reveal`, HOST, { flight: 1 }));
        expect((await typeInOrder(id, olga, ['B', 'A'])).body.code).toBe('tasting_wine_revealed');
        expect(racing.used).toBe(true);
        expect(await entriesOf(id)).toEqual([[olga, 1]]);
      });

      test('takes nothing more from a host the tasting has passed on from, and none for somebody who was taken out', async () => {
        const { id, olga } = await ranked();
        beforeNextWrite('findOneAndUpdate', () => Tasting.updateOne({ _id: id }, { $set: { host: ANNA } }));
        expect((await typeInOrder(id, olga, ['A', 'B', 'C'])).body.code).toBe('tasting_changed');
        await Tasting.updateOne({ _id: id }, { $set: { host: HOST } });
        beforeNextWrite('findOneAndUpdate', () => api('DELETE', `/${id}/tasters/${olga}`, HOST));
        expect((await typeInOrder(id, olga, ['A', 'B', 'C'])).body.code).toBe('tasting_changed');
        expect((await stored(id)).entries).toEqual([]);
      });

      test('is logged as the host\'s action for a taster on paper, by their row, and never says the order or the name', async () => {
        const { id, olga } = await ranked();
        jest.clearAllMocks();
        await typeInOrder(id, olga, ['C', 'A', 'B']);
        const [[req, action, resource, detail]] = audit.logAudit.mock.calls;
        expect([action, detail]).toEqual(['tasting.rank', { taster: olga, guest: true, paper: true, by: 'host', flight: 1, wines: 3, via: 'rest' }]);
        expect(String(req.user.id)).toBe(String(HOST));
        expect(resource).toMatchObject({ type: 'tasting' });
        expect(JSON.stringify([resource, detail])).not.toContain('Olga');
      });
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

    test('in a semi-blind tasting each taster brings a bottle to, "which wine" is typed in for them too, and counts', async () => {
      const { id } = await table({ mode: 'semi_blind', guessFields: [{ field: 'wine', points: 10 }] });
      const olga = await addOnPaper(id, 'Olga');
      const { lineup } = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      const { Bravo } = await lettersOf(id);
      const picked = lineup.find((row) => row.wine.name === 'Bravo').id;
      expect((await typeIn(id, Bravo, olga, { guess: { wine: picked } })).body.entry.guess.wine).toBe(picked);
      expect(glassOf(await viewOf(id, HOST), Bravo).paper[0].guess.wine).toBe(picked);
      await api('POST', `/${id}/reveal`, HOST, { letters: [Bravo] });
      expect((await viewOf(id, ANNA)).leaderboard).toEqual([{ taster: olga, points: 10, of: 10 }]);
    });
  });

  describe('what the evening adds up to at a mixed table', () => {
    const scoreAll = async (send, scores) => { for (const [letter, score] of Object.entries(scores)) await send(letter, { score }); };

    test('tasters on paper count like anyone in the winner, the palates and the best value, and nothing says who brought a wine', async () => {
      const { id, guestKey } = await table({ showPrices: true, currency: 'SEK', wines: [{ name: 'Alfa' }, { name: 'Delta' }] });
      const olga = await addOnPaper(id, 'Olga');
      for (const [name, price] of [['Bravo', 100], ['Charlie', 900]]) {
        const wine = String((await wineIn(id, name))._id);
        const send = name === 'Bravo' ? (body) => api('PATCH', `/${id}/my-wines/${wine}`, ANNA, body) : (body) => guestApi('PATCH', `/${id}/my-wines/${wine}`, guestKey, body);
        await send({ answer: { price } });
      }
      await api('POST', `/${id}/start`, HOST);
      const at = await lettersOf(id);
      await scoreAll((letter, body) => api('PUT', `/${id}/entries/${letter}`, ANNA, body), { [at.Alfa]: 80, [at.Bravo]: 95, [at.Charlie]: 90, [at.Delta]: 70 });
      await scoreAll((letter, body) => guestApi('PUT', `/${id}/entries/${letter}`, guestKey, body), { [at.Alfa]: 99, [at.Bravo]: 90, [at.Charlie]: 91, [at.Delta]: 60 });
      await scoreAll((letter, body) => typeIn(id, letter, olga, body), { [at.Alfa]: 81, [at.Bravo]: 95, [at.Charlie]: 89, [at.Delta]: 70 });
      await api('POST', `/${id}/reveal`, HOST, { all: true });

      const { stats, tasters } = await viewOf(id, ANNA);
      // Without Olga two would have judged both: too few to make a winner clear.
      expect(stats.winner).toEqual({ first: at.Bravo, second: at.Charlie, forFirst: 2, forSecond: 1, undecided: 0, clear: true });
      expect(stats.palates.mine.closest).toMatchObject({ taster: olga, wines: 4 });
      expect(stats.palates.closestPair).toMatchObject({ b: olga });
      expect(stats.value.map((row) => [row.letter, row.price])).toEqual([[at.Bravo, 100], [at.Charlie, 900]]);
      const text = JSON.stringify(stats);
      expect(text).not.toMatch(/brought|Hanna|Anna|Carla/);
      // The palates name tasters by their rows; of the bottles' bringers nothing else says a word.
      const { palates, ...ofTheWines } = stats;
      for (const { id: row } of tasters) expect(JSON.stringify(ofTheWines)).not.toContain(row);
    });

    test('flights that were each ranked have no winner between them, the sheets included', async () => {
      const id = await newTasting({ mode: 'open', method: 'rank', wines: [{ name: 'Alfa' }, { name: 'Bravo' }, { name: 'Charlie', flight: 2 }, { name: 'Delta', flight: 2 }] });
      const [olga, per] = [await addOnPaper(id, 'Olga'), await addOnPaper(id, 'Per')];
      await api('POST', `/${id}/start`, HOST);
      for (const one of [olga, per]) await typeInOrder(id, one, ['A', 'B']);
      await rank(id, HOST, ['A', 'B']);
      // The second flight is known from a sheet alone.
      await typeInOrder(id, olga, ['D', 'C'], 2);
      await api('POST', `/${id}/close`, HOST);
      const { stats, glasses } = await viewOf(id, HOST);
      expect(stats.winner).toBeNull();
      expect(glasses.map((g) => g.result.rank)).toEqual([1, 2, 2, 1]);
    });
  });

  describe('a closed verdict', () => {
    test('of a ranked tasting stays as it was closed: a bottle somebody brought won it, and its bringer, the guests and the sheets are gone', async () => {
      const { id, guestKey } = await table({ method: 'rank' });
      const [olga, per] = [await addOnPaper(id, 'Olga'), await addOnPaper(id, 'Per')];
      await api('POST', `/${id}/start`, HOST);
      const { Alfa, Bravo, Charlie } = await lettersOf(id);
      await rank(id, HOST, [Alfa, Bravo, Charlie]);
      await rank(id, ANNA, [Bravo, Alfa, Charlie]);
      await guestApi('PUT', `/${id}/ranking`, guestKey, { flight: 1, order: [Bravo, Alfa, Charlie] });
      for (const one of [olga, per]) await typeInOrder(id, one, [Bravo, Alfa, Charlie]);
      await api('POST', `/${id}/close`, HOST);
      const verdict = { first: Bravo, second: Alfa, forFirst: 4, forSecond: 1, undecided: 0, clear: true };
      const before = await viewOf(id, HOST);
      expect(before.stats.winner).toEqual(verdict);
      expect(glassOf(before, Bravo).broughtBy).toBe('Anna');

      await api('DELETE', `/${id}/me`, ANNA);
      expect(await require('./tastingRetentionJob').runTastingRetention({ now: Date.now() + (GUEST_RETENTION_DAYS + 1) * DAY })).toMatchObject({ guests: 3 });
      const after = await viewOf(id, HOST);
      // Counted again, the host alone would have made the other one first.
      expect(after.counts.tasters).toBe(1);
      expect(after.stats.winner).toEqual(verdict);
      expect(after.glasses.map((g) => g.result.average)).toEqual(before.glasses.map((g) => g.result.average));
      expect(glassOf(after, Bravo)).toMatchObject({ broughtBy: null, result: { average: 1.2, count: 5, rank: 1 } });
    });
  });

  describe('the best value of a closed evening', () => {
    /** Closed with the prices shown, everything scored 90: Anna's Bravo (50) was the best buy, then Ben's Charlie (100) and the host's Delta (300). */
    const closedEvening = async () => {
      const id = await newTasting({ mode: 'blind', bring: true, showPrices: true, currency: 'SEK', wines: [{ name: 'Delta' }] });
      const code = await openLink(id);
      for (const member of [ANNA, BEN]) await api('POST', '/join', member, { code });
      const says = async (as, name, price) => api('PATCH', `/${id}/my-wines/${(await wineIn(id, name))._id}`, as, { answer: { price } });
      await bring(id, ANNA, [{ name: 'Bravo' }]);
      await bring(id, BEN, [{ name: 'Charlie' }]);
      for (const [as, name, price] of [[ANNA, 'Bravo', 50], [BEN, 'Charlie', 100], [HOST, 'Delta', 300]]) await says(as, name, price);
      await api('POST', `/${id}/start`, HOST);
      const at = await lettersOf(id);
      for (const letter of Object.values(at)) await api('PUT', `/${id}/entries/${letter}`, HOST, { score: 90 });
      await api('POST', `/${id}/close`, HOST);
      return { id, at };
    };
    const valueOf = async (id) => (await viewOf(id, HOST)).stats.value?.map((row) => row.letter) ?? null;

    test('is not another wine once the one who brought the best has erased their account: then there is none to name', async () => {
      const { eraseMemberFromTastings } = require('./tastingErasure');
      const { id, at } = await closedEvening();
      expect(await valueOf(id)).toEqual([at.Bravo, at.Charlie, at.Delta]);
      await eraseMemberFromTastings(ANNA);
      expect(await valueOf(id)).toBeNull();
      // What was frozen is the glass, not what it cost.
      expect(JSON.stringify(await stored(id))).not.toMatch(/"price":50\b/);
    });

    test('is still the same wine when somebody else\'s price has gone', async () => {
      const { eraseMemberFromTastings } = require('./tastingErasure');
      const { id, at } = await closedEvening();
      await eraseMemberFromTastings(BEN);
      expect(await valueOf(id)).toEqual([at.Bravo, at.Delta]);
    });
  });

  describe('what is kept, exported and left of all of it', () => {
    /** Everything at once: ranked, semi-blind, each brings a bottle, "which wine" guessed, the prices shown, Olga on paper. */
    const everything = async () => {
      const seated = await table({ method: 'rank', mode: 'semi_blind', guessFields: [{ field: 'wine', points: 10 }], showPrices: true, currency: 'SEK' });
      const { id, guestKey } = seated;
      const bravo = String((await wineIn(id, 'Bravo'))._id);
      await api('PATCH', `/${id}/my-wines/${bravo}`, ANNA, { answer: { price: 450.25 } });
      const olga = await addOnPaper(id, 'Olga');
      const { lineup } = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      const at = await lettersOf(id);
      const pick = (name) => lineup.find((row) => row.wine.name === name).id;
      const order = [at.Bravo, at.Charlie, at.Alfa];
      await rank(id, HOST, order);
      await api('PUT', `/${id}/entries/${at.Bravo}`, HOST, { note: 'host\'s own words', guess: { wine: pick('Charlie') } });
      await rank(id, ANNA, order);
      await guestApi('PUT', `/${id}/ranking`, guestKey, { flight: 1, order });
      await typeInOrder(id, olga, order);
      await typeIn(id, at.Bravo, olga, { note: 'Olga\'s own words', guess: { wine: pick('Bravo') } });
      return { ...seated, olga, at };
    };
    const tastingExportRow = (...args) => require('./tastingErasure').tastingExportRow(...args);

    test('the export has the member\'s own part of each, says what the screen does and nothing more, before the reveal and after', async () => {
      const { id, at } = await everything();
      const host = tastingExportRow(await stored(id), String(HOST));
      expect(host).toMatchObject({
        bring: true, method: 'rank', showPrices: true, currency: 'SEK', keyHolder: 'bringers',
        lineup: [{ wine: { name: 'Alfa' } }, { wine: { name: 'Bravo' } }, { wine: { name: 'Charlie' } }],
        myWines: [{ letter: at.Alfa, wine: { name: 'Alfa' } }],
      });
      expect(host.flight.map((row) => row.wine && row.wine.name)).toEqual(['Alfa', null, null]);
      expect(host.myEntries.find((e) => e.letter === at.Bravo)).toMatchObject({ rank: 1, score: null, note: 'host\'s own words', guess: { wine: { name: 'Charlie' } } });
      // Not whose a bottle is, not what it cost, not who tastes on paper or what they wrote.
      expect(JSON.stringify(host)).not.toMatch(/Anna|Carla|Olga|450\.25|paper|brought/i);

      await api('POST', `/${id}/reveal`, HOST, { all: true });
      const doc = await stored(id);
      const after = tastingExportRow(doc, String(HOST));
      expect(after.glasses.find((g) => g.letter === at.Bravo)).toMatchObject({ wine: { name: 'Bravo' }, answer: { price: 450.25, currency: 'SEK' } });
      expect(JSON.stringify(after)).not.toMatch(/Anna|Carla|Olga|paper|brought/i);
      const anna = tastingExportRow(doc, String(ANNA));
      expect(anna).toMatchObject({ bring: true, method: 'rank', myWines: [{ letter: at.Bravo, answer: { price: 450.25 } }] });
      expect(anna).not.toHaveProperty('lineup');
      expect(JSON.stringify(anna)).not.toMatch(/own words|Hanna|Carla|Olga|paper|brought/i);
    });

    test('30 days after the close the taster on paper goes with the guests, ranks, note and guess, and a guest\'s bottle is nobody\'s', async () => {
      const { id, at } = await everything();
      await api('POST', `/${id}/close`, HOST);
      const figures = (await viewOf(id, HOST)).glasses.map((g) => g.result.average);
      expect(await require('./tastingRetentionJob').runTastingRetention({ now: Date.now() + (GUEST_RETENTION_DAYS + 1) * DAY })).toMatchObject({ guests: 2 });
      const doc = await stored(id);
      expect(JSON.stringify(doc)).not.toMatch(/Olga|Carla/);
      expect(doc.entries.map((e) => String(e.taster)).filter((taster) => !doc.tasters.some((t) => String(t._id) === taster))).toEqual([]);
      const view = await viewOf(id, HOST);
      expect(view.glasses.map((g) => g.result.average)).toEqual(figures);
      expect([glassOf(view, at.Charlie).broughtBy, glassOf(view, at.Bravo).broughtBy]).toEqual([null, 'Anna']);
    });

    test('a host who erases their account leaves the member who takes over the sheets to type in, the switch as it was, and no price of their own', async () => {
      const { eraseMemberFromTastings } = require('./tastingErasure');
      const { id, olga, at } = await everything();
      await Tasting.updateOne({ _id: id, 'wines.label.name': 'Alfa' }, { $set: { 'wines.$.answer.price': 777, 'wines.$.answer.currency': 'SEK' } });
      await eraseMemberFromTastings(HOST);
      const anna = await viewOf(id, ANNA);
      expect(anna).toMatchObject({ me: { role: 'host' }, keyHolder: 'bringers', bring: true, method: 'rank', showPrices: true });
      expect(glassOf(anna, at.Bravo).paper).toEqual([expect.objectContaining({ taster: olga, rank: 1 })]);
      expect((await api('PUT', `/${id}/ranking?for=${olga}`, ANNA, { flight: 1, order: [at.Alfa, at.Bravo, at.Charlie] })).status).toBe(200);
      expect(await wineIn(id, 'Alfa')).toMatchObject({ broughtBy: null, addedBy: null, answer: { price: null, currency: null } });
      expect(JSON.stringify(await stored(id))).not.toMatch(/host's own words/);
    });
  });
});
