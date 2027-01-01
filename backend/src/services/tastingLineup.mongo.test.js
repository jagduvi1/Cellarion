/**
 * The same wine twice in a semi-blind tasting, end to end: two people bring it,
 * a guest types what a member brought, the host pours it in two glasses, it
 * comes late, it is taken out again. Through both routers and the MCP tools
 * against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A guess is kept as the id of one wine and is right for every glass of it, and
 * the points of an evening are worked out each time it is read. Whether they
 * stay what the table was told, through a bottle that comes or goes, the close
 * and a registry merge months later, shows only on a stored document.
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

const suite = tastingSuite('cellarion_contract_tastings_lineup');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingLineup.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('the same wine twice (real MongoDB)', () => {
  const { oid, api, guestApi, HOST, ANNA, BEN, BAROLO, BOTTLE, newTasting, newBottle, openLink, joinGuest, beforeNextWrite, clearTastings } = suite;
  const WHICH = [{ field: 'wine', points: 10 }];
  const ANNAS_CELLAR = oid();

  let Tasting;
  beforeAll(async () => {
    await suite.start();
    ({ Tasting } = suite.models);
    await mongoose.connection.collection('cellars').insertOne({ _id: ANNAS_CELLAR, user: ANNA, name: 'Anna\'s', members: [], deletedAt: null });
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);

  const stored = (id) => Tasting.findById(id).lean();
  const viewOf = async (id, as) => (await api('GET', `/${id}`, as)).body.tasting;
  const guestView = async (id, key) => (await guestApi('GET', `/${id}`, key)).body.tasting;
  const listOf = (view) => view.lineup || view.flight;
  const rowNamed = (view, name) => listOf(view).find((row) => row.wine.name === name);
  const bring = (id, as, wines) => api('POST', `/${id}/my-wines`, as, { wines });
  const start = async (id) => (await api('POST', `/${id}/start`, HOST)).body.tasting;
  const guess = (id, as, letter, wine) => api('PUT', `/${id}/entries/${letter}`, as, { guess: { wine } });
  const reveal = (id, letters) => api('POST', `/${id}/reveal`, HOST, { letters });
  // The glasses of the wines that read like this name, in the order they were put in.
  const glassesOf = async (id, name) => (await stored(id)).wines.filter((w) => `${w.label.producer} ${w.label.name}`.toLowerCase().includes(name)).map((w) => w.letter);
  const pointsAt = (view, letter) => Object.fromEntries(view.glasses.find((g) => g.letter === letter).scores.map((s) => [view.tasters.find((t) => t.id === s.taster).name, s.points.points]));
  const boardOf = (view) => Object.fromEntries(view.leaderboard.map((row) => [view.tasters.find((t) => t.id === row.taster).name, row.points]));

  /** What an assistant of this member's gets from one of the tasting tools. */
  const ask = async (id, name, args, as) => {
    require('../mcp/tools/tastings');
    const user = { id: String(as) };
    const res = await require('../mcp/registry').allTools().find((tool) => tool.name === name)
      .handler({ tasting_id: id, ...args }, { user, req: { user }, scopes: ['read', 'write'] });
    return JSON.parse(res.content[0].text).data;
  };

  /** Everyone brings a bottle: the host a Rioja, Anna and Ben each a Barolo out of a cellar, the guest Carla one she types. */
  const threeBarolos = async (settings = {}) => {
    const id = await newTasting({ mode: 'semi_blind', bring: true, guessFields: WHICH, wines: [{ name: 'Reserva', producer: 'Tondonia', vintage: '2011' }], ...settings });
    const code = await openLink(id);
    for (const as of [ANNA, BEN]) await api('POST', '/join', as, { code });
    const { guestKey } = await joinGuest(code, 'Carla');
    const answers = [
      await bring(id, ANNA, [{ bottleId: String(await newBottle({ user: ANNA, cellar: ANNAS_CELLAR })) }]),
      await bring(id, BEN, [{ wineId: String(BAROLO), vintage: '2016' }]),
      await guestApi('POST', `/${id}/my-wines`, guestKey, { wines: [{ name: 'brovia barolo cannubi', vintage: '2016' }] }),
    ];
    return { id, guestKey, answers };
  };
  /** The host holds the key and puts in one Barolo, a Chablis, and what `more` says; Anna and Ben sit at the table, which is started. */
  const hostsTable = async (more = [], settings = {}) => {
    const id = await newTasting({ mode: 'semi_blind', guessFields: WHICH, wines: [{ bottleId: String(BOTTLE) }, { name: 'Les Clos', producer: 'Dauvissat', vintage: '2020' }, ...more], ...settings });
    const code = await openLink(id);
    for (const as of [ANNA, BEN]) await api('POST', '/join', as, { code });
    await start(id);
    return id;
  };
  const SAME = { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016' };

  describe('brought by people who do not know of each other', () => {
    test('two members and a guest bring one wine: everyone has one row for it, and naming it is right for each of the three glasses', async () => {
      const { id, guestKey, answers } = await threeBarolos();
      // Nobody is told that it is there already: the second and the third are answered like the first, and the host reads three bottles.
      expect(answers.map(({ status, body }) => [status, body.added, body.skipped])).toEqual(Array(3).fill([answers[0].status, 1, []]));
      expect(answers[0].status).toBeLessThan(300);
      const planned = await viewOf(id, HOST);
      expect(planned.flight.slice(1).map((row) => [row.broughtBy, row.wine])).toEqual([['Anna', null], ['Ben', null], ['Carla', null]]);
      expect(JSON.stringify(planned)).not.toMatch(/Barolo|"count"/);
      await start(id);
      const views = [await viewOf(id, HOST), await viewOf(id, ANNA), await viewOf(id, BEN), await guestView(id, guestKey)];
      for (const view of views) {
        expect(listOf(view).map((row) => [row.wine.name, row.count])).toEqual([['Barolo Cannubi', 3], ['Reserva', undefined]]);
        expect(rowNamed(view, 'Barolo Cannubi').id).toBe(rowNamed(views[0], 'Barolo Cannubi').id);
      }
      const { id: row } = rowNamed(views[0], 'Barolo Cannubi');
      const letters = await glassesOf(id, 'barolo');
      expect(letters).toHaveLength(3);
      for (const letter of letters) {
        expect((await guess(id, HOST, letter, row)).body.entry.guess.wine).toBe(row);
        await guestApi('PUT', `/${id}/entries/${letter}`, guestKey, { guess: { wine: row } });
      }
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      const after = await viewOf(id, ANNA);
      expect(rowNamed(after, 'Barolo Cannubi').letters).toEqual([...letters].sort());
      // Carla brought one of the three: there is nothing to earn on that.
      expect(boardOf(after)).toEqual({ 'Hanna Host': 30, Carla: 20 });
    });

    test('of one that is revealed everybody reads its letter, and of the others only that there are two more', async () => {
      const { id, guestKey } = await threeBarolos();
      await start(id);
      const [annas, bens, carlas] = await glassesOf(id, 'barolo');
      await reveal(id, [annas]);
      const doc = await stored(id);
      const keyOf = (letter) => doc.wines.find((w) => w.letter === letter);
      for (const [view, own] of [[await viewOf(id, HOST), 'host'], [await viewOf(id, ANNA), annas], [await viewOf(id, BEN), bens], [await guestView(id, guestKey), carlas]]) {
        const row = rowNamed(view, 'Barolo Cannubi');
        expect(row).toEqual({ id: keyOf(annas).pick, wine: expect.objectContaining({ vintage: '2016' }), count: 3, letters: [annas] });
        // A glass that is hidden is named to its bringer alone, and nothing of the other two wines is in the answer but to them.
        const named = view.glasses.filter((g) => g.wine && g.letter !== annas).map((g) => g.letter);
        expect([own, named]).toEqual([own, own === 'host' ? [doc.wines[0].letter] : own === annas ? [] : [own]]);
        for (const letter of [bens, carlas].filter((one) => one !== own)) {
          const text = JSON.stringify(view);
          expect([own, text.includes(String(keyOf(letter)._id)), text.includes(keyOf(letter).pick)]).toEqual([own, false, false]);
        }
      }
    });
  });

  describe('one out of a cellar and one from the registry search', () => {
    /** Anna picks her bottle, Ben finds the wine in the registry: `inCellar` is the vintage of hers, `sent` what the search sends with his. Ben and Carla name it for both glasses. */
    const evening = async (inCellar, sent, typed = null) => {
      const id = await newTasting({ mode: 'semi_blind', bring: true, guessFields: WHICH, wines: [{ name: 'Reserva', producer: 'Tondonia', vintage: '2011' }] });
      const code = await openLink(id);
      for (const as of [ANNA, BEN]) await api('POST', '/join', as, { code });
      const { guestKey } = await joinGuest(code, 'Carla');
      await bring(id, ANNA, [{ bottleId: String(await newBottle({ user: ANNA, cellar: ANNAS_CELLAR, vintage: inCellar })) }]);
      await bring(id, BEN, [{ wineId: String(BAROLO), ...sent }]);
      if (typed) await guestApi('POST', `/${id}/my-wines`, guestKey, { wines: [{ name: typed }] });
      await start(id);
      const rows = listOf(await guestView(id, guestKey)).filter((row) => /Barolo/i.test(row.wine.name));
      const letters = await glassesOf(id, 'barolo');
      for (const letter of letters) await guestApi('PUT', `/${id}/entries/${letter}`, guestKey, { guess: { wine: rows[0].id } });
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      return { rows: rows.map((row) => row.count), glasses: letters.length, points: boardOf(await guestView(id, guestKey)).Carla };
    };

    test('with the year asked for after the pick they are one wine: naming it is right for both glasses', async () => {
      expect(await evening('2016', { vintage: '2016' })).toEqual({ rows: [2], glasses: 2, points: 20 });
    });

    test('a wine nobody has a year for is one wine too, however each of them says so', async () => {
      // A bottle saved without a vintage is NV in its cellar; the search field left empty, or a name typed in, says nothing.
      expect(await evening('NV', {})).toEqual({ rows: [2], glasses: 2, points: 20 });
      // The third is Carla's own, which earns her nothing.
      expect(await evening('Unknown', { vintage: 'NV' }, 'Brovia Barolo Cannubi NV')).toEqual({ rows: [3], glasses: 3, points: 20 });
    });
  });

  describe('put in by the host', () => {
    test('twice on purpose, or typed like the registry writes it: a row for each bottle in the flight, one in the list, and points for either glass', async () => {
      for (const second of [{ bottleId: String(await newBottle()) }, { name: 'Brovia Barolo Cannubi', vintage: 2016 }]) {
        const id = await hostsTable([second]);
        const host = await viewOf(id, HOST);
        const [first, twin] = host.flight.filter((row) => /Barolo/.test(row.wine.name));
        const [row] = host.lineup.filter((one) => /Barolo/.test(one.wine.name));
        expect(host.flight).toHaveLength(3);
        expect(host.lineup).toHaveLength(2);
        expect([first.pick, twin.pick, row.count]).toEqual([row.id, row.id, 2]);
        const anna = await viewOf(id, ANNA);
        expect(anna.flight.map(({ wine, ...rest }) => rest)).toEqual(host.lineup.map(({ wine, ...rest }) => rest));

        await guess(id, ANNA, first.letter, row.id);
        await guess(id, ANNA, twin.letter, row.id);
        await api('POST', `/${id}/reveal`, HOST, { all: true });
        expect(boardOf(await viewOf(id, ANNA))).toEqual({ Anna: 20 });
      }
    });

    test('in two vintages: two rows, and the one is no answer for the other', async () => {
      const id = await hostsTable([{ ...SAME, vintage: '2015' }]);
      const rows = (await viewOf(id, ANNA)).flight.filter((row) => row.wine.name === 'Barolo Cannubi');
      expect(rows.map((row) => [row.wine.vintage, row.count])).toEqual([['2015', undefined], ['2016', undefined]]);
      const [of2016, of2015] = await glassesOf(id, 'barolo');
      await guess(id, ANNA, of2016, rows[0].id);
      await guess(id, ANNA, of2015, rows[0].id);
      await reveal(id, [of2016, of2015]);
      const view = await viewOf(id, ANNA);
      expect([pointsAt(view, of2016), pointsAt(view, of2015)]).toEqual([{ Anna: 0 }, { Anna: 10 }]);
    });
  });

  describe('a bottle that comes late, or goes', () => {
    test('a late one that is the same wine leaves the row its key, so a guess made before it stands, and is right for the new glass too', async () => {
      const id = await hostsTable();
      const { id: row } = rowNamed(await viewOf(id, ANNA), 'Barolo Cannubi');
      const [first] = await glassesOf(id, 'barolo');
      await guess(id, ANNA, first, row);
      await api('POST', `/${id}/wines`, HOST, { wines: [SAME] });
      const view = await viewOf(id, ANNA);
      expect(rowNamed(view, 'Barolo Cannubi')).toMatchObject({ id: row, count: 2 });
      expect(view.glasses.find((g) => g.letter === first).my.guess.wine).toBe(row);
      const late = (await stored(id)).wines.at(-1);
      await guess(id, BEN, late.letter, row);
      // The key the late bottle came with names the same row. It is the row's that comes back.
      expect((await guess(id, BEN, first, late.pick)).body.entry.guess.wine).toBe(row);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect(boardOf(await viewOf(id, ANNA))).toEqual({ Anna: 10, Ben: 20 });
    });

    /** Two Barolos: Anna said it of the first glass, which is revealed; Ben of the Chablis; the second Barolo has no entry and can go. */
    const guessed = async () => {
      const id = await hostsTable([SAME]);
      const { id: row } = rowNamed(await viewOf(id, ANNA), 'Barolo Cannubi');
      const wines = (await stored(id)).wines;
      const [first, , twin] = wines;
      return { id, row, first, chablis: wines[1], twin };
    };
    const named = async (id) => (await stored(id)).entries.filter((e) => e.guess).map((e) => String(e.guess.wine));

    test('one that is taken out leaves the guesses that named it to the one that stays, in the same step, and the points the table has read are the same', async () => {
      const { id, first, chablis, twin } = await guessed();
      // Kept as the one that goes: a guess may name either.
      await guess(id, ANNA, first.letter, twin.pick);
      await guess(id, BEN, chablis.letter, twin.pick);
      await reveal(id, [first.letter]);
      const before = await viewOf(id, ANNA);
      expect(pointsAt(before, first.letter)).toEqual({ Anna: 10 });
      const { version } = await stored(id);

      expect((await api('DELETE', `/${id}/wines/${twin._id}`, HOST)).status).toBe(200);
      expect(await named(id)).toEqual([String(first._id), String(first._id)]);
      expect((await stored(id)).version).toBe(version + 1);
      const after = await viewOf(id, ANNA);
      expect(rowNamed(after, 'Barolo Cannubi')).toEqual({ ...rowNamed(before, 'Barolo Cannubi'), count: undefined });
      expect([pointsAt(after, first.letter), after.leaderboard]).toEqual([{ Anna: 10 }, before.leaderboard]);
      expect((await viewOf(id, BEN)).glasses.find((g) => g.letter === chablis.letter).my.guess.wine).toBe(rowNamed(after, 'Barolo Cannubi').id);
    });

    test('where the one taken out is the one the row goes by, the row keeps its key: a choice still on a phone names it', async () => {
      const { id, row, first, chablis, twin } = await guessed();
      expect(first.pick).toBe(row);
      await guess(id, BEN, chablis.letter, row);
      expect((await api('DELETE', `/${id}/wines/${first._id}`, HOST)).status).toBe(200);
      expect(await named(id)).toEqual([String(twin._id)]);
      expect(rowNamed(await viewOf(id, ANNA), 'Barolo Cannubi')).toEqual({ id: row, wine: expect.objectContaining(SAME) });
      expect(await guess(id, ANNA, twin.letter, row)).toMatchObject({ status: 200, body: { entry: { guess: { wine: row } } } });
      await reveal(id, [twin.letter, chablis.letter]);
      expect(boardOf(await viewOf(id, ANNA))).toEqual({ Anna: 10, Ben: 0 });
    });

    test('what a taster enters while the bottle they named is taken out is kept, with the guess on the one that stays', async () => {
      const { id, row, first, chablis, twin } = await guessed();
      await guess(id, BEN, chablis.letter, row);
      const takenOut = () => api('DELETE', `/${id}/wines/${first._id}`, HOST);
      const racing = beforeNextWrite('findOneAndUpdate', takenOut, (filter) => 'wines._id' in filter);
      // Only a note is sent; the guess stands in the same entry, as it was read before the bottle went.
      expect(await api('PUT', `/${id}/entries/${chablis.letter}`, BEN, { note: 'flint' })).toMatchObject({ status: 200, body: { entry: { note: 'flint', guess: { wine: row } } } });
      expect(racing.used).toBe(true);
      expect(await named(id)).toEqual([String(twin._id)]);
    });

    test('a bottle that comes, or goes, while another is taken out is not missed: the host looks again', async () => {
      const changed = { status: 409, body: { code: 'tasting_changed' } };
      const alone = await hostsTable();
      const [first] = await glassesOf(alone, 'barolo');
      const { wines } = await stored(alone);
      await guess(alone, BEN, wines[1].letter, wines[0].pick);
      beforeNextWrite('findOneAndUpdate', () => api('POST', `/${alone}/wines`, HOST, { wines: [SAME] }), (filter) => Boolean(filter.wines?.$elemMatch));
      expect(await api('DELETE', `/${alone}/wines/${wines[0]._id}`, HOST)).toMatchObject(changed);
      expect(await glassesOf(alone, 'barolo')).toHaveLength(2);
      expect(first).toBe(wines[0].letter);
      // Now it is known that there is another one: the guess goes over.
      expect((await api('DELETE', `/${alone}/wines/${wines[0]._id}`, HOST)).status).toBe(200);
      expect(await named(alone)).toEqual([String((await stored(alone)).wines.at(-1)._id)]);

      const { id, twin, first: other } = await guessed();
      beforeNextWrite('findOneAndUpdate', () => api('DELETE', `/${id}/wines/${twin._id}`, HOST), (filter) => 'wines._id' in filter);
      expect(await api('DELETE', `/${id}/wines/${other._id}`, HOST)).toMatchObject(changed);
      expect(await glassesOf(id, 'barolo')).toEqual([other.letter]);
    });

    test('a wine that nobody else brought goes as it always did, and before the start nothing is handed over', async () => {
      const { id, chablis } = await guessed();
      expect((await api('DELETE', `/${id}/wines/${chablis._id}`, HOST)).body.tasting.lineup.map((row) => row.wine.name)).toEqual(['Barolo Cannubi']);
      const { id: planned } = await threeBarolos();
      const [annas] = (await viewOf(planned, ANNA)).myWines;
      expect((await api('DELETE', `/${planned}/my-wines/${annas.id}`, ANNA)).status).toBe(200);
      expect(rowNamed(await viewOf(planned, BEN), 'Barolo Cannubi')).toMatchObject({ count: 2, wine: { mine: true } });
    });
  });

  describe('what the points are, wherever they are read', () => {
    test('the glasses, the leaderboard and the assistant say one thing, at the reveal, after the close, and after the registry merged one of the wines away', async () => {
      const id = await hostsTable([SAME, { name: 'Barolo Villero', producer: 'Brovia', vintage: '2016' }]);
      const [first, chablis, twin, villero] = (await stored(id)).wines;
      const row = first.pick;
      for (const wine of [first, twin, villero, chablis]) await guess(id, ANNA, wine.letter, row);
      await guess(id, BEN, twin.letter, villero.pick);
      await api('POST', `/${id}/reveal`, HOST, { all: true });

      const said = async () => {
        const view = await viewOf(id, BEN);
        const sums = {};
        for (const glass of view.glasses) for (const [name, points] of Object.entries(pointsAt(view, glass.letter))) sums[name] = (sums[name] || 0) + points;
        const results = await ask(id, 'tasting_results', {}, ANNA);
        const assistants = {};
        for (const wine of results.wines) for (const s of wine.scores) assistants[s.taster] = (assistants[s.taster] || 0) + s.guess_points;
        return [sums, boardOf(view), assistants, Object.fromEntries(results.guess_leaderboard.map((one) => [one.taster, one.points]))];
      };
      const all = Array(4).fill({ Anna: 20, Ben: 0 });
      expect(await said()).toEqual(all);
      await api('POST', `/${id}/close`, HOST);
      expect(await said()).toEqual(all);
      // Months later both Barolos of the evening are one wine in the registry.
      await Tasting.updateOne({ _id: id }, { $set: { 'wines.$[].wineDefinition': BAROLO } });
      expect(await said()).toEqual(all);
      // And both rows read by the one that is left, but they are still two.
      expect(listOf(await viewOf(id, ANNA)).map((one) => [one.id === row, one.count])).toEqual(expect.arrayContaining([[true, 2]]));
      expect(listOf(await viewOf(id, ANNA))).toHaveLength(3);
    });

    test('an assistant reads the one row, for the host beside their bottles, and a guess by it comes back by it', async () => {
      const id = await hostsTable([SAME]);
      const [first, , twin] = (await stored(id)).wines;
      const line = { lineup_id: first.pick, count: 2, wine: 'Brovia — Barolo Cannubi', vintage: '2016' };
      const anna = await ask(id, 'get_tasting', {}, ANNA);
      expect(anna.flight).toEqual([line, { lineup_id: expect.any(String), wine: 'Dauvissat — Les Clos', vintage: '2020' }]);
      const host = await ask(id, 'get_tasting', {}, HOST);
      expect(host.lineup).toEqual(anna.flight);
      expect(host.flight.map((one) => [one.wine_entry_id === String(first._id), one.lineup_id === first.pick])).toEqual([[true, true], [false, false], [false, true]]);

      expect((await ask(id, 'score_wine', { letter: twin.letter, guess: { lineup_id: first.pick } }, ANNA)).guess).toEqual({ lineup_id: first.pick });
      await reveal(id, [first.letter]);
      const told = await ask(id, 'get_tasting', {}, ANNA);
      expect(told.flight[0]).toEqual({ ...line, letters: [first.letter] });
      expect(told.glasses.filter((g) => g.wine).map((g) => g.letter)).toEqual([first.letter]);
      // Nobody is told the second key, nor the id of either.
      for (const secret of [twin.pick, String(twin._id), String(first._id)]) expect(JSON.stringify(told)).not.toContain(secret);
    });

    test('a member\'s export has the one row, says how many there were and which are revealed, and the guess by the wine\'s name', async () => {
      const { tastingExportRow } = require('./tastingErasure');
      const id = await hostsTable([SAME]);
      const [first, , twin] = (await stored(id)).wines;
      await guess(id, ANNA, twin.letter, first.pick);
      await guess(id, HOST, twin.letter, first.pick);
      await reveal(id, [first.letter]);
      const doc = await stored(id);
      const anna = tastingExportRow(doc, String(ANNA));
      expect(anna.flight.map((row) => [row.wine.name, row.count, row.letters])).toEqual([['Barolo Cannubi', 2, [first.letter]], ['Les Clos', undefined, undefined]]);
      const picked = { guess: { wine: { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016' } } };
      expect(anna.myEntries).toEqual([expect.objectContaining({ letter: twin.letter, ...picked })]);
      const host = tastingExportRow(doc, String(HOST));
      expect(host.flight.map((row) => row.wine.name)).toEqual(['Barolo Cannubi', 'Les Clos', 'Barolo Cannubi']);
      expect(host.lineup.map((row) => [row.wine.name, row.count])).toEqual([['Barolo Cannubi', 2], ['Les Clos', undefined]]);
      expect(host.myEntries).toEqual([expect.objectContaining(picked)]);
      expect(JSON.stringify([anna, host])).not.toMatch(new RegExp(doc.wines.flatMap((w) => [String(w._id), w.pick]).join('|')));
    });
  });
});
