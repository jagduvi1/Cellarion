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

const crypto = require('crypto');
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
  // `shown` is the stage and the mode the person's screen had when they sent it.
  const bring = (id, as, wines, shown) => api('POST', `/${id}/my-wines`, as, { wines, shown });
  const guestBrings = (id, guestKey, wines, shown) => guestApi('POST', `/${id}/my-wines`, guestKey, { wines, shown });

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
  /** A member says what the (first) wine they brought is. */
  const says = async (id, as, answer) => api('PATCH', `/${id}/my-wines/${(await viewOf(id, as)).myWines[0].id}`, as, { answer });
  /** All the host is sent of a hidden bottle that is not theirs, once the letters are dealt. */
  const hiddenRow = (broughtBy) => ({ revealed: false, letter: null, wine: null, broughtBy });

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

  test('whoever holds the join link reads that there is a bottle to bring before they join, and nothing of the bottles', async () => {
    const { id } = await bottlesIn();
    const code = await openLink(id);
    const { invite } = (await guestApi('GET', `/invite/${code}`)).body;
    expect(invite.bring).toBe(true);
    expect(Object.keys(invite).sort()).toEqual(['bring', 'date', 'host', 'name', 'offer', 'place', 'started']);
  });

  describe('a member and a guest each bring one', () => {
    test('the host is told whose bottles are there and nothing of what they are, before and after the start', async () => {
      const { id, bottle, guestKey } = await bottlesIn();
      const doc = await stored(id);
      expect(doc.wines.map((w) => [w.label.name, String(w.broughtBy)])).toEqual([
        ['Chablis Les Clos', String(seatOf(doc, HOST)._id)], ['Barolo Cannubi', String(seatOf(doc, ANNA)._id)], ['Gran Reserva', String(seatOf(doc, 'Carla')._id)],
      ]);
      const secrets = ['Barolo', 'Brovia', 'Nebbiolo', 'Piedmont', '4321', 'Reserva', 'Tondonia', '2011', String(bottle), String(doc.wines[1].wineDefinition), doc.wines[1].pick, doc.wines[2].pick];
      // Whole words: the hex id of a row can hold the digits of a price or a year.
      const said = (answer) => secrets.filter((secret) => new RegExp(`\\b${secret}\\b`).test(JSON.stringify(answer)));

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
      await says(id, ANNA, { price: 4321 });
      await api('POST', `/${id}/start`, HOST);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      const broughtBy = (view) => Object.fromEntries(view.glasses.map((g) => [g.wine.name, g.broughtBy]));
      const expected = { 'Chablis Les Clos': 'Hanna Host', 'Barolo Cannubi': 'Anna', 'Gran Reserva': 'Carla' };
      expect(broughtBy(await viewOf(id, HOST))).toEqual(expected);
      expect(broughtBy(await viewOf(id, BEN))).toEqual(expected);
      expect(broughtBy((await guestApi('GET', `/${id}`, guestKey)).body.tasting)).toEqual(expected);
      // What Anna said it cost was not asked about, and is told to nobody but her.
      expect(JSON.stringify(await viewOf(id, HOST))).not.toMatch(/\b4321\b/);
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

    test('the forty hold also when two bottles reach for the last place in the same moment', async () => {
      const { id } = await table();
      await api('POST', `/${id}/wines`, HOST, { wines: Array(LIMITS.wines - 1).fill(RIOJA) });
      // Anna's phone has counted thirty-nine when Ben's bottle lands.
      const waylaid = beforeNextWrite('findOneAndUpdate', () => bring(id, BEN, [{ name: 'Ben\'s' }]));
      expect(await bring(id, ANNA, [{ name: 'Anna\'s' }])).toMatchObject({ status: 400, body: { code: 'tasting_wines_full' } });
      expect(waylaid.used).toBe(true);
      expect((await stored(id)).wines).toHaveLength(LIMITS.wines);
    });

    test('a wine taken out while a fifth one is on its way makes no room for it', async () => {
      const { id } = await table();
      await api('POST', `/${id}/wines`, HOST, { wines: [RIOJA] });
      await bring(id, ANNA, Array(3).fill(RIOJA));
      const hosts = (await stored(id)).wines[0]._id;
      // The flight has as many wines as when her phone read it, and one more of hers.
      const waylaid = beforeNextWrite('findOneAndUpdate', async () => {
        await bring(id, ANNA, [{ name: 'From the tablet' }]);
        await api('DELETE', `/${id}/wines/${hosts}`, HOST);
      });
      expect(await bring(id, ANNA, [{ name: 'From the phone' }])).toMatchObject(tooMany);
      expect(waylaid.used).toBe(true);
      expect((await stored(id)).wines).toHaveLength(LIMITS.winesPerTaster);
    });

    test('one bottle brought from two devices at once is in the flight once', async () => {
      const { id } = await table();
      await api('POST', `/${id}/wines`, HOST, { wines: [RIOJA] });
      const hosts = (await stored(id)).wines[0]._id;
      const bottle = String(await annasBottle());
      beforeNextWrite('findOneAndUpdate', async () => {
        await bring(id, ANNA, [{ bottleId: bottle }]);
        await api('DELETE', `/${id}/wines/${hosts}`, HOST);
      });
      expect((await bring(id, ANNA, [{ bottleId: bottle }])).body).toMatchObject({ added: 0, skipped: [{ index: 0, reason: 'already_in_flight' }] });
      expect((await stored(id)).wines.map((w) => String(w.bottle))).toEqual([bottle]);
    });

    test.each([['before the start', 24], ['while it runs', 12]])('%s a whole table adds its bottles in the same moment, and every one gets in', async (when, seats) => {
      const { id, code } = await table();
      await api('POST', `/${id}/wines`, HOST, { wines: [RIOJA] });
      if (when === 'while it runs') await api('POST', `/${id}/start`, HOST);
      const keys = [];
      for (let i = 0; i < seats; i++) keys.push((await joinGuest(code, `Guest ${i}`)).guestKey);
      const answers = await Promise.all(keys.map((key, i) => guestBrings(id, key, [{ name: `Bottle ${i}` }])));
      expect(answers.map((res) => res.status)).toEqual(Array(seats).fill(200));
      const { wines, lettersDealt } = await stored(id);
      expect(new Set(wines.map((w) => w.label.name)).size).toBe(seats + 1);
      if (when === 'while it runs') {
        expect(lettersDealt).toBe(seats + 1);
        expect(new Set(wines.map((w) => w.letter)).size).toBe(seats + 1);
      }
    });

    test('leaving a running tasting and coming back makes no room for more: what they poured still counts', async () => {
      const { id, code, guestKey } = await table();
      await api('POST', `/${id}/wines`, HOST, { wines: [RIOJA] });
      await api('POST', `/${id}/start`, HOST);
      expect((await bring(id, ANNA, Array(4).fill(RIOJA))).body.added).toBe(4);
      await api('DELETE', `/${id}/me`, ANNA);
      await api('POST', '/join', ANNA, { code });
      expect(await bring(id, ANNA, [RIOJA])).toMatchObject(tooMany);

      // What Anna left behind is not held against a guest. A guest who comes back is a new one, under any
      // name: what guests who left have poured counts for whoever is a guest now.
      expect((await guestBrings(id, guestKey, Array(4).fill(RIOJA))).body.added).toBe(4);
      await guestApi('DELETE', `/${id}/me`, guestKey);
      const again = (await joinGuest(code, 'Somebody else')).guestKey;
      expect(await guestBrings(id, again, [RIOJA])).toMatchObject(tooMany);
      expect((await stored(id)).wines).toHaveLength(9);
      // The others' share is their own.
      expect((await bring(id, BEN, Array(4).fill(RIOJA))).body.added).toBe(4);
    });

    test('what a member whose account is erased had poured is not held against a guest who has brought nothing', async () => {
      const { eraseMemberFromTastings } = require('./tastingErasure');
      const { id, guestKey } = await table();
      await api('POST', `/${id}/wines`, HOST, { wines: Array(4).fill(RIOJA) });
      await bring(id, ANNA, Array(4).fill(RIOJA));
      await api('POST', `/${id}/start`, HOST);
      await eraseMemberFromTastings(ANNA);
      await eraseMemberFromTastings(HOST);
      expect((await guestBrings(id, guestKey, Array(4).fill(RIOJA))).body.added).toBe(4);
      expect(await guestBrings(id, guestKey, [RIOJA])).toMatchObject(tooMany);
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
    // The new row names nobody: it came with the new glass.
    expect(host.flight.slice(1)).toEqual([hiddenRow(null), hiddenRow('Anna'), hiddenRow('Carla')]);
    expect(JSON.stringify(host)).not.toMatch(/Syrah|Somebody/);
  });

  describe('a bottle sent from a screen that is behind', () => {
    const LOBBY = { status: 'planned', mode: 'blind' };
    const changed = { status: 409, body: { code: 'tasting_changed' } };

    test('a start that lands while a bottle is on its way does not make it a late one, a member\'s or a guest\'s', async () => {
      const { id, guestKey } = await bottlesIn();
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/start`, HOST));
      expect(await bring(id, BEN, [{ name: 'Not meant to stay' }])).toMatchObject(changed);
      expect(waylaid.used).toBe(true);
      const other = await bottlesIn();
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${other.id}/start`, HOST));
      expect(await guestBrings(other.id, other.guestKey, [{ name: 'Not meant to stay' }], LOBBY)).toMatchObject(changed);
      for (const one of [id, other.id]) expect(await stored(one)).toMatchObject({ status: 'running', lettersDealt: 3, wines: { length: 3 } });

      // Their lobby had not heard of the start at all: the same answer, until they have seen the table.
      for (const send of [() => bring(id, BEN, [RIOJA], LOBBY), () => guestBrings(id, guestKey, [RIOJA], LOBBY)]) expect(await send()).toMatchObject(changed);
      expect((await stored(id)).wines).toHaveLength(3);
      expect((await bring(id, BEN, [RIOJA], { status: 'running', mode: 'blind' })).body.tasting.myWines[0].letter).toBe('D');
    });

    test('a wine is not named to the table by a mode its bringer has not seen yet', async () => {
      const { id, guestKey } = await table();
      await api('PATCH', `/${id}`, HOST, { mode: 'open' });
      expect(await bring(id, ANNA, [{ name: 'Secret Syrah' }], LOBBY)).toMatchObject(changed);
      expect(await guestBrings(id, guestKey, [{ name: 'Secret Syrah' }], LOBBY)).toMatchObject(changed);
      expect(JSON.stringify(await viewOf(id, BEN))).not.toContain('Syrah');
      expect((await bring(id, ANNA, [{ name: 'Secret Syrah' }], { status: 'planned', mode: 'open' })).body.added).toBe(1);
    });

    test('the host\'s other device does not add a late bottle nobody can take out again; where the host holds the key it can go, so it goes in', async () => {
      const { id } = await bottlesIn();
      await api('POST', `/${id}/start`, HOST);
      const add = (tasting, shown) => api('POST', `/${tasting}/wines`, HOST, { wines: [RIOJA], shown });
      expect(await add(id, LOBBY)).toMatchObject(changed);
      expect((await stored(id)).wines).toHaveLength(3);
      expect((await add(id, { status: 'running', mode: 'blind' })).body.added).toBe(1);

      const own = await newTasting({ mode: 'blind' });
      await api('POST', `/${own}/start`, HOST);
      expect((await add(own, LOBBY)).body.added).toBe(1);

      // In a semi-blind one everybody reads at once which wine is in the new glass, so taking it out again undoes nothing.
      const matching = await newTasting({ mode: 'semi_blind' });
      await api('POST', `/${matching}/start`, HOST);
      const { wines } = await stored(matching);
      expect(await add(matching, { ...LOBBY, mode: 'semi_blind' })).toMatchObject(changed);
      expect((await stored(matching)).wines).toHaveLength(wines.length);
      expect((await add(matching, { status: 'running', mode: 'semi_blind' })).body.added).toBe(1);
    });

    test('what a person was shown is a stage and a mode there are, or it is a wrong value', async () => {
      const { id } = await table();
      for (const shown of ['planned', {}, { status: 'planned' }, { status: 'now', mode: 'blind' }, { status: 'planned', mode: ['blind'] }]) {
        expect([shown, (await bring(id, ANNA, [RIOJA], shown)).status]).toEqual([shown, 400]);
        expect([shown, (await api('POST', `/${id}/wines`, HOST, { wines: [RIOJA], shown })).status]).toEqual([shown, 400]);
      }
      expect((await stored(id)).wines).toEqual([]);
    });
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
      // A mode that tells nobody more is the host's to choose.
      expect(JSON.stringify((await api('PATCH', `/${id}`, HOST, { mode: 'double_blind' })).body)).not.toMatch(/Barolo|Reserva/);
      // With only their own left, the flight is theirs again.
      for (const wine of (await stored(id)).wines.slice(1)) await api('DELETE', `/${id}/wines/${wine._id}`, HOST);
      expect((await api('PATCH', `/${id}`, HOST, { bring: false, mode: 'blind' })).body.tasting).toMatchObject({ bring: false, keyHolder: 'host' });
    });

    test('the line-up is not opened over their heads: blind stays blind while somebody else\'s bottle is in, and the way back tells nobody more', async () => {
      const { id } = await bottlesIn();
      expect(await api('PATCH', `/${id}`, HOST, { mode: 'semi_blind' })).toMatchObject({ status: 409, body: { code: 'tasting_bottles_brought' } });
      expect(await stored(id)).toMatchObject({ mode: 'blind' });
      expect(JSON.stringify(await viewOf(id, BEN))).not.toMatch(/Barolo|Reserva|Chablis/);

      // Brought to a semi-blind tasting, they knew the list would be read; from there to blind it tells less.
      const semi = await bottlesIn({ mode: 'semi_blind' });
      expect((await api('PATCH', `/${semi.id}`, HOST, { mode: 'blind' })).status).toBe(200);
      // With only the host's own in the flight it is theirs to open up.
      const own = await table();
      await api('POST', `/${own.id}/wines`, HOST, { wines: [RIOJA] });
      expect((await api('PATCH', `/${own.id}`, HOST, { mode: 'semi_blind' })).body.tasting.mode).toBe('semi_blind');
    });

    test('a host who tries a more hidden mode finds the way back: as far as every bringer was told, and no further', async () => {
      const { id, guestKey } = await table({ mode: 'open' });
      const refused = { status: 409, body: { code: 'tasting_bottles_brought' } };
      const set = (mode) => api('PATCH', `/${id}`, HOST, { mode });
      await bring(id, ANNA, [{ name: 'Annas' }]);
      // Anna brought hers to an open tasting: whatever the host tries, that is what she agreed to.
      for (const mode of ['blind', 'open', 'double_blind', 'semi_blind', 'open']) expect([mode, (await set(mode)).body.tasting?.mode]).toEqual([mode, mode]);

      // Ben brings his to a semi-blind one, Carla hers to a blind one: the least told of them decides.
      await set('semi_blind');
      await bring(id, BEN, [{ name: 'Bens' }]);
      await set('blind');
      expect((await set('semi_blind')).body.tasting.mode).toBe('semi_blind');
      expect(await set('open')).toMatchObject(refused);
      await set('blind');
      const carlas = (await guestBrings(id, guestKey, [{ name: 'Carlas' }])).body.tasting.myWines[0].id;
      expect(await set('semi_blind')).toMatchObject(refused);
      expect(await stored(id)).toMatchObject({ mode: 'blind' });
      await guestApi('DELETE', `/${id}/my-wines/${carlas}`, guestKey);
      expect((await set('semi_blind')).body.tasting.mode).toBe('semi_blind');
      // The switch itself stays on however open they were: a bottle of theirs does not become the host's.
      expect(await api('PATCH', `/${id}`, HOST, { bring: false })).toMatchObject(refused);
    });

    test('a bottle brought to the blind tasting it is just now does not end up in the list the host is going back to', async () => {
      const { id } = await table({ mode: 'semi_blind' });
      await bring(id, ANNA, [{ name: 'Annas' }]);
      await api('PATCH', `/${id}`, HOST, { mode: 'blind' });
      const waylaid = beforeNextWrite('findOneAndUpdate', () => bring(id, BEN, [{ name: 'Bens' }]));
      expect(await api('PATCH', `/${id}`, HOST, { mode: 'semi_blind' })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(waylaid.used).toBe(true);
      expect(await stored(id)).toMatchObject({ mode: 'blind', wines: { length: 2 } });
    });

    test('a bottle that lands while the line-up is being opened keeps the tasting blind', async () => {
      const { id } = await table();
      beforeNextWrite('findOneAndUpdate', () => bring(id, ANNA, [RIOJA]));
      expect(await api('PATCH', `/${id}`, HOST, { mode: 'semi_blind' })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(await stored(id)).toMatchObject({ mode: 'blind', wines: [{ label: { name: 'Gran Reserva' } }] });
    });

    test.each(['open', 'semi_blind'])('a bottle on its way when the host makes the tasting %s is not put in it: its bringer sees the new mode first', async (mode) => {
      const { id } = await table();
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('PATCH', `/${id}`, HOST, { mode }));
      expect(await bring(id, ANNA, [{ name: 'Secret Syrah' }])).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(waylaid.used).toBe(true);
      expect(await stored(id)).toMatchObject({ mode, wines: [] });
      // Something else the host changes in that moment is no reason to turn it away.
      beforeNextWrite('findOneAndUpdate', () => api('PATCH', `/${id}`, HOST, { place: 'At home' }));
      expect((await bring(id, ANNA, [{ name: 'Secret Syrah' }])).body.added).toBe(1);
    });

    test('late bottles: the host\'s answer and export hold nothing that says which came first, and so which glass is whose', async () => {
      const { tastingExportRow } = require('./tastingErasure');
      const { id, guestKey } = await table();
      await api('POST', `/${id}/wines`, HOST, { wines: [RIOJA] });
      await api('POST', `/${id}/start`, HOST);
      await guestBrings(id, guestKey, [{ name: 'Hers' }]);
      await bring(id, BEN, [{ name: 'His' }]);
      const doc = await stored(id);
      expect(doc.wines.map((w) => [w.letter, w.bag])).toEqual([['A', 1], ['B', 2], ['C', 3]]);

      const host = await viewOf(id, HOST);
      expect(host.flight.slice(1)).toEqual([hiddenRow(null), hiddenRow(null)]);
      // The id of a wine tells when it was put in, as a bag number does.
      for (const wine of doc.wines.slice(1)) expect(JSON.stringify(host.flight)).not.toContain(String(wine._id));
      const exported = tastingExportRow(doc, String(HOST));
      expect(exported.flight.slice(1).map((row) => Object.keys(row).sort())).toEqual([['letter', 'revealed', 'wine'], ['letter', 'revealed', 'wine']]);
    });

    test.each(['blind', 'double_blind', 'semi_blind'])('one late bottle in a %s tasting: between what the host was sent before it and after it, nothing says whose the new glass is', async (mode) => {
      const { id } = await bottlesIn({ mode, method: 'rank' });
      const before = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      await bring(id, BEN, [{ name: 'His' }]);
      const after = await viewOf(id, HOST);
      expect(after.glasses.map((g) => g.letter)).toEqual([...before.glasses.map((g) => g.letter), 'D']);
      // One glass more and one row more, and no name that was not there before.
      expect(after.flight).toHaveLength(before.flight.length + 1);
      const named = (view) => view.flight.map((row) => row.broughtBy).filter(Boolean);
      expect(named(after)).toEqual(named(before));
      // That Ben is at the table, and shares its cost as he did before, is all the answer says of him.
      const { tasters, cost, ...rest } = { ...after, join: null };
      expect(cost).toEqual(before.cost);
      const ben = tasters.find((t) => t.name === 'Ben').id;
      expect(JSON.stringify(rest)).not.toMatch(new RegExp(`Ben|${ben}`));
    });

    test('the host says how many of the others\' bottles go in a flight, and the start deals which: a flight of its own names nobody\'s glass', async () => {
      const { id, code } = await table();
      await api('POST', `/${id}/wines`, HOST, { wines: [{ wineId: String(CHABLIS) }] });
      await bring(id, ANNA, [{ name: 'Annas' }]);
      await bring(id, BEN, [{ name: 'Bens' }]);
      await guestBrings(id, (await joinGuest(code, 'Dora')).guestKey, [{ name: 'Doras' }]);
      const { flight } = await viewOf(id, HOST);
      const arranged = await api('PUT', `/${id}/wines`, HOST, { order: flight.map((row, i) => ({ id: row.id, flight: Math.max(1, i) })) });
      expect(arranged.body.tasting.flight.map((row) => [row.broughtBy, row.flight])).toEqual([[undefined, 1], ['Anna', 1], ['Ben', 2], ['Dora', 3]]);

      // The deal, made to come out one way: Anna's flight goes to Dora's bottle, Ben's to Anna's, Dora's to Ben's.
      const deal = jest.spyOn(crypto, 'randomInt').mockReturnValue(0);
      const started = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      deal.mockRestore();
      const inFlight = Object.fromEntries((await stored(id)).wines.map((w) => [w.label.name, w.flight]));
      expect(inFlight).toEqual({ 'Chablis Les Clos': 1, Annas: 2, Bens: 3, Doras: 1 });
      // As many glasses in each flight as the host arranged, and no row that says which flight a bottle is in.
      expect(started.glasses.map((g) => g.flight)).toEqual([1, 1, 2, 3]);
      expect(started.flight[0]).toMatchObject({ flight: 1, letter: expect.any(String), wine: { name: 'Chablis Les Clos' } });
      expect(started.flight.slice(1)).toEqual([hiddenRow('Anna'), hiddenRow('Ben'), hiddenRow('Dora')]);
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
      expect(JSON.stringify(refusedToHost.body)).not.toMatch(/Barolo|\b4321\b/);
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

    test('what a member paid for a bottle they bring is not told: its price is what they say it is, or nothing', async () => {
      const { id } = await bottlesIn({ currency: 'SEK' });
      expect((await viewOf(id, ANNA)).myWines[0].answer).toMatchObject({ appellation: 'Barolo', price: null, currency: null });
      // The host asks for the price afterwards: Anna's screen names it as missing, and nobody is told what she paid.
      await api('PATCH', `/${id}`, HOST, { guessFields: [{ field: 'price', points: 10 }] });
      await api('POST', `/${id}/start`, HOST);
      const { letter } = (await viewOf(id, ANNA)).myWines[0];
      await api('POST', `/${id}/reveal`, HOST, { letters: [letter] });
      for (const as of [HOST, ANNA, BEN]) {
        const view = await viewOf(id, as);
        expect(view.glasses.find((g) => g.letter === letter).answer).toEqual({ price: null, currency: null });
        expect(JSON.stringify(view)).not.toMatch(/\b4321\b/);
      }
      // The host's own bottle keeps what is on record, theirs to correct before the start.
      const hosts = await newTasting({ mode: 'blind', bring: true, wines: [{ bottleId: String(BOTTLE) }] });
      expect((await viewOf(hosts, HOST)).flight[0].answer).toMatchObject({ price: 600, currency: 'SEK' });
    });

    test('a price said before the host has chosen a currency is in the one they choose', async () => {
      const { id, guestKey } = await bottlesIn({ guessFields: [{ field: 'price', points: 10 }] });
      const carlas = (await stored(id)).wines[2]._id;
      expect((await guestApi('PATCH', `/${id}/my-wines/${carlas}`, guestKey, { answer: { price: 20 } })).status).toBe(200);
      await api('PATCH', `/${id}`, HOST, { currency: 'EUR' });
      expect((await stored(id)).wines.map((w) => [w.answer.price, w.answer.currency])).toEqual([[null, null], [null, null], [20, 'EUR']]);
      // Once there is a currency a price is in it, and another one chosen later is not what was meant.
      await says(id, ANNA, { price: 45 });
      await api('PATCH', `/${id}`, HOST, { currency: 'SEK' });
      expect((await stored(id)).wines.map((w) => w.answer.currency)).toEqual([null, 'EUR', 'EUR']);
      await api('PATCH', `/${id}`, HOST, { currency: 'EUR' });

      await api('POST', `/${id}/start`, HOST);
      const { letter } = (await guestApi('GET', `/${id}`, guestKey)).body.tasting.myWines[0];
      await api('PUT', `/${id}/entries/${letter}`, BEN, { guess: { price: 20 } });
      await api('POST', `/${id}/reveal`, HOST, { letters: [letter] });
      expect((await viewOf(id, BEN)).leaderboard).toEqual([expect.objectContaining({ points: 10, of: 10 })]);
    });

    test('a price on its way when the first currency is chosen is not stored without one', async () => {
      const { id } = await bottlesIn({ guessFields: [{ field: 'price', points: 10 }] });
      const mine = (await viewOf(id, ANNA)).myWines[0].id;
      beforeNextWrite('findOneAndUpdate', () => api('PATCH', `/${id}`, HOST, { currency: 'EUR' }));
      expect(await api('PATCH', `/${id}/my-wines/${mine}`, ANNA, { answer: { price: 45 } })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect((await stored(id)).wines[1].answer).toMatchObject({ price: null, currency: null });
      // What a wine is, apart from its price, does not wait for a currency.
      beforeNextWrite('findOneAndUpdate', () => api('PATCH', `/${id}`, HOST, { currency: 'SEK' }));
      expect((await api('PATCH', `/${id}/my-wines/${mine}`, ANNA, { answer: { vintage: '2015' } })).status).toBe(200);
    });

    test('the host of a semi-blind one plays too: the line-up comes with the start, and "which wine" is asked of them like of everyone but the one who brought it', async () => {
      const { id, bottle } = await bottlesIn({ mode: 'semi_blind', guessFields: [{ field: 'wine', points: 10 }, { field: 'country', points: 5 }] });
      const listOf = (view) => (view.lineup || view.flight).map((row) => row.wine.name);
      const planned = await viewOf(id, HOST);
      expect(planned.lineup).toBeNull();
      expect(JSON.stringify(planned)).not.toMatch(/Barolo|Reserva/);
      // Not in the answer to a change either, while bottles are still coming in.
      expect(JSON.stringify((await api('PATCH', `/${id}`, HOST, { place: 'At home' })).body)).not.toMatch(/Barolo|Reserva/);

      const started = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      expect(listOf(started)).toEqual(['Barolo Cannubi', 'Chablis Les Clos', 'Gran Reserva']);
      expect(started.lineup.map((row) => row.id)).toEqual((await viewOf(id, BEN)).flight.map((row) => row.id));
      // The list says nothing of whose, and the flight nothing of which.
      expect(JSON.stringify(started.lineup)).not.toMatch(/Anna|Carla/);
      expect(started.flight.slice(1)).toEqual([hiddenRow('Anna'), hiddenRow('Carla')]);
      expect(JSON.stringify(started)).not.toContain(String(bottle));

      const annas = (await stored(id)).wines[1];
      const guess = { wine: started.lineup[0].id, country: { name: 'Italy' } };
      for (const as of [HOST, BEN]) expect((await api('PUT', `/${id}/entries/${annas.letter}`, as, { guess })).body.entry.guess.wine).toBe(annas.pick);
      await api('PUT', `/${id}/entries/${annas.letter}`, ANNA, { guess: { country: { name: 'Italy' } } });
      await api('POST', `/${id}/reveal`, HOST, { letters: [annas.letter] });
      const { leaderboard, tasters } = await viewOf(id, BEN);
      const nameOf = (taster) => tasters.find((t) => t.id === taster).name;
      expect(leaderboard.map((row) => [nameOf(row.taster), row.points, row.of]).sort()).toEqual([['Ben', 15, 15], ['Hanna Host', 15, 15]]);
      // What Anna said of her own bottle is hers to read, and nobody is shown points for it.
      const [hers] = (await viewOf(id, ANNA)).glasses.filter((g) => g.letter === annas.letter);
      expect([hers.noGuess, hers.my.guess.country.name, hers.scores.filter((s) => s.points).length]).toEqual([true, 'Italy', 2]);
    });

    test('a tasting handed to another member after the start shows the new host the line-up they had, and no bottle\'s bringer beside a wine', async () => {
      const { eraseMemberFromTastings } = require('./tastingErasure');
      const { id } = await bottlesIn({ mode: 'semi_blind', guessFields: [{ field: 'wine', points: 10 }] });
      await api('POST', `/${id}/start`, HOST);
      const before = await viewOf(id, ANNA);
      await eraseMemberFromTastings(HOST);
      const after = await viewOf(id, ANNA);
      expect(after).toMatchObject({ me: { role: 'host' }, keyHolder: 'bringers' });
      expect(after.lineup).toEqual(before.flight);
      expect(after.flight.map((row) => [row.broughtBy, row.wine && row.wine.name])).toEqual([[undefined, 'Barolo Cannubi'], [null, null], ['Carla', null]]);
    });

    test('a reveal that lands before the answer does is said as that', async () => {
      const { id } = await bottlesIn({ guessFields: GUESS, currency: 'SEK' });
      await says(id, ANNA, { price: 4321 });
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
      await says(id, ANNA, { price: 4321 });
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
      expect(anna.flight.map((row) => [row.broughtBy, row.wine && row.wine.name])).toEqual([[undefined, 'Barolo Cannubi'], [null, null], ['Carla', null]]);
      expect(JSON.stringify(anna)).not.toMatch(/Chablis|Reserva/);
    });

    test('a tasting that never started goes with its host, with what the others were going to bring to it; the bottles stay in their cellars', async () => {
      const { eraseMemberFromTastings } = require('./tastingErasure');
      const { id, bottle } = await bottlesIn();
      expect(await eraseMemberFromTastings(HOST)).toEqual({ handedOver: 0, deleted: 1, left: 0 });
      expect(await stored(id)).toBeNull();
      expect(await Bottle.findById(bottle).lean()).toMatchObject({ status: 'active' });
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

    test.each([
      ['they leave', (id, guestKey) => guestApi('DELETE', `/${id}/me`, guestKey)],
      ['the host takes them out', async (id) => api('DELETE', `/${id}/tasters/${seatOf(await stored(id), 'Carla')._id}`, HOST)],
      ['the thirty days are over', async (id) => {
        await api('POST', `/${id}/close`, HOST);
        await require('./tastingRetentionJob').runTastingRetention({ now: Date.now() + (GUEST_RETENTION_DAYS + 1) * 86400000 });
      }],
    ])('what a guest said their poured bottle cost goes with them, and what it is called stays for the results: %s', async (_, goes) => {
      const { id, guestKey } = await bottlesIn({ currency: 'SEK', showPrices: true });
      const [, annas, carlas] = (await stored(id)).wines;
      await guestApi('PATCH', `/${id}/my-wines/${carlas._id}`, guestKey, { answer: { price: 123, grapes: ['Tempranillo'] } });
      await says(id, ANNA, { price: 456 });
      await api('POST', `/${id}/start`, HOST);
      await goes(id, guestKey);
      const doc = await stored(id);
      const [hers, theirs] = [annas, carlas].map(({ _id }) => doc.wines.find((wine) => String(wine._id) === String(_id)));
      expect(theirs).toMatchObject({ broughtBy: null, byGuest: true, label: { name: 'Gran Reserva' }, answer: { price: null, currency: null, grapes: [{ name: 'Tempranillo' }] } });
      expect(hers.answer).toMatchObject({ price: 456, currency: 'SEK' });
      expect(JSON.stringify(doc)).not.toMatch(/Carla|\b123\b/);
    });

    describe('a price that was guessed and told to the table, when the guest who said it goes before the closing', () => {
      const POINTS = [{ field: 'price', points: 10 }, { field: 'vintage', points: 6 }];
      /** Anna guesses what Carla's bottle cost, and Ben its vintage. → { id, guestKey, carlas: its letter } */
      const guessed = async () => {
        const made = await bottlesIn({ currency: 'SEK', guessFields: POINTS });
        const { id, guestKey } = made;
        await guestApi('PATCH', `/${id}/my-wines/${(await stored(id)).wines[2]._id}`, guestKey, { answer: { price: 123 } });
        await api('POST', `/${id}/start`, HOST);
        const { letter } = (await stored(id)).wines[2];
        await api('PUT', `/${id}/entries/${letter}`, ANNA, { guess: { price: 120 } });
        await api('PUT', `/${id}/entries/${letter}`, BEN, { guess: { vintage: '2011' } });
        return { ...made, letter };
      };
      const points = async (id) => {
        const { leaderboard, tasters } = await viewOf(id, HOST);
        return leaderboard.map((row) => [tasters.find((one) => String(one.id) === String(row.taster)).name, row.points, row.of]);
      };
      const priceOf = async (id) => (await stored(id)).wines[2].answer;

      test.each([
        ['with a wine still hidden', (id, letter) => ({ letters: [letter] }), 16, 16],
        // Anna brought one of the others, and the vintage of her own is not hers to earn on.
        ['once every wine is revealed', () => ({ all: true }), 22, 28],
      ])('leaves everybody the points they had seen, %s, and is gone with the closing, which keeps them', async (_, what, annasOf, bensOf) => {
        for (const goes of [
          (id, guestKey) => guestApi('DELETE', `/${id}/me`, guestKey),
          async (id) => api('DELETE', `/${id}/tasters/${seatOf(await stored(id), 'Carla')._id}`, HOST),
        ]) {
          const { id, guestKey, letter } = await guessed();
          await api('POST', `/${id}/reveal`, HOST, what(id, letter));
          const seen = [['Anna', 10, annasOf], ['Ben', 6, bensOf]];
          expect(await points(id)).toEqual(seen);
          expect((await goes(id, guestKey)).status).toBe(200);
          expect(await points(id)).toEqual(seen);
          expect(JSON.stringify(await stored(id))).not.toContain('Carla');

          await api('POST', `/${id}/close`, HOST);
          expect((await points(id)).map(([name, earned]) => [name, earned])).toEqual([['Anna', 10], ['Ben', 6]]);
          expect(await priceOf(id)).toMatchObject({ price: null, currency: null, vintage: '2011' });
          expect(JSON.stringify(await stored(id))).not.toMatch(/\b123\b/);
        }
      });

      test('a price nobody has read yet, in a glass that is still hidden, goes at once', async () => {
        const { id, guestKey } = await guessed();
        await guestApi('DELETE', `/${id}/me`, guestKey);
        expect(await priceOf(id)).toMatchObject({ price: null, currency: null });
      });

      test('the closing takes no price of a guest who is still there, nor of one who has an account now', async () => {
        const { id } = await guessed();
        await api('POST', `/${id}/reveal`, HOST, { all: true });
        await api('POST', `/${id}/close`, HOST);
        expect(await priceOf(id)).toMatchObject({ price: 123, currency: 'SEK' });

        const taken = await guessed();
        await api('POST', `/${taken.id}/claim`, CARL, { guestKey: taken.guestKey });
        await api('POST', `/${taken.id}/reveal`, HOST, { all: true });
        await api('DELETE', `/${taken.id}/me`, CARL);
        await api('POST', `/${taken.id}/close`, HOST);
        expect(await priceOf(taken.id)).toMatchObject({ price: 123, currency: 'SEK' });
      });
    });

    test('a member who left stays tied to the bottle they poured only until the tasting closes, and reads it in their export till then', async () => {
      const { REGISTRY } = require('./userDataRegistry');
      const exportOf = async (user) => JSON.parse(JSON.stringify((await REGISTRY.find((entry) => entry.model === Tasting).exportFragment({ userId: String(user), truncated: {} })).tastings));
      const { id } = await bottlesIn({ currency: 'SEK' });
      const annas = (await stored(id)).wines[1]._id;
      const hers = async () => (await stored(id)).wines.find((wine) => String(wine._id) === String(annas));
      await says(id, ANNA, { price: 77 });
      await api('POST', `/${id}/start`, HOST);
      await api('DELETE', `/${id}/me`, ANNA);
      expect((await exportOf(ANNA))).toEqual([{
        name: 'Friday flight', date: null, state: 'left', invitedAt: null,
        myWines: [{ wine: { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016', type: 'red', addedByMe: true }, answer: expect.objectContaining({ price: 77, currency: 'SEK' }) }],
      }]);
      // Ben, who stays, is tied to his still.
      await bring(id, BEN, [RIOJA]);
      await api('POST', `/${id}/close`, HOST);
      expect(await hers()).toMatchObject({ addedBy: null, bottle: null, broughtBy: null, label: { name: 'Barolo Cannubi' } });
      expect((await stored(id)).wines.filter((wine) => wine.addedBy).map((wine) => String(wine.addedBy)).sort()).toEqual([HOST, BEN].map(String).sort());
      expect(await exportOf(ANNA)).toEqual([]);
    });

    test('and one who came back is asked still whether that bottle was drunk; who leaves a closed one is tied to nothing in it', async () => {
      const { id, code } = await bottlesIn();
      const annas = (await stored(id)).wines[1]._id;
      const hers = async () => (await stored(id)).wines.find((wine) => String(wine._id) === String(annas));
      await api('POST', `/${id}/start`, HOST);
      await api('DELETE', `/${id}/me`, ANNA);
      await api('POST', '/join', ANNA, { code });
      await api('POST', `/${id}/close`, HOST);
      expect((await viewOf(id, ANNA)).glasses.filter((glass) => glass.askDrunk).map((glass) => glass.wine.name)).toEqual(['Barolo Cannubi']);
      await api('DELETE', `/${id}/me`, ANNA);
      expect(await hers()).toMatchObject({ addedBy: null, bottle: null });
      expect(JSON.stringify(await stored(id))).not.toContain(String(ANNA));
    });

    test('a guest who takes their seat to an account takes the bottle along', async () => {
      const { id, guestKey } = await bottlesIn();
      const claimed = (await api('POST', `/${id}/claim`, CARL, { guestKey })).body.tasting;
      expect(claimed.myWines.map((w) => w.wine.name)).toEqual(['Gran Reserva']);
      expect((await viewOf(id, HOST)).flight[2]).toMatchObject({ broughtBy: 'Carl', wine: null });
    });

    test('from then on it is a bottle of theirs like any member\'s: in their export, in their share of four, and its price goes with their account', async () => {
      const { eraseMemberFromTastings, tastingExportRow } = require('./tastingErasure');
      const { id, code, guestKey } = await bottlesIn({ currency: 'SEK' });
      const [, annas, carlas] = (await stored(id)).wines;
      await guestApi('PATCH', `/${id}/my-wines/${carlas._id}`, guestKey, { answer: { price: 321 } });
      await api('POST', `/${id}/claim`, CARL, { guestKey });
      const doc = await stored(id);
      expect(tastingExportRow(doc, String(CARL)).myWines[0]).toMatchObject({ wine: { name: 'Gran Reserva', addedByMe: true }, answer: { price: 321 } });
      // Nobody else's row was touched.
      expect(doc.wines.map((w) => String(w.addedBy))).toEqual([String(HOST), String(ANNA), String(CARL)]);

      await api('POST', `/${id}/start`, HOST);
      expect((await bring(id, CARL, Array(3).fill(RIOJA))).body.added).toBe(3);
      await api('DELETE', `/${id}/me`, CARL);
      // What they poured is theirs still, by their account: not a new guest's.
      expect((await guestBrings(id, (await joinGuest(code, 'Dora')).guestKey, Array(4).fill(RIOJA))).body.added).toBe(4);
      await api('POST', '/join', CARL, { code });
      expect(await bring(id, CARL, [RIOJA])).toMatchObject({ status: 400, body: { code: 'tasting_my_wines_full' } });

      await eraseMemberFromTastings(CARL);
      const after = await stored(id);
      expect(after.wines[2]).toMatchObject({ addedBy: null, broughtBy: null, label: { name: 'Gran Reserva' }, answer: { price: null, currency: null } });
      expect(String(after.wines[1]._id)).toBe(String(annas._id));
      expect(after.wines.every((w) => w.answer.price === null)).toBe(true);
      expect(JSON.stringify(after)).not.toContain(String(CARL));
    });
  });

  test('the export says no more than the screen: the bringer\'s own wine and letter, and of the others\' neither what they are nor whose', async () => {
    const { tastingExportRow } = require('./tastingErasure');
    const { id } = await bottlesIn({ currency: 'SEK' });
    await says(id, ANNA, { price: 4321 });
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
    // Of a bottle that is not theirs: that it is there, and nothing that ties it to a glass.
    expect(host.flight.slice(1)).toEqual([{ revealed: false, letter: null, wine: null }, { revealed: false, letter: null, wine: null }]);
    expect(JSON.stringify(host)).not.toMatch(/Barolo|\b4321\b|Reserva|Carla|Anna/);

    await api('POST', `/${id}/reveal`, HOST, { all: true });
    // Revealed, the wines are named; who brought which is still other people's.
    const after = JSON.stringify(tastingExportRow(await stored(id), String(HOST)));
    expect(after).toMatch(/Gran Reserva/);
    expect(after).not.toMatch(/Carla|Anna/);
  });
});
