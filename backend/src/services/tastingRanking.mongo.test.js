/**
 * Ranking instead of scores (services/tastingRanking), through both routers
 * and the MCP tools against a REAL MongoDB: a flight ranked by several
 * tasters, the orders that are refused, the reveal by whole flights, the
 * figures at the end and what "save my notes" writes.
 *
 * WHY THIS TEST EXISTS:
 * A ranking is one update of many entries: it makes the ones that are not
 * there, keeps the notes of the ones that are, and must land whole or not at
 * all while the host reveals and adds wines. That is the database's work (an
 * aggregation pipeline behind a guard), and only a database can show it.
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

const suite = tastingSuite('cellarion_contract_tastings_ranking');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingRanking.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('a tasting whose wines are ranked (real MongoDB)', () => {
  const {
    api, guestApi, HOST, ANNA, BEN, OUTSIDER, newTasting, newBottle, openLink, joinGuest, beforeNextWrite, clearTastings,
  } = suite;

  let Tasting; let Bottle; let JournalEntry; let audit;

  beforeAll(async () => {
    await suite.start();
    ({ Tasting, Bottle, JournalEntry } = suite.models);
    audit = require('./audit');
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);

  // Open, so that the letters follow the flight's order: A, B, C in the first flight, D and E in the second.
  const THREE = [{ name: 'Alfa' }, { name: 'Bravo' }, { name: 'Charlie' }];
  const TWO_FLIGHTS = [...THREE.map((w) => ({ ...w, flight: 1 })), { name: 'Delta', flight: 2 }, { name: 'Echo', flight: 2 }];
  /** A running tasting that is ranked, with Anna and a guest at the table. */
  const table = async (settings = {}) => {
    const id = await newTasting({ mode: 'open', method: 'rank', wines: THREE, ...settings });
    const code = await openLink(id);
    await api('POST', '/join', ANNA, { code });
    const { guestKey } = await joinGuest(code, 'Carla');
    await api('POST', `/${id}/start`, HOST);
    return { id, code, guestKey };
  };
  const rank = (id, as, order, flight = 1) => api('PUT', `/${id}/ranking`, as, { flight, order });
  const viewOf = async (id, as) => (await api('GET', `/${id}`, as)).body.tasting;
  const ranksOf = (view) => Object.fromEntries(view.glasses.map((g) => [g.letter, g.my ? g.my.rank : null]));
  const placesOf = (view) => Object.fromEntries(view.glasses.filter((g) => g.revealed).map((g) => [g.letter, g.result.rank]));
  const entriesOf = async (id) => (await Tasting.findById(id).lean()).entries;

  describe('ranking a flight', () => {
    test('several tasters rank it, and the reveal gives each wine its average rank: the lowest comes first', async () => {
      const { id, guestKey } = await table();
      expect((await rank(id, HOST, ['A', 'B', 'C'])).body).toMatchObject({ ranking: { flight: 1, order: ['A', 'B', 'C'] } });
      // However the letters are typed.
      expect((await rank(id, ANNA, ['b', ' a ', 'C'])).body).toMatchObject({ ranking: { flight: 1, order: ['B', 'A', 'C'] } });
      const guests = await guestApi('PUT', `/${id}/ranking`, guestKey, { flight: 1, order: ['A', 'C', 'B'] });
      expect(guests).toMatchObject({ status: 200, body: { ranking: { flight: 1, order: ['A', 'C', 'B'] }, version: expect.any(Number) } });
      expect(ranksOf(await viewOf(id, ANNA))).toEqual({ A: 2, B: 1, C: 3 });

      const revealed = await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect(revealed.body).toMatchObject({ complete: true, tasting: { status: 'revealed', method: 'rank' } });
      const view = await viewOf(id, ANNA);
      const [a, b, c] = view.glasses;
      expect(a.result).toEqual({ average: 1.33, count: 3, spread: 0.47, low: 1, high: 2, rank: 1, mostDivisive: false, myDelta: 0.67 });
      expect(b.result).toMatchObject({ average: 2, count: 3, low: 1, high: 3, rank: 2, mostDivisive: true, myDelta: -1 });
      expect(c.result).toMatchObject({ average: 2.67, rank: 3 });
      expect(a.scores.map((s) => [s.rank, s.score]).sort()).toEqual([[1, null], [1, null], [2, null]]);
    });

    test('until the reveal the host reads who has ranked and nobody reads where, also when the order changes', async () => {
      const { id } = await table({ mode: 'blind' });
      const before = (await viewOf(id, HOST)).version;
      await rank(id, ANNA, ['C', 'A', 'B']);
      const host = await viewOf(id, HOST);
      expect(host.version).toBe(before + 1);
      const anna = host.tasters.find((t) => t.name === 'Anna').id;
      expect(host.glasses.map((g) => g.scoredBy)).toEqual([[anna], [anna], [anna]]);
      expect(ranksOf(host)).toEqual({ A: null, B: null, C: null });

      // She changes her mind. The others' screens are told that something moved, and find nothing in it: not where she put a wine.
      await rank(id, ANNA, ['A', 'C', 'B']);
      const again = await viewOf(id, HOST);
      expect({ ...again, version: host.version }).toEqual(host);
      // The answer to a ranking names letters and nothing else of the flight.
      expect((await rank(id, ANNA, ['C', 'B', 'A'])).body).toEqual({ ranking: { flight: 1, order: ['C', 'B', 'A'] }, version: before + 3 });
      const hers = await viewOf(id, ANNA);
      expect(JSON.stringify(hers)).not.toMatch(/Alfa|Bravo|Charlie|scoredBy/);
    });

    test('an order given on another screen reaches the one that is open, which would else send the old one back', async () => {
      const { id } = await table({ guessFields: ['vintage'] });
      // Her phone shows the order it sent; her laptop, or her assistant, gives another.
      const sent = (await rank(id, ANNA, ['A', 'B', 'C'])).body;
      await rank(id, ANNA, ['C', 'B', 'A']);
      const poll = (await api('GET', `/${id}?v=${sent.version}`, ANNA)).body;
      expect(poll).not.toHaveProperty('unchanged');
      expect(ranksOf(poll.tasting)).toEqual({ A: 3, B: 2, C: 1 });
      // The order she has already is no change to tell anybody of.
      expect((await rank(id, ANNA, ['C', 'B', 'A'])).body.version).toBe(poll.tasting.version);

      // And so does a first one, where she was done with every glass already: she had guessed at each.
      for (const letter of ['A', 'B', 'C']) await api('PUT', `/${id}/entries/${letter}`, HOST, { guess: { vintage: 2016 } });
      const { version } = await viewOf(id, HOST);
      await rank(id, HOST, ['B', 'A', 'C']);
      expect(ranksOf((await api('GET', `/${id}?v=${version}`, HOST)).body.tasting)).toEqual({ A: 2, B: 1, C: 3 });
    });

    test('a new order replaces the old one, on one entry a glass, also when two devices send at once', async () => {
      const { id } = await table();
      await Promise.all([rank(id, ANNA, ['A', 'B', 'C']), rank(id, ANNA, ['C', 'B', 'A'])]);
      expect(await entriesOf(id)).toHaveLength(3);
      await rank(id, ANNA, ['B', 'C', 'A']);
      const entries = await entriesOf(id);
      expect(entries).toHaveLength(3);
      expect(entries.map((e) => e.rank).sort()).toEqual([1, 2, 3]);
      expect(ranksOf(await viewOf(id, ANNA))).toEqual({ A: 3, B: 1, C: 2 });
      // Nothing else is made up beside the rank.
      expect(entries.every((e) => e.score === null && e.normalized === null && e.note === '' && e.guess === null)).toBe(true);
    });

    test('notes and guesses are kept through a ranking, and a ranking through a note', async () => {
      const { id } = await table({ guessFields: ['vintage'] });
      await api('PUT', `/${id}/entries/A`, ANNA, { note: 'tar', guess: { vintage: 2016 } });
      await rank(id, ANNA, ['C', 'A', 'B']);
      const saved = await api('PUT', `/${id}/entries/B`, ANNA, { note: 'closed' });
      expect(saved.body.entry).toMatchObject({ letter: 'B', note: 'closed', rank: 3, score: null });
      // The note goes again: the wine is still ranked, so its entry stays.
      expect((await api('PUT', `/${id}/entries/B`, ANNA, { note: '' })).body.entry).toMatchObject({ note: '', rank: 3 });
      const view = await viewOf(id, ANNA);
      expect(view.glasses.map((g) => [g.letter, g.my.rank, g.my.note, g.my.guess && g.my.guess.vintage])).toEqual([
        ['A', 2, 'tar', '2016'], ['B', 3, '', null], ['C', 1, '', null],
      ]);
    });

    test('an empty order clears the ranking: what was only ranked is gone, a note stays', async () => {
      const { id } = await table();
      await api('PUT', `/${id}/entries/A`, ANNA, { note: 'tar' });
      await rank(id, HOST, ['A', 'B', 'C']);
      await rank(id, ANNA, ['C', 'A', 'B']);
      expect((await rank(id, ANNA, [])).body).toMatchObject({ ranking: { flight: 1, order: [] } });
      expect(ranksOf(await viewOf(id, ANNA))).toEqual({ A: null, B: null, C: null });
      const entries = await entriesOf(id);
      expect(entries.filter((e) => e.note === 'tar')).toMatchObject([{ rank: null }]);
      // The host's three, and Anna's note.
      expect(entries).toHaveLength(4);
      expect(ranksOf(await viewOf(id, HOST))).toEqual({ A: 1, B: 2, C: 3 });
    });

    test('a note taken away while the wine is being ranked does not take the rank along', async () => {
      const { id } = await table();
      await api('PUT', `/${id}/entries/A`, ANNA, { note: 'tar' });
      // Read as an entry that holds nothing but the note; ranked from another device before it is removed.
      beforeNextWrite('findOneAndUpdate', () => rank(id, ANNA, ['A', 'B', 'C']));
      expect(await api('PUT', `/${id}/entries/A`, ANNA, { note: '' })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(ranksOf(await viewOf(id, ANNA))).toEqual({ A: 1, B: 2, C: 3 });
      expect((await api('PUT', `/${id}/entries/A`, ANNA, { note: '' })).body.entry).toMatchObject({ note: '', rank: 1 });
    });

    test('a note taken away while the ranking is cleared leaves nothing behind that would hold the wine in the flight', async () => {
      const { id } = await table();
      await api('PUT', `/${id}/entries/A`, ANNA, { note: 'tar' });
      await rank(id, ANNA, ['A', 'B', 'C']);
      const clearNote = () => api('PUT', `/${id}/entries/A`, ANNA, { note: '' });
      // Her phone reads a wine that is ranked; her laptop clears the ranking before the phone writes.
      const waylaid = beforeNextWrite('findOneAndUpdate', () => rank(id, ANNA, []));
      expect(await clearNote()).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(waylaid.used).toBe(true);
      expect(await entriesOf(id)).toMatchObject([{ note: 'tar', rank: null }]);
      // The phone sends it again, and the entry goes.
      expect((await clearNote()).body).toMatchObject({ entry: null });
      expect(await entriesOf(id)).toEqual([]);

      // The same where the laptop took the note away as well: nothing is put back.
      await api('PUT', `/${id}/entries/A`, ANNA, { note: 'tar' });
      await rank(id, ANNA, ['A', 'B', 'C']);
      beforeNextWrite('findOneAndUpdate', async () => { await clearNote(); await rank(id, ANNA, []); });
      await clearNote();
      expect(await entriesOf(id)).toEqual([]);
      const wineId = (await viewOf(id, HOST)).flight[0].id;
      expect((await api('DELETE', `/${id}/wines/${wineId}`, HOST)).status).toBe(200);
    });
  });

  test('an order that comes or goes within the millisecond of the entry it meets is not missed when the note is taken away', async () => {
    const { id } = await table();
    const [wine] = (await Tasting.findById(id).lean()).wines.filter((w) => w.letter === 'A');
    const annas = (e) => String(e.wine) === String(wine._id) && e.note === 'tar';
    // As saveRanking leaves it, with the time the entry had already.
    const ranked = (rank) => () => Tasting.updateOne({ _id: id }, { $set: { 'entries.$[e].rank': rank } }, { arrayFilters: [{ 'e.wine': wine._id, 'e.note': 'tar' }] });
    await api('PUT', `/${id}/entries/A`, ANNA, { note: 'tar' });
    beforeNextWrite('findOneAndUpdate', ranked(1));
    expect(await api('PUT', `/${id}/entries/A`, ANNA, { note: '' })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
    expect((await entriesOf(id)).filter(annas)).toMatchObject([{ rank: 1 }]);
    beforeNextWrite('findOneAndUpdate', ranked(null));
    expect(await api('PUT', `/${id}/entries/A`, ANNA, { note: '' })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
    expect((await entriesOf(id)).filter(annas)).toMatchObject([{ rank: null }]);
    // And a note written while an order is given is kept beside its rank.
    beforeNextWrite('findOneAndUpdate', () => rank(id, ANNA, ['B', 'A', 'C']));
    expect((await api('PUT', `/${id}/entries/A`, ANNA, { note: 'tar, roses' })).body.entry).toMatchObject({ note: 'tar, roses', rank: 2 });
  });

  describe('an order that is refused', () => {
    test('one that leaves a wine out, names one twice, or one that is not in the flight: nothing of it is saved', async () => {
      const { id } = await table({ wines: TWO_FLIGHTS });
      const refused = [
        [['A', 'B'], 409, 'tasting_changed'],
        [['A', 'B', 'Q'], 404, 'tasting_no_such_glass'],
        [['A', 'B', 'B'], 400, undefined],
        [['A', 'B', 'D'], 400, undefined],
        [['A', 'B', 'C', 'D'], 400, undefined],
        [['A', 7, 'C'], 400, undefined],
        ['ABC', 400, undefined],
        [undefined, 400, undefined],
      ];
      for (const [order, status, code] of refused) {
        const res = await rank(id, ANNA, order);
        expect([order, res.status, res.body.code]).toEqual([order, status, code]);
      }
      for (const flight of [0, 11, '1', null, undefined]) {
        expect([flight, (await api('PUT', `/${id}/ranking`, ANNA, { flight, order: ['A', 'B', 'C'] })).status]).toEqual([flight, 400]);
      }
      expect(await entriesOf(id)).toEqual([]);
    });

    test('a score is refused where the wines are ranked, and a ranking where they are scored', async () => {
      const { id, guestKey } = await table({ ownScale: true });
      for (const fields of [{ score: 90 }, { score: 90, note: 'tar' }, { scale: '20' }]) {
        expect([fields, (await api('PUT', `/${id}/entries/A`, ANNA, fields)).status]).toEqual([fields, 400]);
        expect((await guestApi('PUT', `/${id}/entries/A`, guestKey, fields)).status).toBe(400);
      }
      expect(await entriesOf(id)).toEqual([]);
      // The scale of a ranked tasting is nobody's to choose, so a note remembers none.
      await api('PUT', `/${id}/entries/A`, ANNA, { note: 'tar' });
      expect((await Tasting.findById(id).lean()).tasters.map((t) => t.scale)).toEqual([null, null, null]);

      const scored = await newTasting({ mode: 'open', wines: THREE });
      await api('POST', `/${scored}/start`, HOST);
      expect((await rank(scored, HOST, ['A', 'B', 'C'])).status).toBe(400);
      expect(await entriesOf(scored)).toEqual([]);
    });

    test('nobody ranks before the start, before accepting, or from outside', async () => {
      const id = await newTasting({ mode: 'open', method: 'rank', wines: THREE });
      expect(await rank(id, HOST, ['A', 'B', 'C'])).toMatchObject({ status: 409, body: { code: 'tasting_not_running' } });
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] });
      await api('POST', `/${id}/start`, HOST);
      expect(await rank(id, BEN, ['A', 'B', 'C'])).toMatchObject({ status: 409, body: { code: 'tasting_not_joined' } });
      expect(await rank(id, OUTSIDER, ['A', 'B', 'C'])).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
      expect(await entriesOf(id)).toEqual([]);
    });
  });

  describe('while the host is at work', () => {
    test('a reveal locks the ranks of its flight, not those of the next', async () => {
      const { id } = await table({ wines: TWO_FLIGHTS });
      await rank(id, ANNA, ['A', 'B', 'C']);
      await api('POST', `/${id}/reveal`, HOST, { flight: 1 });
      for (const order of [['C', 'B', 'A'], []]) {
        expect(await rank(id, ANNA, order)).toMatchObject({ status: 409, body: { code: 'tasting_wine_revealed' } });
      }
      expect(ranksOf(await viewOf(id, ANNA))).toMatchObject({ A: 1, B: 2, C: 3 });
      expect((await rank(id, ANNA, ['E', 'D'], 2)).status).toBe(200);
      await api('POST', `/${id}/close`, HOST);
      expect(await rank(id, ANNA, ['D', 'E'], 2)).toMatchObject({ status: 409, body: { code: 'tasting_closed' } });
    });

    test('a ranking that was read before the reveal does not land after it', async () => {
      const { id } = await table({ wines: TWO_FLIGHTS });
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/reveal`, HOST, { flight: 1 }));
      expect(await rank(id, ANNA, ['A', 'B', 'C'])).toMatchObject({ status: 409, body: { code: 'tasting_wine_revealed' } });
      expect(waylaid.used).toBe(true);
      expect(await entriesOf(id)).toEqual([]);
    });

    test('a bottle that joins the flight in the same moment: the order that leaves it out does not land', async () => {
      const { id } = await table();
      await rank(id, ANNA, ['A', 'B', 'C']);
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/wines`, HOST, { wines: [{ name: 'Late' }] }));
      expect(await rank(id, ANNA, ['C', 'B', 'A'])).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      // What she had ranked stands, and the late one waits for its place.
      expect(ranksOf(await viewOf(id, ANNA))).toEqual({ A: 1, B: 2, C: 3, D: null });
      expect((await rank(id, ANNA, ['C', 'D', 'B', 'A'])).status).toBe(200);
      expect(ranksOf(await viewOf(id, ANNA))).toEqual({ A: 4, B: 3, C: 1, D: 2 });
    });

    test('a wine somebody ranked stays in the flight, as one that was scored does', async () => {
      const { id } = await table();
      await rank(id, ANNA, ['A', 'B', 'C']);
      const { flight } = await viewOf(id, HOST);
      expect(await api('DELETE', `/${id}/wines/${flight[1].id}`, HOST)).toMatchObject({ status: 400, body: { code: 'tasting_wine_scored' } });
    });

    test('a refusal does not speak of scores where nobody gives any: a wine that is ranked, one that is revealed, and what a bottle is', async () => {
      const { id } = await table({ wines: TWO_FLIGHTS });
      await rank(id, ANNA, ['A', 'B', 'C']);
      const [a, , , d] = (await viewOf(id, HOST)).flight.map((row) => row.id);
      const refusals = [await api('DELETE', `/${id}/wines/${a}`, HOST)];
      await api('POST', `/${id}/reveal`, HOST, { flight: 1 });
      refusals.push(
        await rank(id, ANNA, ['C', 'B', 'A']), await api('PUT', `/${id}/entries/A`, ANNA, { note: 'tar' }),
        await api('PATCH', `/${id}/wines/${a}`, HOST, { answer: { vintage: '2015' } }), await api('DELETE', `/${id}/wines/${a}`, HOST),
      );
      await api('PUT', `/${id}/entries/D`, ANNA, { note: 'only a note' });
      refusals.push(await api('DELETE', `/${id}/wines/${d}`, HOST));
      expect(refusals.map((res) => res.body.code)).toEqual(['tasting_wine_scored', ...Array(4).fill('tasting_wine_revealed'), 'tasting_wine_scored']);
      for (const { body } of refusals) expect(body.error).not.toMatch(/scor/i);
    });
  });

  describe('revealing goes by whole flights', () => {
    test('some wines of a flight are not revealed without the others, and "next" is the next flight', async () => {
      const { id } = await table({ wines: TWO_FLIGHTS });
      for (const letters of [['A'], ['A', 'B'], ['A', 'B', 'C', 'D']]) {
        const res = await api('POST', `/${id}/reveal`, HOST, { letters });
        expect([letters, res.status]).toEqual([letters, 400]);
      }
      expect((await Tasting.findById(id).lean()).wines.every((w) => !w.revealedAt)).toBe(true);

      const first = await api('POST', `/${id}/reveal`, HOST, { next: true });
      expect(first.body).toMatchObject({ revealed: ['A', 'B', 'C'], complete: false, tasting: { status: 'running' } });
      // Named letter by letter, a whole flight is a whole flight.
      const second = await api('POST', `/${id}/reveal`, HOST, { letters: ['E', 'D'] });
      expect(second.body).toMatchObject({ complete: true, tasting: { status: 'revealed' } });
    });

    test('a place is a place in the flight: each flight has its own first', async () => {
      const { id } = await table({ wines: TWO_FLIGHTS });
      await rank(id, ANNA, ['C', 'A', 'B']);
      await rank(id, ANNA, ['E', 'D'], 2);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect(placesOf(await viewOf(id, ANNA))).toEqual({ C: 1, A: 2, B: 3, E: 1, D: 2 });
    });

    test('a bottle that joins the flight in the moment of its reveal is not left behind in it', async () => {
      const { id } = await table();
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/wines`, HOST, { wines: [{ name: 'Late' }] }));
      expect(await api('POST', `/${id}/reveal`, HOST, { flight: 1 })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      const stored = await Tasting.findById(id).lean();
      expect(stored.wines.map((w) => Boolean(w.revealedAt))).toEqual([false, false, false, false]);
      expect((await api('POST', `/${id}/reveal`, HOST, { flight: 1 })).body).toMatchObject({ revealed: ['A', 'B', 'C', 'D'], complete: true });
    });

    test('a flight that is revealed takes no late bottle: there is nothing left to rank it against', async () => {
      const { id } = await table({ wines: TWO_FLIGHTS });
      await api('POST', `/${id}/reveal`, HOST, { flight: 1 });
      expect(await api('POST', `/${id}/wines`, HOST, { wines: [{ name: 'Late', flight: 1 }] })).toMatchObject({ status: 409, body: { code: 'tasting_flight_revealed' } });
      expect((await api('POST', `/${id}/wines`, HOST, { wines: [{ name: 'Late', flight: 2 }] })).body).toMatchObject({ added: 1 });
      expect((await api('POST', `/${id}/wines`, HOST, { wines: [{ name: 'Later', flight: 3 }] })).body).toMatchObject({ added: 1 });
      // And not either when the reveal gets in between.
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/reveal`, HOST, { flight: 2 }));
      expect(await api('POST', `/${id}/wines`, HOST, { wines: [{ name: 'Latest', flight: 2 }] })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect((await Tasting.findById(id).lean()).wines).toHaveLength(7);
    });
  });

  describe('the setting', () => {
    test('scored unless the host says otherwise, changed before the start and never after', async () => {
      const id = await newTasting({ mode: 'open' });
      expect((await viewOf(id, HOST)).method).toBe('score');
      expect((await api('PATCH', `/${id}`, HOST, { method: 'stars' })).status).toBe(400);
      expect((await api('PATCH', `/${id}`, HOST, { method: 'rank' })).body.tasting).toMatchObject({ method: 'rank', scale: '100' });
      await api('POST', `/${id}/start`, HOST);
      expect(await api('PATCH', `/${id}`, HOST, { method: 'score' })).toMatchObject({ status: 409, body: { code: 'tasting_not_planned' } });
      // The one it has is no change.
      expect((await api('PATCH', `/${id}`, HOST, { method: 'rank', place: 'At home' })).body.tasting).toMatchObject({ method: 'rank', place: 'At home' });
    });

    test('a ranked tasting is not one that is revealed after each wine', async () => {
      const id = await newTasting({ mode: 'open', revealStep: 'wine' });
      expect((await api('PATCH', `/${id}`, HOST, { method: 'rank', revealStep: 'wine' })).status).toBe(400);
      expect((await api('PATCH', `/${id}`, HOST, { method: 'rank' })).body.tasting).toMatchObject({ method: 'rank', revealStep: 'flight' });
      expect((await api('PATCH', `/${id}`, HOST, { revealStep: 'wine' })).status).toBe(400);
      expect((await api('POST', '', HOST, { name: 'x', method: 'rank', revealStep: 'wine' })).status).toBe(400);
      // Two screens at once: neither passes against what the other is changing.
      const other = await newTasting({ mode: 'open' });
      beforeNextWrite('findOneAndUpdate', () => api('PATCH', `/${other}`, HOST, { method: 'rank' }));
      expect(await api('PATCH', `/${other}`, HOST, { revealStep: 'wine' })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(await Tasting.findById(other).lean()).toMatchObject({ method: 'rank', revealStep: 'end' });
      // And the other way round.
      const third = await newTasting({ mode: 'open' });
      beforeNextWrite('findOneAndUpdate', () => api('PATCH', `/${third}`, HOST, { revealStep: 'wine' }));
      expect(await api('PATCH', `/${third}`, HOST, { method: 'rank' })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(await Tasting.findById(third).lean()).toMatchObject({ method: 'score', revealStep: 'wine' });
    });
  });

  describe('after the evening', () => {
    test('closing freezes the average ranks and the places: they stay when a guest takes their ranks along', async () => {
      const { id, guestKey } = await table();
      await rank(id, HOST, ['A', 'B', 'C']);
      await rank(id, ANNA, ['B', 'A', 'C']);
      await guestApi('PUT', `/${id}/ranking`, guestKey, { flight: 1, order: ['B', 'C', 'A'] });
      // Closed with the wines still hidden: the close reveals them.
      const closed = (await api('POST', `/${id}/close`, HOST)).body.tasting;
      const figures = (view) => view.glasses.map((g) => [g.letter, g.result.average, g.result.count, g.result.low, g.result.high, g.result.rank]);
      expect(figures(closed)).toEqual([['A', 2, 3, 1, 3, 2], ['B', 1.33, 3, 1, 2, 1], ['C', 2.67, 3, 2, 3, 3]]);
      expect((await Tasting.findById(id).lean()).wines[1].result).toMatchObject({ average: 1.33, count: 3, rank: 1 });

      await guestApi('DELETE', `/${id}/me`, guestKey);
      const after = await viewOf(id, HOST);
      expect(after.glasses[0].scores).toHaveLength(2);
      expect(figures(after)).toEqual(figures(closed));
    });

    test('"save your notes" writes the rank of each wine among its flight, and rates no bottle', async () => {
      const bottle = await newBottle();
      const { id } = await table({ wines: [{ bottleId: String(bottle), flight: 1 }, ...TWO_FLIGHTS.slice(1)] });
      await rank(id, HOST, ['B', 'A', 'C']);
      await rank(id, HOST, ['E', 'D'], 2);
      await api('PUT', `/${id}/entries/A`, HOST, { note: 'tar, roses' });
      await api('POST', `/${id}/reveal`, HOST, { all: true });

      const saved = await api('POST', `/${id}/notes`, HOST, { save: true });
      expect(saved.body).toMatchObject({ saved: true, bottlesRated: 0 });
      const entry = await JournalEntry.findById(saved.body.journalEntries[0]).lean();
      expect(entry.pairings.map((p) => [p.wineName, p.notes])).toEqual([
        ['Brovia — Barolo Cannubi', '#2/3 — tar, roses'], ['Bravo', '#1/3'], ['Charlie', '#3/3'], ['Delta', '#2/2'], ['Echo', '#1/2'],
      ]);
      expect((await Bottle.findById(bottle).lean()).rating ?? null).toBeNull();

      // Marked as drunk with the note, and without a rating nobody gave.
      expect((await api('POST', `/${id}/bottles/A`, HOST, { drunk: true })).body).toMatchObject({ drunk: true });
      const drunk = await Bottle.findById(bottle).lean();
      expect(drunk).toMatchObject({ status: 'drank', consumedNote: 'tar, roses' });
      expect(drunk.consumedRating ?? null).toBeNull();
    });

    test('a wine ranked among three is written down as one of three, also when a fourth joined that the taster did not place', async () => {
      const { id } = await table();
      await rank(id, HOST, ['B', 'A', 'C']);
      await api('POST', `/${id}/wines`, HOST, { wines: [{ name: 'Late' }] });
      await rank(id, ANNA, ['D', 'A', 'B', 'C']);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      const linesOf = async (user) => {
        const { journalEntries } = (await api('POST', `/${id}/notes`, user, { save: true })).body;
        return (await JournalEntry.findById(journalEntries[0]).lean()).pairings.map((p) => [p.wineName, p.notes]);
      };
      expect(await linesOf(HOST)).toEqual([['Alfa', '#2/3'], ['Bravo', '#1/3'], ['Charlie', '#3/3']]);
      expect(await linesOf(ANNA)).toEqual([['Alfa', '#2/4'], ['Bravo', '#3/4'], ['Charlie', '#4/4'], ['Late', '#1/4']]);
    });

    test('a member\'s export has their own ranks, by letter', async () => {
      const { tastingExportRow } = require('./tastingErasure');
      const { id } = await table({ mode: 'blind' });
      await rank(id, HOST, ['A', 'B', 'C']);
      await rank(id, ANNA, ['C', 'A', 'B']);
      const row = tastingExportRow(await Tasting.findById(id).lean(), String(ANNA));
      expect(row.method).toBe('rank');
      expect(row.myEntries.map((e) => [e.letter, e.rank])).toEqual([['A', 2], ['B', 3], ['C', 1]]);
      expect(JSON.stringify(row)).not.toMatch(/Alfa|Bravo|Charlie/);
    });
  });

  test('a ranking is logged with the flight and never the order; a guest\'s without their address', async () => {
    const { id, guestKey } = await table();
    await rank(id, ANNA, ['C', 'A', 'B']);
    await guestApi('PUT', `/${id}/ranking`, guestKey, { flight: 1, order: ['A', 'B', 'C'] });
    // The same order again changes nothing, and is no action to log.
    await rank(id, ANNA, ['C', 'A', 'B']);
    const rows = audit.logAudit.mock.calls.filter((c) => c[1] === 'tasting.rank');
    expect(rows.map((c) => [String(c[2].id), c[2].type, c[3]])).toEqual([
      [id, 'tasting', { via: 'rest', taster: expect.any(String), flight: 1, wines: 3, guest: false }],
      [id, 'tasting', { via: 'guest', taster: expect.any(String), flight: 1, wines: 3, guest: true }],
    ]);
    expect(rows[1][0]).toEqual({ headers: {} });
  });

  test('an assistant ranks and reads as the app does: the same rules, the same tasting', async () => {
    require('../mcp/tools/tastings');
    const { allTools } = require('../mcp/registry');
    const run = async (name, user, args) => {
      const ctx = { user: { id: String(user) }, req: { user: { id: String(user) }, headers: {} }, scopes: ['read', 'write'] };
      return JSON.parse((await allTools().find((t) => t.name === name).handler(args, ctx)).content[0].text);
    };
    const { id } = await table({ wines: TWO_FLIGHTS });
    expect((await run('rank_wines', ANNA, { tasting_id: id, flight: 1, order: ['c', 'a', 'b'] })).data).toEqual({ tasting_id: id, flight: 1, order: ['C', 'A', 'B'] });
    const short = await run('rank_wines', ANNA, { tasting_id: id, flight: 1, order: ['C', 'A'] });
    expect(short.error).toMatchObject({ code: 'conflict', message: expect.stringMatching(/every glass of flight 1.*Nothing was saved/) });
    expect((await run('score_wine', ANNA, { tasting_id: id, letter: 'A', score: 90 })).error.code).toBe('invalid_input');
    expect((await run('score_wine', ANNA, { tasting_id: id, letter: 'A', note: 'tar' })).data).toEqual({ tasting_id: id, letter: 'A', rank: 2, note: 'tar' });

    const shown = (await run('get_tasting', ANNA, { tasting_id: id })).data;
    expect(shown.method).toBe('rank');
    expect(shown.glasses.map((g) => [g.letter, g.my_rank])).toEqual([['A', 2], ['B', 3], ['C', 1], ['D', null], ['E', null]]);
    expect(shown.glasses[0]).not.toHaveProperty('my_score');

    expect((await run('reveal_tasting', HOST, { tasting_id: id, letters: ['A'], confirm: true })).error.code).toBe('invalid_input');
    expect((await run('reveal_tasting', HOST, { tasting_id: id, next: true, confirm: true })).data.revealed).toEqual(['A', 'B', 'C']);
    const results = (await run('tasting_results', ANNA, { tasting_id: id })).data;
    expect(results.wines.map((w) => [w.letter, w.flight, w.wines_in_flight, w.rank, w.average, w.my_rank])).toEqual([['C', 1, 3, 1, 1, 1], ['A', 1, 3, 2, 2, 2], ['B', 1, 3, 3, 3, 3]]);
    expect(results.wines[1].scores).toEqual([{ taster: 'Anna', rank: 2, note: 'tar' }]);
    expect(results.not_revealed).toEqual(['D', 'E']);
  });
});
