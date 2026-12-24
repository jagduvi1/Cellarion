/**
 * Erasing the account of a member who hosts tastings
 * (services/tastingErasure.eraseMemberFromTastings, and the count of their
 * invitations in services/userData/community.js) against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A tasting belongs to a group, and its host's erasure must leave the others
 * one they can still open and run: with a host who is in it, and without what
 * was the erased member's alone. The heir is found by a read and named by a
 * write; whether the write still holds when the heir leaves in between only
 * shows on a stored document.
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

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_erasure');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingErasure.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('erasing a host (real MongoDB)', () => {
  const {
    oid, api, guestApi, HOST, ANNA, BEN, CARL, CHABLIS, newBottle, newTasting, joinGuest, beforeNextWrite, clearTastings,
  } = suite;

  let Tasting; let eraseMemberFromTastings;

  beforeAll(async () => {
    await suite.start();
    ({ Tasting } = suite.models);
    ({ eraseMemberFromTastings } = require('./tastingErasure'));
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);

  /** A member with a cellar and a bottle in it, who is about to leave. */
  const leavingHost = async () => {
    const [user, cellar] = [oid(), oid()];
    await mongoose.connection.collection('users').insertOne({
      _id: user, username: `leaving${user}`, displayName: 'Leaving Host', email: `${user}@example.invalid`,
    });
    await mongoose.connection.collection('cellars').insertOne({ _id: cellar, user, name: 'Theirs', members: [], deletedAt: null });
    return { user, bottle: await newBottle({ user, cellar, price: 450, currency: 'SEK' }) };
  };
  /** Their tasting with Anna and then Ben at the table, Anna there the longest; returns its id. */
  const hostedBy = async ({ user, bottle }, settings = {}) => {
    const created = await api('POST', '', user, {
      name: 'The last one', mode: 'open', place: 'Storgatan 5', currency: 'SEK', guessFields: ['price'],
      wines: [{ bottleId: String(bottle) }, { wineId: String(CHABLIS) }], ...settings,
    });
    const { id } = created.body.tasting;
    const code = (await api('PUT', `/${id}/join-link`, user, { open: true })).body.tasting.join.code;
    await api('POST', '/join', ANNA, { code });
    await api('POST', '/join', BEN, { code });
    // Two joins can land in the same millisecond; who came first is made plain.
    await Tasting.updateOne({ _id: id }, { $set: { 'tasters.$[anna].joinedAt': new Date(Date.now() - 60000) } }, { arrayFilters: [{ 'anna.user': ANNA }] });
    return { id, code };
  };
  const seatsOf = (stored) => stored.tasters.map((t) => [t.user ? String(t.user) : t.guestName, t.role]);

  test('a tasting that never started goes with its host, whoever had joined it', async () => {
    const leaving = await leavingHost();
    const { id, code } = await hostedBy(leaving);
    const { guestKey } = await joinGuest(code, 'Carla');
    // The same for one that was called off: closed without a wine poured.
    const { id: calledOff } = await hostedBy(leaving, { name: 'Called off' });
    await api('POST', `/${calledOff}/close`, leaving.user);

    expect(await eraseMemberFromTastings(leaving.user)).toEqual({ handedOver: 0, deleted: 2, left: 0 });
    expect(await Tasting.findById(id).lean()).toBeNull();
    expect(await Tasting.findById(calledOff).lean()).toBeNull();
    // To the others it is a tasting that is no longer there, not one of theirs to run.
    expect((await api('GET', `/${id}`, ANNA)).status).toBe(404);
    expect((await guestApi('GET', `/${id}`, guestKey)).status).toBe(404);
    expect((await api('GET', '', ANNA)).body.tastings).toEqual([]);
  });

  test('a started one goes to the member who has been in it longest, without its place and without what the host\'s bottles cost', async () => {
    const leaving = await leavingHost();
    const { id } = await hostedBy(leaving);
    await api('POST', `/${id}/start`, leaving.user);
    await api('PUT', `/${id}/entries/A`, leaving.user, { score: 66 });
    await api('PUT', `/${id}/entries/A`, ANNA, { score: 88, guess: { price: 400 } });
    const before = await Tasting.findById(id).lean();
    expect(before.wines[0].answer).toMatchObject({ price: 450, currency: 'SEK' });

    expect(await eraseMemberFromTastings(leaving.user)).toEqual({ handedOver: 1, deleted: 0, left: 1 });
    const stored = await Tasting.findById(id).lean();
    expect(String(stored.host)).toBe(String(ANNA));
    expect(seatsOf(stored)).toEqual([[String(ANNA), 'host'], [String(BEN), 'taster']]);
    expect(stored.entries.map((e) => e.score)).toEqual([88]);
    // What the erased member paid is theirs; what the wine is stays for the game.
    expect(stored.wines.map((w) => [w.addedBy, w.answer.price, w.answer.currency])).toEqual([[null, null, null], [null, null, null]]);
    expect(stored.wines[0].answer).toMatchObject({ vintage: '2016', producer: 'Brovia', country: { name: 'Italy' } });
    expect(stored.version).toBeGreaterThan(before.version);
    expect(JSON.stringify(stored)).not.toContain(String(leaving.user));
    // Where it was is often the home of who left; what the evening was stays.
    expect(before.place).toBe('Storgatan 5');
    expect(stored).toMatchObject({ place: '', name: 'The last one' });

    const anna = (await api('GET', `/${id}`, ANNA)).body.tasting;
    expect(anna.can).toMatchObject({ reveal: true, close: true, delete: true });
    expect(JSON.stringify(anna)).not.toMatch(/"price":\s*450/);
    expect((await api('POST', `/${id}/reveal`, ANNA, { all: true })).body.tasting.status).toBe('revealed');
  });

  test.each(['helper', 'split'])('the key is never left to a role nobody has (%s): a helper who becomes the host goes on holding it, and any other new host is told nothing', async (keyHolder) => {
    const leaving = await leavingHost();
    const evening = async (helper) => {
      const { id } = await hostedBy(leaving, { mode: 'double_blind', keyHolder, guessFields: [] });
      const { tasters } = (await api('GET', `/${id}`, leaving.user)).body.tasting;
      await api('PUT', `/${id}/helper`, leaving.user, { tasterId: tasters.find((t) => t.name === helper).id });
      await api('POST', `/${id}/start`, leaving.user);
      return id;
    };
    const [annaHelps, benHelps] = [await evening('Anna'), await evening('Ben')];
    expect(await eraseMemberFromTastings(leaving.user)).toMatchObject({ handedOver: 2 });
    const viewOf = async (id, as) => (await api('GET', `/${id}`, as)).body.tasting;
    const named = (view) => view.glasses.filter((g) => g.wine).length;

    const hers = await viewOf(annaHelps, ANNA);
    expect(hers).toMatchObject({ mode: 'blind', keyHolder: 'host', card: null, me: { role: 'host', holdsKey: true } });
    expect(named(hers)).toBe(2);
    expect(named(await viewOf(annaHelps, BEN))).toBe(0);
    // Ben still holds it, or his card, and Anna tastes as blind as she did.
    const other = await viewOf(benHelps, ANNA);
    expect(other).toMatchObject({ mode: 'double_blind', keyHolder, me: { role: 'host', holdsKey: false } });
    expect(named(other)).toBe(0);
    const ben = await viewOf(benHelps, BEN);
    expect(keyHolder === 'split' ? ben.card.length : named(ben)).toBe(2);
  });

  test('a wine the member put in a flight that is somebody else\'s stays, without their name on it or what it cost them', async () => {
    const leaving = await leavingHost();
    const id = await newTasting({ mode: 'open' });
    await Tasting.updateOne({ _id: id }, { $set: { 'wines.0.addedBy': leaving.user, 'wines.0.answer.price': 450, 'wines.0.answer.currency': 'SEK' } });

    expect(await eraseMemberFromTastings(leaving.user)).toEqual({ handedOver: 0, deleted: 0, left: 0 });
    const stored = await Tasting.findById(id).lean();
    expect(stored.wines).toHaveLength(3);
    expect([stored.wines[0].addedBy, stored.wines[0].answer.price, stored.wines[0].answer.currency]).toEqual([null, null, null]);
    expect(String(stored.wines[1].addedBy)).toBe(String(HOST));
    expect(String(stored.host)).toBe(String(HOST));
  });

  test('a tasting that was closed without its figures keeps the ones the table saw, the best buy with them', async () => {
    const leaving = await leavingHost();
    const { id } = await hostedBy(leaving, { showPrices: true });
    await Tasting.updateOne({ _id: id }, { $set: { 'wines.1.answer.price': 900, 'wines.1.answer.currency': 'SEK' } });
    await api('POST', `/${id}/start`, leaving.user);
    for (const [letter, scores] of [['A', [95, 85, 90]], ['B', [70, 80, 90]]]) {
      for (const [i, as] of [leaving.user, ANNA, BEN].entries()) await api('PUT', `/${id}/entries/${letter}`, as, { score: scores[i] });
    }
    await api('POST', `/${id}/close`, leaving.user);
    const figures = async () => {
      const { wines, headToHead, bestValue } = await Tasting.findById(id).lean();
      return { results: wines.map((wine) => wine.result), headToHead, bestValue };
    };
    const asClosed = await figures();
    expect(asClosed).toMatchObject({ results: [{ average: 90, count: 3 }, { average: 80, count: 3 }], headToHead: { first: 'A', forFirst: 2 }, bestValue: 'A' });
    await Tasting.updateOne({ _id: id }, { $set: { 'wines.$[].result': null, headToHead: null, bestValue: null } });

    expect(await eraseMemberFromTastings(leaving.user)).toMatchObject({ handedOver: 1, left: 1 });
    const stored = await Tasting.findById(id).lean();
    expect(stored.entries).toHaveLength(4);
    expect(stored.wines.map((wine) => wine.answer.price)).toEqual([null, null]);
    expect(await figures()).toEqual(asClosed);
  });

  test('when the heir leaves in the same moment, the next member gets it', async () => {
    const leaving = await leavingHost();
    const { id } = await hostedBy(leaving);
    await api('POST', `/${id}/start`, leaving.user);
    // Anna is read as the heir, and has left by the time the tasting is handed to her.
    const waylaid = beforeNextWrite('updateOne', () => api('DELETE', `/${id}/me`, ANNA), (filter) => 'host' in filter);

    expect(await eraseMemberFromTastings(leaving.user)).toMatchObject({ handedOver: 1, deleted: 0 });
    expect(waylaid.used).toBe(true);
    const stored = await Tasting.findById(id).lean();
    expect(String(stored.host)).toBe(String(BEN));
    expect(seatsOf(stored)).toEqual([[String(BEN), 'host']]);
    expect((await api('GET', `/${id}`, BEN)).body.tasting.can.close).toBe(true);
  });

  test('a member the tasting has just been handed to can neither leave it nor be taken out of it: it is never without its host', async () => {
    const leaving = await leavingHost();
    for (const goes of ['leaves', 'is taken out']) {
      const { id } = await hostedBy(leaving);
      const { tasters } = (await api('POST', `/${id}/start`, leaving.user)).body.tasting;
      const annas = tasters.find((t) => t.name === 'Anna').id;
      // Anna is a taster when it is read; the host's account is gone, and the tasting hers, before it is written.
      const waylaid = beforeNextWrite('findOneAndUpdate', () => Tasting.updateOne(
        { _id: id }, { $set: { host: ANNA, 'tasters.$[anna].role': 'host' } }, { arrayFilters: [{ 'anna._id': annas }] },
      ));
      const res = goes === 'leaves' ? await api('DELETE', `/${id}/me`, ANNA) : await api('DELETE', `/${id}/tasters/${annas}`, leaving.user);
      expect(waylaid.used).toBe(true);
      expect([goes, res.status, res.body.error]).toEqual([goes, 400, expect.stringMatching(/^The host cannot .*delete the tasting instead/)]);
      expect((await api('GET', `/${id}`, ANNA)).body.tasting).toMatchObject({ me: { role: 'host' }, can: { close: true } });
      await Tasting.deleteOne({ _id: id });
    }
  });

  test('a leave that crosses the whole erasure of the host\'s account leaves the tasting with the one it was handed to', async () => {
    const leaving = await leavingHost();
    const { id } = await hostedBy(leaving);
    await api('POST', `/${id}/start`, leaving.user);
    beforeNextWrite('findOneAndUpdate', () => eraseMemberFromTastings(leaving.user));
    expect((await api('DELETE', `/${id}/me`, ANNA)).status).toBe(400);
    const stored = await Tasting.findById(id).lean();
    expect(String(stored.host)).toBe(String(ANNA));
    expect(seatsOf(stored)).toEqual([[String(ANNA), 'host'], [String(BEN), 'taster']]);
  });

  test('when the last member leaves in the same moment, the tasting is deleted, guests and all', async () => {
    const leaving = await leavingHost();
    const { id, code } = await hostedBy(leaving);
    await joinGuest(code, 'Carla');
    await api('POST', `/${id}/start`, leaving.user);
    await api('DELETE', `/${id}/me`, BEN);
    const waylaid = beforeNextWrite('updateOne', () => api('DELETE', `/${id}/me`, ANNA), (filter) => 'host' in filter);

    expect(await eraseMemberFromTastings(leaving.user)).toMatchObject({ handedOver: 0, deleted: 1 });
    expect(waylaid.used).toBe(true);
    expect(await Tasting.findById(id).lean()).toBeNull();
  });

  test('the count of a host\'s invitations is in their export, without a name, and goes with the account', async () => {
    const { REGISTRY } = require('./userDataRegistry');
    const { TastingInviteBudget } = suite.models;
    const entry = REGISTRY.find((e) => e.model === TastingInviteBudget);
    const leaving = await leavingHost();
    const { id } = await hostedBy(leaving);
    await api('POST', `/${id}/invitations`, leaving.user, { userIds: [String(CARL)] });
    // Somebody else's count is not theirs.
    const annas = (await api('POST', '', ANNA, { name: 'Anna\'s own' })).body.tasting.id;
    await api('POST', `/${annas}/invitations`, ANNA, { userIds: [String(CARL), String(BEN)] });

    const ctx = { userId: leaving.user, truncated: {} };
    const exported = await entry.exportFragment(ctx);
    expect(exported).toEqual({ tastingInvitationsSent: [{ at: expect.any(Date), members: 1 }] });
    expect(ctx.truncated).toEqual({});

    await entry.purge(ctx);
    expect(await TastingInviteBudget.countDocuments({ user: leaving.user })).toBe(0);
    expect((await TastingInviteBudget.findOne({ user: ANNA }).lean()).batches.map((batch) => batch.members)).toEqual([2]);
  });
});
