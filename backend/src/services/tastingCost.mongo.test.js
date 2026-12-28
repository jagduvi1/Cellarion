/**
 * The cost of an evening (services/tastingCostOps, services/tastingCost and
 * every way out of a tasting: services/tastingPeopleOps, tastingErasure,
 * tastingRetentionJob), through both routers against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A share that was told to everybody must not move because a guest deletes
 * their data. The row and the share it leaves behind go in one update, which
 * asks who shares the cost in the database's own words; whether those say the
 * same as the screen, whether two taps at once are one change, and whether a
 * person who leaves in the same moment is counted once, only shows on a stored
 * document.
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
const { GUEST_RETENTION_DAYS } = require('../config/tastings');
const { inSplit, sharesStay } = require('./tastingCost');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_cost');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingCost.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('the cost of an evening (real MongoDB)', () => {
  const {
    oid, raw, api, guestApi, HOST, ANNA, BEN, CARL, OUTSIDER, newTasting, openLink, joinGuest, settle, beforeNextWrite, clearTastings,
  } = suite;
  const DAY = 24 * 60 * 60 * 1000;

  let Tasting; let audit; let notifications;
  beforeAll(async () => {
    await suite.start();
    ({ Tasting } = suite.models);
    audit = require('./audit');
    notifications = require('./notifications');
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);

  const stored = (id) => Tasting.findById(id).lean();
  const viewOf = async (id, as) => (await api('GET', `/${id}`, as)).body.tasting;
  const guestView = async (id, key) => (await guestApi('GET', `/${id}`, key)).body.tasting;
  const idOf = async (id, name) => (await viewOf(id, HOST)).tasters.find((t) => t.name === name).id;
  const note = (id, cost, as = HOST) => api('PATCH', `/${id}/cost`, as, cost);
  const costRows = () => audit.logAudit.mock.calls.filter((c) => c[1] === 'tasting.cost').map(([, , resource, detail]) => ({ id: String(resource.id), ...detail }));
  const erase = (user) => require('./tastingErasure').eraseMemberFromTastings(user);
  /** [how many share it, the share of each, the shares left behind] on the host's screen. */
  const splitOf = async (id) => { const { cost } = await viewOf(id, HOST); return [cost.heads, cost.share, cost.gone]; };
  const people = async (id) => {
    const view = await viewOf(id, HOST);
    return Object.fromEntries(view.cost.people.map((one) => [view.tasters.find((t) => t.id === one.id).name, [one.inSplit, one.paid]]));
  };

  /**
   * An evening of the host, Anna, Ben and the guests Carla and Dina, its wines
   * poured. Returns its id and the guests' keys.
   */
  const evening = async (settings = {}) => {
    const id = await newTasting({ mode: 'blind', currency: 'SEK', ...settings });
    const code = await openLink(id);
    await api('POST', '/join', ANNA, { code });
    await api('POST', '/join', BEN, { code });
    const carla = (await joinGuest(code, 'Carla')).guestKey;
    const dina = (await joinGuest(code, 'Dina')).guestKey;
    await api('POST', `/${id}/start`, HOST);
    jest.clearAllMocks();
    return { id, code, carla, dina };
  };
  const results = (id) => api('POST', `/${id}/reveal`, HOST, { all: true });
  const close = (id) => api('POST', `/${id}/close`, HOST);

  describe('who keeps it and who reads it', () => {
    test('only the host notes it: a taster is refused, to a stranger the tasting does not exist, and a guest has no way to', async () => {
      const { id, carla } = await evening();
      expect(await note(id, { total: 100 }, ANNA)).toMatchObject({ status: 403, body: { code: 'tasting_host_only' } });
      expect(await note(id, { total: 100 }, OUTSIDER)).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
      expect((await raw('PATCH', `/api/tasting-guest/${id}/cost`, { guestKey: carla, body: { total: 100 } })).status).toBe(404);
      expect((await raw('PATCH', `/api/tastings/${id}/cost`, { guestKey: carla, body: { total: 100 } })).status).toBe(401);
      expect((await stored(id)).cost).toMatchObject({ total: null, gone: 0 });
      expect(costRows()).toEqual([]);
    });

    test('nothing of it reaches anybody else before the last reveal, and after it each reads their own share', async () => {
      const { id, carla } = await evening({ showPrices: true });
      const noted = await note(id, { total: 8640, people: [{ id: await idOf(id, 'Anna'), paid: true }] });
      expect(noted).toMatchObject({ status: 200, body: { changed: ['total', 'paid'], tasting: { cost: { total: 8640, heads: 5, share: 1728 } } } });
      const seen = async () => [await viewOf(id, ANNA), await guestView(id, carla)];
      await api('POST', `/${id}/reveal`, HOST, { letters: ['A', 'B'] });
      for (const view of await seen()) {
        expect(view.cost).toBeNull();
        expect(JSON.stringify(view)).not.toMatch(/\b(8640|1728)\b/);
      }
      await results(id);
      const [anna, guest] = await seen();
      expect(anna.cost).toEqual({ total: 8640, heads: 5, share: 1728, mine: { inSplit: true, paid: true } });
      expect(guest.cost).toEqual({ total: 8640, heads: 5, share: 1728, mine: { inSplit: true, paid: false } });
      // Nobody is told by a notification either: the results are in, and that is all.
      await settle();
      expect(JSON.stringify(notifications.createNotifications.mock.calls)).not.toMatch(/\b(8640|1728)\b/);
    });

    test('a tasting that gets its first currency with the cost looks to everybody else as it did before', async () => {
      const id = await newTasting({ mode: 'blind', bring: true });
      const code = await openLink(id);
      const carla = (await joinGuest(code, 'Carla')).guestKey;
      await api('POST', '/join', ANNA, { code });
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] });
      const brought = (await api('POST', `/${id}/my-wines`, ANNA, { wines: [{ name: 'Annas Syrah' }] })).body.tasting.myWines[0].id;
      await api('PATCH', `/${id}/my-wines/${brought}`, ANNA, { answer: { price: 300 } });
      await api('POST', `/${id}/start`, HOST);
      const { tastingExportRow } = require('./tastingErasure');
      const read = async () => {
        const views = [await viewOf(id, ANNA), await viewOf(id, BEN), await guestView(id, carla)].map((view) => ({ ...view, version: 0 }));
        return [...views, JSON.parse(JSON.stringify(tastingExportRow(await stored(id), String(ANNA))))];
      };
      const before = await read();
      expect(before[0]).toMatchObject({ currency: null, myWines: [{ answer: { price: 300 } }] });
      expect((await note(id, { total: 8640, currency: 'SEK' })).body.changed).toEqual(['total', 'currency']);
      expect(await read()).toEqual(before);
      // What Anna said is in the one the host has chosen from the moment that prices are told.
      const priceOf = async () => (({ price, currency }) => [price, currency])((await viewOf(id, ANNA)).myWines[0].answer);
      expect(await priceOf()).toEqual([300, null]);
      await api('PATCH', `/${id}`, HOST, { showPrices: true });
      expect([await priceOf(), (await viewOf(id, ANNA)).currency]).toEqual([[300, 'SEK'], 'SEK']);
    });

    test('where the price is guessed, the first currency is that of every price said before it, whoever said it, also when it comes with the cost', async () => {
      const id = await newTasting({ mode: 'blind', bring: true, guessFields: ['price'] });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      const brought = (await api('POST', `/${id}/my-wines`, ANNA, { wines: [{ name: 'Annas Syrah' }] })).body.tasting.myWines[0].id;
      await api('PATCH', `/${id}/my-wines/${brought}`, ANNA, { answer: { price: 300 } });
      await note(id, { total: 8640, currency: 'SEK' });
      expect(await viewOf(id, ANNA)).toMatchObject({ currency: 'SEK', cost: null, myWines: [{ answer: { price: 300, currency: 'SEK' } }] });
    });

    test('with tastings switched off there is no such route', async () => {
      const { id } = await evening();
      require('../config/featureFlags').set({ tastings: { state: 'off' } });
      expect((await raw('PATCH', `/api/tastings/${id}/cost`, { as: HOST, body: { total: 100 } })).status).toBe(404);
    });
  });

  describe('who shares it', () => {
    test('until the results are out the split follows the people: a late guest lowers the share, one taken out raises it, one who leaves drops out', async () => {
      const { id, code, dina } = await evening();
      await note(id, { total: 1000 });
      expect(await splitOf(id)).toEqual([5, 200, 0]);
      await joinGuest(code, 'Erik');
      expect(await splitOf(id)).toEqual([6, 167, 0]);
      await note(id, { people: [{ id: await idOf(id, 'Erik'), inSplit: false }] });
      expect(await splitOf(id)).toEqual([5, 200, 0]);
      await guestApi('DELETE', `/${id}/me`, dina);
      expect(await splitOf(id)).toEqual([4, 250, 0]);
    });

    test('somebody who waits for a seat, or was only invited, is not in it until they have one', async () => {
      const { id, code } = await evening({ seats: 5 });
      await note(id, { total: 1000 });
      await api('POST', '/join', CARL, { code });
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(OUTSIDER)] });
      const view = await viewOf(id, HOST);
      expect(view.tasters.map((t) => t.state).sort()).toEqual(['invited', ...Array(5).fill('joined'), 'waiting']);
      expect([view.cost.heads, view.cost.people.length]).toEqual([5, 5]);
      const carl = await idOf(id, 'Carl');
      expect(await note(id, { people: [{ id: carl, inSplit: true }] })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      await api('PUT', `/${id}/tasters/${carl}/seat`, HOST);
      expect((await splitOf(id))[0]).toBe(6);
    });

    test('once the results are out a guest who leaves, an erased member and the 30-day purge leave every share as it was, as a count that names nobody', async () => {
      const { runTastingRetention } = require('./tastingRetentionJob');
      const { id, carla, dina } = await evening();
      await note(id, { total: 1000, people: [{ id: await idOf(id, 'Carla'), paid: true }] });
      await results(id);
      await guestApi('DELETE', `/${id}/me`, carla);
      expect(await splitOf(id)).toEqual([5, 200, 1]);
      await close(id);
      await erase(BEN);
      expect(await splitOf(id)).toEqual([5, 200, 2]);
      expect((await guestView(id, dina)).cost).toMatchObject({ share: 200, heads: 5 });
      await runTastingRetention({ now: Date.now() + (GUEST_RETENTION_DAYS + 1) * DAY });
      expect(await people(id)).toEqual({ 'Hanna Host': [true, false], Anna: [true, false] });
      expect(await splitOf(id)).toEqual([5, 200, 3]);
      expect((await viewOf(id, ANNA)).cost).toEqual({ total: 1000, heads: 5, share: 200, mine: { inSplit: true, paid: false } });
      const { cost, tasters } = await stored(id);
      expect([cost, tasters.length]).toEqual([{ total: 1000, gone: 3 }, 2]);
    });

    test.each(['reveal', 'close'])('somebody who sits down in the moment the results come out had their seat before them, and shares it: %s', async (how) => {
      const { id, code } = await evening();
      await note(id, { total: 1000 });
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('POST', '/join', OUTSIDER, { code }));
      expect((await (how === 'reveal' ? results(id) : close(id))).status).toBe(200);
      expect(waylaid.used).toBe(true);
      expect(await people(id)).toMatchObject({ Olle: [true, false] });
      expect(await splitOf(id)).toEqual([6, 167, 0]);
      expect((await viewOf(id, OUTSIDER)).cost.share).toBe(167);
    });

    test('somebody the host adds after the results is not in it until the host ticks them, and coming and going again adds nothing', async () => {
      const { runTastingRetention } = require('./tastingRetentionJob');
      const { id } = await evening();
      await note(id, { total: 1000 });
      await results(id);
      // Nobody comes in by themselves any more; people on paper the host adds until the tasting is closed.
      await api('POST', `/${id}/paper-tasters`, HOST, { names: ['Olle', 'Pelle'] });
      expect(await splitOf(id)).toEqual([5, 200, 0]);
      expect(await people(id)).toMatchObject({ Olle: [false, false], Pelle: [false, false] });
      await note(id, { people: [{ id: await idOf(id, 'Pelle'), inSplit: true }] });
      expect(await splitOf(id)).toEqual([6, 167, 0]);
      // All four guests go. Whom the host had ticked leaves a share like the two who were there, and the other one none.
      await close(id);
      await runTastingRetention({ now: Date.now() + (GUEST_RETENTION_DAYS + 1) * DAY });
      expect((await stored(id)).tasters).toHaveLength(3);
      expect(await splitOf(id)).toEqual([6, 167, 3]);
    });

    test('whom the host takes out once the results are out leaves their share too: what the others owe does not grow for it, and the host drops the share by itself', async () => {
      const { id } = await evening();
      await note(id, { total: 1000 });
      await results(id);
      await close(id);
      await api('DELETE', `/${id}/tasters/${await idOf(id, 'Carla')}`, HOST);
      expect(await splitOf(id)).toEqual([5, 200, 1]);
      // Somebody the host had taken out of the split leaves none.
      await note(id, { people: [{ id: await idOf(id, 'Dina'), inSplit: false }] });
      await api('DELETE', `/${id}/tasters/${await idOf(id, 'Dina')}`, HOST);
      expect(await splitOf(id)).toEqual([4, 250, 1]);
      expect((await note(id, { gone: 0, shown: { gone: 1 } })).body.changed).toEqual(['gone']);
      expect(await splitOf(id)).toEqual([3, 334, 0]);
    });

    test('the shares left behind go when the host takes them out, and not one that was left since they looked', async () => {
      const { id, carla, dina } = await evening();
      await note(id, { total: 1000 });
      await results(id);
      await guestApi('DELETE', `/${id}/me`, carla);
      await guestApi('DELETE', `/${id}/me`, dina);
      expect(await note(id, { gone: 0, shown: { gone: 1 } })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(await splitOf(id)).toEqual([5, 200, 2]);
      // One more leaves between the read and the write: that is found too.
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('DELETE', `/${id}/me`, BEN), (filter) => JSON.stringify(filter).includes('cost.gone'));
      expect((await note(id, { gone: 0, shown: { gone: 2 } })).status).toBe(409);
      expect(waylaid.used).toBe(true);
      expect((await note(id, { gone: 0, shown: { gone: 3 } })).body.changed).toEqual(['gone']);
      expect(await splitOf(id)).toEqual([2, 500, 0]);
      expect((await note(id, { gone: 0, shown: { gone: 3 } })).body.changed).toEqual([]);
      expect(costRows().map(({ gone }) => gone)).toEqual([undefined, 'cleared']);
    });

    test('the count a deletion keeps is of the very people the screen says share it', async () => {
      const [out, early, late] = [new Date('2027-01-15T22:00:00Z'), new Date('2027-01-15T19:00:00Z'), new Date('2027-01-16T09:00:00Z')];
      const rows = [];
      for (const state of ['joined', 'invited', 'declined', 'waiting']) {
        for (const costParts of [undefined, null, 0, 1, 2]) {
          for (const joinedAt of [undefined, null, early, out, late]) rows.push({ _id: oid(), user: oid(), role: 'taster', state, costParts, joinedAt });
        }
      }
      const stages = [
        { status: 'planned' }, { status: 'running' }, { status: 'revealed', revealedAt: out }, { status: 'closed', revealedAt: out, closedAt: late },
        { status: 'closed', revealedAt: null, closedAt: out },
      ];
      for (const stage of stages) {
        const _id = oid();
        // Written past the model, as documents from before these fields are.
        await Tasting.collection.insertOne({ _id, host: HOST, name: 'As it is', ...stage, tasters: rows, wines: [], entries: [] });
        for (const them of [{ $lte: ['$$row._id', rows[49]._id] }, { $gt: ['$$row._id', rows[49]._id] }]) await Tasting.updateOne({ _id }, sharesStay(them), { updatePipeline: true });
        const wanted = ['revealed', 'closed'].includes(stage.status) ? rows.filter((row) => inSplit(stage, row)).length : 0;
        expect([stage.status, (await stored(_id)).cost.gone]).toEqual([stage.status, wanted]);
        if (wanted) expect(wanted).toBeGreaterThan(10);
      }
    });
  });

  describe('a note that is kept', () => {
    test('a closed tasting takes one while it takes no score, and noting it moves nothing else: not when it was last changed', async () => {
      const { id } = await evening();
      await results(id);
      await close(id);
      const before = await stored(id);
      expect((await api('PUT', `/${id}/entries/A`, ANNA, { score: 90 })).status).toBe(409);
      expect(await note(id, { total: 2940.5 })).toMatchObject({ status: 200, body: { tasting: { status: 'closed', cost: { total: 2940.5, share: 589 } } } });
      const after = await stored(id);
      expect(after.updatedAt).toEqual(before.updatedAt);
      expect(after.version).toBe(before.version + 1);
      expect({ ...after, cost: null, version: 0 }).toEqual({ ...before, cost: null, version: 0 });
    });

    test('what was so already bumps nothing and is not logged, and says so', async () => {
      const { id } = await evening();
      const anna = await idOf(id, 'Anna');
      await note(id, { total: 1000, people: [{ id: anna, paid: true }] });
      const { version } = await stored(id);
      expect((await note(id, { total: 1000, currency: 'SEK', people: [{ id: anna, inSplit: true, paid: true }], gone: 0 })).body).toMatchObject({ changed: [], tasting: { version } });
      expect((await stored(id)).version).toBe(version);
      expect(costRows()).toHaveLength(1);
    });

    test('the same tap twice in one moment is one change', async () => {
      const { id } = await evening();
      await note(id, { total: 1000 });
      const [anna, { version }] = [await idOf(id, 'Anna'), await stored(id)];
      jest.clearAllMocks();
      const answers = await Promise.all(Array.from({ length: 5 }, () => note(id, { people: [{ id: anna, paid: true }] })));
      expect(answers.map(({ status }) => status)).toEqual(Array(5).fill(200));
      expect(answers.flatMap(({ body }) => body.changed)).toEqual(['paid']);
      expect((await stored(id)).version).toBe(version + 1);
      expect(costRows()).toEqual([{ id, paid: 1, via: 'rest' }]);
    });

    test('ticks for different people in one moment all stay', async () => {
      const { id } = await evening();
      await note(id, { total: 1000 });
      const ids = await Promise.all(['Hanna Host', 'Anna', 'Ben', 'Carla', 'Dina'].map((name) => idOf(id, name)));
      await Promise.all(ids.map((one) => note(id, { people: [{ id: one, paid: true }] })));
      expect(Object.values(await people(id))).toEqual(Array(5).fill([true, true]));
    });

    test('a person who leaves, and a total that goes, between the read and the write stop the tick that rested on them', async () => {
      const { id, carla } = await evening();
      await note(id, { total: 1000 });
      const [guest, anna] = [await idOf(id, 'Carla'), await idOf(id, 'Anna')];
      const ofCost = (filter) => JSON.stringify(filter).includes('costPaid');
      beforeNextWrite('findOneAndUpdate', () => guestApi('DELETE', `/${id}/me`, carla), ofCost);
      expect(await note(id, { people: [{ id: anna, paid: true }, { id: guest, paid: true }] })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect((await people(id)).Anna).toEqual([true, false]);
      beforeNextWrite('findOneAndUpdate', () => note(id, { total: null }), ofCost);
      expect((await note(id, { people: [{ id: anna, paid: true }] })).status).toBe(409);
      expect((await people(id)).Anna).toEqual([true, false]);
    });

    test('a total typed days ago gives way to the one that was noted since, and goes in over the ones its writer had seen', async () => {
      const { id } = await evening();
      await note(id, { total: 100, shown: { totals: [null], currencies: ['SEK'] } });
      // Corrected on the same phone, where 100 is known to be on its way.
      expect((await note(id, { total: 2940, shown: { totals: [null, 100], currencies: ['SEK'] } })).body.changed).toEqual(['total']);
      await note(id, { total: 3120 });
      jest.clearAllMocks();
      expect(await note(id, { total: 2940, shown: { totals: [null], currencies: ['SEK'] } })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      // Nor in the same moment.
      const waylaid = beforeNextWrite('findOneAndUpdate', () => note(id, { total: 3200 }), (filter) => JSON.stringify(filter).includes('cost.total'));
      expect((await note(id, { total: 2940, shown: { totals: [3120], currencies: ['SEK'] } })).status).toBe(409);
      expect([waylaid.used, (await stored(id)).cost.total]).toEqual([true, 3200]);
      expect(costRows()).toHaveLength(1);
    });

    test('a note of a host whose account goes in the same moment does not land on whoever gets the tasting', async () => {
      const { id } = await evening();
      const waylaid = beforeNextWrite('findOneAndUpdate', () => erase(HOST), (filter) => JSON.stringify(filter).includes('cost.total'));
      expect(await note(id, { total: 5000 })).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
      expect(waylaid.used).toBe(true);
      const { cost, host } = await stored(id);
      expect([String(host), cost]).toEqual([String(ANNA), { total: null, gone: 0 }]);
    });

    test('a cleared total comes back to the ticks there were', async () => {
      const { id } = await evening();
      await note(id, { total: 1000, people: [{ id: await idOf(id, 'Anna'), paid: true }] });
      await results(id);
      expect((await note(id, { total: null })).body.tasting.cost).toMatchObject({ total: null, share: null });
      expect((await viewOf(id, ANNA)).cost).toBeNull();
      await note(id, { total: 1200 });
      expect((await viewOf(id, ANNA)).cost).toMatchObject({ total: 1200, share: 240, mine: { paid: true } });
    });

    test('the log says what kind of change it was, never who or how much', async () => {
      const { id } = await evening();
      const [anna, ben] = [await idOf(id, 'Anna'), await idOf(id, 'Ben')];
      await note(id, { total: 8640, people: [{ id: anna, paid: true }, { id: ben, inSplit: false }] });
      await note(id, { total: null });
      expect(costRows()).toEqual([{ id, total: 'set', split: 1, paid: 1, via: 'rest' }, { id, total: 'cleared', via: 'rest' }]);
      expect(JSON.stringify(costRows())).not.toMatch(new RegExp(`8640|${anna}|${ben}`));
    });
  });

  describe('its currency', () => {
    test('a tasting without one gets it with the amount, and so do the prices said before', async () => {
      const { id } = await evening({ currency: undefined });
      const [, , rioja] = (await viewOf(id, HOST)).flight;
      await api('PATCH', `/${id}/wines/${rioja.id}`, HOST, { answer: { price: 150 } });
      expect(await note(id, { total: 100 })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/which currency/) } });
      expect((await note(id, { total: 100, currency: 'EUR' })).body).toMatchObject({ changed: ['total', 'currency'], tasting: { currency: 'EUR' } });
      expect((await stored(id)).wines.map(({ answer }) => [answer.price, answer.currency])).toEqual([[600, 'SEK'], [null, null], [150, 'EUR']]);
    });

    test('an amount is never stored in another currency than the one it was typed beside: not one set since, nor one set in the same moment', async () => {
      const { id } = await evening();
      const inEuro = () => api('PATCH', `/${id}`, HOST, { currency: 'EUR' });
      // It says no currency, so it is in the one the tasting had when it came.
      const waylaid = beforeNextWrite('findOneAndUpdate', inEuro, (filter) => JSON.stringify(filter).includes('cost.total'));
      expect(await note(id, { total: 2940 })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(waylaid.used).toBe(true);
      // A screen that still says SEK.
      expect((await note(id, { total: 2940, shown: { totals: [null], currencies: ['SEK'] } })).status).toBe(409);
      expect(await stored(id)).toMatchObject({ currency: 'EUR', cost: { total: null } });
      expect((await note(id, { total: 2940, shown: { totals: [null], currencies: ['EUR'] } })).body.tasting).toMatchObject({ currency: 'EUR', cost: { total: 2940 } });
      // And one that is noted just before the currency beside it changes stays what it is.
      const again = beforeNextWrite('findOneAndUpdate', () => note(id, { total: 3120 }), (filter) => JSON.stringify(filter).includes('currency'));
      expect((await note(id, { currency: 'SEK', shown: { totals: [2940], currencies: ['EUR'] } })).status).toBe(409);
      expect([again.used, await stored(id)]).toMatchObject([true, { currency: 'EUR', cost: { total: 3120 } }]);
    });

    test('while the evening has a cost its currency is not cleared from under it', async () => {
      const { id } = await evening();
      await note(id, { total: 100 });
      expect((await api('PATCH', `/${id}`, HOST, { currency: null })).body.tasting.currency).toBe('USD');
      await note(id, { total: null });
      expect((await api('PATCH', `/${id}`, HOST, { currency: null })).body.tasting.currency).toBeNull();
      // Nor in the same moment as it is noted.
      await api('PATCH', `/${id}`, HOST, { currency: 'SEK' });
      beforeNextWrite('findOneAndUpdate', () => note(id, { total: 100 }), (filter) => 'cost.total' in filter);
      expect((await api('PATCH', `/${id}`, HOST, { currency: null })).status).toBe(409);
      expect(await stored(id)).toMatchObject({ currency: 'SEK', cost: { total: 100 } });
    });

    test('the currency the guesses were made in, or the closed results show their prices in, stays', async () => {
      const { id } = await evening({ guessFields: ['price'] });
      expect(await note(id, { total: 100, currency: 'EUR' })).toMatchObject({ status: 409, body: { code: 'tasting_not_planned' } });
      expect((await stored(id)).cost.total).toBeNull();
      const { id: shown } = await evening({ showPrices: true });
      await results(shown);
      await close(shown);
      expect(await note(shown, { currency: 'EUR' })).toMatchObject({ status: 409, body: { code: 'tasting_closed' } });
      expect((await note(shown, { total: 100 })).body.tasting).toMatchObject({ currency: 'SEK', cost: { total: 100 } });
    });
  });

  describe('what goes with a person', () => {
    const exportOf = async (id, user) => {
      const { tastingExportRow } = require('./tastingErasure');
      return tastingExportRow(await stored(id), String(user));
    };

    test('a member\'s export has their own share and tick, from the moment their screen does, and nobody else\'s', async () => {
      const { id } = await evening();
      await note(id, { total: 1000, people: [{ id: await idOf(id, 'Anna'), paid: true }, { id: await idOf(id, 'Ben'), inSplit: false }] });
      expect((await exportOf(id, ANNA)).cost).toBeNull();
      await results(id);
      expect((await exportOf(id, ANNA)).cost).toEqual({ total: 1000, currency: 'SEK', people: 4, share: 250, inSplit: true, paid: true });
      expect((await exportOf(id, HOST)).cost).toEqual({ total: 1000, currency: 'SEK', people: 4, share: 250, inSplit: true, paid: false });
      expect((await exportOf(id, BEN)).cost).toBeNull();
    });

    test('erasing the host takes their note with it: whoever gets the tasting reads no total, nobody\'s tick and no share left behind', async () => {
      const { id, carla } = await evening();
      await note(id, { total: 1000, people: [{ id: await idOf(id, 'Ben'), paid: true }, { id: await idOf(id, 'Dina'), inSplit: false }] });
      await results(id);
      await guestApi('DELETE', `/${id}/me`, carla);
      expect(await splitOf(id)).toEqual([4, 250, 1]);
      expect(await erase(HOST)).toMatchObject({ handedOver: 1 });
      const { cost, tasters } = await stored(id);
      expect(cost).toEqual({ total: null, gone: 0 });
      expect(tasters.map((t) => [t.costParts, t.costPaid])).toEqual(Array(3).fill([null, false]));
      expect((await viewOf(id, ANNA)).cost).toMatchObject({ total: null, share: null, gone: 0, heads: 3 });
      expect((await viewOf(id, BEN)).cost).toBeNull();
      // And keeps one of their own.
      expect((await note(id, { total: 300 }, ANNA)).body.tasting.cost).toMatchObject({ share: 100, heads: 3 });
    });

    test('a guest who takes their seat along to an account keeps their share and its tick', async () => {
      const { id, carla } = await evening();
      await note(id, { total: 1000, people: [{ id: await idOf(id, 'Carla'), paid: true }] });
      await results(id);
      await api('POST', `/${id}/claim`, CARL, { guestKey: carla });
      expect((await viewOf(id, CARL)).cost).toEqual({ total: 1000, heads: 5, share: 200, mine: { inSplit: true, paid: true } });
      expect(await splitOf(id)).toEqual([5, 200, 0]);
    });
  });
});
