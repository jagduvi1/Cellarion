/**
 * A tasting with a grid (services/tastingGrid), over HTTP against a REAL
 * MongoDB: choosing its fields, filling it in, the reference and the host's
 * corrections of it, and what becomes of it afterwards. What each person may
 * read of it is worked out in services/tastingGridView.test.js.
 *
 * WHY THIS TEST EXISTS:
 * A grid is filled in a tap at a time, from more than one screen, while the
 * host reveals. That a step given on one is not undone by the next, that none
 * lands on a revealed wine, and that the group's counts outlive the guests they
 * were made of hangs on the filters of the writes and on what the model keeps.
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

const suite = tastingSuite('cellarion_contract_tastings_grid');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingGrid.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

const DAY = 24 * 60 * 60 * 1000;
const FIELDS = ['nose', 'acidity', 'body'];

describeWithMongo('a tasting with a grid (real MongoDB)', () => {
  const { api, guestApi, oid, token, HOST, ANNA, BEN, CARL, BAROLO, CHABLIS, BOTTLE, newTasting, openLink, joinGuest, withHelper, beforeNextWrite, clearTastings } = suite;

  let Tasting; let JournalEntry; let logAudit;

  beforeAll(async () => {
    await suite.start();
    ({ Tasting, JournalEntry } = suite.models);
    ({ logAudit } = require('./audit'));
    const wines = mongoose.connection.collection('winedefinitions');
    await wines.updateOne({ _id: BAROLO }, { $set: { aiProfile: { description: 'Tar and roses.', source: 'curator', body: 'full', bodyLevel: 4, tannin: 'high', acidity: 'high', acidityLevel: 5, sweetness: 'dry' } } });
    // Held back: words, and no description that was published.
    await wines.updateOne({ _id: CHABLIS }, { $set: { aiProfile: { description: null, source: 'ai', body: 'light', acidity: 'high' } } });
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);
  afterEach(() => JournalEntry.deleteMany({}));

  const stored = (id) => Tasting.findById(id).lean();
  const viewOf = async (id, as) => (await api('GET', `/${id}`, as)).body.tasting;
  const glassIn = (view, letter) => view.glasses.find((g) => g.letter === letter);
  const fill = (id, letter, as, grid, rest = {}) => api('PUT', `/${id}/entries/${letter}`, as, { ...rest, ...(grid === undefined ? {} : { grid }) });
  const wineIn = async (id, name) => (await stored(id)).wines.find((w) => w.label.name === name);
  const setSteps = (id, wine, structure, as = HOST) => api('PATCH', `/${id}/wines/${wine._id}`, as, { answer: { structure } });

  /** A running open tasting with a grid (A the Barolo, B the Chablis, C typed in), with Anna and the guest Carla at the table. */
  const table = async (settings = {}) => {
    const id = await newTasting({ mode: 'open', gridFields: FIELDS, ...settings });
    const code = await openLink(id);
    await api('POST', '/join', ANNA, { code });
    const { guestKey } = await joinGuest(code, 'Carla');
    const started = await api('POST', `/${id}/start`, HOST);
    if (started.status !== 200) throw new Error(`not started: ${JSON.stringify(started.body)}`);
    jest.clearAllMocks();
    return { id, guestKey };
  };

  describe('choosing the fields', () => {
    test('the fields are chosen before the start and refused after it; the drill changes until it closes and needs a field', async () => {
      const id = await newTasting();
      const set = (body) => api('PATCH', `/${id}`, HOST, body);
      expect((await viewOf(id, HOST)).gridFields).toEqual([]);
      expect((await set({ drill: true })).status).toBe(400);
      expect((await set({ gridFields: ['body', 'mood'] })).status).toBe(400);
      expect((await set({ gridFields: ['body', 'nose', 'body'] })).body.tasting.gridFields).toEqual(['nose', 'body']);
      const on = await set({ drill: true });
      expect([on.body.tasting.drill, on.body.changed]).toEqual([true, ['drill']]);
      // The last field taken away takes the drill along, and says so.
      const off = await set({ gridFields: [] });
      expect([off.body.tasting.drill, off.body.changed]).toEqual([false, ['gridFields', 'drill']]);
      expect((await set({ gridFields: FIELDS, drill: true })).body.tasting).toMatchObject({ gridFields: FIELDS, drill: true });

      await api('POST', `/${id}/start`, HOST);
      expect(await set({ gridFields: ['acidity'] })).toMatchObject({ status: 409, body: { code: 'tasting_not_planned' } });
      // The same ones again are no change, and the drill is only how it is shown.
      expect((await set({ gridFields: FIELDS, drill: false })).body.tasting).toMatchObject({ gridFields: FIELDS, drill: false });
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect((await set({ drill: true })).status).toBe(200);
      await api('POST', `/${id}/close`, HOST);
      expect(await set({ drill: false })).toMatchObject({ status: 409, body: { code: 'tasting_closed' } });
      expect((await stored(id)).gridFields).toEqual(FIELDS);
    });

    test('created with them, a tasting has them; a drill with nothing to go through is refused there too', async () => {
      const id = await newTasting({ gridFields: ['finish', 'appearance'], drill: true });
      expect(await stored(id)).toMatchObject({ gridFields: ['appearance', 'finish'], drill: true });
      expect((await api('POST', '', HOST, { name: 'x', drill: true })).status).toBe(400);
      expect((await api('POST', '', HOST, { name: 'x', gridFields: 'nose' })).status).toBe(400);
    });

    test('the last field taken away and the drill turned on in the same moment do not land together', async () => {
      const id = await newTasting({ gridFields: ['nose'] });
      beforeNextWrite('findOneAndUpdate', () => api('PATCH', `/${id}`, HOST, { gridFields: [] }));
      expect(await api('PATCH', `/${id}`, HOST, { drill: true })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
      expect(await stored(id)).toMatchObject({ gridFields: [], drill: false });
      await api('PATCH', `/${id}`, HOST, { gridFields: ['nose'] });
      beforeNextWrite('findOneAndUpdate', () => api('PATCH', `/${id}`, HOST, { drill: true }));
      expect((await api('PATCH', `/${id}`, HOST, { gridFields: [] })).status).toBe(409);
      expect(await stored(id)).toMatchObject({ gridFields: ['nose'], drill: true });
    });
  });

  describe('filling it in', () => {
    test('a taster sends a grid alone; a level off the scale is refused', async () => {
      const { id } = await table();
      const res = await fill(id, 'A', ANNA, { acidity: 4, nose: ' <i>roses</i> ' });
      expect(res).toMatchObject({ status: 200, body: { saved: ['grid'], cleared: [], entry: { letter: 'A', score: null, note: '', grid: { nose: 'roses', acidity: 4, body: null } } } });
      for (const grid of [{ acidity: 6 }, { acidity: 0 }, { acidity: '4' }, { nose: 'x'.repeat(161) }, { mood: 3 }, 'high', [4]]) {
        expect([grid, (await fill(id, 'A', ANNA, grid)).status]).toEqual([grid, 400]);
      }
      expect((await stored(id)).entries.map((e) => e.grid)).toEqual([expect.objectContaining({ nose: 'roses', acidity: 4, body: null, tannin: null, appearance: '' })]);
    });

    test('a tasting without grid fields takes no grid', async () => {
      const { id } = await table({ gridFields: [] });
      expect(await fill(id, 'A', ANNA, { acidity: 4 })).toMatchObject({ status: 400, body: { error: 'This tasting has no grid.' } });
      expect((await fill(id, 'A', ANNA, { acidity: 4 }, { score: 90 })).status).toBe(400);
      expect((await stored(id)).entries).toEqual([]);
      expect((await fill(id, 'A', ANNA, undefined, { score: 90 })).body.entry).not.toHaveProperty('grid');
    });

    test('a second save that names one field leaves the others as they were', async () => {
      const { id } = await table();
      await fill(id, 'A', ANNA, { acidity: 4, body: 2, nose: 'roses' }, { score: 91, note: 'fine' });
      expect((await fill(id, 'A', ANNA, { body: 3 })).body.entry).toMatchObject({ score: 91, note: 'fine', grid: { nose: 'roses', acidity: 4, body: 3 } });
      expect((await fill(id, 'A', ANNA, undefined, { score: 92 })).body.entry.grid).toEqual({ nose: 'roses', acidity: 4, body: 3 });
      // One the tasting does not ask for is not kept, and changes nothing.
      expect((await fill(id, 'A', ANNA, { tannin: 5 })).body).toMatchObject({ saved: [], cleared: [], entry: { grid: { nose: 'roses', acidity: 4, body: 3 } } });
      expect((await stored(id)).entries[0].grid.tannin).toBeNull();
      expect((await fill(id, 'A', ANNA, { nose: null })).body.entry.grid).toEqual({ nose: '', acidity: 4, body: 3 });
      const cleared = await fill(id, 'A', ANNA, null);
      expect(cleared.body).toMatchObject({ cleared: ['grid'], entry: { score: 92, grid: null } });
      expect((await stored(id)).entries[0].grid).toBeNull();
    });

    test('the entry a save answers with carries the grid, a member\'s and a guest\'s', async () => {
      const { id, guestKey } = await table();
      expect((await fill(id, 'B', HOST, { acidity: 3 })).body.entry.grid).toEqual({ nose: '', acidity: 3, body: null });
      expect((await guestApi('PUT', `/${id}/entries/B`, guestKey, { grid: { body: 2 } })).body.entry.grid).toEqual({ nose: '', acidity: null, body: 2 });
      expect(glassIn((await guestApi('GET', `/${id}`, guestKey)).body.tasting, 'B').my.grid).toEqual({ nose: '', acidity: null, body: 2 });
    });

    test('the same grid sent twice changes nothing and is said, also in the same moment', async () => {
      const { id } = await table();
      let first;
      beforeNextWrite('findOneAndUpdate', async () => { first = await fill(id, 'A', ANNA, { acidity: 4 }); });
      const second = await fill(id, 'A', ANNA, { acidity: 4 });
      expect([first.body.saved, second.body.saved]).toEqual([['grid'], []]);
      const before = await stored(id);
      expect((await fill(id, 'A', ANNA, { acidity: 4, nose: '' })).body.saved).toEqual([]);
      expect(await stored(id)).toEqual(before);
      expect(logAudit.mock.calls.filter(([, action]) => action === 'tasting.score')).toHaveLength(1);
    });

    test('one step given on the phone and another on the laptop in the same moment: both are kept', async () => {
      const { id } = await table();
      await fill(id, 'A', ANNA, { acidity: 2 });
      beforeNextWrite('findOneAndUpdate', () => fill(id, 'A', ANNA, { acidity: 5 }));
      expect((await fill(id, 'A', ANNA, { body: 3 })).body.entry.grid).toEqual({ nose: '', acidity: 5, body: 3 });
      beforeNextWrite('findOneAndUpdate', () => fill(id, 'A', ANNA, undefined, { score: 90 }));
      expect((await fill(id, 'A', ANNA, { nose: 'roses' })).body.entry).toMatchObject({ score: 90, grid: { nose: 'roses', acidity: 5, body: 3 } });
      expect((await stored(id)).entries).toHaveLength(1);
    });

    test('a glass whose last step is taken away holds nothing, so the host can take the wine out', async () => {
      const { id } = await table();
      await fill(id, 'C', ANNA, { acidity: 4 });
      const wine = await wineIn(id, 'Mystery Rioja');
      expect(await api('DELETE', `/${id}/wines/${wine._id}`, HOST)).toMatchObject({ status: 400, body: { code: 'tasting_wine_scored' } });
      expect((await fill(id, 'C', ANNA, { acidity: null })).body.entry).toBeNull();
      expect((await stored(id)).entries).toEqual([]);
      expect((await api('DELETE', `/${id}/wines/${wine._id}`, HOST)).status).toBe(200);
    });

    test('a grid that arrives after the reveal is refused, like a score, also in the same moment', async () => {
      const { id } = await table();
      await fill(id, 'A', ANNA, { acidity: 4 });
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/reveal`, HOST, { letters: ['A'] }), (filter) => Boolean(filter.wines?.$elemMatch));
      expect(await fill(id, 'A', ANNA, { acidity: 1 })).toMatchObject({ status: 409, body: { code: 'tasting_wine_revealed' } });
      expect((await fill(id, 'A', ANNA, null)).status).toBe(409);
      expect((await stored(id)).entries.map((e) => e.grid.acidity)).toEqual([4]);
      await api('POST', `/${id}/close`, HOST);
      expect(await fill(id, 'B', ANNA, { acidity: 1 })).toMatchObject({ status: 409, body: { code: 'tasting_closed' } });
    });

    test('a taster who has placed every level and guessed is still waited for: only their score makes them done, and moves the version', async () => {
      const { id } = await table({ guessFields: [{ field: 'vintage' }] });
      const { version } = await stored(id);
      const versions = [];
      const done = [];
      const save = async (grid, rest) => {
        versions.push((await fill(id, 'A', ANNA, grid, rest)).body.version - version);
        done.push(glassIn(await viewOf(id, HOST), 'A').scoredBy.length);
      };
      for (const grid of [{ nose: 'roses' }, { acidity: 4 }, { body: 2 }, { body: null }, { body: 3 }]) await save(grid);
      await save(undefined, { guess: { vintage: '2016' } });
      expect([versions, done]).toEqual([[0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]]);
      await save(undefined, { score: 91 });
      await save({ body: null });
      await save(undefined, { score: null });
      expect([versions.slice(6), done.slice(6)]).toEqual([[1, 1, 2], [1, 1, 0]]);
    });
  });

  describe('the reference', () => {
    test('a registry wine brings its reference; the host corrects it until the reveal, also while scores come in', async () => {
      const { id } = await table();
      const structure = { source: 'curator', sweetness: { level: null, from: 1, to: 1 }, acidity: { level: 5, from: 4, to: 5 }, tannin: { level: null, from: 4, to: 5 }, alcohol: null, body: { level: 4, from: 4, to: 5 }, intensity: null, finish: null };
      const barolo = await wineIn(id, 'Barolo Cannubi');
      expect(barolo.answer.structure).toEqual(structure);
      // Not one from a profile that was held back, nor of a wine typed in.
      expect([(await wineIn(id, 'Chablis Les Clos')).answer.structure, (await wineIn(id, 'Mystery Rioja')).answer.structure]).toEqual([null, null]);

      beforeNextWrite('findOneAndUpdate', () => fill(id, 'A', ANNA, { acidity: 4, body: 2 }));
      expect((await setSteps(id, barolo, { acidity: 4 })).body).toMatchObject({ saved: ['structure'], cleared: [] });
      expect((await wineIn(id, 'Barolo Cannubi')).answer.structure).toEqual({ ...structure, acidity: { level: 4, from: 4, to: 4, host: true } });
      const rioja = await wineIn(id, 'Mystery Rioja');
      expect((await setSteps(id, rioja, { acidity: 3 })).body.tasting.flight[2].reference).toEqual({ levels: { acidity: { from: 3, to: 3, source: 'host' }, body: null } });

      expect((await setSteps(id, barolo, { acidity: 9 })).status).toBe(400);
      expect((await setSteps(id, barolo, { acidity: 1 }, ANNA)).status).toBe(403);
      await api('POST', `/${id}/reveal`, HOST, { letters: ['A'] });
      expect(await setSteps(id, barolo, { acidity: 1 })).toMatchObject({ status: 409, body: { code: 'tasting_wine_revealed' } });
      const glass = glassIn(await viewOf(id, ANNA), 'A');
      // The step the host set is theirs; the other is still what a curator checked.
      expect(glass.reference).toEqual({ levels: { acidity: { from: 4, to: 4, source: 'host' }, body: { from: 4, to: 4, source: 'curator' } } });
      // The log names the field and no step.
      const rows = logAudit.mock.calls.filter(([, action]) => action === 'tasting.wines.answer');
      expect(rows.map(([, , , detail]) => detail)).toEqual([{ fields: ['structure'], via: 'rest' }, { fields: ['structure'], via: 'rest' }]);
    });

    test('two steps set in the same moment are both set, and one that stands already changes nothing', async () => {
      const id = await newTasting({ gridFields: FIELDS });
      const barolo = await wineIn(id, 'Barolo Cannubi');
      beforeNextWrite('findOneAndUpdate', () => setSteps(id, barolo, { acidity: 3 }));
      expect((await setSteps(id, barolo, { alcohol: 4 })).status).toBe(200);
      expect((await wineIn(id, 'Barolo Cannubi')).answer.structure).toMatchObject({ acidity: { level: 3 }, alcohol: { level: 4 }, body: { level: 4, from: 4, to: 5 } });
      const before = await stored(id);
      jest.clearAllMocks();
      expect((await setSteps(id, barolo, { alcohol: 4, finish: null })).body).toMatchObject({ saved: [], cleared: [] });
      expect([await stored(id), logAudit.mock.calls]).toEqual([before, []]);
      // Beside a price the rest of the answer is written as ever.
      expect((await api('PATCH', `/${id}/wines/${barolo._id}`, HOST, { answer: { vintage: '2017', structure: { alcohol: null } } })).body.saved).toEqual(['vintage', 'structure']);
      // Nothing is left of what the host set but the acidity: the rest is the profile's as it was.
      expect((await wineIn(id, 'Barolo Cannubi')).answer.structure).toMatchObject({ source: 'curator', acidity: { level: 3, host: true }, alcohol: null, body: { level: 4, from: 4, to: 5 } });
      expect((await wineIn(id, 'Barolo Cannubi')).answer.structure.body).not.toHaveProperty('host');
    });

    test('a step sent as the wine is revealed is refused, and so is one for a wine somebody else brought', async () => {
      const { id } = await table();
      const barolo = await wineIn(id, 'Barolo Cannubi');
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/reveal`, HOST, { letters: ['A'] }));
      expect(await setSteps(id, barolo, { acidity: 1 })).toMatchObject({ status: 409, body: { code: 'tasting_wine_revealed' } });

      const bring = await newTasting({ mode: 'open', bring: true, gridFields: FIELDS, wines: [] });
      await api('POST', '/join', ANNA, { code: await openLink(bring) });
      const { myWines } = (await api('POST', `/${bring}/my-wines`, ANNA, { wines: [{ wineId: String(BAROLO) }] })).body.tasting;
      expect((await wineIn(bring, 'Barolo Cannubi')).answer.structure.source).toBe('curator');
      expect((await setSteps(bring, { _id: myWines[0].id }, { acidity: 1 })).status).toBe(400);
      // Nor does its bringer, who is not told what it is compared with.
      expect((await api('PATCH', `/${bring}/my-wines/${myWines[0].id}`, ANNA, { answer: { structure: { acidity: 1 } } })).status).toBe(400);
      expect((await wineIn(bring, 'Barolo Cannubi')).answer.structure.acidity.level).toBe(5);
    });

    test('a demo host reads the word\'s range of a wine it added, never the step', async () => {
      const demo = oid();
      await mongoose.connection.collection('users').insertOne({ _id: demo, username: 'demo1', displayName: 'Demo', email: 'demo1@example.invalid', isDemo: true });
      const as = token(demo, { isDemo: true });
      const created = await api('POST', '', as, { name: 'Trying it', gridFields: FIELDS, wines: [{ wineId: String(BAROLO) }] });
      const range = { acidity: { from: 4, to: 5, source: 'curator' }, body: { from: 4, to: 5, source: 'curator' } };
      expect(created.body.tasting.flight[0].reference).toEqual({ levels: range });
      const { id } = created.body.tasting;
      await api('POST', `/${id}/start`, as);
      const revealed = (await api('POST', `/${id}/reveal`, as, { all: true })).body.tasting;
      expect([revealed.flight[0].reference.levels, revealed.glasses[0].reference.levels, (await viewOf(id, as)).glasses[0].reference.levels]).toEqual([range, range, range]);
      // The same wine added by a member reads to the step.
      expect((await viewOf(await newTasting({ gridFields: FIELDS }), HOST)).flight[0].reference.levels.acidity).toMatchObject({ from: 5, to: 5 });
    });
  });

  describe('the people in it', () => {
    test('a guest fills the grid like a member; 30 days after closing their grid is gone and the counts stay', async () => {
      const { id, guestKey } = await table();
      await guestApi('PUT', `/${id}/entries/A`, guestKey, { grid: { nose: 'Carla smells roses', acidity: 5, body: 1 } });
      await fill(id, 'A', ANNA, { acidity: 3 });
      expect(glassIn(await viewOf(id, HOST), 'A').scoredBy).toEqual([]);
      await api('POST', `/${id}/close`, HOST);
      const counts = { acidity: [0, 0, 1, 0, 1], body: [1, 0, 0, 0, 0] };
      expect((await wineIn(id, 'Barolo Cannubi')).result.levels).toEqual(counts);
      expect(glassIn((await guestApi('GET', `/${id}`, guestKey)).body.tasting, 'A')).toMatchObject({ levels: { acidity: { mine: 5 } }, reference: { levels: { acidity: { from: 4, to: 5 } } } });

      const { runTastingRetention } = require('./tastingRetentionJob');
      expect(await runTastingRetention({ now: Date.now() + (GUEST_RETENTION_DAYS + 1) * DAY })).toMatchObject({ guests: 1 });
      expect(JSON.stringify(await stored(id))).not.toMatch(/Carla/);
      expect(glassIn(await viewOf(id, ANNA), 'A').levels).toEqual({
        acidity: { counts: counts.acidity, answers: 2, average: 4, mine: 3 }, body: { counts: counts.body, answers: 1, average: 1, mine: null },
      });
    });

    test('a guest who leaves takes their grid along at once, and in a closed tasting the counts are there still', async () => {
      const { id, guestKey } = await table();
      await guestApi('PUT', `/${id}/entries/A`, guestKey, { grid: { acidity: 5 } });
      await fill(id, 'A', ANNA, { acidity: 3 });
      await api('POST', `/${id}/close`, HOST);
      // As if the figures had not been frozen when it closed: whoever leaves is counted first.
      await Tasting.updateOne({ _id: id }, { $set: { 'wines.$[].result': null } });
      expect((await guestApi('DELETE', `/${id}/me`, guestKey)).status).toBe(200);
      expect((await stored(id)).entries).toHaveLength(1);
      expect(glassIn(await viewOf(id, ANNA), 'A').levels.acidity.counts).toEqual([0, 0, 1, 0, 1]);
    });

    test('a guest who signs in takes their grid along and reads the step from then on', async () => {
      const { id, guestKey } = await table();
      await guestApi('PUT', `/${id}/entries/A`, guestKey, { grid: { nose: 'roses', acidity: 5 } });
      await api('POST', `/${id}/reveal`, HOST, { letters: ['A'] });
      expect(glassIn((await guestApi('GET', `/${id}`, guestKey)).body.tasting, 'A').reference.levels.acidity).toMatchObject({ from: 4, to: 5 });
      const claimed = (await api('POST', `/${id}/claim`, CARL, { guestKey })).body.tasting;
      expect(glassIn(claimed, 'A')).toMatchObject({ my: { grid: { nose: 'roses', acidity: 5 } }, reference: { levels: { acidity: { from: 5, to: 5 } } } });
    });

    test('the host types in the grid of a taster on paper, under everyone\'s rules, and reads it back', async () => {
      const { id } = await table();
      const olga = (await api('POST', `/${id}/paper-tasters`, HOST, { names: ['Olga'] })).body.tasting.tasters.find((t) => t.name === 'Olga').id;
      const typeIn = (as, grid) => api('PUT', `/${id}/entries/A?for=${olga}`, as, { grid });
      expect((await typeIn(HOST, { acidity: 2 })).body.entry.grid).toEqual({ nose: '', acidity: 2, body: null });
      expect((await typeIn(HOST, { body: 4 })).body.entry.grid).toEqual({ nose: '', acidity: 2, body: 4 });
      expect(await typeIn(ANNA, { acidity: 5 })).toMatchObject({ status: 403, body: { code: 'tasting_host_only' } });
      const host = glassIn(await viewOf(id, HOST), 'A');
      expect([host.paper[0].grid, host.scoredBy, host.my]).toEqual([{ nose: '', acidity: 2, body: 4 }, [], null]);
      expect(glassIn(await viewOf(id, ANNA), 'A')).not.toHaveProperty('paper');
      const row = logAudit.mock.calls.find(([, action]) => action === 'tasting.score')[3];
      expect(row).toEqual({ taster: olga, guest: true, paper: true, by: 'host', letter: 'A', grid: true, via: 'rest' });
      // Done when the score off the sheet is typed in too, like everyone.
      await api('PUT', `/${id}/entries/A?for=${olga}`, HOST, { score: 88 });
      expect(glassIn(await viewOf(id, HOST), 'A').scoredBy).toEqual([olga]);
    });

    test('where the wines are ranked the grid stands beside the order: neither takes the other away, and only the order makes a glass done', async () => {
      const { id } = await table({ method: 'rank' });
      const rank = (order) => api('PUT', `/${id}/ranking`, ANNA, { flight: 1, order });
      await fill(id, 'A', ANNA, { acidity: 4, body: 3 });
      expect(glassIn(await viewOf(id, HOST), 'A').scoredBy).toEqual([]);
      await rank(['B', 'A', 'C']);
      expect(glassIn(await viewOf(id, HOST), 'A').scoredBy).toHaveLength(1);
      expect((await fill(id, 'C', ANNA, { acidity: 1 })).body.entry).toMatchObject({ rank: 3, grid: { acidity: 1 } });
      await fill(id, 'C', ANNA, null);
      await rank([]);
      // What was only ranked is gone; what was assessed too is not.
      expect((await stored(id)).entries.map((e) => [e.rank, e.grid && e.grid.acidity])).toEqual([[null, 4]]);
      await rank(['A', 'B', 'C']);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect(glassIn(await viewOf(id, ANNA), 'A').levels.acidity).toMatchObject({ answers: 1, mine: 4 });
    });

    test('the helper of a double-blind tasting and the host who numbered the bags read no levels of a hidden glass', async () => {
      const id = await newTasting({ mode: 'double_blind', keyHolder: 'split', gridFields: FIELDS });
      await withHelper(id);
      await api('POST', `/${id}/start`, HOST);
      const [host, helper] = [await viewOf(id, HOST), await viewOf(id, ANNA)];
      expect(host.flight.map((row) => [row.letter, Boolean(row.reference)])).toEqual([[null, true], [null, false], [null, false]]);
      expect(JSON.stringify([host.glasses, helper])).not.toMatch(/reference|"from"/);
    });
  });

  describe('afterwards', () => {
    test('save your notes carries each wine\'s grid into the journal, also for a wine with a grid and no score', async () => {
      const { id } = await table();
      await fill(id, 'A', ANNA, { nose: 'roses', acidity: 5 }, { score: 91, note: 'fine' });
      await fill(id, 'B', ANNA, { acidity: 2 });
      await fill(id, 'C', ANNA, { acidity: 1 }, { note: 'corked' });
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      await api('PATCH', `/${id}/glasses/C`, HOST, { faulty: true });
      expect((await api('POST', `/${id}/notes`, ANNA, { save: true })).body).toMatchObject({ saved: true, bottlesRated: 0 });
      const [entry] = await JournalEntry.find({ user: ANNA }).lean();
      expect(entry.pairings.map((p) => [p.wineName, p.notes, p.grid && [p.grid.nose, p.grid.acidity, p.grid.body]])).toEqual([
        ['Brovia — Barolo Cannubi', '91/100 — fine', ['roses', 5, null]],
        ['Dauvissat — Chablis Les Clos', '', ['', 2, null]],
        // What was in a faulty bottle's glass is none of the wine: the words go along, not the steps.
        ['Unknown bodega — Mystery Rioja', 'corked', null],
      ]);
    });

    test('the export carries the member\'s own grid and nobody else\'s; the journal export carries a pairing\'s grid', async () => {
      const { id, guestKey } = await table();
      await fill(id, 'A', ANNA, { nose: 'Anna smells tar', acidity: 5 });
      await fill(id, 'A', HOST, { nose: 'Hanna smells roses', acidity: 4 });
      await guestApi('PUT', `/${id}/entries/A`, guestKey, { grid: { nose: 'Carla smells plums' } });
      await api('POST', `/${id}/close`, HOST);
      await api('POST', `/${id}/notes`, ANNA, { save: true });
      const community = require('./userData/community');
      const fragmentOf = (model) => community.find((row) => row.model.modelName === model).exportFragment({ userId: ANNA, truncated: {} });
      const { tastings: [row] } = await fragmentOf('Tasting');
      expect(row).toMatchObject({ gridFields: FIELDS, drill: false, myEntries: [{ letter: 'A', grid: { nose: 'Anna smells tar', acidity: 5, body: null } }] });
      expect(JSON.stringify(row)).not.toMatch(/Hanna|Carla|counts|"from"/);
      const { journal: [saved] } = await fragmentOf('JournalEntry');
      expect(saved.pairings).toEqual([{ dish: '', wineName: 'Brovia — Barolo Cannubi', notes: '', grid: { nose: 'Anna smells tar', acidity: 5 } }]);
    });

    test('a member who erases their account takes their grid along, and the closed evening keeps its counts', async () => {
      const { id } = await table();
      await api('POST', '/join', BEN, { code: (await viewOf(id, HOST)).join.code });
      await fill(id, 'A', BEN, { nose: 'Ben smells tar', acidity: 5 });
      await fill(id, 'A', ANNA, { acidity: 3 });
      await api('POST', `/${id}/close`, HOST);
      await require('./tastingErasure').eraseMemberFromTastings(BEN);
      expect(JSON.stringify(await stored(id))).not.toContain('Ben smells tar');
      expect(glassIn(await viewOf(id, ANNA), 'A').levels.acidity.counts).toEqual([0, 0, 1, 0, 1]);
    });

    test('the audit row of an entry holds no level and no text', async () => {
      const { id, guestKey } = await table();
      await fill(id, 'A', ANNA, { nose: 'roses and tar', acidity: 5 });
      await guestApi('PUT', `/${id}/entries/B`, guestKey, { score: 77 });
      const rows = logAudit.mock.calls.filter(([, action]) => action === 'tasting.score');
      expect(rows.map(([, , , detail]) => detail)).toEqual([
        { taster: expect.any(String), guest: false, letter: 'A', grid: true, via: 'rest' }, { taster: expect.any(String), guest: true, letter: 'B', via: 'guest' },
      ]);
      expect(JSON.stringify(rows.map(([, , resource, detail]) => [resource, detail]))).not.toMatch(/roses|acidity/);
    });
  });

  test('a bottle poured from a cellar brings the reference of its wine', async () => {
    const id = await newTasting({ gridFields: FIELDS, wines: [{ bottleId: String(BOTTLE) }] });
    expect((await stored(id)).wines[0].answer.structure).toMatchObject({ source: 'curator', body: { level: 4, from: 4, to: 5 } });
  });
});
