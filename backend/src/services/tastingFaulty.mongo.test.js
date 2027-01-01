/**
 * Marking a glass as poured from a faulty bottle (services/tastingFaulty), over
 * HTTP and through the list the MCP tool sends, against a REAL MongoDB. What
 * the mark does to the results is worked out in services/tastingFaulty.test.js.
 *
 * WHY THIS TEST EXISTS:
 * The mark is written while a whole table scores, reveals and closes, by a host
 * who may not know what is in the glass. That it lands on that glass and no
 * other, once, never in a closed tasting, and that the answer gives the host
 * nothing they did not know, hangs on the filter of the write and on the view
 * together.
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

const suite = tastingSuite('cellarion_contract_tastings_faulty');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingFaulty.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('a glass from a faulty bottle (real MongoDB)', () => {
  const { api, call, guestApi, HOST, ANNA, OUTSIDER, newTasting, newBottle, openLink, joinGuest, withHelper, keyedRows, beforeNextWrite, clearTastings } = suite;

  let Tasting; let Bottle; let JournalEntry; let logAudit; let setFaultyGlasses; let tastingExportRow; let averageDrunkRatings;

  beforeAll(async () => {
    await suite.start();
    ({ Tasting, Bottle, JournalEntry } = suite.models);
    ({ logAudit } = require('./audit'));
    ({ setFaultyGlasses } = require('./tastingFaulty'));
    ({ tastingExportRow } = require('./tastingErasure'));
    ({ averageDrunkRatings } = require('./drunkRatings'));
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);

  const mark = (id, letter, faulty, as = HOST) => api('PATCH', `/${id}/glasses/${letter}`, as, { faulty });
  const host = { req: { user: { id: String(HOST), roles: ['user'] }, headers: {} }, via: 'mcp' };
  const stored = (id) => Tasting.findById(id).lean();
  const markedIn = async (id) => (await stored(id)).wines.filter((w) => w.faulty).map((w) => w.letter).sort();
  const markedSeenBy = async (id, as) => (await api('GET', `/${id}`, as)).body.tasting.glasses.filter((g) => g.faulty).map((g) => g.letter);
  const rows = () => logAudit.mock.calls.filter(([, action]) => action === 'tasting.glass.faulty').map(([, , resource, detail]) => [String(resource.id), detail]);

  /** A running tasting of three wines (A, B, C) with Anna and the guest Carla at the table. */
  const table = async (settings = {}) => {
    const id = await newTasting(settings);
    const code = await openLink(id);
    await api('POST', '/join', ANNA, { code });
    const { guestKey } = await joinGuest(code, 'Carla');
    if (settings.mode === 'double_blind') await withHelper(id);
    const started = await api('POST', `/${id}/start`, HOST);
    if (started.status !== 200) throw new Error(`not started: ${JSON.stringify(started.body)}`);
    jest.clearAllMocks();
    return { id, guestKey };
  };
  const scores = async ({ id, guestKey }, given) => {
    for (const [letter, [byHost, byAnna, byGuest]] of Object.entries(given)) {
      await api('PUT', `/${id}/entries/${letter}`, HOST, { score: byHost });
      await api('PUT', `/${id}/entries/${letter}`, ANNA, { score: byAnna });
      await guestApi('PUT', `/${id}/entries/${letter}`, guestKey, { score: byGuest });
    }
  };

  test('the host marks a glass by its letter, everyone at the table sees it with their next poll, and it can be taken away again', async () => {
    const { id, guestKey } = await table();
    const { version } = (await api('GET', `/${id}`, ANNA)).body.tasting;
    const res = await mark(id, 'b', true);
    expect(res.status).toBe(200);
    expect(res.body.already).toBeUndefined();
    expect(res.body.tasting.glasses.map((g) => [g.letter, g.faulty])).toEqual([['A', undefined], ['B', true], ['C', undefined]]);

    const polled = (await api('GET', `/${id}?v=${version}`, ANNA)).body;
    expect(polled.unchanged).toBeUndefined();
    expect(polled.tasting.glasses.filter((g) => g.faulty).map((g) => g.letter)).toEqual(['B']);
    expect((await guestApi('GET', `/${id}?v=${version}`, guestKey)).body.tasting.glasses[1]).toMatchObject({ letter: 'B', faulty: true, wine: null });

    expect((await mark(id, 'B', false)).status).toBe(200);
    expect([await markedIn(id), await markedSeenBy(id, ANNA)]).toEqual([[], []]);
    // The log holds the letter and which way it went: not what the wine is.
    expect(rows()).toEqual([[id, { letter: 'B', faulty: true, via: 'rest' }], [id, { letter: 'B', faulty: false, via: 'rest' }]]);
  });

  test('nobody but the host can: a taster and the helper are told so, a stranger that there is no such tasting, and a guest has no such door', async () => {
    const { id, guestKey } = await table({ mode: 'double_blind', keyHolder: 'helper' });
    expect(await mark(id, 'A', true, ANNA)).toMatchObject({ status: 403, body: { code: 'tasting_host_only' } });
    expect(await mark(id, 'A', true, OUTSIDER)).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
    expect((await call('PATCH', `/api/tastings/${id}/glasses/A`, { guestKey, body: { faulty: true } })).status).toBe(401);
    const res = await suite.raw('PATCH', `/api/tasting-guest/${id}/glasses/A`, { guestKey, body: { faulty: true } });
    expect(res.status).toBe(404);
    expect([await markedIn(id), rows()]).toEqual([[], []]);
  });

  test('not before the start and not once it is closed, when the figures are final; revealed is no hindrance', async () => {
    const planned = await newTasting();
    expect(await mark(planned, 'A', true)).toMatchObject({ status: 409, body: { code: 'tasting_not_running' } });

    const { id } = await table();
    await api('POST', `/${id}/reveal`, HOST, { all: true });
    expect((await stored(id)).status).toBe('revealed');
    expect((await mark(id, 'C', true)).status).toBe(200);
    await api('POST', `/${id}/close`, HOST);
    for (const [letter, faulty] of [['C', false], ['A', true]]) {
      expect(await mark(id, letter, faulty)).toMatchObject({ status: 409, body: { code: 'tasting_closed' } });
    }
    expect(await markedIn(id)).toEqual(['C']);
  });

  test('a letter no glass has, and a body that is no yes or no, change nothing and say so', async () => {
    const { id } = await table();
    expect(await mark(id, 'Z', true)).toMatchObject({ status: 404, body: { code: 'tasting_no_such_glass', letter: 'Z' } });
    for (const faulty of [undefined, null, 'true', 1, { $ne: false }]) expect([faulty, (await mark(id, 'A', faulty)).status]).toEqual([faulty, 400]);
    expect([await markedIn(id), rows()]).toEqual([[], []]);
  });

  test('what was so already changes nothing, moves no version and is said', async () => {
    const { id } = await table();
    const { version } = await stored(id);
    const same = await mark(id, 'A', false);
    expect([same.status, same.body.already, (await stored(id)).version, rows()]).toEqual([200, true, version, []]);
    await mark(id, 'A', true);
    const again = await mark(id, 'A', true);
    expect([again.body.already, again.body.tasting.version, rows().length]).toEqual([true, version + 1, 1]);
  });

  test('the same tap sent twice in one moment marks it once', async () => {
    const { id } = await table();
    const { version } = await stored(id);
    let first;
    beforeNextWrite('findOneAndUpdate', async () => { first = await mark(id, 'A', true); });
    const second = await mark(id, 'A', true);
    expect([first.body.already, second.body.already]).toEqual([undefined, true]);
    expect([(await stored(id)).version, rows().length]).toEqual([version + 1, 1]);
  });

  test('two glasses marked in the same moment are both marked', async () => {
    const { id } = await table();
    beforeNextWrite('findOneAndUpdate', () => mark(id, 'A', true));
    const res = await mark(id, 'C', true);
    expect([res.status, res.body.tasting.glasses.filter((g) => g.faulty).map((g) => g.letter)]).toEqual([200, ['A', 'C']]);
  });

  test('a glass that is taken out in the same moment is no glass to mark', async () => {
    const { id } = await table();
    const { _id, letter } = (await stored(id)).wines[0];
    let version;
    beforeNextWrite('findOneAndUpdate', async () => {
      await api('DELETE', `/${id}/wines/${_id}`, HOST);
      ({ version } = await stored(id));
    });
    expect(await mark(id, letter, true)).toMatchObject({ status: 404, body: { code: 'tasting_no_such_glass' } });
    expect([await markedIn(id), (await stored(id)).version, rows()]).toEqual([[], version, []]);
  });

  test('a tasting that closes in the same moment is not touched any more: its figures were counted without the mark', async () => {
    const evening = await table();
    const { id } = evening;
    await scores(evening, { A: [90, 90, 90], B: [80, 80, 80], C: [70, 70, 70] });
    beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/close`, HOST));
    expect(await mark(id, 'A', true)).toMatchObject({ status: 409, body: { code: 'tasting_closed' } });
    const { wines } = await stored(id);
    expect(wines.map((w) => [w.letter, w.faulty, w.result.rank]).sort()).toEqual([['A', false, 1], ['B', false, 2], ['C', false, 3]]);
  });

  test('the host of a double-blind tasting learns nothing by marking a glass: which wine it is nothing in the answer says', async () => {
    for (const keyHolder of ['helper', 'split']) {
      const { id } = await table({ mode: 'double_blind', keyHolder });
      const before = (await api('GET', `/${id}`, HOST)).body.tasting;
      const { tasting } = (await mark(id, 'B', true)).body;
      expect(keyedRows(tasting)).toEqual([]);
      // The rows that name the wines are as they were, and only the glass has moved.
      expect(tasting.flight).toEqual(before.flight);
      expect(JSON.stringify(tasting.flight)).not.toContain('faulty');
      expect(tasting.glasses.map((g) => [g.letter, g.faulty, g.wine])).toEqual([['A', undefined, null], ['B', true, null], ['C', undefined, null]]);
      const hidden = await stored(id);
      // Once that wine is out its row has the letter, and the mark with it.
      const out = (await api('POST', `/${id}/reveal`, HOST, { letters: ['B'] })).body.tasting;
      expect(out.flight.filter((row) => row.faulty).map((row) => row.letter)).toEqual(['B']);
      // Nor does the export of what is kept about them: there too the mark stands beside a named wine only with its letter.
      const markedInExport = (doc) => tastingExportRow(doc, String(HOST)).flight.filter((row) => 'faulty' in row).map((row) => [row.letter, row.faulty]);
      expect([markedInExport(hidden), markedInExport(await stored(id))]).toEqual([[], [['B', true]]]);
    }
  });

  test('a bottle somebody else brought is marked like any other, and the mark does not say whose it is', async () => {
    const id = await newTasting({ mode: 'blind', bring: true, wines: [{ name: 'The host\'s own' }] });
    const code = await openLink(id);
    await api('POST', '/join', ANNA, { code });
    const { guestKey } = await joinGuest(code, 'Carla');
    await api('POST', `/${id}/my-wines`, ANNA, { wines: [{ name: 'Anna\'s Syrah' }] });
    await guestApi('POST', `/${id}/my-wines`, guestKey, { wines: [{ name: 'Carla\'s Fiano' }] });
    await api('POST', `/${id}/start`, HOST);
    const { letter } = (await guestApi('GET', `/${id}`, guestKey)).body.tasting.myWines[0];
    const { tasting } = (await mark(id, letter, true)).body;
    expect(tasting.glasses.filter((g) => g.faulty).map((g) => g.letter)).toEqual([letter]);
    expect(tasting.flight.filter((row) => row.faulty)).toEqual([]);
    expect(JSON.stringify(tasting)).not.toMatch(/Syrah|Fiano/);
  });

  test('a marked glass is still scored, noted and ranked in its flight by whoever likes', async () => {
    const { id } = await table();
    await mark(id, 'A', true);
    expect((await api('PUT', `/${id}/entries/A`, ANNA, { score: 55, note: 'wet cardboard' })).body.entry).toMatchObject({ letter: 'A', score: 55, note: 'wet cardboard' });

    const ranking = await table({ method: 'rank' });
    await mark(ranking.id, 'B', true);
    expect((await api('PUT', `/${ranking.id}/ranking`, ANNA, { flight: 1, order: ['A', 'C', 'B'] })).body.ranking).toEqual({ flight: 1, order: ['A', 'C', 'B'] });
    // An order still places every glass, the faulty one among them.
    expect(await api('PUT', `/${ranking.id}/ranking`, ANNA, { flight: 1, order: ['A', 'C'] })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
  });

  test('in a ranked tasting it counts for nobody, from the first look at the results to the record that is left when its people are gone', async () => {
    const evening = await table({ method: 'rank', wines: ['Alpha', 'Bravo', 'Charlie'].map((name) => ({ name })), mode: 'open' });
    const { id, guestKey } = evening;
    const paper = (await api('POST', `/${id}/paper-tasters`, HOST, { names: ['Olga', 'Per'] })).body.tasting.tasters.filter((t) => t.paper).map((t) => t.id);
    // A before C for three of the five; the other two put the faulty B between them.
    const orders = [['A', 'C', 'B'], ['A', 'C', 'B'], ['A', 'C', 'B'], ['C', 'B', 'A'], ['C', 'B', 'A']];
    const given = (order) => ({ flight: 1, order });
    await api('PUT', `/${id}/ranking`, HOST, given(orders[0]));
    await api('PUT', `/${id}/ranking?for=${paper[0]}`, HOST, given(orders[1]));
    await api('PUT', `/${id}/ranking?for=${paper[1]}`, HOST, given(orders[2]));
    await api('PUT', `/${id}/ranking`, ANNA, given(orders[3]));
    await guestApi('PUT', `/${id}/ranking`, guestKey, given(orders[4]));

    const seen = async (as = HOST) => (await api('GET', `/${id}`, as)).body.tasting;
    const figures = ({ glasses }) => glasses.map((g) => [g.letter, g.faulty, g.result.average, g.result.rank, g.my.rank]);
    const winner = ({ stats }) => [stats.winner.first, stats.winner.second, stats.winner.forFirst, stats.winner.forSecond];
    await mark(id, 'B', true);
    // While the flight is hidden an order is the one that was given.
    expect((await seen(ANNA)).glasses.map((g) => g.my.rank)).toEqual([3, 2, 1]);
    await api('POST', `/${id}/reveal`, HOST, { all: true });
    const sound = [['A', undefined, 1.4, 1, 1], ['B', true, null, null, null], ['C', undefined, 1.6, 2, 2]];
    expect(figures(await seen())).toEqual(sound);
    expect(figures(await seen(ANNA)).map(([letter, , , , mine]) => [letter, mine])).toEqual([['A', 2], ['B', null], ['C', 1]]);
    expect(winner(await seen())).toEqual(['A', 'C', 3, 2]);

    // Taken away, everything is as the table entered it: then C is ahead. And set again, as before.
    await mark(id, 'B', false);
    expect(figures(await seen())).toEqual([['A', undefined, 1.8, 2, 1], ['B', undefined, 2.6, 3, 3], ['C', undefined, 1.6, 1, 2]]);
    await mark(id, 'B', true);
    expect(figures(await seen())).toEqual(sound);

    await api('POST', `/${id}/close`, HOST);
    const closed = await stored(id);
    expect(closed.wines.map(({ faulty, result }) => [faulty, result.average, result.count, result.rank])).toEqual([[false, 1.4, 5, 1], [true, null, 0, null], [false, 1.6, 5, 2]]);
    // What was given stays as it was given.
    expect(closed.entries.filter((e) => String(e.taster) === String(closed.tasters.find((t) => String(t.user) === String(ANNA))._id)).map((e) => e.rank).sort()).toEqual([1, 2, 3]);
    // A member's export says of their places what their screen says.
    expect(tastingExportRow(closed, String(ANNA)).myEntries.map((e) => [e.letter, e.rank])).toEqual([['A', 2], ['B', null], ['C', 1]]);

    await guestApi('DELETE', `/${id}/me`, guestKey);
    for (const taster of paper) await api('DELETE', `/${id}/tasters/${taster}`, HOST);
    await require('./tastingErasure').eraseMemberFromTastings(ANNA);
    expect((await stored(id)).entries).toHaveLength(3);
    expect([figures(await seen()), winner(await seen())]).toEqual([sound, ['A', 'C', 3, 2]]);
  });

  test('closing freezes the figures with the mark: no place for the faulty wine, the first two and the best buy are others, and it stays so when tasters are gone', async () => {
    const evening = await table({ currency: 'SEK', showPrices: true, wines: [{ name: 'Alpha' }, { name: 'Bravo' }, { name: 'Charlie' }], mode: 'open', guessFields: [{ field: 'vintage', points: 10 }] });
    const { id, guestKey } = evening;
    const { flight } = (await api('GET', `/${id}`, HOST)).body.tasting;
    for (const [i, row] of flight.entries()) await api('PATCH', `/${id}/wines/${row.id}`, HOST, { answer: { price: [10, 100, 300][i], vintage: '2016' } });
    await scores(evening, { A: [95, 96, 97], B: [85, 86, 87], C: [75, 76, 77] });
    await api('PUT', `/${id}/entries/A`, ANNA, { guess: { vintage: '2016' } });
    await api('PUT', `/${id}/entries/B`, ANNA, { guess: { vintage: '2016' } });
    await mark(id, 'A', true);
    await api('POST', `/${id}/close`, HOST);

    const closed = await stored(id);
    expect(closed.wines.map((w) => [w.letter, w.faulty, w.result.average, w.result.rank])).toEqual([['A', true, 96, null], ['B', false, 86, 1], ['C', false, 76, 2]]);
    expect(closed).toMatchObject({ headToHead: { first: 'B', second: 'C', forFirst: 3, clear: true }, bestValue: 'B' });

    const seen = async (as) => (await api('GET', `/${id}`, as)).body.tasting;
    const anna = await seen(ANNA);
    expect(anna.glasses.map((g) => [g.letter, g.faulty, g.result.rank])).toEqual([['A', true, null], ['B', undefined, 1], ['C', undefined, 2]]);
    expect(anna.stats).toMatchObject({ winner: { first: 'B', second: 'C' }, value: [{ letter: 'B' }, { letter: 'C' }] });
    expect(anna.leaderboard[0]).toMatchObject({ points: 10, of: 20 });
    // The member's own export says of the glass what their screen does.
    expect(tastingExportRow(closed, String(ANNA)).glasses.map((g) => [g.letter, g.faulty])).toEqual([['A', true], ['B', undefined], ['C', undefined]]);

    await guestApi('DELETE', `/${id}/me`, guestKey);
    await api('DELETE', `/${id}/me`, ANNA);
    const later = await seen(HOST);
    expect(later.glasses.map((g) => [g.letter, g.faulty, g.result.average, g.result.rank])).toEqual([['A', true, 96, null], ['B', undefined, 86, 1], ['C', undefined, 76, 2]]);
    expect(later.stats).toMatchObject({ winner: { first: 'B', second: 'C', forFirst: 3 }, value: [{ letter: 'B' }, { letter: 'C' }] });
  });

  describe('what the member takes home of it, when they say yes', () => {
    /** The host's own two bottles, poured as A (which is faulty, unless `marked` says not yet) and B, and revealed. */
    const homeward = async ({ marked = true, settings = {}, enter } = {}) => {
      const bottles = { A: await newBottle(), B: await newBottle({ vintage: '2019' }) };
      const id = await newTasting({ mode: 'open', wines: Object.values(bottles).map((bottleId) => ({ bottleId: String(bottleId) })), ...settings });
      await api('POST', `/${id}/start`, HOST);
      if (enter) await enter(id);
      else {
        await api('PUT', `/${id}/entries/A`, HOST, { score: 55, note: 'wet cardboard' });
        await api('PUT', `/${id}/entries/B`, HOST, { score: 90, note: 'lovely' });
      }
      if (marked) await mark(id, 'A', true);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      return { id, stored: async (letter) => Bottle.findById(bottles[letter]).lean() };
    };
    const save = async (id) => {
      const { body } = await api('POST', `/${id}/notes`, HOST, { save: true });
      const { pairings } = await JournalEntry.findById(body.journalEntries[0]).lean();
      return { rated: body.bottlesRated, lines: pairings.map((line) => [line.wineName, line.vintage, line.notes]) };
    };
    const drink = (id, letter) => api('POST', `/${id}/bottles/${letter}`, HOST, { drunk: true });

    test('saved notes put no rating on the faulty bottle, and its line in the journal has what was written of it and not the score', async () => {
      const { id, stored: bottle } = await homeward();
      expect(await save(id)).toEqual({ rated: 1, lines: [['Brovia — Barolo Cannubi', '2016', 'wet cardboard'], ['Brovia — Barolo Cannubi', '2019', '90/100 — lovely']] });
      expect([(await bottle('A')).rating ?? null, (await bottle('B')).rating]).toEqual([null, 90]);
    });

    test('a faulty bottle that was given a score and no words is no line in the journal, and with nothing else to save nobody is asked', async () => {
      const both = await homeward({ enter: async (id) => {
        await api('PUT', `/${id}/entries/A`, HOST, { score: 55 });
        await api('PUT', `/${id}/entries/B`, HOST, { score: 90 });
      } });
      expect(await save(both.id)).toEqual({ rated: 1, lines: [['Brovia — Barolo Cannubi', '2019', '90/100']] });
      const alone = await homeward({ enter: (id) => api('PUT', `/${id}/entries/A`, HOST, { score: 55 }) });
      expect((await api('GET', `/${alone.id}`, HOST)).body.tasting.prompts.notes).toBe(false);
    });

    test('marked as drunk it goes with its note and without a rating, so it is no low rating of the bottles like it that are left', async () => {
      const { id, stored: bottle } = await homeward();
      for (const letter of ['A', 'B']) expect((await drink(id, letter)).body.drunk).toBe(true);
      const [corked, sound] = [await bottle('A'), await bottle('B')];
      expect(corked).toMatchObject({ status: 'drank', consumedNote: 'wet cardboard' });
      expect(corked.consumedRating ?? null).toBeNull();
      expect(sound).toMatchObject({ status: 'drank', consumedNote: 'lovely', consumedRating: 90, consumedRatingScale: '100' });
      // What a cellar carries over from drunk bottles to the ones of the same wine and year still in it.
      expect([...averageDrunkRatings([corked, sound])].map(([lot, { count }]) => [lot.split('|')[1], count])).toEqual([['2019', 1]]);
    });

    test('a mark that lands in the same moment as the yes counts for it, for either question', async () => {
      const notes = await homeward({ marked: false });
      beforeNextWrite('findOneAndUpdate', () => mark(notes.id, 'A', true));
      expect(await save(notes.id)).toMatchObject({ rated: 1, lines: [expect.arrayContaining(['wet cardboard']), expect.arrayContaining(['90/100 — lovely'])] });
      expect((await notes.stored('A')).rating ?? null).toBeNull();

      const drunk = await homeward({ marked: false });
      beforeNextWrite('findOneAndUpdate', () => mark(drunk.id, 'A', true));
      expect((await drink(drunk.id, 'A')).body.drunk).toBe(true);
      const corked = await drunk.stored('A');
      expect([corked.status, corked.consumedNote, corked.consumedRating ?? null]).toEqual(['drank', 'wet cardboard', null]);
    });

    test('where the wines were ranked, the journal gives the faulty one no place, and the others theirs among the sound ones', async () => {
      const { id } = await homeward({
        settings: { method: 'rank' },
        enter: async (tasting) => {
          await api('PUT', `/${tasting}/ranking`, HOST, { flight: 1, order: ['A', 'B'] });
          await api('PUT', `/${tasting}/entries/A`, HOST, { note: 'wet cardboard' });
        },
      });
      expect((await save(id)).lines.map(([, vintage, line]) => [vintage, line])).toEqual([['2016', 'wet cardboard'], ['2019', '#1/1']]);
    });
  });

  describe('all of them at once, as an assistant sends them', () => {
    test('the list is the whole of it: what it names is marked, what it leaves out is not, and nothing at all clears every mark', async () => {
      const { id } = await table();
      expect(await setFaultyGlasses(host, id, ['a', 'B', 'B'])).toMatchObject({ marked: ['A', 'B'], cleared: [] });
      const { version } = await stored(id);
      expect(await setFaultyGlasses(host, id, ['B', 'C'])).toMatchObject({ marked: ['C'], cleared: ['A'] });
      expect([await markedIn(id), (await stored(id)).version]).toEqual([['B', 'C'], version + 1]);
      expect(await setFaultyGlasses(host, id, ['C', 'B'])).toMatchObject({ marked: [], cleared: [], tasting: { version: version + 1 } });
      expect(await setFaultyGlasses(host, id, [])).toMatchObject({ marked: [], cleared: ['B', 'C'] });
      expect(await markedIn(id)).toEqual([]);
      // A row for each glass, by its letter.
      expect(rows().map(([, { letter, faulty }]) => [letter, faulty])).toEqual([['A', true], ['B', true], ['C', true], ['A', false], ['B', false], ['C', false]]);
    });

    test('what it answers goes by the letters, whichever order the bottles were numbered in: that order is nobody\'s to read', async () => {
      const wines = Array.from({ length: 8 }, (_, i) => ({ name: `Typed ${i}` }));
      const { id } = await table({ mode: 'double_blind', keyHolder: 'split', wines });
      const all = 'ABCDEFGH'.split('');
      // Eight letters dealt at random stand in this order in the flight once in 40,320 times.
      expect((await setFaultyGlasses(host, id, [...all].reverse())).marked).toEqual(all);
      expect((await setFaultyGlasses(host, id, [])).cleared).toEqual(all);
      expect(rows().map(([, { letter }]) => letter)).toEqual([...all, ...all]);
    });

    test('a letter no glass has refuses the whole list', async () => {
      const { id } = await table();
      expect(await setFaultyGlasses(host, id, ['A', 'Q'])).toMatchObject({ error: { status: 404, code: 'tasting_no_such_glass' } });
      expect(await setFaultyGlasses(host, id, 'A')).toMatchObject({ error: { status: 400 } });
      expect(await markedIn(id)).toEqual([]);
    });

    test('a glass marked on the host\'s screen in the same moment is not left standing beside a list that does not name it', async () => {
      const { id } = await table();
      beforeNextWrite('findOneAndUpdate', () => mark(id, 'C', true));
      expect(await setFaultyGlasses(host, id, ['A'])).toMatchObject({ marked: ['A'], cleared: ['C'] });
      expect(await markedIn(id)).toEqual(['A']);
    });
  });
});
