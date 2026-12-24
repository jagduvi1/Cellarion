/**
 * What people type in a tasting is kept, and what they took home of it stays
 * tied to the wine it is about: every text of a tasting through the routers, and
 * the journal entry saved notes make, edited afterwards, against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * Glasses go by letters, so people write "A<B", which reads as a tag to a
 * cleaner of markup: the rest of the sentence was gone, and the answer said
 * saved. And an entry goes out with its bottle and its wine in full while only
 * their ids are kept: an edit of the text would cut the line off from both, and
 * its tasting grid from the wine it describes.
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

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_kept', { mount: (app) => app.use('/api/journal', require('../routes/journal')) });
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingKept.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

const TYPED = 'A<B<C, and more';
const KEPT = 'A < B < C, and more';

describeWithMongo('what is typed in a tasting (real MongoDB)', () => {
  const { api, call, guestApi, groupApi, HOST, BOTTLE, BAROLO, newTasting, openLink, joinGuest, clearTastings } = suite;

  let Tasting; let JournalEntry;
  beforeAll(async () => {
    await suite.start();
    ({ Tasting, JournalEntry } = suite.models);
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);
  afterEach(() => suite.models.TastingGroup.deleteMany({}));

  const stored = (id) => Tasting.findById(id).lean();
  const ok = (res) => { if (res.status >= 300) throw new Error(`${res.status} ${JSON.stringify(res.body)}`); return res.body; };

  test('nothing after a "<" is lost, whatever it was typed in: not a name, a place, a bottle, a note, a line of the grid, a guess or somebody\'s own name', async () => {
    const id = await newTasting({
      name: TYPED, place: TYPED, theme: TYPED, mode: 'blind', bring: true, guessFields: ['producer', 'appellation', 'grape', 'country'], gridFields: ['appearance', 'nose'], wines: [{ name: TYPED, producer: TYPED }],
    });
    const code = await openLink(id);
    const { guestKey } = await joinGuest(code, TYPED);
    ok(await guestApi('POST', `/${id}/my-wines`, guestKey, { wines: [{ name: TYPED, producer: TYPED }] }));
    const mine = (await guestApi('GET', `/${id}`, guestKey)).body.tasting.myWines[0].id;
    ok(await guestApi('PATCH', `/${id}/my-wines/${mine}`, guestKey, { answer: { appellation: TYPED, producer: TYPED } }));
    const { flight } = (await api('GET', `/${id}`, HOST)).body.tasting;
    ok(await api('PATCH', `/${id}/wines/${flight.find((row) => row.wine).id}`, HOST, { answer: { appellation: TYPED } }));
    ok(await api('POST', `/${id}/start`, HOST));
    const all = { note: TYPED, grid: { appearance: TYPED, nose: TYPED }, guess: { producer: TYPED, appellation: TYPED, grapes: [TYPED], country: { name: TYPED } } };
    ok(await api('PUT', `/${id}/entries/A`, HOST, all));
    ok(await guestApi('PUT', `/${id}/entries/A`, guestKey, all));

    const doc = await stored(id);
    expect([doc.name, doc.place, doc.theme, doc.tasters[1].guestName]).toEqual([KEPT, KEPT, KEPT, KEPT]);
    for (const wine of doc.wines) expect([wine.label.name, wine.label.producer, wine.answer.appellation]).toEqual([KEPT, KEPT, KEPT]);
    expect(doc.entries).toHaveLength(2);
    for (const { note, grid, guess } of doc.entries) {
      expect([note, grid.appearance, grid.nose, guess.producer, guess.appellation, guess.grapes[0].name, guess.country.name]).toEqual(Array(7).fill(KEPT));
    }
    // The settings again, as an edit; and the name of a group.
    ok(await api('PATCH', `/${id}`, HOST, { name: `${TYPED}!`, theme: '<b>Nebbiolo</b> A<B' }));
    expect(await stored(id)).toMatchObject({ name: `${KEPT}!`, theme: 'Nebbiolo A < B' });
    const made = ok(await groupApi('POST', '', HOST, { name: TYPED }));
    expect(made.group.name).toBe(KEPT);
    expect(ok(await groupApi('PATCH', `/${made.group.id}`, HOST, { name: `${TYPED}?` })).group.name).toBe(`${KEPT}?`);
  });

  test('markup and the marks that turn a line around get into none of them, and a text that is too long is refused and not cut', async () => {
    const id = await newTasting({ mode: 'open', gridFields: ['nose'], wines: [{ name: 'One' }] });
    ok(await api('POST', `/${id}/start`, HOST));
    const nasty = 'fine <\u202Ascript>alert(1)<\u0007/script> \u202Eevil';
    const { entry } = ok(await api('PUT', `/${id}/entries/A`, HOST, { note: nasty, grid: { nose: nasty } }));
    for (const kept of [entry.note, entry.grid.nose]) expect(kept).not.toMatch(/<[a-z/!?]|[\p{Cc}\u202A-\u202E\u2066-\u2069]/iu);
    expect((await api('PUT', `/${id}/entries/A`, HOST, { note: 'x'.repeat(481) })).status).toBe(400);
    expect((await api('PATCH', `/${id}`, HOST, { place: `${' '.repeat(10000)}Storgatan 5` })).status).toBe(400);
    expect((await stored(id)).entries[0].note).toBe(entry.note);
  });

  test('a journal entry saved from a tasting keeps its bottle, its wine and its grid when it is edited and sent back as the server sent it', async () => {
    const id = await newTasting({ mode: 'open', gridFields: ['nose', 'acidity'], wines: [{ bottleId: String(BOTTLE) }] });
    ok(await api('POST', `/${id}/start`, HOST));
    ok(await api('PUT', `/${id}/entries/A`, HOST, { score: 90, note: TYPED, grid: { nose: 'tar', acidity: 5 } }));
    ok(await api('POST', `/${id}/reveal`, HOST, { all: true }));
    ok(await api('POST', `/${id}/notes`, HOST, { save: true }));

    const journal = (method, path, body) => call(method, `/api/journal${path}`, { as: HOST, body });
    const [listed] = ok(await journal('GET', '')).items;
    const [line] = listed.pairings;
    // Out it goes with the two in full.
    expect(line).toMatchObject({ bottle: { _id: String(BOTTLE), vintage: '2016' }, wine: { _id: String(BAROLO), name: 'Barolo Cannubi' }, notes: `90/100 — ${KEPT}`, grid: { nose: 'tar', acidity: 5 } });
    const linkOf = async () => (await JournalEntry.findById(listed._id).lean()).pairings.map((pairing) => [String(pairing.bottle), String(pairing.wine), pairing.grid.acidity, pairing.dish]);

    // Sent back whole, and as the form sends it, by the ids.
    ok(await journal('PUT', `/${listed._id}`, { ...listed, pairings: [{ ...line, dish: 'Osso buco' }] }));
    expect(await linkOf()).toEqual([[String(BOTTLE), String(BAROLO), 5, 'Osso buco']]);
    ok(await journal('PUT', `/${listed._id}`, { pairings: [{ ...line, bottle: line.bottle._id, wine: line.wine._id, dish: 'Risotto' }] }));
    expect(await linkOf()).toEqual([[String(BOTTLE), String(BAROLO), 5, 'Risotto']]);
    // Another member's bottle is still nobody's to name, however it is written down, and what is no reference is none.
    for (const bottle of [{ _id: String(suite.FOREIGN_BOTTLE) }, String(suite.FOREIGN_BOTTLE), { _id: { $ne: null } }, { toString: 1 }, 7]) {
      ok(await journal('PUT', `/${listed._id}`, { pairings: [{ ...line, bottle, wine: null }] }));
      expect([bottle, (await JournalEntry.findById(listed._id).lean()).pairings[0].bottle]).toEqual([bottle, null]);
    }
  });
});
