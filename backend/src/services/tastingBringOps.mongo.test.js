/**
 * Each taster brings a bottle (services/tastingBringOps, and what the host,
 * leaving, erasure and the guests' purge do with a wine somebody brought),
 * through both routers against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * Here a wine is kept from the very person who runs the tasting. What a host
 * could learn by a refusal, by turning a setting off and on, or because the
 * bringer has left only shows across several requests on one stored document,
 * and so does whether a whole table can add its bottles at the same moment.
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
const audit = require('./audit');
const { tastingSuite } = require('../routes/tastings.mongo.fixtures');
const { LIMITS, GUEST_RETENTION_DAYS } = require('../config/tastings');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_bring');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingBringOps.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('each taster brings a bottle (real MongoDB)', () => {
  const {
    oid, api, guestApi, HOST, ANNA, BEN, CARL, BOTTLE, CHABLIS, NEBBIOLO,
    newTasting, newBottle, openLink, joinGuest, beforeNextWrite, clearTastings,
  } = suite;

  let Tasting; let Bottle;
  // Anna's own cellar, which the host may look into.
  const ANNAS_CELLAR = oid();

  beforeAll(async () => {
    await suite.start();
    ({ Tasting, Bottle } = suite.models);
    await mongoose.connection.collection('cellars').insertOne({
      _id: ANNAS_CELLAR, user: ANNA, name: 'Anna\'s', members: [{ user: HOST, role: 'viewer' }], deletedAt: null,
    });
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);

  const NO_WINES = { wines: [] };
  const RIOJA = { name: 'Gran Reserva', producer: 'Tondonia', vintage: '2011' };
  const annasBottle = (fields = {}) => newBottle({ user: ANNA, cellar: ANNAS_CELLAR, price: 4321, currency: 'SEK', ...fields });
  const stored = (id) => Tasting.findById(id).lean();
  const viewOf = async (id, as) => (await api('GET', `/${id}`, as)).body.tasting;
  const bring = (id, as, wines) => api('POST', `/${id}/my-wines`, as, { wines });
  const guestBrings = (id, guestKey, wines) => guestApi('POST', `/${id}/my-wines`, guestKey, { wines });

  /** A bring tasting of the host's with Anna, Ben and the guest Carla at the table. */
  const table = async (settings = {}) => {
    const id = await newTasting({ mode: 'blind', bring: true, ...NO_WINES, ...settings });
    const code = await openLink(id);
    await api('POST', '/join', ANNA, { code });
    await api('POST', '/join', BEN, { code });
    const { guestKey } = await joinGuest(code, 'Carla');
    return { id, code, guestKey };
  };
  /** The same with a bottle from the host, from Anna and from Carla in it. */
  const bottlesIn = async (settings = {}) => {
    const seated = await table(settings);
    const bottle = await annasBottle();
    await api('POST', `/${seated.id}/wines`, HOST, { wines: [{ wineId: String(CHABLIS), vintage: '2020' }] });
    await bring(seated.id, ANNA, [{ bottleId: String(bottle) }]);
    await guestBrings(seated.id, seated.guestKey, [RIOJA]);
    return { ...seated, bottle };
  };
  const seatOf = (tasting, name) => tasting.tasters.find((t) => (t.user ? String(t.user) === String(name) : t.guestName === name));

  describe('the setting', () => {
    test('takes the key from everyone, and gives it back to the mode when it is turned off', async () => {
      const made = await api('POST', '', HOST, { name: 'Bring one', mode: 'blind', bring: true });
      expect(made.body.tasting).toMatchObject({ bring: true, keyHolder: 'bringers' });
      const { id } = made.body.tasting;
      const set = async (settings) => (await api('PATCH', `/${id}`, HOST, settings)).body.tasting;
      expect(await set({ mode: 'double_blind' })).toMatchObject({ keyHolder: 'bringers' });
      expect(await set({ bring: false })).toMatchObject({ bring: false, keyHolder: 'helper' });
      expect(await set({ bring: true })).toMatchObject({ bring: true, keyHolder: 'bringers' });
      expect(await set({ mode: 'open' })).toMatchObject({ bring: true, keyHolder: 'host' });
      expect(await set({ mode: 'semi_blind' })).toMatchObject({ keyHolder: 'bringers' });
      expect(await set({ bring: false })).toMatchObject({ keyHolder: 'host' });
    });

    test('leaves no other key holder to choose, and is none to choose without it', async () => {
      for (const keyHolder of ['host', 'helper', 'split']) {
        expect([keyHolder, (await api('POST', '', HOST, { name: 'x', mode: 'double_blind', bring: true, keyHolder })).status]).toEqual([keyHolder, 400]);
      }
      expect((await api('POST', '', HOST, { name: 'x', mode: 'blind', keyHolder: 'bringers' })).status).toBe(400);
      expect((await api('POST', '', HOST, { name: 'x', bring: 'yes' })).status).toBe(400);
    });

    test('is fixed at the start, which needs no helper', async () => {
      const { id } = await bottlesIn({ mode: 'double_blind' });
      expect((await api('POST', `/${id}/start`, HOST)).body.tasting).toMatchObject({ status: 'running', keyHolder: 'bringers' });
      expect(await api('PATCH', `/${id}`, HOST, { bring: false })).toMatchObject({ status: 409, body: { code: 'tasting_not_planned' } });
      // Sent as it is beside something else, it is no change.
      expect((await api('PATCH', `/${id}`, HOST, { bring: true, place: 'At home' })).body.tasting.place).toBe('At home');
    });

    test('turned on, it makes the wines already there the host\'s own', async () => {
      const id = await newTasting();
      const on = (await api('PATCH', `/${id}`, HOST, { bring: true })).body.tasting;
      expect(on.flight.map((row) => row.wine.name)).toEqual(['Barolo Cannubi', 'Chablis Les Clos', 'Mystery Rioja']);
      const doc = await stored(id);
      expect(doc.wines.map((w) => String(w.broughtBy))).toEqual(Array(3).fill(String(seatOf(doc, HOST)._id)));
      await api('PATCH', `/${id}`, HOST, { bring: false });
      expect((await stored(id)).wines.map((w) => w.broughtBy)).toEqual([null, null, null]);
    });
  });

  describe('a member and a guest each bring one', () => {
    test('the host is told whose bottles are there and nothing of what they are, before and after the start', async () => {
      const { id, bottle, guestKey } = await bottlesIn();
      const doc = await stored(id);
      expect(doc.wines.map((w) => [w.label.name, String(w.broughtBy)])).toEqual([
        ['Chablis Les Clos', String(seatOf(doc, HOST)._id)], ['Barolo Cannubi', String(seatOf(doc, ANNA)._id)], ['Gran Reserva', String(seatOf(doc, 'Carla')._id)],
      ]);
      const secrets = ['Barolo', 'Brovia', 'Nebbiolo', 'Piedmont', '4321', 'Reserva', 'Tondonia', '2011', String(bottle), String(doc.wines[1].wineDefinition), doc.wines[1].pick, doc.wines[2].pick];
      const said = (answer) => secrets.filter((secret) => JSON.stringify(answer).includes(secret));

      const before = (await api('GET', `/${id}`, HOST)).body;
      expect(said(before)).toEqual([]);
      expect(before.tasting.flight.map((row) => [row.broughtBy, row.wine && row.wine.name])).toEqual([[undefined, 'Chablis Les Clos'], ['Anna', null], ['Carla', null]]);
      // Not in what a change answers with either: the flight put in another order.
      const turned = await api('PUT', `/${id}/wines`, HOST, { order: before.tasting.flight.map((row) => ({ id: row.id })).reverse() });
      expect(turned.status).toBe(200);
      expect(said(turned.body)).toEqual([]);
      const started = await api('POST', `/${id}/start`, HOST);
      expect(said(started.body)).toEqual([]);
      expect(started.body.tasting.flight.filter((row) => row.letter)).toHaveLength(1);
      expect(said((await api('GET', `/${id}`, BEN)).body)).toEqual([]);

      // Anna and Carla each know their own, with the letter to write on it.
      const dealt = await stored(id);
      const letterOf = (name) => dealt.wines.find((w) => w.label.name === name).letter;
      expect((await viewOf(id, ANNA)).myWines.map((w) => [w.wine.name, w.letter])).toEqual([['Barolo Cannubi', letterOf('Barolo Cannubi')]]);
      const carla = (await guestApi('GET', `/${id}`, guestKey)).body.tasting;
      expect(carla.myWines.map((w) => [w.wine.name, w.letter])).toEqual([['Gran Reserva', letterOf('Gran Reserva')]]);
      expect(JSON.stringify(carla)).not.toMatch(/Barolo|Chablis/);
    });

    test('the reveal names who brought each wine, to everyone', async () => {
      const { id, guestKey } = await bottlesIn();
      await api('POST', `/${id}/start`, HOST);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      const broughtBy = (view) => Object.fromEntries(view.glasses.map((g) => [g.wine.name, g.broughtBy]));
      const expected = { 'Chablis Les Clos': 'Hanna Host', 'Barolo Cannubi': 'Anna', 'Gran Reserva': 'Carla' };
      expect(broughtBy(await viewOf(id, HOST))).toEqual(expected);
      expect(broughtBy(await viewOf(id, BEN))).toEqual(expected);
      expect(broughtBy((await guestApi('GET', `/${id}`, guestKey)).body.tasting)).toEqual(expected);
      // What Anna paid was not asked about, and is told to nobody but her.
      expect(JSON.stringify(await viewOf(id, HOST))).not.toContain('4321');
      expect((await viewOf(id, ANNA)).myWines[0].answer.price).toBe(4321);
    });

    test('a member brings what a host may add; a guest types the wine, and nothing else reaches the flight', async () => {
      const { id, guestKey } = await table();
      const mixed = await bring(id, ANNA, [{ wineId: String(CHABLIS), vintage: '2020' }, { name: 'Dad\'s <b>Rioja</b>' }, { bottleId: String(BOTTLE) }]);
      expect(mixed.body).toMatchObject({ added: 2, skipped: [{ index: 2, reason: 'not_found' }] });
      expect(mixed.body.tasting.myWines.map((w) => w.wine.name)).toEqual(['Chablis Les Clos', 'Dad\'s Rioja']);
      for (const wine of [{ bottleId: String(BOTTLE) }, { wineId: String(CHABLIS) }, { name: 'x', bottleId: String(BOTTLE) }, { name: ' ' }, null]) {
        expect([wine, (await guestBrings(id, guestKey, [wine])).status]).toEqual([wine, 400]);
      }
      expect((await guestBrings(id, guestKey, 'Rioja')).status).toBe(400);
      const typed = await guestBrings(id, guestKey, [RIOJA]);
      expect(typed.body.tasting.myWines).toEqual([expect.objectContaining({ wine: expect.objectContaining({ name: 'Gran Reserva', vintage: '2011', wineId: null }) })]);
      expect((await stored(id)).wines.map((w) => String(w.addedBy))).toEqual([String(ANNA), String(ANNA), 'null']);
    });

    test('only who is at the table brings one, and only where each taster does', async () => {
      const { id } = await table();
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(CARL)] });
      expect(await bring(id, CARL, [RIOJA])).toMatchObject({ status: 409, body: { code: 'tasting_not_joined' } });
      expect(await bring(id, suite.OUTSIDER, [RIOJA])).toMatchObject({ status: 404 });
      await api('PATCH', `/${id}`, HOST, { bring: false });
      expect(await bring(id, ANNA, [RIOJA])).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect((await stored(id)).wines).toHaveLength(0);
      const done = await bottlesIn();
      await api('POST', `/${done.id}/close`, HOST);
      expect(await bring(done.id, ANNA, [RIOJA])).toMatchObject({ status: 409, body: { code: 'tasting_closed' } });
    });

    test('the activity log says which seat brought one, without a guest\'s name, address or browser', async () => {
      const { id, guestKey } = await table();
      jest.clearAllMocks();
      const mine = (await guestBrings(id, guestKey, [RIOJA])).body.tasting.myWines[0].id;
      await guestApi('PATCH', `/${id}/my-wines/${mine}`, guestKey, { answer: { country: { name: 'Spain' } } });
      await guestApi('DELETE', `/${id}/my-wines/${mine}`, guestKey);
      const seat = String(seatOf(await stored(id), 'Carla')._id);
      expect(audit.logAudit.mock.calls.map(([req, action, , detail]) => [req, action, detail])).toEqual([
        [{ headers: {} }, 'tasting.wines.add', { wines: 1, taster: seat, guest: true, via: 'guest' }],
        [{ headers: {} }, 'tasting.wines.answer', { fields: ['country'], taster: seat, guest: true, via: 'guest' }],
        [{ headers: {} }, 'tasting.wines.remove', { taster: seat, guest: true, via: 'guest' }],
      ]);
    });
  });

  describe('the caps', () => {
    const tooMany = { status: 400, body: { code: 'tasting_my_wines_full', max: LIMITS.winesPerTaster } };

    test('a taster brings at most four wines, also from two devices at once', async () => {
      const { id } = await table();
      expect(await bring(id, ANNA, Array(5).fill(RIOJA))).toMatchObject(tooMany);
      expect((await bring(id, ANNA, Array(3).fill(RIOJA))).body.added).toBe(3);
      // Her phone has counted three when her tablet's bottle lands.
      const waylaid = beforeNextWrite('findOneAndUpdate', () => bring(id, ANNA, [{ name: 'From the tablet' }]));
      expect(await bring(id, ANNA, [{ name: 'From the phone' }])).toMatchObject(tooMany);
      expect(waylaid.used).toBe(true);
      expect((await stored(id)).wines).toHaveLength(LIMITS.winesPerTaster);
      // Ben's four are his own, and the host fills the flight as ever.
      expect((await bring(id, BEN, [RIOJA])).status).toBe(200);
      expect((await api('POST', `/${id}/wines`, HOST, { wines: Array(6).fill(RIOJA) })).body.added).toBe(6);
    });

    test('the tasting\'s own forty hold for what the tasters bring', async () => {
      const { id } = await table();
      await api('POST', `/${id}/wines`, HOST, { wines: Array(LIMITS.wines - 1).fill(RIOJA) });
      expect(await bring(id, ANNA, [RIOJA, RIOJA])).toMatchObject({ status: 400, body: { code: 'tasting_wines_full' } });
      expect((await bring(id, ANNA, [RIOJA])).body.added).toBe(1);
      expect(await bring(id, BEN, [RIOJA])).toMatchObject({ status: 400, body: { code: 'tasting_wines_full' } });
    });

    test('a table that adds its bottles in the same moment gets them all in, each once', async () => {
      const { id, guestKey } = await table();
      const answers = await Promise.all([bring(id, ANNA, [{ name: 'Anna\'s' }]), bring(id, BEN, [{ name: 'Ben\'s' }]), guestBrings(id, guestKey, [{ name: 'Carla\'s' }])]);
      expect(answers.map((res) => res.status)).toEqual([200, 200, 200]);
      expect((await stored(id)).wines.map((w) => w.label.name).sort()).toEqual(['Anna\'s', 'Ben\'s', 'Carla\'s']);
    });
  });

  describe('taking a bottle out', () => {
    test('its bringer may, before the start; nobody else\'s bottle is theirs to take', async () => {
      const { id, guestKey } = await bottlesIn();
      const [hosts, annas, carlas] = (await stored(id)).wines.map((w) => String(w._id));
      const changed = { status: 409, body: { code: 'tasting_changed' } };
      // Somebody else's gets the answer of one that is not there.
      expect(await api('DELETE', `/${id}/my-wines/${carlas}`, ANNA)).toMatchObject(changed);
      expect(await guestApi('DELETE', `/${id}/my-wines/${annas}`, guestKey)).toMatchObject(changed);
      expect(await api('DELETE', `/${id}/my-wines/${annas}`, HOST)).toMatchObject(changed);
      expect(await api('DELETE', `/${id}/my-wines/${oid()}`, ANNA)).toMatchObject(changed);
      const without = await api('DELETE', `/${id}/my-wines/${annas}`, ANNA);
      expect(without.body.tasting).toMatchObject({ myWines: [], counts: { wines: 2 } });
      // The host may take any bottle out of a flight that has not started.
      expect((await api('DELETE', `/${id}/wines/${carlas}`, HOST)).status).toBe(200);
      expect((await stored(id)).wines.map((w) => String(w._id))).toEqual([hosts]);
    });

    test('once the letters are dealt none goes, by its bringer or by the host', async () => {
      const { id, guestKey } = await bottlesIn();
      await api('POST', `/${id}/start`, HOST);
      const [hosts, annas, carlas] = (await stored(id)).wines.map((w) => String(w._id));
      expect(await api('DELETE', `/${id}/my-wines/${annas}`, ANNA)).toMatchObject({ status: 409, body: { code: 'tasting_not_planned' } });
      expect(await guestApi('DELETE', `/${id}/my-wines/${carlas}`, guestKey)).toMatchObject({ status: 409, body: { code: 'tasting_not_planned' } });
      for (const wine of [hosts, annas, carlas]) {
        expect(await api('DELETE', `/${id}/wines/${wine}`, HOST)).toMatchObject({ status: 409, body: { code: 'tasting_wine_locked' } });
      }
      expect((await stored(id)).wines).toHaveLength(3);
    });

    test('a start that lands first keeps the bottle in', async () => {
      const { id } = await bottlesIn();
      const annas = (await viewOf(id, ANNA)).myWines[0].id;
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/start`, HOST));
      expect(await api('DELETE', `/${id}/my-wines/${annas}`, ANNA)).toMatchObject({ status: 409 });
      expect((await stored(id)).wines).toHaveLength(3);
    });
  });

  test('a late bottle gets the next letter, and only its bringer is told what is under it', async () => {
    const { id } = await bottlesIn();
    await api('POST', `/${id}/start`, HOST);
    const late = await bring(id, BEN, [{ name: 'Late Syrah', producer: 'Somebody' }]);
    expect(late.body.tasting.myWines.map((w) => [w.wine.name, w.letter])).toEqual([['Late Syrah', 'D']]);
    const host = await viewOf(id, HOST);
    expect(host.glasses.map((g) => g.letter)).toEqual(['A', 'B', 'C', 'D']);
    expect(host.flight[3]).toMatchObject({ broughtBy: 'Ben', wine: null, letter: null });
    expect(JSON.stringify(host)).not.toMatch(/Syrah|Somebody/);
    // A start that lands between a bottle's read and its write gives it a letter all the same.
    const other = await table();
    await api('POST', `/${other.id}/wines`, HOST, { wines: [RIOJA] });
    const waylaid = beforeNextWrite('findOneAndUpdate', () => api('POST', `/${other.id}/start`, HOST));
    expect((await bring(other.id, ANNA, [RIOJA])).body.tasting.myWines[0].letter).toBe('B');
    expect(waylaid.used).toBe(true);
  });

  describe('what the host could learn by asking', () => {
    test('a bottle in a cellar the host can see is not said to be in the flight already', async () => {
      const { id, bottle } = await bottlesIn();
      // The host looks into Anna's cellar and tries the bottle she brought.
      const tried = await api('POST', `/${id}/wines`, HOST, { wines: [{ bottleId: String(bottle) }] });
      expect(tried.body).toMatchObject({ added: 1, skipped: [] });
      // Of their own they are told, and so is Anna of hers.
      expect((await api('POST', `/${id}/wines`, HOST, { wines: [{ bottleId: String(bottle) }] })).body.skipped).toEqual([{ index: 0, reason: 'already_in_flight' }]);
      expect((await bring(id, ANNA, [{ bottleId: String(bottle) }])).body).toMatchObject({ added: 0, skipped: [{ index: 0, reason: 'already_in_flight' }] });
      // Where the wines are open there is nothing to keep.
      const open = await bottlesIn({ mode: 'open' });
      expect((await api('POST', `/${open.id}/wines`, HOST, { wines: [{ bottleId: String(open.bottle) }] })).body.skipped).toEqual([{ index: 0, reason: 'already_in_flight' }]);
    });

    test('neither turning the setting off nor opening the wines shows the host what the others brought', async () => {
      const { id } = await bottlesIn();
      const refused = { status: 409, body: { code: 'tasting_bottles_brought' } };
      for (const settings of [{ bring: false }, { mode: 'open' }, { bring: false, mode: 'open' }]) {
        const res = await api('PATCH', `/${id}`, HOST, settings);
        expect(res).toMatchObject(refused);
        expect(JSON.stringify(res.body)).not.toMatch(/Barolo|Reserva/);
      }
      expect(await stored(id)).toMatchObject({ bring: true, mode: 'blind', keyHolder: 'bringers' });
      // The other modes keep it from them just as well.
      expect(JSON.stringify((await api('PATCH', `/${id}`, HOST, { mode: 'semi_blind' })).body)).not.toMatch(/Barolo|Reserva/);
      // With only their own left, the flight is theirs again.
      for (const wine of (await stored(id)).wines.slice(1)) await api('DELETE', `/${id}/wines/${wine._id}`, HOST);
      expect((await api('PATCH', `/${id}`, HOST, { bring: false })).body.tasting).toMatchObject({ bring: false, keyHolder: 'host' });
    });

    test('a bottle that lands while the setting is being turned off keeps it on', async () => {
      const { id } = await table();
      beforeNextWrite('findOneAndUpdate', () => bring(id, ANNA, [RIOJA]));
      expect(await api('PATCH', `/${id}`, HOST, { bring: false })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(await stored(id)).toMatchObject({ bring: true, wines: [{ label: { name: 'Gran Reserva' } }] });
    });

    test('a bottle of the host\'s that lands while the setting is being turned on does not end up nobody\'s', async () => {
      const id = await newTasting(NO_WINES);
      beforeNextWrite('findOneAndUpdate', () => api('PATCH', `/${id}`, HOST, { bring: true }));
      expect(await api('POST', `/${id}/wines`, HOST, { wines: [RIOJA] })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect((await stored(id)).wines).toEqual([]);
    });
  });

  describe('the guessing', () => {
    const GUESS = [{ field: 'grape', points: 10 }, { field: 'price', points: 10 }];

    test('the bringer says what their wine is until it is revealed, a guest too; the host neither sees nor sets it', async () => {
      const { id, guestKey } = await bottlesIn({ guessFields: GUESS, currency: 'EUR' });
      const [, annas, carlas] = (await stored(id)).wines.map((w) => String(w._id));
      const refusedToHost = await api('PATCH', `/${id}/wines/${annas}`, HOST, { answer: { price: 1 } });
      expect(refusedToHost.status).toBe(400);
      expect(JSON.stringify(refusedToHost.body)).not.toMatch(/Barolo|4321/);
      expect((await api('PATCH', `/${id}/my-wines/${annas}`, HOST, { answer: { price: 1 } })).status).toBe(409);

      const set = await api('PATCH', `/${id}/my-wines/${annas}`, ANNA, { answer: { price: 45 } });
      expect(set.body.tasting.myWines[0].answer).toMatchObject({ price: 45, currency: 'EUR', grapes: [{ id: String(NEBBIOLO), name: 'Nebbiolo' }] });
      expect((await guestApi('PATCH', `/${id}/my-wines/${carlas}`, guestKey, { answer: { grapes: [{ name: 'Tempranillo' }], price: 20 } })).status).toBe(200);
      expect(await guestApi('PATCH', `/${id}/my-wines/${annas}`, guestKey, { answer: { price: 1 } })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });

      await api('POST', `/${id}/start`, HOST);
      const letter = (await viewOf(id, ANNA)).myWines[0].letter;
      await api('PUT', `/${id}/entries/${letter}`, BEN, { guess: { grapes: [{ name: 'Spanna' }], price: 45 } });
      await api('POST', `/${id}/reveal`, HOST, { letters: [letter] });
      expect((await viewOf(id, BEN)).leaderboard[0]).toMatchObject({ points: 20, of: 20 });
      // Judged now: what it is no longer changes, for its bringer either.
      expect(await api('PATCH', `/${id}/my-wines/${annas}`, ANNA, { answer: { price: 1 } })).toMatchObject({ status: 409, body: { code: 'tasting_wine_revealed' } });
      expect((await guestApi('PATCH', `/${id}/my-wines/${carlas}`, guestKey, { answer: { price: 25 } })).status).toBe(200);
    });

    test('a reveal that lands before the answer does is said as that', async () => {
      const { id } = await bottlesIn({ guessFields: GUESS, currency: 'SEK' });
      await api('POST', `/${id}/start`, HOST);
      const [mine] = (await viewOf(id, ANNA)).myWines;
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/reveal`, HOST, { letters: [mine.letter] }));
      expect(await api('PATCH', `/${id}/my-wines/${mine.id}`, ANNA, { answer: { price: 1 } })).toMatchObject({ status: 409, body: { code: 'tasting_wine_revealed' } });
      expect((await stored(id)).wines.find((w) => String(w._id) === mine.id).answer.price).toBe(4321);
    });
  });

  test('"mark it as drunk?" goes to the member who brought the bottle, not to the host', async () => {
    const { id, bottle } = await bottlesIn();
    await api('POST', `/${id}/start`, HOST);
    await api('POST', `/${id}/reveal`, HOST, { all: true });
    const asked = async (as) => (await viewOf(id, as)).glasses.filter((g) => g.askDrunk).map((g) => g.wine.name);
    expect(await asked(ANNA)).toEqual(['Barolo Cannubi']);
    expect(await asked(HOST)).toEqual([]);
    const letter = (await viewOf(id, ANNA)).myWines[0].letter;
    expect(await api('POST', `/${id}/bottles/${letter}`, HOST, { drunk: true })).toMatchObject({ status: 409, body: { code: 'tasting_not_your_bottle' } });
    expect((await Bottle.findById(bottle).lean()).status).toBe('active');
    expect((await api('POST', `/${id}/bottles/${letter}`, ANNA, { drunk: true })).body).toMatchObject({ drunk: true });
    expect((await Bottle.findById(bottle).lean()).status).toBe('drank');
  });

  describe('when the one who brought it goes', () => {
    const labels = (doc) => doc.wines.map((w) => [w.label.name, w.broughtBy && String(w.broughtBy)]);

    test('before the start the bottle goes with them, whether they leave or are taken out', async () => {
      const { id, guestKey } = await bottlesIn();
      await guestApi('DELETE', `/${id}/me`, guestKey);
      expect(labels(await stored(id)).map(([name]) => name)).toEqual(['Chablis Les Clos', 'Barolo Cannubi']);
      await api('DELETE', `/${id}/tasters/${seatOf(await stored(id), ANNA)._id}`, HOST);
      expect(labels(await stored(id)).map(([name]) => name)).toEqual(['Chablis Les Clos']);
    });

    test('once it is poured the wine stays, nobody is named for it, and the host is still not told what it is', async () => {
      const { id, guestKey } = await bottlesIn();
      await api('POST', `/${id}/start`, HOST);
      const letter = (await viewOf(id, ANNA)).myWines[0].letter;
      await api('PUT', `/${id}/entries/${letter}`, BEN, { score: 91 });
      await api('PUT', `/${id}/entries/${letter}`, ANNA, { score: 70 });
      await api('DELETE', `/${id}/me`, ANNA);
      await guestApi('DELETE', `/${id}/me`, guestKey);

      const doc = await stored(id);
      expect(labels(doc)).toEqual([['Chablis Les Clos', String(seatOf(doc, HOST)._id)], ['Barolo Cannubi', null], ['Gran Reserva', null]]);
      expect(doc.entries.map((e) => e.score)).toEqual([91]);
      const host = await viewOf(id, HOST);
      expect(host.flight.slice(1).map((row) => [row.broughtBy, row.wine])).toEqual([[null, null], [null, null]]);
      expect(JSON.stringify(host)).not.toMatch(/Barolo|Reserva/);
      const revealed = (await api('POST', `/${id}/reveal`, HOST, { all: true })).body.tasting;
      expect(revealed.glasses.find((g) => g.letter === letter)).toMatchObject({ broughtBy: null, wine: { name: 'Barolo Cannubi' }, result: { count: 1 } });
    });

    test('a start that lands while they are leaving keeps their bottle on the table', async () => {
      const { id } = await bottlesIn();
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/start`, HOST));
      expect((await api('DELETE', `/${id}/me`, ANNA)).body).toEqual({ left: true });
      expect(waylaid.used).toBe(true);
      const doc = await stored(id);
      expect(doc.wines).toHaveLength(3);
      expect(doc.wines[1]).toMatchObject({ broughtBy: null, letter: expect.any(String) });
    });

    test('an erased account leaves the wine it brought to a started tasting, without its name or what it cost', async () => {
      const { eraseMemberFromTastings } = require('./tastingErasure');
      const { id } = await bottlesIn();
      const planned = await bottlesIn();
      await api('POST', `/${id}/start`, HOST);
      expect(await eraseMemberFromTastings(ANNA)).toEqual({ handedOver: 0, deleted: 0, left: 2 });
      const doc = await stored(id);
      expect(doc.wines).toHaveLength(3);
      expect(doc.wines[1]).toMatchObject({ broughtBy: null, addedBy: null, label: { name: 'Barolo Cannubi' }, answer: { price: null, currency: null } });
      expect(doc.tasters.some((t) => String(t.user) === String(ANNA))).toBe(false);
      // What the others brought is still theirs.
      expect(String(doc.wines[2].broughtBy)).toBe(String(seatOf(doc, 'Carla')._id));
      // A bottle that was never poured goes with the account.
      expect((await stored(planned.id)).wines.map((w) => w.label.name)).toEqual(['Chablis Les Clos', 'Gran Reserva']);
    });

    test('a host whose account is erased hands on a tasting whose new host is not shown the bottles either', async () => {
      const { eraseMemberFromTastings } = require('./tastingErasure');
      const { id } = await bottlesIn();
      await api('POST', `/${id}/start`, HOST);
      await eraseMemberFromTastings(HOST);
      const anna = await viewOf(id, ANNA);
      expect(anna.me.role).toBe('host');
      expect(anna.flight.map((row) => [row.broughtBy, row.wine && row.wine.name])).toEqual([[null, null], [undefined, 'Barolo Cannubi'], ['Carla', null]]);
      expect(JSON.stringify(anna)).not.toMatch(/Chablis|Reserva/);
    });

    test('a guest deleted 30 days after the close leaves the record of the wine they brought, and no trace of whose it was', async () => {
      const { runTastingRetention } = require('./tastingRetentionJob');
      const { id } = await bottlesIn();
      await api('POST', `/${id}/start`, HOST);
      await api('POST', `/${id}/close`, HOST);
      expect(await runTastingRetention({ now: Date.now() + (GUEST_RETENTION_DAYS + 1) * 86400000 })).toMatchObject({ guests: 1 });
      const doc = await stored(id);
      expect(labels(doc).map(([name, by]) => [name, Boolean(by)])).toEqual([['Chablis Les Clos', true], ['Barolo Cannubi', true], ['Gran Reserva', false]]);
      expect(JSON.stringify(doc)).not.toContain('Carla');
      expect((await viewOf(id, BEN)).glasses.map((g) => [g.wine.name, g.broughtBy]).sort()).toEqual([['Barolo Cannubi', 'Anna'], ['Chablis Les Clos', 'Hanna Host'], ['Gran Reserva', null]]);
    });

    test('a guest who takes their seat to an account takes the bottle along', async () => {
      const { id, guestKey } = await bottlesIn();
      const claimed = (await api('POST', `/${id}/claim`, CARL, { guestKey })).body.tasting;
      expect(claimed.myWines.map((w) => w.wine.name)).toEqual(['Gran Reserva']);
      expect((await viewOf(id, HOST)).flight[2]).toMatchObject({ broughtBy: 'Carl', wine: null });
    });
  });

  test('the export says no more than the screen: the bringer\'s own wine and letter, and of the others\' neither what they are nor whose', async () => {
    const { tastingExportRow } = require('./tastingErasure');
    const { id } = await bottlesIn();
    await api('POST', `/${id}/start`, HOST);
    const doc = await stored(id);

    const anna = tastingExportRow(doc, String(ANNA));
    expect(anna.myWines).toEqual([{
      letter: doc.wines[1].letter,
      wine: { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016', type: 'red', addedByMe: true },
      answer: expect.objectContaining({ price: 4321, currency: 'SEK' }),
    }]);
    expect(JSON.stringify(anna)).not.toMatch(/Chablis|Reserva|Carla|Hanna/);

    const host = tastingExportRow(doc, String(HOST));
    expect(host.flight.map((row) => row.wine && row.wine.name)).toEqual(['Chablis Les Clos', null, null]);
    expect(JSON.stringify(host)).not.toMatch(/Barolo|4321|Reserva|Carla|Anna/);

    await api('POST', `/${id}/reveal`, HOST, { all: true });
    // Revealed, the wines are named; who brought which is still other people's.
    const after = JSON.stringify(tastingExportRow(await stored(id), String(HOST)));
    expect(after).toMatch(/Gran Reserva/);
    expect(after).not.toMatch(/Carla|Anna/);
  });
});
