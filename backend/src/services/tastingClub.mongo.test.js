/**
 * Where the parts of a club's evening meet: a tasting of a group that has a
 * number of seats and a waiting list, whose cost is shared and whose host writes
 * about it, through the routers against a REAL MongoDB. Each part has a suite of
 * its own beside its service; here is what neither of two can say alone.
 *
 * WHY THIS TEST EXISTS:
 * Three moments belong to all of the parts, and each is one write: the host
 * takes somebody out, the tasting closes, and its host's account is erased. What
 * one part puts into such a write must not push out what another has there.
 *
 * Needs CONTRACT_MONGO_URI; skipped without it. Shares its members and its app
 * with routes/tastings.mongo.test.js (routes/tastings.mongo.fixtures.js).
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
const { groupHelpers } = require('../routes/tastingGroups.mongo.fixtures');
const { GUEST_RETENTION_DAYS } = require('../config/tastings');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_club');
const describeWithMongo = suite.uri ? describe : describe.skip;
const DAY = 24 * 60 * 60 * 1000;
if (!suite.uri) console.warn('services/tastingClub.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('an evening of a club, with seats, a cost and a write-up (real MongoDB)', () => {
  const { api, guestApi, HOST, ANNA, BEN, CARL, openLink, joinGuest, beforeNextWrite, clearTastings } = suite;
  const { page, newGroup, newEvening } = groupHelpers(suite);

  let Tasting; let TastingGroup;
  beforeAll(async () => {
    await suite.start();
    ({ Tasting, TastingGroup } = suite.models);
    await TastingGroup.syncIndexes();
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);
  afterEach(() => TastingGroup.deleteMany({}));

  const ok = (res) => { if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`); return res.body; };
  const stored = (id) => Tasting.findById(id).lean();
  const viewOf = async (id, as) => (await api('GET', `/${id}`, as)).body.tasting;
  const accept = (id, user) => api('POST', `/${id}/respond`, user, { accept: true });
  const seatInGroup = (id, user) => api('POST', `/${id}/seat`, user);
  const rowOf = async (id, user) => (await stored(id)).tasters.find((row) => String(row.user) === String(user)) || null;
  const takeOut = async (id, user) => api('DELETE', `/${id}/tasters/${(await rowOf(id, user))._id}`, HOST);
  const onPage = async (group, id, as) => (await page(group, as)).history.rows.find((row) => row.id === id);

  /**
   * The next evening of a group of four, for two: the host and Anna have the
   * seats, Ben waits for one, and Carl has not answered. It cost 1000.
   */
  const clubEvening = async () => {
    const group = await newGroup({ joined: [ANNA, BEN, CARL] });
    const id = await newEvening(group, HOST, { mode: 'blind', seats: 2, place: 'Storgatan 5', wines: [{ name: 'One' }, { name: 'Two' }] });
    await accept(id, ANNA);
    await accept(id, BEN);
    await api('PATCH', `/${id}/cost`, HOST, { total: 1000, currency: 'SEK' });
    return { group, id };
  };

  test('a group\'s evening invites everybody in it, however few seats there are, and the yeses past them wait', async () => {
    const { id } = await clubEvening();
    const { tasters } = await stored(id);
    expect(tasters.map((row) => [String(row.user), row.state])).toEqual([[String(HOST), 'joined'], [String(ANNA), 'joined'], [String(BEN), 'waiting'], [String(CARL), 'invited']]);
    expect((await viewOf(id, CARL)).me.offer).toBe('waiting');
  });

  test('who waits for a seat stays where they are in the line when they reach for one through the group, and the group\'s page opens the evening for them', async () => {
    const { group, id } = await clubEvening();
    expect(await onPage(group, id, BEN)).toMatchObject({ mine: 'waiting', canJoin: false, tasters: 2 });
    const before = await stored(id);
    expect(await seatInGroup(id, BEN)).toMatchObject({ status: 200, body: { already: true, waiting: true, tasting: { me: { state: 'waiting', place: 1 } } } });
    expect((await stored(id)).version).toBe(before.version);
    // To the others the page says nothing of a line.
    expect(JSON.stringify(await page(group, ANNA))).not.toContain('waiting');
  });

  test('whom the host takes out before the results stays out, their seat goes to the first in line, and they leave no share of the cost: in one write', async () => {
    const { group, id } = await clubEvening();
    let atOnce;
    // The write after the one that takes her out is the seat that goes to Ben.
    const waylaid = beforeNextWrite('findOneAndUpdate', async () => { atOnce = await stored(id); }, (filter) => JSON.stringify(filter.$and || []).includes('"state":"waiting"'));
    expect((await takeOut(id, ANNA)).status).toBe(200);
    expect(waylaid.used).toBe(true);
    expect(atOnce).toMatchObject({ keptOut: [ANNA], cost: { total: 1000, gone: 0 } });
    expect(atOnce.tasters.map((row) => row.state)).toEqual(['joined', 'waiting', 'invited']);

    expect((await rowOf(id, BEN)).state).toBe('joined');
    expect((await viewOf(id, HOST)).cost).toMatchObject({ heads: 2, share: 500, gone: 0 });
    expect(await onPage(group, id, ANNA)).toMatchObject({ mine: null, canJoin: false });
    expect(await seatInGroup(id, ANNA)).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
  });

  test('whom the host takes out once the results are out leaves their share as a count, and is not noted as somebody to keep out: nobody comes in any more', async () => {
    const { id } = await clubEvening();
    await api('POST', `/${id}/start`, HOST);
    await api('POST', `/${id}/reveal`, HOST, { all: true });
    const writes = jest.spyOn(Tasting, 'findOneAndUpdate');
    expect((await takeOut(id, ANNA)).status).toBe(200);
    expect(writes).toHaveBeenCalledTimes(1);
    writes.mockRestore();
    expect(await stored(id)).toMatchObject({ keptOut: [], cost: { total: 1000, gone: 1 } });
    expect((await viewOf(id, HOST)).cost).toMatchObject({ heads: 2, share: 500, gone: 1 });
  });

  test('out of a closed evening the host takes a guest or a sheet, and no member: that evening is the member\'s too, and leaving it their own to do', async () => {
    const { id } = await clubEvening();
    const { guestKey } = await joinGuest(await openLink(id), 'Carla');
    ok(await api('POST', `/${id}/paper-tasters`, HOST, { names: ['Olga'] }));
    ok(await api('POST', `/${id}/start`, HOST));
    ok(await api('PUT', `/${id}/entries/A`, ANNA, { score: 91, note: 'hers' }));
    const annas = (await rowOf(id, ANNA))._id;
    // Closed in the very moment the host takes her out: she stays as well.
    const waylaid = beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/close`, HOST));
    for (let twice = 0; twice < 2; twice++) {
      expect(await api('DELETE', `/${id}/tasters/${annas}`, HOST)).toMatchObject({ status: 409, body: { code: 'tasting_closed' } });
    }
    expect(waylaid.used).toBe(true);
    expect((await stored(id)).entries).toMatchObject([{ score: 91, note: 'hers' }]);
    expect((await guestApi('GET', `/${id}`, guestKey)).status).toBe(404);
    const olga = (await stored(id)).tasters.find((row) => row.paper);
    expect((await api('DELETE', `/${id}/tasters/${olga._id}`, HOST)).status).toBe(200);
    expect((await api('DELETE', `/${id}/me`, ANNA)).body).toEqual({ left: true });
    expect((await stored(id)).tasters.map((row) => row.role)).toEqual(['host']);
  });

  test('so does somebody the host takes off the waiting list', async () => {
    const { id } = await clubEvening();
    expect((await takeOut(id, BEN)).status).toBe(200);
    expect(await seatInGroup(id, BEN)).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
    expect(await rowOf(id, BEN)).toBeNull();
    // Leaving the line by oneself is no such thing.
    await accept(id, CARL);
    await api('DELETE', `/${id}/me`, CARL);
    expect((await stored(id)).keptOut).toEqual([BEN]);
  });

  test('closing is one write: every wine is revealed and has its figures, only who sat is left, and nothing says who waited, never came or was taken out', async () => {
    const { group, id } = await clubEvening();
    // Anna has her seat from the line, as far as her row says.
    await Tasting.updateOne({ _id: id }, { $set: { 'tasters.$[anna].waitingSince': new Date() } }, { arrayFilters: [{ 'anna.user': ANNA }] });
    await api('POST', `/${id}/start`, HOST);
    for (const [user, score] of [[HOST, 88], [ANNA, 92]]) await api('PUT', `/${id}/entries/A`, user, { score });
    await takeOut(id, CARL);
    expect((await stored(id)).keptOut).toEqual([CARL]);

    const writes = jest.spyOn(Tasting, 'findOneAndUpdate');
    expect((await api('POST', `/${id}/close`, HOST)).status).toBe(200);
    expect(writes).toHaveBeenCalledTimes(1);
    writes.mockRestore();
    const atOnce = await stored(id);
    expect(atOnce).toMatchObject({ status: 'closed', joinOpen: false, keptOut: [] });
    expect(atOnce.wines.every((wine) => wine.revealedAt instanceof Date)).toBe(true);
    expect(atOnce.tasters.map((row) => [String(row.user), row.state, row.waitingSince])).toEqual([[String(HOST), 'joined', null], [String(ANNA), 'joined', null]]);

    expect(atOnce.wines.find((wine) => wine.letter === 'A').result).toMatchObject({ average: 90, count: 2, rank: 1 });
    // Who waited missed it, like who never answered: a line on the group's page, and no way in.
    for (const user of [BEN, CARL]) {
      expect(await onPage(group, id, user)).toMatchObject({ status: 'closed', mine: null, canJoin: false, tasters: 2 });
      expect((await api('GET', `/${id}`, user)).status).toBe(404);
    }
  });

  test('who won the guessing stays who won it, on the evening and in the group\'s record, when a price goes with the one who paid it', async () => {
    const group = await newGroup({ joined: [ANNA, BEN, CARL] });
    const id = await newEvening(group, HOST, {
      mode: 'blind', bring: true, currency: 'SEK', guessFields: [{ field: 'price', points: 10 }, { field: 'vintage', points: 6 }], wines: [{ name: 'The host\'s own' }],
    });
    for (const user of [ANNA, BEN]) await accept(id, user);
    const { guestKey } = await joinGuest(await openLink(id), 'Carla');
    ok(await guestApi('POST', `/${id}/my-wines`, guestKey, { wines: [{ name: 'Carlas own' }] }));
    const [hosts, carlas] = (await stored(id)).wines.map((wine) => wine._id);
    ok(await api('PATCH', `/${id}/wines/${hosts}`, HOST, { answer: { price: 600, vintage: '2016' } }));
    ok(await guestApi('PATCH', `/${id}/my-wines/${carlas}`, guestKey, { answer: { price: 90 } }));
    ok(await api('POST', `/${id}/start`, HOST));
    const letterOf = async (wineId) => (await stored(id)).wines.find((wine) => String(wine._id) === String(wineId)).letter;
    ok(await api('PUT', `/${id}/entries/${await letterOf(hosts)}`, ANNA, { guess: { price: 600 } }));
    ok(await api('PUT', `/${id}/entries/${await letterOf(carlas)}`, ANNA, { guess: { price: 90 } }));
    ok(await api('PUT', `/${id}/entries/${await letterOf(hosts)}`, BEN, { guess: { vintage: '2016' } }));
    ok(await api('POST', `/${id}/close`, HOST));

    const table = async () => {
      const view = await viewOf(id, BEN);
      return view.leaderboard.map((row) => [view.tasters.find((taster) => taster.id === row.taster).name, row.points, row.of]);
    };
    const record = async () => (await page(group, BEN)).guessers.map((row) => [row.name, row.points, row.of]);
    const won = [['Anna', 20, 26], ['Ben', 6, 26]];
    expect([await table(), await record()]).toEqual([won, won]);
    // Their own line of it is in a member's export, and nobody else's.
    const row = require('./tastingErasure').tastingExportRow(await stored(id), String(ANNA));
    expect([row.myGuessing, JSON.stringify(row).includes('"points":6,"of":26')]).toEqual([{ points: 20, of: 26 }, false]);
    await require('./tastingRetentionJob').runTastingRetention({ now: Date.now() + (GUEST_RETENTION_DAYS + 1) * DAY });
    expect([await table(), await record()]).toEqual([won, won]);
    await require('./tastingErasure').eraseMemberFromTastings(HOST);
    // Neither price is known any more, and neither moves a point.
    expect((await stored(id)).wines.map((wine) => wine.answer.price)).toEqual([null, null]);
    expect([await table(), await record()]).toEqual([won, won]);
  });

  test('when its host\'s account is erased the next one gets the evening without what was the host\'s alone: the place, the cost and who paid, and the write-up', async () => {
    const { id } = await clubEvening();
    await api('POST', `/${id}/start`, HOST);
    await api('POST', `/${id}/close`, HOST);
    const paid = (await viewOf(id, HOST)).tasters.find((row) => row.name === 'Anna').id;
    await api('PATCH', `/${id}/cost`, HOST, { people: [{ id: paid, paid: true }] });
    const { body } = await api('PUT', `/${id}/writeup`, HOST, { text: 'What an evening', published: true });
    expect(body.tasting.writeup.published).toBe(true);

    await require('./tastingErasure').eraseMemberFromTastings(HOST);
    expect(await stored(id)).toMatchObject({ host: ANNA, hostInherited: true, place: '', cost: { total: null, gone: 0 } });
    const now = await viewOf(id, ANNA);
    expect(now).toMatchObject({ me: { role: 'host' }, cost: { total: null, gone: 0, people: [{ inSplit: true, paid: false }] }, writeup: { text: '', published: false } });
    expect((await stored(id)).writeup).toBeUndefined();
  });
});
