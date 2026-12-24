/**
 * A tasting whose tasters name flavours (services/tastingFlavours), over HTTP
 * against a REAL MongoDB: turning it on, giving a glass its words, what the
 * reveal shows, and what becomes of them afterwards. What each person may read
 * of them is worked out in services/tastingFlavoursView.test.js.
 *
 * WHY THIS TEST EXISTS:
 * A word is given a tap at a time while the host reveals, beside a score, a note
 * and a grid that may come from another screen. That none lands on a revealed
 * wine or takes one of those away, that an entry of words alone is an entry, and
 * that the group's words outlive the people who gave them hangs on the filters
 * of the writes and on what the model keeps. And which wines' profiles are read
 * at all is only seen in the queries.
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
const { GUEST_RETENTION_DAYS, LIMITS } = require('../config/tastings');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_flavours');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingFlavours.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

const DAY = 24 * 60 * 60 * 1000;

describeWithMongo('a tasting whose tasters name flavours (real MongoDB)', () => {
  const { raw, api, guestApi, oid, token, HOST, ANNA, BEN, CARL, BAROLO, CHABLIS, newTasting, openLink, joinGuest, beforeNextWrite, clearTastings } = suite;

  let Tasting; let JournalEntry; let WineDefinition; let logAudit;
  // Wines whose profile nobody is to read here: held back, or of a record that is not open to everyone.
  const [HELD, PENDING, SPIRIT] = [oid(), oid(), oid()];

  beforeAll(async () => {
    await suite.start();
    ({ Tasting, JournalEntry } = suite.models);
    WineDefinition = require('../models/WineDefinition');
    ({ logAudit } = require('./audit'));
    const wines = mongoose.connection.collection('winedefinitions');
    const profile = (flavors, over = {}) => ({ description: 'Something nice.', source: 'ai', heldAt: null, flavors, ...over });
    await wines.updateOne({ _id: BAROLO }, { $set: { aiProfile: profile(['dark cherry', 'tar', 'dried rose'], { source: 'curator' }) } });
    await wines.updateOne({ _id: CHABLIS }, { $set: { aiProfile: profile(['oyster shell']) } });
    const wine = (_id, name, fields) => ({ _id, name, producer: 'Somebody', type: 'red', grapes: [], ...fields });
    await wines.insertMany([
      wine(HELD, 'Held', { aiProfile: profile(['held word'], { heldAt: new Date() }) }),
      wine(PENDING, 'Pending', { pendingIdentity: true, aiProfile: profile(['pending word']) }),
      wine(SPIRIT, 'Spirit', { nonWine: true, aiProfile: profile(['spirit word']) }),
      // For the list of words: three wines share a word before it is offered.
      ...['One', 'Two', 'Three'].flatMap((name, i) => [
        wine(oid(), `Red ${name}`, { aiProfile: profile(['plum', ['Leather', 'leather', 'leather'][i], ...(i ? [] : ['rare word'])]) }),
        wine(oid(), `Held ${name}`, { aiProfile: profile(['held word'], { heldAt: new Date() }) }),
        wine(oid(), `Unwritten ${name}`, { aiProfile: profile(['unwritten word'], { description: null }) }),
        wine(oid(), `Pending ${name}`, { pendingIdentity: true, aiProfile: profile(['pending word']) }),
        wine(oid(), `Spirit ${name}`, { nonWine: true, aiProfile: profile(['spirit word']) }),
        wine(oid(), `Canary ${name}`, { canary: true, aiProfile: profile(['canary word']) }),
      ]),
      wine(oid(), 'Red Four', { aiProfile: profile(['plums']) }),
    ]);
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);
  afterEach(() => JournalEntry.deleteMany({}));

  const stored = (id) => Tasting.findById(id).lean();
  const viewOf = async (id, as) => (await api('GET', `/${id}`, as)).body.tasting;
  const guestViewOf = async (id, guestKey) => (await guestApi('GET', `/${id}`, guestKey)).body.tasting;
  const glassIn = (view, letter) => view.glasses.find((g) => g.letter === letter);
  const save = (id, letter, as, fields) => api('PUT', `/${id}/entries/${letter}`, as, fields);
  const name = (id, letter, as, ...flavours) => save(id, letter, as, { flavours });
  const guestNames = (id, letter, guestKey, ...flavours) => guestApi('PUT', `/${id}/entries/${letter}`, guestKey, { flavours });
  const words = (...names) => names.map((one) => ({ name: one }));

  /** A running open tasting (A the Barolo, B the Chablis, C typed in) with Anna and the guest Carla at the table. */
  const table = async (settings = {}) => {
    const id = await newTasting({ mode: 'open', flavourMode: 'free', ...settings });
    const code = await openLink(id);
    await api('POST', '/join', ANNA, { code });
    const { guestKey } = await joinGuest(code, 'Carla');
    const started = await api('POST', `/${id}/start`, HOST);
    if (started.status !== 200) throw new Error(`not started: ${JSON.stringify(started.body)}`);
    jest.clearAllMocks();
    return { id, guestKey, code };
  };

  describe('turning it on', () => {
    test('flavours are switched on before the start only', async () => {
      const id = await newTasting();
      const set = (flavourMode, as = HOST) => api('PATCH', `/${id}`, as, { flavourMode });
      expect((await viewOf(id, HOST)).flavourMode).toBe('off');
      expect((await set('list')).status).toBe(400);
      expect((await set(true)).status).toBe(400);
      expect((await set('free')).body).toMatchObject({ changed: ['flavourMode'], tasting: { flavourMode: 'free' } });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      expect(await set('off', ANNA)).toMatchObject({ status: 403, body: { code: 'tasting_host_only' } });
      await api('POST', `/${id}/start`, HOST);
      expect(await set('off')).toMatchObject({ status: 409, body: { code: 'tasting_not_planned' } });
      // The same again is no change.
      expect((await set('free')).body.changed).toEqual([]);
      expect((await stored(id)).flavourMode).toBe('free');
      expect((await stored(await newTasting({ flavourMode: 'free' }))).flavourMode).toBe('free');
    });

    test('a start in the same moment wins over the switch', async () => {
      const id = await newTasting();
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/start`, HOST));
      expect(await api('PATCH', `/${id}`, HOST, { flavourMode: 'free' })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect((await stored(id)).flavourMode).toBe('off');
    });

    test('a tasting from before there was such a setting is one without flavours', async () => {
      const { id } = await table({ flavourMode: 'off' });
      await Tasting.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $unset: { flavourMode: '' } });
      expect((await name(id, 'A', ANNA, 'cherry')).status).toBe(400);
      expect((await api('PATCH', `/${id}`, HOST, { flavourMode: 'off' })).status).toBe(200);
      expect(await api('PATCH', `/${id}`, HOST, { flavourMode: 'free' })).toMatchObject({ status: 409, body: { code: 'tasting_not_planned' } });
    });

    test('with flavours off, words are refused and nothing is stored', async () => {
      const { id } = await table({ flavourMode: 'off' });
      expect(await name(id, 'A', ANNA, 'cherry')).toMatchObject({ status: 400, body: { error: 'This tasting does not ask for flavours.' } });
      expect((await save(id, 'A', ANNA, { score: 90, flavours: ['cherry'] })).status).toBe(400);
      expect((await stored(id)).entries).toEqual([]);
      expect((await save(id, 'A', ANNA, { score: 90 })).body.entry).not.toHaveProperty('flavours');
    });
  });

  describe('at the table', () => {
    test('a save of words alone leaves score, note, guess and grid as they were and does not move the version', async () => {
      const { id } = await table({ guessFields: [{ field: 'vintage' }], gridFields: ['acidity'] });
      await save(id, 'A', ANNA, { score: 91, note: 'fine', guess: { vintage: '2016' }, grid: { acidity: 4 } });
      const { version } = await stored(id);
      const res = await name(id, 'A', ANNA, 'cherry', ' våt  ull ', 'Cherries');
      expect(res).toMatchObject({ status: 200, body: { version, saved: ['flavours'], cleared: [], entry: { letter: 'A', score: 91, note: 'fine', guess: { vintage: '2016' }, grid: { acidity: 4 }, flavours: words('cherry', 'våt ull') } } });
      expect((await save(id, 'A', ANNA, { score: 92 })).body.entry).toMatchObject({ score: 92, flavours: words('cherry', 'våt ull') });
      expect((await save(id, 'A', ANNA, { grid: { acidity: null }, guess: null })).body.entry.flavours).toHaveLength(2);
      expect((await stored(id)).entries[0].flavours).toEqual(words('cherry', 'våt ull'));
      expect(glassIn(await viewOf(id, ANNA), 'A').my.flavours).toEqual(words('cherry', 'våt ull'));
    });

    test('what is no flavour word is refused, a ninth one too, and nothing of the request is stored', async () => {
      const { id } = await table();
      await name(id, 'A', ANNA, 'cherry');
      for (const flavours of ['tar', [7], ['anna@example.org'], ['0701234567'], ['<i>tar</i>'], Array.from({ length: LIMITS.flavours + 1 }, (_, i) => `word ${'abcdefghi'[i]}`), { 0: 'tar' }]) {
        expect([flavours, (await save(id, 'A', ANNA, { score: 90, flavours })).status]).toEqual([flavours, 400]);
      }
      expect((await stored(id)).entries).toEqual([expect.objectContaining({ score: null, flavours: words('cherry') })]);
    });

    test('an entry holding only words is kept, and removed when they are cleared, so the host can take the wine out', async () => {
      const { id } = await table();
      const wine = (await stored(id)).wines[2];
      for (const nothing of [[], null]) {
        await name(id, 'C', ANNA, 'corked');
        expect(await api('DELETE', `/${id}/wines/${wine._id}`, HOST)).toMatchObject({ status: 400, body: { code: 'tasting_wine_scored' } });
        expect((await save(id, 'C', ANNA, { flavours: nothing })).body).toMatchObject({ entry: null, saved: [], cleared: ['flavours'] });
        expect((await stored(id)).entries).toEqual([]);
      }
      expect((await api('DELETE', `/${id}/wines/${wine._id}`, HOST)).status).toBe(200);
    });

    test('flavour words never land on a revealed wine, also in the same moment', async () => {
      const { id, guestKey } = await table();
      await name(id, 'A', ANNA, 'cherry');
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/reveal`, HOST, { letters: ['A'] }), (filter) => Boolean(filter.wines?.$elemMatch));
      expect(await name(id, 'A', ANNA, 'tar')).toMatchObject({ status: 409, body: { code: 'tasting_wine_revealed' } });
      expect((await guestNames(id, 'A', guestKey, 'tar')).status).toBe(409);
      expect((await save(id, 'A', ANNA, { flavours: [] })).status).toBe(409);
      expect((await stored(id)).entries.map((e) => e.flavours)).toEqual([words('cherry')]);
    });

    test('words given on the phone and a score on the laptop in the same moment: both are kept, and the same words twice change nothing', async () => {
      const { id } = await table();
      beforeNextWrite('findOneAndUpdate', () => save(id, 'A', ANNA, { score: 90 }));
      expect((await name(id, 'A', ANNA, 'cherry')).body.entry).toMatchObject({ score: 90, flavours: words('cherry') });
      const before = await stored(id);
      jest.clearAllMocks();
      expect((await name(id, 'A', ANNA, 'cherry')).body).toMatchObject({ saved: [], cleared: [], entry: { flavours: words('cherry') } });
      expect([await stored(id), logAudit.mock.calls]).toEqual([before, []]);
      // Another order is another list.
      await name(id, 'A', ANNA, 'cherry', 'tar');
      expect((await name(id, 'A', ANNA, 'tar', 'cherry')).body.saved).toEqual(['flavours']);
    });

    test('a word given on a screen that has not seen the newest ones is added to them, and one it takes away goes', async () => {
      const { id, guestKey } = await table();
      const from = (shown, ...flavours) => save(id, 'A', ANNA, { flavours, flavoursShown: shown });
      // Told to the assistant, while the phone still shows none.
      await name(id, 'A', ANNA, 'cherry', 'tar');
      expect((await from(['leather'], 'leather')).body).toMatchObject({ saved: ['flavours'], entry: { flavours: words('cherry', 'tar', 'leather') } });
      // Its answer lost, the phone sends it again: nothing changes.
      expect((await from(['leather'], 'leather')).body).toMatchObject({ saved: [], entry: { flavours: words('cherry', 'tar', 'leather') } });
      expect((await from(['cherry', 'tar', 'leather'], 'tar', 'leather')).body.entry.flavours).toEqual(words('tar', 'leather'));
      // The last one it knew of is taken away: the entry stays for the one it did not.
      expect((await from(['leather'])).body).toMatchObject({ cleared: [], entry: { flavours: words('tar') } });
      expect((await from(['tar'])).body).toMatchObject({ cleared: ['flavours'], entry: null });
      // Without a word of what was shown the list is the whole of it, as an assistant sends it.
      await name(id, 'A', ANNA, 'cherry', 'tar');
      expect((await name(id, 'A', ANNA, 'plum')).body.entry.flavours).toEqual(words('plum'));

      const guestSave = (body) => guestApi('PUT', `/${id}/entries/A`, guestKey, body);
      await guestSave({ flavours: ['oak'] });
      expect((await guestSave({ flavours: ['hay'], flavoursShown: ['hay'] })).body.entry.flavours).toEqual(words('oak', 'hay'));
    });

    test('words from the phone and from the assistant in the same moment are both kept', async () => {
      const { id } = await table();
      beforeNextWrite('findOneAndUpdate', () => name(id, 'A', ANNA, 'cherry'));
      expect((await save(id, 'A', ANNA, { flavours: ['tar'], flavoursShown: ['tar'] })).body.entry.flavours).toEqual(words('cherry', 'tar'));
      expect((await stored(id)).entries.map((e) => e.flavours)).toEqual([words('cherry', 'tar')]);
    });

    test('an entry stored before flavours were is read as one without, and takes them', async () => {
      const { id } = await table();
      await save(id, 'A', ANNA, { score: 90 });
      await Tasting.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $unset: { 'entries.0.flavours': '' } });
      expect(glassIn(await viewOf(id, ANNA), 'A').my.flavours).toEqual([]);
      expect((await save(id, 'A', ANNA, { flavours: [] })).body.saved).toEqual([]);
      expect((await name(id, 'A', ANNA, 'tar')).body.entry).toMatchObject({ score: 90, flavours: words('tar') });
    });

    test('where the wines are ranked, words stand beside the order: neither takes the other away', async () => {
      const { id } = await table({ method: 'rank' });
      const rank = (order) => api('PUT', `/${id}/ranking`, ANNA, { flight: 1, order });
      await name(id, 'A', ANNA, 'cherry');
      await rank(['B', 'A', 'C']);
      expect(glassIn(await viewOf(id, ANNA), 'A').my).toMatchObject({ rank: 2, flavours: words('cherry') });
      expect(glassIn(await viewOf(id, ANNA), 'B').my.flavours).toEqual([]);
      expect((await name(id, 'B', ANNA, 'shell')).body.entry).toMatchObject({ rank: 1, flavours: words('shell') });
      await save(id, 'B', ANNA, { flavours: [] });
      await rank([]);
      // What was only ranked is gone; what was given a word too is not.
      expect((await stored(id)).entries.map((e) => [e.rank, e.flavours])).toEqual([[null, words('cherry')]]);
    });

    test('the host types in the words of a taster on paper, reads them back, and is told of nobody else\'s', async () => {
      const { id } = await table();
      const olga = (await api('POST', `/${id}/paper-tasters`, HOST, { names: ['Olga'] })).body.tasting.tasters.find((one) => one.name === 'Olga').id;
      const typeIn = (as, ...flavours) => api('PUT', `/${id}/entries/A?for=${olga}`, as, { flavours });
      expect((await typeIn(HOST, 'plum')).body.entry.flavours).toEqual(words('plum'));
      expect(await typeIn(ANNA, 'tar')).toMatchObject({ status: 403, body: { code: 'tasting_host_only' } });
      await name(id, 'A', ANNA, 'secret of anna');
      const host = await viewOf(id, HOST);
      expect([glassIn(host, 'A').paper[0].flavours, glassIn(host, 'A').scoredBy, glassIn(host, 'A').my]).toEqual([words('plum'), [], null]);
      expect(JSON.stringify(host)).not.toContain('secret of anna');
      expect(glassIn(await viewOf(id, ANNA), 'A')).not.toHaveProperty('paper');
    });

    test('the audit row counts the words and holds none', async () => {
      const { id, guestKey } = await table();
      await name(id, 'A', ANNA, 'cherry', 'våt ull');
      await guestNames(id, 'A', guestKey, 'leather');
      await save(id, 'A', ANNA, { score: 90 });
      const rows = logAudit.mock.calls.filter(([, action]) => action === 'tasting.score').map(([, , , detail]) => detail);
      expect(rows).toEqual([
        { taster: expect.any(String), guest: false, letter: 'A', flavours: 2, via: 'rest' },
        { taster: expect.any(String), guest: true, letter: 'A', flavours: 1, via: 'guest' },
        { taster: expect.any(String), guest: false, letter: 'A', via: 'rest' },
      ]);
      expect(JSON.stringify(rows)).not.toMatch(/cherry|ull|leather|Carla/);
    });
  });

  describe('the profile beside them', () => {
    /** The registry wines whose profile was looked up while `run` ran. */
    const profilesReadBy = async (run) => {
      const find = jest.spyOn(WineDefinition, 'find');
      await run();
      const ids = find.mock.results.map(({ value }) => value).filter((query) => Object.keys(query.projection() || {}).some((field) => field.startsWith('aiProfile')))
        .flatMap((query) => query.getFilter()._id.$in.map(String));
      find.mockRestore();
      return ids;
    };

    test('the profile is read only for revealed wines, and not at all for a guest', async () => {
      const { id, guestKey } = await table();
      await name(id, 'A', ANNA, 'cherry');
      expect(await profilesReadBy(() => viewOf(id, ANNA))).toEqual([]);
      expect(await profilesReadBy(() => api('POST', `/${id}/reveal`, HOST, { letters: ['A'] }))).toEqual([String(BAROLO)]);
      expect(await profilesReadBy(() => viewOf(id, ANNA))).toEqual([String(BAROLO)]);
      expect(await profilesReadBy(() => guestViewOf(id, guestKey))).toEqual([]);

      expect(glassIn(await viewOf(id, ANNA), 'A').flavours).toEqual({
        tasters: 1, group: [], mine: [{ name: 'cherry', count: 1 }],
        profile: { source: 'curator', lang: 'en', words: [{ name: 'dark cherry', count: 0, mine: true }, { name: 'tar', count: 0, mine: false }, { name: 'dried rose', count: 0, mine: false }] },
      });
      expect(glassIn(await guestViewOf(id, guestKey), 'A').flavours).toEqual({ tasters: 1, group: [], mine: [], profile: null });
    });

    test('a demo session, which has an account and is nobody\'s, reads it no more than a guest does', async () => {
      const demo = oid();
      await mongoose.connection.collection('users').insertOne({ _id: demo, username: 'demo1', displayName: 'Demo', email: 'demo1@example.invalid', isDemo: true });
      const as = token(demo, { isDemo: true });
      const id = (await api('POST', '', as, { name: 'Trying it', mode: 'open', flavourMode: 'free', wines: [{ wineId: String(BAROLO) }] })).body.tasting.id;
      await api('POST', `/${id}/start`, as);
      await name(id, 'A', as, 'cherry');
      expect(await profilesReadBy(() => api('POST', `/${id}/reveal`, as, { all: true }))).toEqual([]);
      const view = await viewOf(id, as);
      expect(glassIn(view, 'A').flavours).toEqual({ tasters: 1, group: [], mine: [{ name: 'cherry', count: 1 }], profile: null });
      expect(JSON.stringify(view)).not.toContain('dark cherry');
    });

    test('nobody\'s is read where flavours are not named', async () => {
      const { id } = await table({ flavourMode: 'off' });
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect(await profilesReadBy(() => viewOf(id, ANNA))).toEqual([]);
    });

    test('a held profile, a pending wine, a drink that is no wine and a typed-in wine have no profile row', async () => {
      const id = await newTasting({ mode: 'open', flavourMode: 'free', wines: [{ wineId: String(HELD) }, { name: 'Pending' }, { name: 'Spirit' }, { name: 'Typed' }] });
      // Such a wine is not offered to a flight. It can become one after it was put there.
      await Tasting.updateOne({ _id: id }, { $set: { 'wines.1.wineDefinition': PENDING, 'wines.2.wineDefinition': SPIRIT } });
      await api('POST', `/${id}/start`, HOST);
      for (const letter of ['A', 'B', 'C', 'D']) await name(id, letter, HOST, 'cherry');
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      const view = await viewOf(id, HOST);
      expect(view.glasses.map((g) => g.flavours)).toEqual(Array(4).fill({ tasters: 1, group: [], mine: [{ name: 'cherry', count: 1 }], profile: null }));
      expect(JSON.stringify(view)).not.toMatch(/held word|pending word|spirit word/);
    });
  });

  describe('the words that are offered', () => {
    const memberWords = (as) => raw('GET', '/api/tastings/flavour-words', { as });
    const guestWords = (id, guestKey) => raw('GET', `/api/tasting-guest/${id}/flavour-words`, { guestKey });

    test('words of held profiles, pending wines, drinks that are not wine and canary wines are not offered, and the answer carries no counts', async () => {
      const res = await memberWords(ANNA);
      expect([res.status, res.headers.get('cache-control')]).toEqual([200, 'private, max-age=3600']);
      // Four wines have plums, three leather, and one word is on a single wine.
      expect(await res.json()).toEqual({ lang: 'en', words: [{ name: 'plum' }, { name: 'leather' }] });
      expect((await raw('GET', '/api/tastings/flavour-words')).status).toBe(401);
    });

    test('the word list is the same bytes for two members and for guests of two tastings with different wines, before and after a reveal', async () => {
      const one = await table();
      const other = await table({ mode: 'blind', wines: [{ wineId: String(CHABLIS) }] });
      const asked = () => Promise.all([memberWords(ANNA), memberWords(BEN), guestWords(one.id, one.guestKey), guestWords(other.id, other.guestKey)].map(async (res) => (await res).text()));
      const before = await asked();
      await name(one.id, 'A', ANNA, 'a word of anna');
      await api('POST', `/${one.id}/reveal`, HOST, { letters: ['A'] });
      const all = [...before, ...await asked()];
      expect(new Set(all).size).toBe(1);
      expect(JSON.parse(all[0]).words).toHaveLength(2);
    });

    test('a guest of another tasting gets no list', async () => {
      const [one, other] = [await table(), await table()];
      expect((await guestWords(other.id, one.guestKey)).status).toBe(404);
      expect((await guestWords(one.id, 'ctg_nothing')).status).toBe(401);
    });
  });

  describe('afterwards', () => {
    test('closing freezes the words two or more chose; they read the same after a guest leaves and after the purge', async () => {
      const { id, guestKey, code } = await table();
      const second = (await joinGuest(code, 'Dora')).guestKey;
      await name(id, 'A', ANNA, 'cherry', 'leather', 'only anna');
      await guestNames(id, 'A', guestKey, 'Cherries', 'leather', 'only carla');
      await guestNames(id, 'A', second, 'cherry');
      await api('POST', `/${id}/close`, HOST);
      const group = [{ name: 'cherry', count: 3 }, { name: 'leather', count: 2 }];
      const [barolo, chablis] = (await stored(id)).wines;
      expect([barolo.result.flavours, barolo.result.flavourTasters, chablis.result.flavours, chablis.result.flavourTasters]).toEqual([group, 3, [], 0]);

      const read = async () => glassIn(await viewOf(id, ANNA), 'A').flavours;
      const before = await read();
      expect(before).toMatchObject({ tasters: 3, group: [{ name: 'cherry', count: 3, mine: true }, { name: 'leather', count: 2, mine: true }], mine: [{ name: 'cherry', count: 3 }, { name: 'leather', count: 2 }, { name: 'only anna', count: 1 }] });
      // As if the figures had not been frozen when it closed: whoever leaves is counted first.
      await Tasting.updateOne({ _id: id }, { $set: { 'wines.$[].result': null } });
      expect((await guestApi('DELETE', `/${id}/me`, guestKey)).status).toBe(200);
      expect(await read()).toEqual(before);

      const { runTastingRetention } = require('./tastingRetentionJob');
      expect(await runTastingRetention({ now: Date.now() + (GUEST_RETENTION_DAYS + 1) * DAY })).toMatchObject({ guests: 1 });
      expect(await read()).toEqual(before);
      expect(JSON.stringify(await stored(id))).not.toMatch(/only carla|Cherries|Carla|Dora/);
    });

    test('a profile that is held back after the evening is gone from it too', async () => {
      const { id } = await table();
      await name(id, 'B', ANNA, 'shell');
      await api('POST', `/${id}/close`, HOST);
      expect(glassIn(await viewOf(id, ANNA), 'B').flavours.profile.words).toEqual([{ name: 'oyster shell', count: 0, mine: true }]);
      const wines = mongoose.connection.collection('winedefinitions');
      await wines.updateOne({ _id: CHABLIS }, { $set: { 'aiProfile.heldAt': new Date() } });
      expect(glassIn(await viewOf(id, ANNA), 'B').flavours.profile).toBeNull();
      await wines.updateOne({ _id: CHABLIS }, { $set: { 'aiProfile.heldAt': null } });
    });

    test('a guest who signs in takes their words along, and reads the profile from then on', async () => {
      const { id, guestKey } = await table();
      await guestNames(id, 'A', guestKey, 'tar');
      await api('POST', `/${id}/reveal`, HOST, { letters: ['A'] });
      expect(glassIn(await guestViewOf(id, guestKey), 'A').flavours.profile).toBeNull();
      const claimed = (await api('POST', `/${id}/claim`, CARL, { guestKey })).body.tasting;
      expect(glassIn(claimed, 'A')).toMatchObject({ my: { flavours: words('tar') }, flavours: { mine: [{ name: 'tar', count: 1 }], profile: { source: 'curator' } } });
    });

    test('erasing an account takes its words and leaves the frozen counts', async () => {
      const { id, code } = await table();
      await api('POST', '/join', BEN, { code });
      await name(id, 'A', BEN, 'cherry', 'only ben');
      await name(id, 'A', ANNA, 'cherry');
      await api('POST', `/${id}/close`, HOST);
      await require('./tastingErasure').eraseMemberFromTastings(BEN);
      expect(JSON.stringify(await stored(id))).not.toContain('only ben');
      expect(glassIn(await viewOf(id, ANNA), 'A').flavours).toMatchObject({ tasters: 2, group: [{ name: 'cherry', count: 2, mine: true }] });
    });

    test('saved notes carry the words after the note, and a long note is never cut for them', async () => {
      const { id } = await table();
      const long = 'x'.repeat(LIMITS.note);
      await save(id, 'A', ANNA, { score: 92, note: 'Firm and long.', flavours: ['cherry', 'våt ull'] });
      await save(id, 'B', ANNA, { score: 100, note: long, flavours: ['dark chocolate', 'tar'] });
      await name(id, 'C', ANNA, 'plum');
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect((await api('POST', `/${id}/notes`, ANNA, { save: true })).body).toMatchObject({ saved: true });
      const [entry] = await JournalEntry.find({ user: ANNA }).lean();
      expect(entry.pairings.map((p) => p.notes)).toEqual(['92/100 — Firm and long. — cherry, våt ull', `100/100 — ${long} — tar`, 'plum']);
      expect(entry.pairings[1].notes.length).toBeLessThanOrEqual(500);
    });

    test('of a wine from a faulty bottle the note goes into the journal without the words', async () => {
      const { id } = await table();
      await save(id, 'A', ANNA, { score: 60, note: 'corked', flavours: ['wet cardboard'] });
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      await api('PATCH', `/${id}/glasses/A`, HOST, { faulty: true });
      await api('POST', `/${id}/notes`, ANNA, { save: true });
      const [entry] = await JournalEntry.find({ user: ANNA }).lean();
      expect(entry.pairings.map((p) => p.notes)).toEqual(['corked']);
    });

    test('the export has my words and my guess, never another taster\'s', async () => {
      const { id, guestKey } = await table({ guessFields: [{ field: 'vintage' }] });
      await save(id, 'A', ANNA, { guess: { vintage: '2016' }, flavours: ['cherry', 'only anna'] });
      await name(id, 'A', HOST, 'cherry', 'only hanna');
      await guestNames(id, 'A', guestKey, 'only carla');
      await api('POST', `/${id}/close`, HOST);
      const community = require('./userData/community');
      const { tastings: [row] } = await community.find((entry) => entry.model.modelName === 'Tasting').exportFragment({ userId: ANNA, truncated: {} });
      expect(row).toMatchObject({ flavourMode: 'free', myEntries: [{ letter: 'A', guess: { vintage: '2016' }, flavours: ['cherry', 'only anna'] }] });
      expect(JSON.stringify(row)).not.toMatch(/only hanna|only carla|"count"|dark cherry/);
    });
  });
});
