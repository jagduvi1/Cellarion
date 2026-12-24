/**
 * What the host does to a tasting (services/tastingOps), through the member
 * router against a REAL MongoDB: the caps, the refusals a stale screen gets,
 * two settings saved at once, a reveal by flight, the close that tells the
 * members, and what a registry merge does to a flight.
 *
 * WHY THIS TEST EXISTS:
 * Every change here is one guarded update, and its guard has to name what the
 * check before it read. Whether it does only shows when another write lands
 * between the two, on a stored document; the suite puts one there
 * (`beforeNextWrite`) and reads what is stored afterwards.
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
const { LIMITS } = require('../config/tastings');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_ops');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingOps.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('what the host does to a tasting (real MongoDB)', () => {
  const {
    oid, api, HOST, ANNA, BEN, CHABLIS, newTasting, openLink, settle, sentNotifications, beforeNextWrite, clearTastings,
  } = suite;

  let Tasting;

  beforeAll(async () => {
    await suite.start();
    ({ Tasting } = suite.models);
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);

  /** Tastings of `host`'s written straight into the collection, in `status`. */
  const seedTastings = (count, host, status, tasters = []) => Tasting.insertMany(Array.from({ length: count }, (_, i) => ({
    host, name: `Seeded ${status} ${i}`, status, tasters: [{ user: host, role: 'host', state: 'joined', joinedAt: new Date() }, ...tasters],
  })));
  const typedWines = (count) => Array.from({ length: count }, (_, i) => ({ name: `Wine ${i + 1}` }));

  describe('the caps', () => {
    test('a tasting holds at most forty wines, at its creation and after', async () => {
      const tooMany = { status: 400, body: { code: 'tasting_wines_full', max: LIMITS.wines } };
      expect(await api('POST', '', HOST, { name: 'Too long', wines: typedWines(LIMITS.wines + 1) })).toMatchObject(tooMany);
      const full = await api('POST', '', HOST, { name: 'As long as it gets', wines: typedWines(LIMITS.wines) });
      expect(full.status).toBe(201);
      expect(await api('POST', `/${full.body.tasting.id}/wines`, HOST, { wines: [{ name: 'One more' }] })).toMatchObject(tooMany);
      expect((await Tasting.findById(full.body.tasting.id).lean()).wines).toHaveLength(LIMITS.wines);
    });

    test('a host keeps at most 25 tastings that are not closed, and is told to close one', async () => {
      await seedTastings(LIMITS.openPerHost - 1, HOST, 'planned');
      expect((await api('POST', '', HOST, { name: 'The twenty-fifth' })).status).toBe(201);
      expect(await api('POST', '', HOST, { name: 'One too many' })).toMatchObject({
        status: 400, body: { code: 'tasting_too_many_open', max: LIMITS.openPerHost },
      });
      // Somebody else's count is their own.
      expect((await api('POST', '', ANNA, { name: 'Anna\'s' })).status).toBe(201);
    });

    test('a host keeps at most 500 tastings in all, and is told that closing one does not help', async () => {
      await seedTastings(LIMITS.perHost, HOST, 'closed');
      const res = await api('POST', '', HOST, { name: 'One too many' });
      expect(res).toMatchObject({ status: 400, body: { code: 'tasting_too_many_hosted', max: LIMITS.perHost } });
      expect(res.body.error).toBe('You host 500 tastings, the most there can be. Delete one you no longer need first.');
      expect(await Tasting.countDocuments({ host: HOST })).toBe(LIMITS.perHost);
    });

    test('a tasting with no wine does not start', async () => {
      const { id } = (await api('POST', '', HOST, { name: 'Nothing to pour' })).body.tasting;
      expect(await api('POST', `/${id}/start`, HOST)).toMatchObject({ status: 400, body: { code: 'tasting_no_wines' } });
      expect((await Tasting.findById(id).lean()).status).toBe('planned');
    });

    test('a list that does not hold all of a member\'s tastings says so', async () => {
      await seedTastings(LIMITS.listed + 1, ANNA, 'closed', [{ user: BEN, role: 'taster', state: 'joined', joinedAt: new Date() }]);
      const bens = (await api('GET', '', BEN)).body;
      expect(bens.tastings).toHaveLength(LIMITS.listed);
      expect(bens.truncated).toBe(true);
      await newTasting();
      expect((await api('GET', '', HOST)).body).toMatchObject({ truncated: false, tastings: [{ name: 'Friday flight' }] });
    });
  });

  describe('a screen that is out of date', () => {
    test('a wine that is no longer in the flight: the answer says the tasting changed, not that it is gone', async () => {
      const id = await newTasting();
      const stale = { status: 409, body: { code: 'tasting_changed' } };
      expect(await api('DELETE', `/${id}/wines/${oid()}`, HOST)).toMatchObject(stale);
      expect(await api('PATCH', `/${id}/wines/${oid()}`, HOST, { answer: { vintage: '2016' } })).toMatchObject(stale);
      expect(await api('DELETE', `/${id}/wines/not-an-id`, HOST)).toMatchObject(stale);
      // The tasting itself missing is still that.
      expect(await api('DELETE', `/${oid()}/wines/${oid()}`, HOST)).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
    });

    test('a wine that cannot be taken out says why: somebody scored it, or it was revealed in the same moment', async () => {
      const id = await newTasting({ mode: 'open' });
      const { flight } = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      const wineAt = (letter) => flight.find((row) => row.letter === letter).id;
      await api('PUT', `/${id}/entries/A`, HOST, { score: 85 });
      expect(await api('DELETE', `/${id}/wines/${wineAt('A')}`, HOST)).toMatchObject({ status: 400, body: { code: 'tasting_wine_scored' } });

      // B is hidden and unscored when the host taps; a reveal lands before the write does.
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/reveal`, HOST, { letters: ['B'] }));
      expect(await api('DELETE', `/${id}/wines/${wineAt('B')}`, HOST)).toMatchObject({ status: 409, body: { code: 'tasting_wine_revealed' } });
      // And C is scored between the tap and the write.
      beforeNextWrite('findOneAndUpdate', () => api('PUT', `/${id}/entries/C`, HOST, { score: 70 }));
      expect(await api('DELETE', `/${id}/wines/${wineAt('C')}`, HOST)).toMatchObject({ status: 400, body: { code: 'tasting_wine_scored' } });
      expect((await Tasting.findById(id).lean()).wines).toHaveLength(3);
    });

    test('a flight put in order from a screen that is behind: the answer says the tasting changed; what is no order at all is a wrong value', async () => {
      const id = await newTasting();
      const ids = (await Tasting.findById(id).lean()).wines.map((w) => String(w._id));
      const order = (list) => list.map((wineId) => ({ id: wineId }));
      const stale = { status: 409, body: { code: 'tasting_changed' } };
      // One wine short of the flight as it is now, and one the flight no longer holds.
      expect(await api('PUT', `/${id}/wines`, HOST, { order: order(ids.slice(1)) })).toMatchObject(stale);
      expect(await api('PUT', `/${id}/wines`, HOST, { order: order([...ids.slice(1), String(oid())]) })).toMatchObject(stale);
      for (const wrong of ['A', [{ id: 'nope' }], order([ids[0], ids[0], ids[1]])]) {
        expect([wrong, (await api('PUT', `/${id}/wines`, HOST, { order: wrong })).status]).toEqual([wrong, 400]);
      }
      expect((await Tasting.findById(id).lean()).wines.map((w) => String(w._id))).toEqual(ids);
      // The whole flight, turned round, lands.
      expect((await api('PUT', `/${id}/wines`, HOST, { order: order(ids.slice().reverse()) })).status).toBe(200);
      expect((await Tasting.findById(id).lean()).wines.map((w) => String(w._id))).toEqual(ids.slice().reverse());
    });
  });

  describe('two settings saved at once', () => {
    test('a mode that leaves semi-blind and a "which wine" guess checked against the old mode cannot both land', async () => {
      const id = await newTasting({ mode: 'semi_blind', guessFields: ['grape'] });
      // The guess fields were read as fitting a semi-blind tasting; the mode changes before they are written.
      beforeNextWrite('findOneAndUpdate', () => api('PATCH', `/${id}`, HOST, { mode: 'blind' }));
      expect(await api('PATCH', `/${id}`, HOST, { guessFields: ['wine', 'grape'] })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      const stored = await Tasting.findById(id).lean();
      expect([stored.mode, stored.guessFields.map((f) => f.field)]).toEqual(['blind', ['grape']]);
    });

    test('a key holder checked against a double-blind tasting does not land on one that has just stopped being it', async () => {
      const id = await newTasting({ mode: 'double_blind' });
      beforeNextWrite('findOneAndUpdate', () => api('PATCH', `/${id}`, HOST, { mode: 'blind' }));
      expect(await api('PATCH', `/${id}`, HOST, { keyHolder: 'split' })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(await Tasting.findById(id).lean()).toMatchObject({ mode: 'blind', keyHolder: 'host' });
    });

    test('settings that were not checked against one another both land', async () => {
      const id = await newTasting({ mode: 'semi_blind', guessFields: ['wine'] });
      beforeNextWrite('findOneAndUpdate', () => api('PATCH', `/${id}`, HOST, { place: 'At home' }));
      expect((await api('PATCH', `/${id}`, HOST, { guessFields: ['wine', 'grape'] })).status).toBe(200);
      beforeNextWrite('findOneAndUpdate', () => api('PATCH', `/${id}`, HOST, { guessFields: ['wine'] }));
      expect((await api('PATCH', `/${id}`, HOST, { name: 'Renamed' })).status).toBe(200);
      const stored = await Tasting.findById(id).lean();
      expect([stored.name, stored.place, stored.guessFields.map((f) => f.field)]).toEqual(['Renamed', 'At home', ['wine']]);
    });
  });

  describe('the helper of a double-blind tasting', () => {
    const rolesIn = async (id) => (await Tasting.findById(id).lean()).tasters.map((t) => t.role);
    const withHelper = async () => {
      const id = await newTasting({ mode: 'double_blind' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      const anna = (await api('GET', `/${id}`, HOST)).body.tasting.tasters.find((t) => t.name.startsWith('Anna'));
      await api('PUT', `/${id}/helper`, HOST, { tasterId: anna.id });
      expect(await rolesIn(id)).toEqual(['host', 'helper']);
      return id;
    };

    test('is one of the tasters again once a setting leaves nothing to help with, in the same step', async () => {
      for (const setting of [{ bring: true }, { mode: 'blind' }, { mode: 'open' }]) {
        const id = await withHelper();
        const { body } = await api('PATCH', `/${id}`, HOST, setting);
        expect([setting, body.tasting.tasters.map((t) => t.role)]).toEqual([setting, ['host', 'taster']]);
        expect(await rolesIn(id)).toEqual(['host', 'taster']);
      }
    });

    test('stays the helper through every setting that still needs one', async () => {
      const id = await withHelper();
      for (const setting of [{ keyHolder: 'split' }, { mode: 'double_blind', name: 'Renamed' }, { guessFields: ['grape'] }]) await api('PATCH', `/${id}`, HOST, setting);
      expect(await rolesIn(id)).toEqual(['host', 'helper']);
    });
  });

  describe('the currency a price is guessed in', () => {
    const PRICE = [{ field: 'price', points: 10 }];

    test('is fixed at the start where the price is guessed: points already judged stay as they were', async () => {
      const id = await newTasting({ guessFields: PRICE, currency: 'SEK' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      // Before the start it is the host's to change.
      expect((await api('PATCH', `/${id}`, HOST, { currency: 'EUR' })).status).toBe(200);
      expect((await api('PATCH', `/${id}`, HOST, { currency: 'SEK' })).status).toBe(200);
      const started = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      const letter = started.flight.find((row) => row.wine.name === 'Barolo Cannubi').letter;
      await api('PUT', `/${id}/entries/${letter}`, ANNA, { guess: { price: 600 } });

      const notNow = { status: 409, body: { code: 'tasting_not_planned' } };
      expect(await api('PATCH', `/${id}`, HOST, { currency: 'EUR' })).toMatchObject(notNow);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect(await api('PATCH', `/${id}`, HOST, { currency: 'EUR' })).toMatchObject(notNow);
      expect(await api('PATCH', `/${id}`, HOST, { currency: null })).toMatchObject(notNow);
      const anna = (await api('GET', `/${id}`, ANNA)).body.tasting;
      expect(anna.currency).toBe('SEK');
      expect(anna.leaderboard).toEqual([{ taster: anna.me.tasterId, points: 10, of: 10 }]);
      // The currency it has, sent along with something else, is no change to the rules.
      expect((await api('PATCH', `/${id}`, HOST, { currency: 'sek', place: 'At home' })).body.tasting).toMatchObject({ currency: 'SEK', place: 'At home' });
    });

    test('is not part of the rules where no price is guessed, and can change while the tasting runs', async () => {
      const id = await newTasting({ mode: 'open', guessFields: [{ field: 'grape', points: 10 }], currency: 'SEK' });
      await api('POST', `/${id}/start`, HOST);
      expect((await api('PATCH', `/${id}`, HOST, { currency: 'EUR' })).body.tasting.currency).toBe('EUR');
    });

    test('a tasting that asks for the price does not start before it says in which currency', async () => {
      const id = await newTasting({ guessFields: PRICE });
      const needed = await api('POST', `/${id}/start`, HOST);
      expect(needed).toMatchObject({ status: 400, body: { code: 'tasting_currency_needed' } });
      expect(needed.body.error).toBe('Say which currency the prices are in before you start: the price is one of the things guessed.');
      expect((await Tasting.findById(id).lean()).status).toBe('planned');
      await api('PATCH', `/${id}`, HOST, { currency: 'sek' });
      expect((await api('POST', `/${id}/start`, HOST)).body.tasting).toMatchObject({ status: 'running', currency: 'SEK' });
      // Without a price to guess no currency is asked for.
      const scoresOnly = await newTasting({ mode: 'open' });
      expect((await api('POST', `/${scoresOnly}/start`, HOST)).body.tasting.status).toBe('running');
    });

    test('a change of currency read before the start does not land once the tasting has started', async () => {
      const id = await newTasting({ guessFields: PRICE, currency: 'SEK' });
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/start`, HOST));
      expect(await api('PATCH', `/${id}`, HOST, { currency: 'EUR' })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(await Tasting.findById(id).lean()).toMatchObject({ status: 'running', currency: 'SEK' });
    });
  });

  describe('revealing', () => {
    test('a flight at a time: its wines are named, the next flight stays hidden', async () => {
      const id = await newTasting({
        mode: 'blind', revealStep: 'flight',
        wines: [{ name: 'First A', flight: 1 }, { name: 'First B', flight: 1 }, { name: 'Second A', flight: 2 }],
      });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      await api('POST', `/${id}/start`, HOST);

      // A flight sent as null names none: it is not read as the first.
      expect((await api('POST', `/${id}/reveal`, HOST, { flight: null })).status).toBe(400);
      expect((await Tasting.findById(id).lean()).wines.every((w) => !w.revealedAt)).toBe(true);

      const first = await api('POST', `/${id}/reveal`, HOST, { flight: 1 });
      expect(first.body.complete).toBe(false);
      expect([...first.body.revealed].sort()).toEqual(['A', 'B']);
      const anna = (await api('GET', `/${id}`, ANNA)).body.tasting;
      expect(anna.glasses.map((g) => [g.letter, g.flight, g.revealed, g.wine && g.wine.name.slice(0, 5)])).toEqual([
        ['A', 1, true, 'First'], ['B', 1, true, 'First'], ['C', 2, false, null],
      ]);
      expect(JSON.stringify(anna)).not.toContain('Second A');
      // Nothing is left in it, and a flight there is none of is no flight.
      expect((await api('POST', `/${id}/reveal`, HOST, { flight: 1 })).body).toMatchObject({ revealed: [], complete: false });
      expect((await api('POST', `/${id}/reveal`, HOST, { flight: 0 })).status).toBe(400);

      const second = await api('POST', `/${id}/reveal`, HOST, { flight: 2 });
      expect(second.body).toMatchObject({ revealed: ['C'], complete: true, tasting: { status: 'revealed' } });
    });

    /** What every write of a tasting leaves behind, as another request would find it the moment it has landed. */
    const afterEachWrite = async (run, look) => {
      const real = Tasting.findOneAndUpdate;
      const spy = jest.spyOn(Tasting, 'findOneAndUpdate').mockImplementation((...args) => {
        const query = real.apply(Tasting, args);
        const pending = { lean() { query.lean(); return pending; }, then: (resolve, reject) => query.exec().then(async (doc) => { await look(); return doc; }).then(resolve, reject) };
        return pending;
      });
      try { return await run(); } finally { spy.mockRestore(); }
    };

    test.each([
      ['reveals it', (id) => api('POST', `/${id}/reveal`, HOST, { all: true })],
      ['takes it out', async (id) => {
        const { flight } = (await api('GET', `/${id}`, HOST)).body.tasting;
        await api('POST', `/${id}/reveal`, HOST, { letters: ['A', 'B'] });
        return api('DELETE', `/${id}/wines/${flight.find((row) => row.letter === 'C').id}`, HOST);
      }],
    ])('the last hidden wine and the end of the evening are one write, so nobody comes in between and reads the whole table: the host %s', async (_, ends) => {
      const id = await newTasting({ mode: 'blind', seats: 2 });
      const code = await openLink(id);
      await api('POST', '/join', ANNA, { code });
      await api('POST', '/join', BEN, { code });
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, ANNA, { score: 90, note: 'quince' });
      const found = [];
      const res = await afterEachWrite(() => ends(id), async () => {
        const { status, wines, tasters } = await Tasting.findById(id).lean();
        found.push([status, wines.filter((wine) => !wine.revealedAt).length === 0, tasters.some((row) => row.state === 'waiting')]);
      });
      expect(res).toMatchObject({ status: 200, body: { complete: true, tasting: { status: 'revealed', counts: { waiting: 0 } } } });
      expect(found.filter(([status, nothingHidden, waits]) => nothingHidden && (status === 'running' || waits))).toEqual([]);
      expect(found[found.length - 1]).toEqual(['revealed', true, false]);
      expect(await api('POST', '/join', BEN, { code })).toMatchObject({ status: 404, body: { code: 'tasting_join_closed' } });
      await settle();
    });

    test('a wine that comes in the very moment the last one is revealed is still hidden, and the evening goes on', async () => {
      const id = await newTasting({ mode: 'blind' });
      await api('POST', `/${id}/start`, HOST);
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/wines`, HOST, { wines: [{ name: 'Late' }] }));
      expect((await api('POST', `/${id}/reveal`, HOST, { all: true })).body).toMatchObject({ complete: false, tasting: { status: 'running' } });
      expect(waylaid.used).toBe(true);
      expect((await Tasting.findById(id).lean()).wines.map((wine) => Boolean(wine.revealedAt))).toEqual([true, true, true, false]);
    });

    test('letters that are no letters are refused, not an error of the server', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', `/${id}/start`, HOST);
      for (const letters of [[{ toString: 1 }], [7], [['A']]]) {
        expect([letters, (await api('POST', `/${id}/reveal`, HOST, { letters })).status]).toEqual([letters, 400]);
      }
      expect(await api('POST', `/${id}/reveal`, HOST, { letters: ['Q'] })).toMatchObject({ status: 404, body: { code: 'tasting_no_such_glass', letter: 'Q' } });
      expect((await Tasting.findById(id).lean()).wines.every((w) => !w.revealedAt)).toBe(true);
    });

    test('a vintage that cannot be turned into text is refused, on a wine and on its answer', async () => {
      const id = await newTasting();
      const { flight } = (await api('GET', `/${id}`, HOST)).body.tasting;
      const broken = { toString: 1 };
      expect((await api('POST', `/${id}/wines`, HOST, { wines: [{ name: 'Typed', vintage: broken }] })).status).toBe(400);
      expect((await api('POST', `/${id}/wines`, HOST, { wines: [{ wineId: String(CHABLIS), vintage: [2020] }] })).status).toBe(400);
      expect((await api('PATCH', `/${id}/wines/${flight[0].id}`, HOST, { answer: { vintage: broken } })).status).toBe(400);
      expect((await api('PATCH', `/${id}/wines/${flight[0].id}`, HOST, { answer: { price: broken } })).status).toBe(400);
      expect((await Tasting.findById(id).lean()).wines).toHaveLength(3);
      // A year sent as a number is still a year.
      expect((await api('POST', `/${id}/wines`, HOST, { wines: [{ name: 'Typed', vintage: 2019 }] })).body.added).toBe(1);
    });
  });

  describe('closing', () => {
    test('a running tasting closed with wines still hidden tells the members the results are in; one already revealed has told them', async () => {
      const id = await newTasting({ mode: 'blind' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      await api('POST', `/${id}/start`, HOST);
      await api('POST', `/${id}/reveal`, HOST, { letters: ['A'] });
      await settle();
      expect(require('./notifications').createNotifications).not.toHaveBeenCalled();

      expect((await api('POST', `/${id}/close`, HOST)).body.tasting.status).toBe('closed');
      const told = await sentNotifications();
      expect(told.map((n) => [String(n.userId), n.type, n.link])).toEqual([[String(ANNA), 'tasting_results', `/tastings/${id}`]]);

      jest.clearAllMocks();
      const other = await newTasting({ mode: 'blind' });
      await api('POST', '/join', ANNA, { code: await openLink(other) });
      await api('POST', `/${other}/start`, HOST);
      await api('POST', `/${other}/reveal`, HOST, { all: true });
      await sentNotifications();
      jest.clearAllMocks();
      await api('POST', `/${other}/close`, HOST);
      await settle();
      expect(require('./notifications').createNotifications).not.toHaveBeenCalled();
    });

    test('one that does not land has done nothing: the tasting runs on, nobody is told, and the next one does all of it', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, ANNA, { score: 90 });
      await settle();
      jest.clearAllMocks();
      const before = await Tasting.findById(id).lean();

      const away = jest.spyOn(Tasting, 'findOneAndUpdate').mockImplementation(() => { throw new Error('the database is away'); });
      expect((await api('POST', `/${id}/close`, HOST)).status).toBe(500);
      away.mockRestore();
      expect(await Tasting.findById(id).lean()).toEqual(before);
      await settle();
      const { logAudit } = require('./audit');
      const closings = () => logAudit.mock.calls.filter((c) => c[1] === 'tasting.close');
      expect([require('./notifications').createNotifications.mock.calls, closings()]).toEqual([[], []]);

      expect(await api('POST', `/${id}/close`, HOST)).toMatchObject({ status: 200, body: { tasting: { status: 'closed' } } });
      expect((await sentNotifications()).map((n) => [String(n.userId), n.type])).toEqual([[String(ANNA), 'tasting_results']]);
      expect(closings()).toHaveLength(1);
      expect((await Tasting.findById(id).lean()).wines.map((w) => w.result.average)).toEqual([90, null, null]);
    });

    test('what is entered or marked in the very moment of the closing is in its figures, or was refused: never entered and not counted', async () => {
      for (const [what, meanwhile, expected] of [
        ['a score', (id) => api('PUT', `/${id}/entries/A`, ANNA, { score: 80 }), { average: 85, count: 2, rank: 1 }],
        // This one moves nothing on anybody else's screen, so the version alone would not tell.
        ['a score that is corrected', (id) => api('PUT', `/${id}/entries/A`, HOST, { score: 70 }), { average: 70, count: 1, rank: 1 }],
        ['a mark', (id) => api('PATCH', `/${id}/glasses/A`, HOST, { faulty: true }), { average: 90, count: 1, rank: null }],
      ]) {
        const id = await newTasting({ mode: 'open' });
        await api('POST', '/join', ANNA, { code: await openLink(id) });
        await api('POST', `/${id}/start`, HOST);
        await api('PUT', `/${id}/entries/A`, HOST, { score: 90 });
        const before = (await Tasting.findById(id).lean()).version;
        let there;
        const waylaid = beforeNextWrite('findOneAndUpdate', async () => { there = await meanwhile(id); });
        expect([what, (await api('POST', `/${id}/close`, HOST)).status, waylaid.used, there.status]).toEqual([what, 200, true, 200]);
        const closed = await Tasting.findById(id).lean();
        expect([what, closed.wines[0].result]).toEqual([what, expect.objectContaining(expected)]);
        expect(closed.version).toBeGreaterThan(before);
      }
    });

    test('the former host cannot close it any more in the moment their account passes it on, and two closings at once are one', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      await api('POST', `/${id}/start`, HOST);
      const handedOn = beforeNextWrite('findOneAndUpdate', () => Tasting.updateOne({ _id: id }, { $set: { host: ANNA, 'tasters.0.role': 'taster', 'tasters.1.role': 'host' }, $inc: { version: 1 } }));
      expect(await api('POST', `/${id}/close`, HOST)).toMatchObject({ status: 403, body: { code: 'tasting_host_only' } });
      expect([handedOn.used, (await Tasting.findById(id).lean()).status]).toEqual([true, 'running']);

      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/close`, ANNA));
      expect(await api('POST', `/${id}/close`, ANNA)).toMatchObject({ status: 409, body: { code: 'tasting_closed' } });
      const { logAudit } = require('./audit');
      expect(logAudit.mock.calls.filter((c) => c[1] === 'tasting.close')).toHaveLength(1);
    });
  });

  describe('an assistant at work on a running tasting', () => {
    const run = async (name, user, args) => {
      require('../mcp/tools/tastings');
      const ctx = { user: { id: String(user) }, req: { user: { id: String(user) }, headers: {} }, scopes: ['read', 'write'] };
      return JSON.parse((await require('../mcp/registry').allTools().find((t) => t.name === name).handler(args, ctx)).content[0].text);
    };

    test('swaps the last hidden wine, which was corked, and the evening goes on; without a replacement it asks before it ends it', async () => {
      const id = await newTasting({ mode: 'open', wines: typedWines(2) });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      const { flight } = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      const corked = flight.find((row) => row.letter === 'B').id;
      await api('POST', `/${id}/reveal`, HOST, { letters: ['A'] });
      const asked = await run('update_tasting', HOST, { tasting_id: id, remove_wine_entry_ids: [corked] });
      expect(asked.error.message).toMatch(/last hidden wine.*confirm:true/);

      const swapped = await run('update_tasting', HOST, { tasting_id: id, remove_wine_entry_ids: [corked], add_wines: [{ name: 'The other bottle' }] });
      expect(swapped.data).toMatchObject({ status: 'running', applied: { wines_added: { added: 1 }, wines_removed: 1 } });
      expect(swapped.data.glasses.map((g) => [g.letter, g.revealed])).toEqual([['A', true], ['C', false]]);
      // Nobody was told that the results are in.
      await settle();
      expect(require('./notifications').createNotifications).not.toHaveBeenCalled();
    });

    test('moves a bottle to another flight by taking it out and putting it in again in one call, and nothing is lost', async () => {
      const id = await newTasting();
      const barolo = (await Tasting.findById(id).lean()).wines.find((w) => w.bottle);
      const moved = await run('update_tasting', HOST, { tasting_id: id, remove_wine_entry_ids: [String(barolo._id)], add_wines: [{ bottle_id: String(barolo.bottle), flight: 2 }] });
      expect(moved.data.applied).toEqual({ wines_removed: 1, wines_added: { added: 1 } });
      const { wines } = await Tasting.findById(id).lean();
      expect(wines).toHaveLength(3);
      expect(wines.filter((w) => w.bottle).map((w) => [String(w.bottle), w.flight])).toEqual([[String(barolo.bottle), 2]]);
    });

    test('swaps a wine in a tasting that is full', async () => {
      const id = await newTasting({ mode: 'open', wines: typedWines(LIMITS.wines) });
      const [first] = (await Tasting.findById(id).lean()).wines;
      const swapped = await run('update_tasting', HOST, { tasting_id: id, remove_wine_entry_ids: [String(first._id)], add_wines: [{ name: 'The other bottle' }] });
      expect(swapped.data.applied).toEqual({ wines_removed: 1, wines_added: { added: 1 } });
      const { wines } = await Tasting.findById(id).lean();
      expect([wines.length, wines.at(-1).label.name]).toEqual([LIMITS.wines, 'The other bottle']);
    });

    test('a bottle it was not asked to confirm does not become a late one by a start that gets in between', async () => {
      const id = await newTasting({ mode: 'blind', bring: true, wines: typedWines(1) });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/start`, HOST));
      expect((await run('bring_wine', ANNA, { tasting_id: id, add: [{ name: 'Not meant to stay' }] })).error).toMatchObject({ code: 'conflict' });
      expect(waylaid.used).toBe(true);
      expect((await Tasting.findById(id).lean()).wines).toHaveLength(1);
    });
  });

  describe('a wine merged into another in the registry', () => {
    test('takes the other\'s place in every flight it is in, and the label the flight was given stays', async () => {
      const { reassignWineRefs } = require('./wineMergeOps');
      // A duplicate nobody holds a bottle of, and the wine it is merged into.
      const [DUPLICATE, KEEPER] = [oid(), oid()];
      await mongoose.connection.collection('winedefinitions').insertOne({ _id: DUPLICATE, name: 'Chablis Clos', producer: 'Dauvissat', type: 'white' });
      const id = await newTasting({
        wines: [{ wineId: String(DUPLICATE), vintage: '2019' }, { wineId: String(CHABLIS) }, { wineId: String(DUPLICATE), vintage: '2020' }, { name: 'Typed' }],
      });
      const untouched = await newTasting();
      const before = await Tasting.findById(id).lean();
      const elsewhere = await Tasting.findById(untouched).lean();

      await reassignWineRefs(DUPLICATE, KEEPER);

      const after = await Tasting.findById(id).lean();
      expect(after.wines.map((w) => [w.label.name, w.label.vintage, String(w.wineDefinition)])).toEqual([
        ['Chablis Clos', '2019', String(KEEPER)], ['Chablis Les Clos', '', String(CHABLIS)], ['Chablis Clos', '2020', String(KEEPER)], ['Typed', '', 'null'],
      ]);
      expect(after.wines.map((w) => [String(w._id), w.pick])).toEqual(before.wines.map((w) => [String(w._id), w.pick]));
      expect((await Tasting.findById(untouched).lean()).wines).toEqual(elsewhere.wines);
    });
  });
});
