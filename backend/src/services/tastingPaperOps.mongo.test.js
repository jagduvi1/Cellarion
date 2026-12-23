/**
 * People without a phone (services/tastingPaperOps, and saveEntry for one of
 * them), through both routers against a REAL MongoDB: the host adds them by
 * name, types in what they wrote, and they are guests in everything else.
 *
 * WHY THIS TEST EXISTS:
 * This is the one place where a person writes an entry that is not their own.
 * That it stays the host, only for a taster on paper, and never after the
 * reveal is a promise about guarded writes, and what is left of these people
 * 30 days later is a promise about stored rows.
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
const { getClientIp } = require('../utils/clientIp');
const { GUEST_RETENTION_DAYS, LIMITS } = require('../config/tastings');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_paper');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingPaperOps.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('people without a phone (real MongoDB)', () => {
  const {
    oid, raw, api, guestApi, HOST, ANNA, BEN, OUTSIDER, newTasting, openLink, joinGuest, beforeNextWrite, clearTastings,
  } = suite;
  const DAY = 24 * 60 * 60 * 1000;

  let Tasting; let audit;

  beforeAll(async () => {
    await suite.start();
    ({ Tasting } = suite.models);
    audit = require('./audit');
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  // The retention pass reads every tasting there is: each case starts with none.
  beforeEach(clearTastings);
  afterEach(suite.tidy);

  const stored = (id) => Tasting.findById(id).lean();
  const viewFor = async (id, as) => (await api('GET', `/${id}`, as)).body.tasting;
  const glass = (view, letter) => view.glasses.find((g) => g.letter === letter);
  /** Add people without a phone; returns their row ids in the order named. */
  const addOnPaper = async (id, ...names) => {
    const res = await api('POST', `/${id}/paper-tasters`, HOST, { names });
    if (res.status !== 200) throw new Error(`not added: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.tasting.tasters.slice(-names.length).map((t) => t.id);
  };
  const typeIn = (id, letter, tasterId, body, as = HOST) => api('PUT', `/${id}/entries/${letter}?for=${tasterId}`, as, body);
  /** A running blind tasting with Anna, the guest Carla (with her key) and Olga on paper. */
  const table = async (settings = {}) => {
    const id = await newTasting({ mode: 'blind', ...settings });
    const code = await openLink(id);
    await api('POST', '/join', ANNA, { code });
    const { guestKey } = await joinGuest(code, 'Carla');
    const [olga] = await addOnPaper(id, 'Olga');
    await api('POST', `/${id}/start`, HOST);
    return { id, code, guestKey, olga };
  };

  describe('added by name', () => {
    test('they are guests at the table, without a key to be anybody by, and the host is told whose sheets are to be typed in', async () => {
      const id = await newTasting({ mode: 'blind' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      const before = (await stored(id)).version;
      const res = await api('POST', `/${id}/paper-tasters`, HOST, { names: ['Olga', '  Per <b>Erik</b>  '] });
      expect(res).toMatchObject({ status: 200, body: { added: 2 } });
      expect(res.body.tasting.tasters.filter((t) => t.paper).map((t) => [t.name, t.guest, t.state])).toEqual([['Olga', true, 'joined'], ['Per Erik', true, 'joined']]);
      expect(res.body.tasting.counts.tasters).toBe(4);
      const { tasters, version } = await stored(id);
      expect(version).toBe(before + 1);
      expect(tasters.filter((t) => t.paper).map((t) => [t.user, t.guestKeyHash])).toEqual([[null, null], [null, null]]);
      // The others see them among the tasters, as guests.
      const anna = await viewFor(id, ANNA);
      expect(anna.tasters.filter((t) => t.guest).map((t) => t.name)).toEqual(['Olga', 'Per Erik']);
      expect(anna.tasters.some((t) => 'paper' in t)).toBe(false);
    });

    test('a name that is taken gets a number, also when the guest who has it joins in the same moment', async () => {
      const id = await newTasting({ mode: 'blind' });
      const code = await openLink(id);
      await joinGuest(code, 'Olga');
      await addOnPaper(id, 'olga', 'Per', 'Per');
      const names = async () => (await stored(id)).tasters.filter((t) => !t.user).map((t) => t.guestName);
      expect(await names()).toEqual(['Olga', 'olga 2', 'Per', 'Per 2']);

      const waylaid = beforeNextWrite('findOneAndUpdate', () => joinGuest(code, 'Sven'));
      await addOnPaper(id, 'Sven');
      expect(waylaid.used).toBe(true);
      expect((await names()).slice(4)).toEqual(['Sven', 'Sven 2']);
      // And a guest who joins later is told apart from the one on paper.
      await joinGuest(code, 'Per');
      expect((await names()).slice(6)).toEqual(['Per 3']);
    });

    test('without a name nobody is added, and one bad name adds none of the list', async () => {
      const id = await newTasting({ mode: 'blind' });
      for (const names of [[''], ['Olga', '   '], ['Olga', '<i></i>'], ['x'.repeat(LIMITS.guestName + 1)], [{ name: 'Olga' }], [null]]) {
        const res = await api('POST', `/${id}/paper-tasters`, HOST, { names });
        expect([names, res.status, res.body.code]).toEqual([names, 400, 'tasting_guest_name_needed']);
      }
      for (const names of [undefined, 'Olga', [], {}, Array(LIMITS.guests + 1).fill('Olga')]) {
        expect((await api('POST', `/${id}/paper-tasters`, HOST, { names })).status).toBe(400);
      }
      expect((await stored(id)).tasters).toHaveLength(1);
    });

    test('they count towards the guests\' cap and the seats of the table, and a list that does not fit whole is refused', async () => {
      const id = await newTasting({ mode: 'blind' });
      const code = await openLink(id);
      await addOnPaper(id, ...Array.from({ length: LIMITS.guests - 1 }, (_, i) => `Guest ${i}`));
      expect((await api('POST', `/${id}/paper-tasters`, HOST, { names: ['One', 'Too many'] })).body.code).toBe('tasting_full');
      await addOnPaper(id, 'The last');
      expect((await guestApi('POST', '/join', null, { code, name: 'Carla' })).body.code).toBe('tasting_full');

      // A table of members, all seats but one taken.
      const other = await newTasting({ mode: 'blind' });
      await Tasting.updateOne({ _id: other }, {
        $push: { tasters: { $each: Array.from({ length: LIMITS.tasters - 2 }, () => ({ user: oid(), role: 'taster', state: 'joined' })) } },
      });
      expect((await api('POST', `/${other}/paper-tasters`, HOST, { names: ['One', 'Two'] })).body.code).toBe('tasting_full');
      await addOnPaper(other, 'One');
      expect((await stored(other)).tasters).toHaveLength(LIMITS.tasters);
    });

    test('the cap and the names hold where one person leaves and another joins in the same moment: the table is as long as it was read', async () => {
      const id = await newTasting({ mode: 'blind' });
      const code = await openLink(id);
      await api('POST', '/join', BEN, { code });
      await addOnPaper(id, 'Per');
      const swap = (name) => async () => { await api('DELETE', `/${id}/me`, BEN); await joinGuest(code, name); };
      const guestNames = async () => (await stored(id)).tasters.filter((t) => !t.user).map((t) => t.guestName);

      let waylaid = beforeNextWrite('findOneAndUpdate', swap('Olga'));
      await addOnPaper(id, 'Olga');
      expect(waylaid.used).toBe(true);
      expect(await guestNames()).toEqual(['Per', 'Olga', 'Olga 2']);

      // One seat is left for a guest, and it is gone when the host's is written.
      await api('POST', '/join', BEN, { code });
      await addOnPaper(id, ...Array.from({ length: LIMITS.guests - 4 }, (_, i) => `Guest ${i}`));
      waylaid = beforeNextWrite('findOneAndUpdate', swap('Sven'));
      expect((await api('POST', `/${id}/paper-tasters`, HOST, { names: ['Ulla'] })).body.code).toBe('tasting_full');
      expect(waylaid.used).toBe(true);
      expect(await guestNames()).toHaveLength(LIMITS.guests);
      expect(await guestNames()).not.toContain('Ulla');
    });

    test('nobody but the host adds one, and nobody once the tasting is closed', async () => {
      const { id, guestKey } = await table();
      const names = ['Sneaky'];
      expect(await api('POST', `/${id}/paper-tasters`, ANNA, { names })).toMatchObject({ status: 403, body: { code: 'tasting_host_only' } });
      expect((await api('POST', `/${id}/paper-tasters`, OUTSIDER, { names })).status).toBe(404);
      // The guest router has no such address.
      expect((await raw('POST', `/api/tasting-guest/${id}/paper-tasters`, { guestKey, body: { names } })).status).toBe(404);
      await api('POST', `/${id}/close`, HOST);
      expect(await api('POST', `/${id}/paper-tasters`, HOST, { names })).toMatchObject({ status: 409, body: { code: 'tasting_closed' } });
      expect((await stored(id)).tasters.map((t) => t.guestName)).not.toContain('Sneaky');
    });

    test('one of them cannot be the helper: the key would be on nobody\'s screen', async () => {
      const id = await newTasting({ mode: 'double_blind', keyHolder: 'helper' });
      const [olga] = await addOnPaper(id, 'Olga');
      expect((await api('PUT', `/${id}/helper`, HOST, { tasterId: olga })).status).toBe(400);
      expect((await api('POST', `/${id}/start`, HOST)).body.code).toBe('tasting_helper_needed');
    });
  });

  describe('what they wrote, typed in by the host', () => {
    test('it counts in the tally like anyone\'s, with its note and its guess', async () => {
      const { id, guestKey, olga } = await table({ guessFields: [{ field: 'vintage', points: 10 }] });
      await api('PUT', `/${id}/entries/A`, ANNA, { score: 80 });
      await guestApi('PUT', `/${id}/entries/A`, guestKey, { score: 85 });
      const saved = await typeIn(id, 'a', olga, { score: 90, note: ' cherries ', guess: { vintage: '2016' } });
      expect(saved).toMatchObject({ status: 200, body: { entry: { letter: 'A', score: 90, scale: '100', note: 'cherries', guess: { vintage: '2016' } } } });

      const { body } = await api('POST', `/${id}/reveal`, HOST, { letters: ['A'] });
      expect(glass(body.tasting, 'A').result).toMatchObject({ average: 85, count: 3, low: 80, high: 90 });
      const anna = await viewFor(id, ANNA);
      expect(glass(anna, 'A').scores.find((s) => s.taster === olga)).toMatchObject({ score: 90, note: 'cherries', guess: { vintage: '2016' } });
      expect(anna.leaderboard.map((row) => row.taster)).toContain(olga);
      // The host's own entry is still the host's own: none.
      expect(glass(body.tasting, 'A').my).toBeNull();
    });

    test('before the reveal the host reads back what was typed, corrections move the version, and nobody else is sent any of it', async () => {
      const { id, guestKey, olga } = await table();
      await api('PUT', `/${id}/entries/B`, ANNA, { score: 81, note: 'Anna\'s own words' });
      await guestApi('PUT', `/${id}/entries/B`, guestKey, { score: 82, note: 'Carla\'s own words' });
      await typeIn(id, 'B', olga, { score: 93, note: 'written on paper' });
      const host = await viewFor(id, HOST);
      expect(glass(host, 'B').paper).toEqual([{ taster: olga, score: 93, scale: '100', note: 'written on paper' }]);
      expect(glass(host, 'B').scoredBy).toHaveLength(3);
      expect(JSON.stringify(host)).not.toMatch(/own words/);
      for (const seen of [await viewFor(id, ANNA), (await guestApi('GET', `/${id}`, guestKey)).body.tasting]) {
        expect(seen.glasses.some((g) => 'paper' in g || 'scoredBy' in g)).toBe(false);
        expect(JSON.stringify(seen)).not.toMatch(/written on paper|"score":93/);
      }

      // A correction, and a note alone: another screen of the host's polls with the version it holds.
      for (const [body, now] of [[{ score: 94 }, { score: 94, note: 'written on paper' }], [{ note: 'corrected' }, { score: 94, note: 'corrected' }]]) {
        const { version } = await viewFor(id, HOST);
        await typeIn(id, 'B', olga, body);
        const poll = (await api('GET', `/${id}?v=${version}`, HOST)).body;
        expect(poll.unchanged).toBeUndefined();
        expect(glass(poll.tasting, 'B').paper).toEqual([{ taster: olga, scale: '100', ...now }]);
      }
      await typeIn(id, 'B', olga, { score: null, note: '' });
      expect(glass(await viewFor(id, HOST), 'B').paper).toEqual([]);
    });

    test('nobody but the host writes for one: not a member at the table, not one who is only invited, not a guest', async () => {
      const { id, guestKey, olga } = await table();
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] });
      for (const as of [ANNA, BEN]) {
        expect(await typeIn(id, 'A', olga, { score: 99 }, as)).toMatchObject({ status: 403, body: { code: 'tasting_host_only' } });
      }
      expect((await typeIn(id, 'A', olga, { score: 99 }, OUTSIDER)).status).toBe(404);
      // The guest router knows only the guest's own entries, whatever the address asks for.
      await guestApi('PUT', `/${id}/entries/A?for=${olga}`, guestKey, { score: 77 });
      const { entries, tasters } = await stored(id);
      const carla = tasters.find((t) => t.guestName === 'Carla');
      expect(entries.map((e) => [String(e.taster), e.score])).toEqual([[String(carla._id), 77]]);
    });

    test('the host writes for nobody who scores on a screen of their own: not a member, not a guest with a key, not themselves by that way', async () => {
      const { id, guestKey } = await table();
      await api('PUT', `/${id}/entries/A`, ANNA, { score: 80 });
      await guestApi('PUT', `/${id}/entries/A`, guestKey, { score: 85 });
      const { tasters } = await stored(id);
      for (const seat of tasters.filter((t) => !t.paper)) {
        expect((await typeIn(id, 'A', seat._id, { score: 50 })).status).toBe(400);
        expect((await typeIn(id, 'A', seat._id, { score: null })).status).toBe(400);
      }
      expect((await stored(id)).entries.map((e) => e.score).sort()).toEqual([80, 85]);
      // An id that is nobody's, or no id at all, is a screen that is behind.
      for (const nobody of [String(oid()), '', 'olga']) {
        expect((await typeIn(id, 'A', nobody, { score: 50 })).body.code).toBe('tasting_changed');
      }
    });

    test('the rules are everyone\'s: a running tasting, a score on the scale, and nothing once the wine is revealed', async () => {
      const planned = await newTasting({ mode: 'blind' });
      const [early] = await addOnPaper(planned, 'Early');
      expect((await typeIn(planned, 'A', early, { score: 90 })).body.code).toBe('tasting_not_running');

      const { id, olga } = await table();
      expect((await typeIn(id, 'A', olga, { score: 101 })).body.code).toBe('tasting_score_invalid');
      expect((await typeIn(id, 'Z', olga, { score: 90 })).body.code).toBe('tasting_no_such_glass');
      await typeIn(id, 'A', olga, { score: 90 });
      await api('POST', `/${id}/reveal`, HOST, { letters: ['A'] });
      expect(await typeIn(id, 'A', olga, { score: 95 })).toMatchObject({ status: 409, body: { code: 'tasting_wine_revealed' } });

      // A reveal that lands between the read and the write.
      const waylaid = beforeNextWrite('findOneAndUpdate', () => api('POST', `/${id}/reveal`, HOST, { letters: ['B'] }));
      expect((await typeIn(id, 'B', olga, { score: 95 })).body.code).toBe('tasting_wine_revealed');
      expect(waylaid.used).toBe(true);
      expect((await stored(id)).entries.map((e) => e.score)).toEqual([90]);
    });

    test('a tasting that passes to another member in the same moment takes nothing more from the one who hosted it', async () => {
      const { id, olga } = await table();
      beforeNextWrite('findOneAndUpdate', () => Tasting.updateOne({ _id: id }, { $set: { host: ANNA } }));
      expect((await typeIn(id, 'A', olga, { score: 90 })).body.code).toBe('tasting_changed');
      expect((await stored(id)).entries).toEqual([]);
    });

    test('where each taster chooses a scale, theirs is remembered on their own row', async () => {
      const { id, olga } = await table({ ownScale: true });
      expect((await typeIn(id, 'A', olga, { scale: '20', score: 17.5 })).body.entry).toMatchObject({ score: 17.5, scale: '20' });
      expect((await typeIn(id, 'B', olga, { score: 16 })).body.entry).toMatchObject({ score: 16, scale: '20' });
      const { tasters } = await stored(id);
      expect(tasters.map((t) => t.scale)).toEqual([null, null, null, '20']);
    });

    test('one the host takes out goes with what was typed in, and a score typed after that says the tasting changed', async () => {
      const { id, olga } = await table();
      await typeIn(id, 'A', olga, { score: 90 });
      expect((await api('DELETE', `/${id}/tasters/${olga}`, HOST)).status).toBe(200);
      const { tasters, entries } = await stored(id);
      expect(tasters.map((t) => String(t._id))).not.toContain(olga);
      expect(entries).toEqual([]);
      expect((await typeIn(id, 'A', olga, { score: 90 })).body.code).toBe('tasting_changed');
    });
  });

  describe('what is kept of them', () => {
    test('the activity log says the host typed it in for a taster on paper, by their row and never by name or note', async () => {
      const { id, olga } = await table({ ownScale: true });
      await typeIn(id, 'A', olga, { scale: '20' });
      await typeIn(id, 'A', olga, { score: 17, note: 'smells of tar' });
      const rows = audit.logAudit.mock.calls.filter(([, action]) => ['tasting.paper.add', 'tasting.scale', 'tasting.score'].includes(action));
      expect(rows.map(([, action, , detail]) => [action, detail])).toEqual([
        ['tasting.paper.add', { tasters: [olga], via: 'rest' }],
        ['tasting.scale', { taster: olga, guest: true, paper: true, by: 'host', scale: '20', via: 'rest' }],
        ['tasting.score', { taster: olga, guest: true, paper: true, by: 'host', letter: 'A', via: 'rest' }],
      ]);
      // The host's action, so it is on the host's name like any other of theirs.
      for (const [req, , resource] of rows) {
        expect(String(req.user.id)).toBe(String(HOST));
        expect(getClientIp(req)).toBeTruthy();
        expect(resource).toMatchObject({ type: 'tasting' });
        expect(String(resource.id)).toBe(id);
      }
      expect(JSON.stringify(audit.logAudit.mock.calls.map((c) => [c[1], c[2], c[3]]))).not.toMatch(/Olga|smells of tar/);
    });

    test('they are deleted with the guests 30 days after the tasting closed, and the group\'s figures stay', async () => {
      const { runTastingRetention } = require('./tastingRetentionJob');
      const id = await newTasting({ mode: 'blind' });
      const [olga, per] = await addOnPaper(id, 'Olga', 'Per');
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, HOST, { score: 80 });
      await typeIn(id, 'A', olga, { score: 90, note: 'Olga\'s words' });
      await typeIn(id, 'A', per, { score: 70 });
      await api('POST', `/${id}/close`, HOST);
      // The host is told when.
      expect((await viewFor(id, HOST)).guestsDeletedAt).toBeTruthy();

      expect(await runTastingRetention({ now: Date.now() + (GUEST_RETENTION_DAYS - 1) * DAY })).toMatchObject({ guests: 0 });
      expect(await runTastingRetention({ now: Date.now() + (GUEST_RETENTION_DAYS + 1) * DAY })).toMatchObject({ tastings: 1, guests: 2 });
      const left = await stored(id);
      expect(left.tasters.map((t) => String(t.user))).toEqual([String(HOST)]);
      expect(left.entries.map((e) => e.score)).toEqual([80]);
      expect(JSON.stringify(left)).not.toMatch(/Olga|Per\b/);
      expect(glass(await viewFor(id, HOST), 'A').result).toMatchObject({ average: 80, count: 3, low: 70, high: 90 });
    });

    test('one who asks for it is deleted at once after the tasting closed, by the host, and the group\'s figures stay', async () => {
      const { id, olga } = await table();
      await api('PUT', `/${id}/entries/A`, HOST, { score: 80 });
      await typeIn(id, 'A', olga, { score: 90, note: 'Olga\'s words' });
      await api('POST', `/${id}/close`, HOST);
      const res = await api('DELETE', `/${id}/tasters/${olga}`, HOST);
      expect(res.status).toBe(200);
      expect(glass(res.body.tasting, 'A').result).toMatchObject({ average: 85, count: 2, low: 80, high: 90 });
      const left = await stored(id);
      expect(left.entries.map((e) => e.score)).toEqual([80]);
      expect(JSON.stringify(left)).not.toMatch(/Olga/);
    });

    test('they start the guests\' clock: a tasting with one of them in it closes by itself when nobody closes it', async () => {
      const { runTastingRetention } = require('./tastingRetentionJob');
      const id = await newTasting({ mode: 'blind' });
      await addOnPaper(id, 'Olga');
      expect(await runTastingRetention({ now: Date.now() + 46 * DAY })).toMatchObject({ closed: 1 });
      expect((await stored(id)).status).toBe('closed');
    });

    test('the host\'s data export holds neither their names nor what they wrote', async () => {
      const { tastingExportRow } = require('./tastingErasure');
      const { id, olga } = await table();
      await typeIn(id, 'A', olga, { score: 93, note: 'Olga\'s words' });
      const row = JSON.stringify(tastingExportRow(await stored(id), HOST));
      expect(row).toContain('Barolo Cannubi');
      expect(row).not.toMatch(/Olga|"score":/);
    });
  });
});
