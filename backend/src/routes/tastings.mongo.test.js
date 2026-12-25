/**
 * Tastings end to end — both routers against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * What a tasting promises lives in the stored document and in the guarded
 * updates that change it: a score cannot land on a revealed wine, two phones
 * scoring at once both land, a blind taster's answer never names a wine, a
 * guest's key works for one tasting only, a closed tasting keeps its figures
 * when its guests are deleted. Mocked models can show none of that.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_tastings`, dropped before and after. Skipped without it.
 * The members, the cellar and the app it runs against are in
 * tastings.mongo.fixtures.js, which the suites beside the services share.
 */
// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));
jest.mock('../services/notifications', () => ({
  createNotification: jest.fn(async () => {}),
  createNotifications: jest.fn(async () => {}),
}));
jest.mock('../services/audit', () => ({
  logAudit: jest.fn(),
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
  onCellarChange: jest.fn(),
}));
jest.mock('../services/restockChecker', () => ({ checkRestockGap: jest.fn(async () => {}) }));
jest.mock('../services/tastingNotify', () => jest.requireActual('./tastings.mongo.fixtures')
  .notifyThatCanBeAwaited(jest.requireActual('../services/tastingNotify')));

const mongoose = require('mongoose');
const { tastingSuite } = require('./tastings.mongo.fixtures');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('routes/tastings.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('tastings (real MongoDB)', () => {
  const {
    oid, call, api, guestApi, HOST, ANNA, BEN, CARL, OUTSIDER, CELLAR, BAROLO, CHABLIS, BOTTLE, FOREIGN_BOTTLE,
    TUSCANY, NEBBIOLO, CHARDONNAY, newTasting, newBottle, openLink, joinGuest, withHelper, keyedRows, settle, sentNotifications, clearTastings,
  } = suite;

  let Tasting; let Bottle; let JournalEntry; let featureFlags; let notifications; let audit;

  beforeAll(async () => {
    await suite.start();
    ({ Tasting, Bottle, JournalEntry } = suite.models);
    featureFlags = require('../config/featureFlags');
    notifications = require('../services/notifications');
    audit = require('../services/audit');
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);

  describe('the flag', () => {
    afterAll(clearTastings);
    test('while it is off, both routers answer the ordinary 404', async () => {
      featureFlags.set({});
      expect(await api('GET', '', HOST)).toEqual({ status: 404, body: { error: 'Route not found' } });
      expect(await api('POST', '', HOST, { name: 'x' })).toMatchObject({ status: 404 });
      expect(await guestApi('POST', '/join', null, { code: 'x'.repeat(22), name: 'Carla' })).toMatchObject({ status: 404 });
    });

    test('from beta on, a member without early access is answered like anyone', async () => {
      expect((await api('GET', '', OUTSIDER)).status).toBe(200);
    });
  });

  describe('setting one up', () => {
    afterAll(clearTastings);
    test('a bottle, a registry wine and a typed wine make a flight; a stranger\'s bottle is skipped', async () => {
      const res = await api('POST', '', HOST, {
        name: '  Nebbiolo <b>night</b> ',
        date: '2027-01-15T19:00:00Z',
        place: 'At home',
        wines: [
          { bottleId: String(BOTTLE) },
          { wineId: String(CHABLIS), vintage: '2020', flight: 2 },
          { name: 'Mystery Rioja', producer: 'Unknown bodega', vintage: '2011' },
          { bottleId: String(FOREIGN_BOTTLE) },
          { bottleId: String(BOTTLE) },
        ],
      });
      expect(res.status).toBe(201);
      const { tasting, skipped } = res.body;
      expect(tasting.name).toBe('Nebbiolo night');
      expect(skipped).toEqual([{ index: 3, reason: 'not_found' }, { index: 4, reason: 'already_in_flight' }]);
      expect(tasting.flight.map((row) => [row.bag, row.flight, row.wine.producer, row.wine.name, row.wine.vintage, row.hasBottle])).toEqual([
        [1, 1, 'Brovia', 'Barolo Cannubi', '2016', true],
        [2, 2, 'Dauvissat', 'Chablis Les Clos', '2020', false],
        [3, 1, 'Unknown bodega', 'Mystery Rioja', '2011', false],
      ]);
      expect(tasting).toMatchObject({ status: 'planned', mode: 'open', keyHolder: 'host', scale: '100' });
      expect(tasting.me).toMatchObject({ role: 'host', state: 'joined', name: 'Hanna Host' });
    });

    test('settings are checked, and the key holder follows the mode', async () => {
      expect((await api('POST', '', HOST, { name: '   ' })).status).toBe(400);
      expect((await api('POST', '', HOST, { name: 'x', mode: 'blindfolded' })).status).toBe(400);
      expect((await api('POST', '', HOST, { name: 'x', mode: 'blind', keyHolder: 'helper' })).status).toBe(400);
      const res = await api('POST', '', HOST, { name: 'x', mode: 'double_blind' });
      expect(res.body.tasting.keyHolder).toBe('helper');
      const back = await api('PATCH', `/${res.body.tasting.id}`, HOST, { mode: 'open' });
      expect(back.body.tasting).toMatchObject({ mode: 'open', keyHolder: 'host' });
    });

    test('the flight can be reordered and split into flights before the start', async () => {
      const id = await newTasting();
      const { flight } = (await api('GET', `/${id}`, HOST)).body.tasting;
      const order = [{ id: flight[2].id, flight: 1 }, { id: flight[0].id, flight: 2 }, { id: flight[1].id, flight: 2 }];
      const res = await api('PUT', `/${id}/wines`, HOST, { order });
      expect(res.body.tasting.flight.map((row) => [row.wine.name, row.flight])).toEqual([
        ['Mystery Rioja', 1], ['Barolo Cannubi', 2], ['Chablis Les Clos', 2],
      ]);
      // An order one wine short is a screen that is behind the flight.
      expect(await api('PUT', `/${id}/wines`, HOST, { order: order.slice(1) })).toMatchObject({ status: 409, body: { code: 'tasting_changed' } });
    });

    test('nobody but the host changes it, and to a stranger it does not exist', async () => {
      const id = await newTasting();
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(ANNA)] });
      await api('POST', `/${id}/respond`, ANNA, { accept: true });
      expect(await api('PATCH', `/${id}`, ANNA, { name: 'Mine now' })).toMatchObject({ status: 403, body: { code: 'tasting_host_only' } });
      expect(await api('POST', `/${id}/start`, ANNA)).toMatchObject({ status: 403 });
      expect(await api('GET', `/${id}`, OUTSIDER)).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
      expect(await api('GET', `/${oid()}`, HOST)).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
      expect(await api('DELETE', `/${id}`, ANNA)).toMatchObject({ status: 403 });
    });
  });

  describe('people', () => {
    afterAll(clearTastings);
    test('an invited member is notified, sees little until they accept, and may decline', async () => {
      const id = await newTasting();
      const invited = await api('POST', `/${id}/invitations`, HOST, { userIds: [String(ANNA), String(BEN), String(HOST), String(oid())] });
      expect(invited.body.invited).toBe(2);
      expect(invited.body.skipped.map((s) => s.reason).sort()).toEqual(['not_found', 'self']);
      const sent = await sentNotifications();
      expect(sent.map((n) => [String(n.userId), n.type, n.link, String(n.actor)]).sort()).toEqual([
        [String(ANNA), 'tasting_invitation', `/tastings/${id}`, String(HOST)],
        [String(BEN), 'tasting_invitation', `/tastings/${id}`, String(HOST)],
      ].sort());
      expect(sent[0].message).toContain('Hanna Host');

      const before = (await api('GET', `/${id}`, ANNA)).body.tasting;
      expect(before.me.state).toBe('invited');
      expect(before.tasters.map((t) => t.name).sort()).toEqual(['Anna', 'Hanna Host']);
      expect((await api('GET', '', ANNA)).body.tastings.map((t) => [t.id, t.state])).toContainEqual([id, 'invited']);

      const accepted = await api('POST', `/${id}/respond`, ANNA, { accept: true });
      expect(accepted.body.tasting.me.state).toBe('joined');
      expect(await api('POST', `/${id}/respond`, BEN, { accept: false })).toEqual({ status: 200, body: { declined: true } });
      expect((await api('GET', `/${id}`, BEN)).status).toBe(404);
      expect((await api('GET', '', BEN)).body.tastings.map((t) => t.id)).not.toContain(id);
      // Declined is declined: the host cannot invite again, only share the link.
      const again = await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] });
      expect(again.body).toMatchObject({ invited: 0, skipped: [{ id: String(BEN), reason: 'declined' }] });
    });

    test('the join link: a guest joins with a name and gets a key that works for this tasting only', async () => {
      const id = await newTasting();
      const other = await newTasting();
      expect((await guestApi('GET', `/invite/${'x'.repeat(22)}`)).body.code).toBe('tasting_join_closed');
      const code = await openLink(id);
      expect(code).toMatch(/^[A-Za-z0-9_-]{22}$/);

      const invite = await guestApi('GET', `/invite/${code}`);
      expect(invite.body).toEqual({ invite: { name: 'Friday flight', host: 'Hanna Host', date: null, place: '', started: false, bring: false, offer: 'seat' } });

      expect((await guestApi('POST', '/join', null, { code, name: '   ' })).body.code).toBe('tasting_guest_name_needed');
      const joined = await guestApi('POST', '/join', null, { code, name: ' Carla <i>B</i> ' });
      expect(joined.status).toBe(201);
      expect(joined.body.guestKey).toMatch(/^ctg_[a-f0-9]{64}$/);
      expect(joined.body.tasting.me).toMatchObject({ guest: true, name: 'Carla B', role: 'taster' });

      const { guestKey } = joined.body;
      expect((await guestApi('GET', `/${id}`, guestKey)).status).toBe(200);
      expect((await guestApi('GET', `/${other}`, guestKey)).status).toBe(404);
      expect((await guestApi('GET', `/${id}`, `ctg_${'0'.repeat(64)}`)).status).toBe(404);
      expect((await guestApi('GET', `/${id}`, 'not-a-key')).status).toBe(401);
      // A guest key opens nothing on the member router, and a member's session nothing here.
      expect((await call('GET', `/api/tastings/${id}`, { guestKey })).status).toBe(401);
      expect((await call('GET', `/api/tasting-guest/${id}`, { as: HOST })).status).toBe(401);

      // Only its hash is stored, and no audit row carries the name.
      const stored = await Tasting.findById(id).lean();
      const row = stored.tasters.find((t) => !t.user);
      expect(row.guestName).toBe('Carla B');
      expect(JSON.stringify(stored)).not.toContain(guestKey);
      expect(JSON.stringify(audit.logAudit.mock.calls.map((c) => [c[1], c[2], c[3]]))).not.toContain('Carla');

      // A second Carla is told apart.
      expect((await joinGuest(code, 'carla b')).tasting.me.name).toBe('carla b 2');
    });

    test('a member joins by the same link, also one who had declined', async () => {
      const id = await newTasting();
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] });
      await api('POST', `/${id}/respond`, BEN, { accept: false });
      const code = await openLink(id);
      expect((await api('POST', '/join', BEN, { code })).body.tasting.me).toMatchObject({ state: 'joined', role: 'taster' });
      expect((await api('POST', '/join', ANNA, { code })).body.tasting.me.state).toBe('joined');
      // Twice is once.
      await api('POST', '/join', ANNA, { code });
      expect((await Tasting.findById(id).lean()).tasters.filter((t) => String(t.user) === String(ANNA))).toHaveLength(1);
    });

    test('closing the link, or resetting it, shuts out whoever holds the old one', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      const reset = (await api('PUT', `/${id}/join-link`, HOST, { open: true, reset: true })).body.tasting.join.code;
      expect(reset).not.toBe(code);
      expect((await guestApi('POST', '/join', null, { code, name: 'Late' })).body.code).toBe('tasting_join_closed');
      await api('PUT', `/${id}/join-link`, HOST, { open: false });
      expect((await guestApi('POST', '/join', null, { code: reset, name: 'Late' })).body.code).toBe('tasting_join_closed');
      expect((await api('POST', '/join', ANNA, { code: reset })).body.code).toBe('tasting_join_closed');
    });

    test('a guest who leaves takes their name, scores and notes along', async () => {
      const id = await newTasting({ mode: 'open' });
      const code = await openLink(id);
      const { guestKey } = await joinGuest(code, 'Carla');
      await api('POST', `/${id}/start`, HOST);
      await guestApi('PUT', `/${id}/entries/A`, guestKey, { score: 88, note: 'lovely' });
      expect(await guestApi('DELETE', `/${id}/me`, guestKey)).toEqual({ status: 200, body: { left: true } });
      const stored = await Tasting.findById(id).lean();
      expect(stored.tasters.every((t) => t.user)).toBe(true);
      expect(stored.entries).toEqual([]);
      expect((await guestApi('GET', `/${id}`, guestKey)).status).toBe(404);
    });

    test('a guest who signs in takes the seat along, scores included', async () => {
      const id = await newTasting({ mode: 'open' });
      const code = await openLink(id);
      const { guestKey } = await joinGuest(code, 'Carl at the table');
      await api('POST', `/${id}/start`, HOST);
      await guestApi('PUT', `/${id}/entries/B`, guestKey, { score: 91 });

      const claimed = await api('POST', `/${id}/claim`, CARL, { guestKey });
      expect(claimed.body.tasting.me).toMatchObject({ guest: false, name: 'Carl' });
      expect(claimed.body.tasting.glasses.find((g) => g.letter === 'B').my.score).toBe(91);
      expect((await guestApi('GET', `/${id}`, guestKey)).status).toBe(404);
      const stored = await Tasting.findById(id).lean();
      expect(stored.tasters.filter((t) => !t.user)).toEqual([]);
      expect(stored.entries).toHaveLength(1);
      // Asked for again with the key that has moved: there is no such seat, and not that Carl has one of his own.
      expect(await api('POST', `/${id}/claim`, CARL, { guestKey })).toMatchObject({ status: 404, body: { code: 'tasting_not_found' } });
      // The host already has a seat: a guest key does not give them a second one.
      const { guestKey: second } = await joinGuest(code, 'Second');
      expect((await api('POST', `/${id}/claim`, HOST, { guestKey: second })).body.code).toBe('tasting_already_in');
    });

    test('the host removes a taster, with what they scored', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, ANNA, { score: 80 });
      const anna = (await api('GET', `/${id}`, HOST)).body.tasting.tasters.find((t) => t.name === 'Anna');
      const res = await api('DELETE', `/${id}/tasters/${anna.id}`, HOST);
      expect(res.body.tasting.tasters.map((t) => t.name)).toEqual(['Hanna Host']);
      expect((await Tasting.findById(id).lean()).entries).toEqual([]);
      expect((await api('GET', `/${id}`, ANNA)).status).toBe(404);
    });
  });

  describe('a blind evening', () => {
    afterAll(clearTastings);
    const STAGES = ['lobby', 'running', 'scored', 'first revealed', 'all revealed'];
    /**
     * A blind tasting with Anna, Ben and the guest Carla at the table, taken as
     * far as `stage`: the lobby, running, scored (all four scored the Barolo),
     * its first wine revealed (the Barolo), all revealed. Each has a bottle of
     * its own, so what one case does to it is not where another starts.
     */
    const evening = async (stage) => {
      const reached = (name) => STAGES.indexOf(stage) >= STAGES.indexOf(name);
      const bottle = await newBottle();
      const id = await newTasting({
        mode: 'blind',
        revealStep: 'wine',
        wines: [{ bottleId: String(bottle) }, { wineId: String(CHABLIS), vintage: '2020' }, { name: 'Mystery Rioja', producer: 'Unknown bodega' }],
      });
      const code = await openLink(id);
      await api('POST', '/join', ANNA, { code });
      await api('POST', '/join', BEN, { code });
      const { guestKey } = await joinGuest(code, 'Carla');
      const table = { id, code, guestKey, bottle };
      if (!reached('running')) return table;
      const { flight } = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      table.letterOf = Object.fromEntries(flight.map((row) => [row.wine.name, row.letter]));
      table.a = table.letterOf['Barolo Cannubi'];
      if (!reached('scored')) return table;
      await api('PUT', `/${id}/entries/${table.a}`, ANNA, { score: 92, note: 'tar, roses, long' });
      await api('PUT', `/${id}/entries/${table.a}`, BEN, { score: 84 });
      await guestApi('PUT', `/${id}/entries/${table.a}`, guestKey, { score: 88, note: 'good' });
      await api('PUT', `/${id}/entries/${table.a}`, HOST, { score: 90 });
      if (!reached('first revealed')) return table;
      await api('POST', `/${id}/reveal`, HOST, { letters: [table.a] });
      if (!reached('all revealed')) return table;
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      // The results went out; the case that follows starts with nothing sent.
      await settle();
      jest.clearAllMocks();
      return table;
    };

    test('nobody scores before the start', async () => {
      const { id } = await evening('lobby');
      expect((await api('PUT', `/${id}/entries/A`, ANNA, { score: 90 })).body.code).toBe('tasting_not_running');
    });

    test('the start deals each wine one letter; the host holds the key and the tasters get letters only', async () => {
      const { id, guestKey, bottle } = await evening('lobby');
      const started = await api('POST', `/${id}/start`, HOST);
      expect(started.body.tasting.status).toBe('running');
      const flight = started.body.tasting.flight;
      expect(flight.map((row) => row.letter).sort()).toEqual(['A', 'B', 'C']);

      for (const view of [(await api('GET', `/${id}`, ANNA)).body.tasting, (await guestApi('GET', `/${id}`, guestKey)).body.tasting]) {
        expect(view.glasses.map((g) => g.letter)).toEqual(['A', 'B', 'C']);
        expect(view.glasses.every((g) => g.wine === null)).toBe(true);
        expect(view.flight).toBeNull();
        const text = JSON.stringify(view);
        for (const secret of ['Barolo', 'Brovia', 'Chablis', 'Dauvissat', 'Rioja', 'bodega', String(BAROLO), String(CHABLIS), String(bottle)]) {
          expect(text).not.toContain(secret);
        }
      }
      expect((await api('POST', `/${id}/start`, HOST)).body.code).toBe('tasting_not_planned');
    });

    test('each taster scores a glass by its letter; a score off the scale is refused', async () => {
      const { id, guestKey, a } = await evening('running');
      expect(await api('PUT', `/${id}/entries/${a}`, ANNA, { score: 92, note: ' tar and <b>roses</b> ' })).toMatchObject({
        status: 200, body: { entry: { letter: a, score: 92, scale: '100', note: 'tar and roses' } },
      });
      expect((await api('PUT', `/${id}/entries/${a.toLowerCase()}`, BEN, { score: 84 })).status).toBe(200);
      expect((await guestApi('PUT', `/${id}/entries/${a}`, guestKey, { score: 88, note: 'good' })).status).toBe(200);
      expect((await api('PUT', `/${id}/entries/${a}`, HOST, { score: 90 })).status).toBe(200);

      expect(await api('PUT', `/${id}/entries/${a}`, ANNA, { score: 120 })).toMatchObject({ status: 400, body: { code: 'tasting_score_invalid', scale: '100' } });
      expect(await api('PUT', `/${id}/entries/Q`, ANNA, { score: 90 })).toMatchObject({ status: 404, body: { code: 'tasting_no_such_glass', letter: 'Q' } });
      expect((await api('PUT', `/${id}/entries/${a}`, ANNA, { scale: '5', score: 4 })).status).toBe(400);
      expect((await api('PUT', `/${id}/entries/${a}`, OUTSIDER, { score: 90 })).status).toBe(404);

      // A note alone keeps the score; a score alone keeps the note.
      const noted = await api('PUT', `/${id}/entries/${a}`, ANNA, { note: 'tar, roses, long' });
      expect(noted.body.entry).toMatchObject({ score: 92, note: 'tar, roses, long' });
    });

    test('until the reveal a taster sees their own entry only; the host sees who has scored, not what', async () => {
      const { id, a } = await evening('scored');
      const anna = (await api('GET', `/${id}`, ANNA)).body.tasting;
      const glass = anna.glasses.find((g) => g.letter === a);
      expect(glass.my).toMatchObject({ score: 92, note: 'tar, roses, long' });
      expect(glass.scores).toBeUndefined();
      expect(JSON.stringify(anna)).not.toContain('good');

      const host = (await api('GET', `/${id}`, HOST)).body.tasting;
      const hostGlass = host.glasses.find((g) => g.letter === a);
      expect(hostGlass.scoredBy).toHaveLength(4);
      expect(hostGlass.scores).toBeUndefined();
      expect(JSON.stringify(host)).not.toContain('tar, roses');
    });

    test('a poll that holds the current version gets "unchanged"; a score moves the version for the others', async () => {
      const { id, guestKey, letterOf } = await evening('scored');
      const { version } = (await api('GET', `/${id}`, BEN)).body.tasting;
      expect(await api('GET', `/${id}?v=${version}`, BEN)).toEqual({ status: 200, body: { unchanged: true, version } });
      expect(await guestApi('GET', `/${id}?v=${version}`, guestKey)).toEqual({ status: 200, body: { unchanged: true, version } });

      const b = letterOf['Chablis Les Clos'];
      await api('PUT', `/${id}/entries/${b}`, BEN, { score: 87 });
      const moved = await api('GET', `/${id}?v=${version}`, HOST);
      expect(moved.body.tasting.version).toBeGreaterThan(version);
      // Changing a score that is already there is nobody else's news.
      const after = moved.body.tasting.version;
      await api('PUT', `/${id}/entries/${b}`, BEN, { score: 89 });
      expect((await api('GET', `/${id}?v=${after}`, HOST)).body).toEqual({ unchanged: true, version: after });
    });

    test('a revealed wine is named with the group\'s figures, and its scores are locked', async () => {
      const { id, guestKey, a } = await evening('scored');
      const revealed = await api('POST', `/${id}/reveal`, HOST, { letters: [a] });
      expect(revealed.body).toMatchObject({ revealed: [a], complete: false });

      const view = (await guestApi('GET', `/${id}`, guestKey)).body.tasting;
      const glass = view.glasses.find((g) => g.letter === a);
      expect(glass.wine).toMatchObject({ name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016' });
      expect(glass.result).toMatchObject({ average: 88.5, count: 4, low: 84, high: 92, rank: 1, myDelta: -0.5 });
      expect(glass.scores.map((s) => s.score).sort()).toEqual([84, 88, 90, 92]);
      // The others stay hidden.
      expect(view.glasses.filter((g) => g.letter !== a).every((g) => g.wine === null && !g.scores)).toBe(true);

      expect(await api('PUT', `/${id}/entries/${a}`, ANNA, { score: 99 })).toMatchObject({ status: 409, body: { code: 'tasting_wine_revealed' } });
      expect((await guestApi('PUT', `/${id}/entries/${a}`, guestKey, { note: 'changed my mind' })).body.code).toBe('tasting_wine_revealed');
      expect((await Tasting.findById(id).lean()).entries.find((e) => e.score === 92)).toBeTruthy();
      expect((await api('POST', `/${id}/reveal`, ANNA, { all: true })).status).toBe(403);
    });

    test('"next" reveals the next hidden glass in letter order; the last one makes the tasting revealed and tells the members', async () => {
      const { id, a } = await evening('first revealed');
      const hidden = ['A', 'B', 'C'].filter((l) => l !== a);
      expect((await api('POST', `/${id}/reveal`, HOST, { next: true })).body).toMatchObject({ revealed: [hidden[0]], complete: false });
      // Whatever a reveal sends has been sent by now: with a wine still hidden, that is nothing.
      await settle();
      expect(notifications.createNotifications).not.toHaveBeenCalled();
      const last = await api('POST', `/${id}/reveal`, HOST, { next: true });
      expect(last.body).toMatchObject({ revealed: [hidden[1]], complete: true });
      expect(last.body.tasting.status).toBe('revealed');

      const told = await sentNotifications();
      expect(told.map((n) => [String(n.userId), n.type]).sort()).toEqual([[String(ANNA), 'tasting_results'], [String(BEN), 'tasting_results']].sort());
      expect(notifications.createNotifications).toHaveBeenCalledTimes(1);
      expect((await api('PUT', `/${id}/entries/${hidden[1]}`, ANNA, { score: 80 })).body.code).toBe('tasting_wine_revealed');
    });

    test('an assistant is told what its user\'s screen is: the tools name no hidden wine to a taster, and give the host the flight', async () => {
      const { id, a, bottle } = await evening('first revealed');
      require('../mcp/tools/tastings');
      const { allTools } = require('../mcp/registry');
      const ask = async (name, member) => {
        const ctx = { user: { id: String(member), roles: ['user'] }, req: { user: { id: String(member), roles: ['user'] }, headers: {} } };
        return JSON.parse((await allTools().find((t) => t.name === name).handler({ tasting_id: id }, ctx)).content[0].text);
      };

      const hidden = ['Chablis', 'Dauvissat', 'Rioja', 'bodega', String(CHABLIS), String(BAROLO), String(bottle)];
      const shown = await ask('get_tasting', ANNA);
      const results = await ask('tasting_results', ANNA);
      for (const answer of [shown, results]) {
        expect(hidden.filter((secret) => JSON.stringify(answer).includes(secret))).toEqual([]);
      }
      expect(shown.data.flight).toBeNull();
      expect(shown.data.glasses.map((g) => [g.letter, g.revealed, g.wine])).toEqual(
        ['A', 'B', 'C'].map((letter) => [letter, letter === a, letter === a ? 'Brovia — Barolo Cannubi' : null]),
      );
      expect(shown.data.glasses.find((g) => g.letter === a)).toMatchObject({ my_score: 92, my_scale: '100', my_note: 'tar, roses, long' });
      expect(results.data.wines).toEqual([expect.objectContaining({
        letter: a, wine: 'Brovia — Barolo Cannubi', vintage: '2016', rank: 1, average: 88.5, low: 84, high: 92, scores_counted: 4, my_score: 92, my_scale: '100', my_delta: 3.5,
      })]);
      expect(results.data.wines[0].scores.map((s) => [s.taster, s.score]).sort()).toEqual([['Anna', 92], ['Ben', 84], ['Carla', 88], ['Hanna Host', 90]]);
      expect(results.data.not_revealed).toEqual(['A', 'B', 'C'].filter((l) => l !== a));

      // The host of a blind tasting holds the key: every field of the flight and of who has scored comes through under the tools' names.
      const host = await ask('get_tasting', HOST);
      expect(host.data.flight.map((row) => [row.bag, row.has_bottle, row.revealed, row.wine, typeof row.wine_entry_id, row.letter])).toEqual([
        [1, true, true, 'Brovia — Barolo Cannubi', 'string', a],
        [2, false, false, 'Dauvissat — Chablis Les Clos', 'string', host.data.flight[1].letter],
        [3, false, false, 'Unknown bodega — Mystery Rioja', 'string', host.data.flight[2].letter],
      ]);
      expect(host.data.flight.map((row) => row.letter).sort()).toEqual(['A', 'B', 'C']);
      expect(host.data.glasses.filter((g) => !g.revealed).map((g) => g.scored_by)).toEqual([[], []]);
      expect(host.data.join_link).toEqual({ open: true, url: expect.stringMatching(/\/tastings\/join\/[A-Za-z0-9_-]{22}$/) });
      expect(host.data.allowed).toEqual(expect.arrayContaining(['reveal', 'close', 'score']));
    });

    test('"save your notes": one private journal entry for the evening, and the member\'s score on their own bottle; asked once', async () => {
      const { id, bottle } = await evening('all revealed');
      const entriesBefore = await JournalEntry.countDocuments({ user: ANNA });
      const view = (await api('GET', `/${id}`, ANNA)).body.tasting;
      expect(view.prompts.notes).toBe(true);
      const saved = await api('POST', `/${id}/notes`, ANNA, { save: true });
      expect(saved.body).toMatchObject({ saved: true, bottlesRated: 0 });
      expect(saved.body.journalEntries).toHaveLength(1);

      const entry = await JournalEntry.findById(saved.body.journalEntries[0]).lean();
      expect(entry).toMatchObject({ title: 'Friday flight', occasion: 'tasting', visibility: 'private' });
      expect(String(entry.user)).toBe(String(ANNA));
      expect(entry.pairings).toHaveLength(1);
      expect(entry.pairings[0]).toMatchObject({ wineName: 'Brovia — Barolo Cannubi', vintage: '2016', notes: '92/100 — tar, roses, long' });
      expect(String(entry.pairings[0].wine)).toBe(String(BAROLO));
      // Anna cannot open the host's bottle, so her entry does not point at it.
      expect(entry.pairings[0].bottle).toBeNull();

      expect((await api('POST', `/${id}/notes`, ANNA, { save: true })).body).toMatchObject({ already: true, journalEntries: [] });
      expect(await JournalEntry.countDocuments({ user: ANNA })).toBe(entriesBefore + 1);
      expect((await api('GET', `/${id}`, ANNA)).body.tasting.prompts).toEqual({ notes: false, notesSaved: true });

      // The host scored their own bottle: saving puts that score on it.
      const hostSaved = await api('POST', `/${id}/notes`, HOST, { save: true });
      expect(hostSaved.body).toMatchObject({ saved: true, bottlesRated: 1 });
      expect(await Bottle.findById(bottle).lean()).toMatchObject({ rating: 90, ratingScale: '100', status: 'active' });
      // "No" writes nothing and is not asked again.
      const benBefore = await JournalEntry.countDocuments({ user: BEN });
      expect((await api('GET', `/${id}`, BEN)).body.tasting.prompts.notes).toBe(true);
      expect((await api('POST', `/${id}/notes`, BEN, { save: false })).body).toMatchObject({ saved: false });
      expect(await JournalEntry.countDocuments({ user: BEN })).toBe(benBefore);
      expect((await api('GET', `/${id}`, BEN)).body.tasting.prompts).toEqual({ notes: false, notesSaved: false });
    });

    test('"mark it as drunk?" is the bottle owner\'s question alone, and yes marks it drunk with their score', async () => {
      const { id, a, bottle } = await evening('all revealed');
      const hostGlass = (await api('GET', `/${id}`, HOST)).body.tasting.glasses.find((g) => g.letter === a);
      expect(hostGlass.askDrunk).toBe(true);
      expect((await api('GET', `/${id}`, ANNA)).body.tasting.glasses.find((g) => g.letter === a).askDrunk).toBe(false);
      expect(await api('POST', `/${id}/bottles/${a}`, ANNA, { drunk: true })).toMatchObject({ status: 409, body: { code: 'tasting_not_your_bottle' } });
      expect((await Bottle.findById(bottle).lean()).status).toBe('active');

      expect((await api('POST', `/${id}/bottles/${a}`, HOST, { drunk: true })).body).toMatchObject({ drunk: true, bottleId: String(bottle) });
      const stored = await Bottle.findById(bottle).lean();
      expect(stored).toMatchObject({ status: 'drank', consumedRating: 90, consumedRatingScale: '100' });
      expect((await api('GET', `/${id}`, HOST)).body.tasting.glasses.find((g) => g.letter === a).askDrunk).toBe(false);
      expect((await api('POST', `/${id}/bottles/${a}`, HOST, { drunk: true })).body).toMatchObject({ already: true });
    });

    test('closing freezes the figures: they read the same after a guest leaves, and nothing more is scored or joined', async () => {
      const { id, code, guestKey, a } = await evening('all revealed');
      const closed = await api('POST', `/${id}/close`, HOST);
      expect(closed.body.tasting).toMatchObject({ status: 'closed', join: { open: false } });
      expect(closed.body.tasting.guestsDeletedAt).toBeTruthy();
      const before = closed.body.tasting.glasses.find((g) => g.letter === a).result;
      expect(before).toMatchObject({ average: 88.5, count: 4 });

      await guestApi('DELETE', `/${id}/me`, guestKey);
      const after = (await api('GET', `/${id}`, HOST)).body.tasting;
      expect(after.glasses.find((g) => g.letter === a).result).toMatchObject({ average: 88.5, count: 4, rank: before.rank });
      expect(after.glasses.find((g) => g.letter === a).scores).toHaveLength(3);

      expect((await api('PUT', `/${id}/entries/${a}`, BEN, { score: 70 })).body.code).toBe('tasting_closed');
      expect((await guestApi('POST', '/join', null, { code, name: 'Too late' })).body.code).toBe('tasting_join_closed');
      expect((await api('POST', `/${id}/close`, HOST)).body.code).toBe('tasting_closed');
      expect((await api('PATCH', `/${id}`, HOST, { name: 'Renamed' })).body.code).toBe('tasting_closed');
    });
  });

  describe('scoring at once', () => {
    afterAll(clearTastings);
    test('a table scoring the same glass in the same second: every score lands, once', async () => {
      const id = await newTasting({ mode: 'open' });
      const code = await openLink(id);
      const keys = [];
      for (let i = 0; i < 8; i++) keys.push((await joinGuest(code, `Guest ${i}`)).guestKey);
      await api('POST', `/${id}/start`, HOST);

      const results = await Promise.all(keys.map((key, i) => guestApi('PUT', `/${id}/entries/A`, key, { score: 80 + i })));
      expect(results.map((r) => r.status)).toEqual(keys.map(() => 200));
      const stored = await Tasting.findById(id).lean();
      expect(stored.entries.map((e) => e.score).sort()).toEqual([80, 81, 82, 83, 84, 85, 86, 87]);
    });

    test('one taster saving twice at once (two taps, two devices) leaves one entry', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', `/${id}/start`, HOST);
      await Promise.all([85, 86, 87, 88].map((score) => api('PUT', `/${id}/entries/B`, HOST, { score })));
      const stored = await Tasting.findById(id).lean();
      expect(stored.entries).toHaveLength(1);
      expect([85, 86, 87, 88]).toContain(stored.entries[0].score);
    });

    test('clearing the score and the note removes the entry', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, HOST, { score: 85, note: 'ok' });
      await api('PUT', `/${id}/entries/A`, HOST, { score: null });
      expect((await Tasting.findById(id).lean()).entries[0]).toMatchObject({ score: null, normalized: null, note: 'ok' });
      expect((await api('PUT', `/${id}/entries/A`, HOST, { note: '' })).body.entry).toBeNull();
      expect((await Tasting.findById(id).lean()).entries).toEqual([]);
    });
  });

  describe('each on their own scale', () => {
    afterAll(clearTastings);
    test('a five-star taster and a 100-point taster land in one table, on the tasting\'s scale', async () => {
      const id = await newTasting({ mode: 'open', ownScale: true, scale: '100' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      await api('POST', `/${id}/start`, HOST);
      expect((await api('PUT', `/${id}/entries/A`, ANNA, { score: 4, scale: '5' })).body.entry).toMatchObject({ score: 4, scale: '5' });
      // The scale is remembered for the next glass.
      expect((await api('PUT', `/${id}/entries/B`, ANNA, { score: 5 })).body.entry).toMatchObject({ score: 5, scale: '5' });
      await api('PUT', `/${id}/entries/A`, HOST, { score: 95 });
      const view = (await api('POST', `/${id}/reveal`, HOST, { all: true })).body.tasting;
      expect(view.glasses.find((g) => g.letter === 'A').result).toMatchObject({ average: 93, count: 2, low: 91, high: 95 });
      expect((await api('GET', `/${id}`, ANNA)).body.tasting.me.scale).toBe('5');
    });
  });

  describe('the guessing game', () => {
    afterAll(clearTastings);
    const FIELDS = [{ field: 'grape', points: 10 }, { field: 'region', points: 10 }, { field: 'vintage', points: 10 }, { field: 'price', points: 10 }];

    test('the words to guess from come through the tasting routers, without what nobody reviewed', async () => {
      const id = await newTasting({ guessFields: FIELDS });
      const { guestKey } = await joinGuest(await openLink(id), 'Carla');
      for (const res of [await api('GET', '/vocabulary', ANNA), await guestApi('GET', `/${id}/vocabulary`, guestKey)]) {
        expect(res.status).toBe(200);
        expect(res.body.countries.map((c) => [c.name, c.code])).toEqual([['France', 'FR'], ['Italy', 'IT']]);
        expect(res.body.regions.map((r) => r.name)).toEqual(['Piedmont', 'Tuscany']);
        expect(res.body.grapes.find((g) => g.name === 'Nebbiolo').synonyms).toEqual(['Spanna']);
      }
      expect((await guestApi('GET', `/${oid()}/vocabulary`, guestKey)).status).toBe(404);
    });

    test('a wine brings its answer from the registry and the bottle; the host fills in what is missing', async () => {
      const id = await newTasting({ guessFields: FIELDS });
      const { flight, guessFields } = (await api('GET', `/${id}`, HOST)).body.tasting;
      expect(guessFields).toEqual(FIELDS);
      expect(flight[0].answer).toMatchObject({
        country: { name: 'Italy' }, region: { name: 'Piedmont' }, appellation: 'Barolo', grapes: [{ name: 'Nebbiolo' }],
        producer: 'Brovia', vintage: '2016', price: 600, currency: 'SEK',
      });
      expect(flight[2].answer).toMatchObject({ country: null, region: null, grapes: [], producer: 'Unknown bodega', vintage: '', price: null });

      const fixed = await api('PATCH', `/${id}/wines/${flight[2].id}`, HOST, { answer: { region: { name: 'tuscany' }, grapes: ['Spanna'], vintage: '2011' } });
      expect(fixed.body.tasting.flight[2].answer).toMatchObject({ region: { name: 'Tuscany' }, grapes: [{ name: 'Nebbiolo' }], vintage: '2011', producer: 'Unknown bodega' });
      expect((await api('PATCH', `/${id}/wines/${flight[2].id}`, ANNA, { answer: { vintage: '2012' } })).status).toBe(404);
      expect((await api('PATCH', `/${id}/wines/${flight[2].id}`, HOST, { answer: { vintage: 'old' } })).status).toBe(400);
    });

    test('guesses are kept hidden, judged at the reveal with partial credit, and add up to a leaderboard', async () => {
      const id = await newTasting({ guessFields: FIELDS, currency: 'SEK' });
      const code = await openLink(id);
      await api('POST', '/join', ANNA, { code });
      const { guestKey } = await joinGuest(code, 'Carla');
      const started = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      const letter = started.flight.find((row) => row.wine.name === 'Barolo Cannubi').letter;

      // The right grape (by a synonym), a wrong region of the right country, two years off, 17% off the price.
      const saved = await api('PUT', `/${id}/entries/${letter}`, ANNA, {
        guess: { grapes: [{ name: 'Spanna' }], region: { id: String(TUSCANY) }, vintage: '2014', price: 500, producer: 'not asked for' },
      });
      expect(saved.body.entry.guess).toMatchObject({ grapes: [{ name: 'Nebbiolo' }], region: { name: 'Tuscany' }, vintage: '2014', price: 500, producer: '' });
      await guestApi('PUT', `/${id}/entries/${letter}`, guestKey, { score: 90, guess: { grapes: [{ id: String(CHARDONNAY) }] } });
      expect((await api('PUT', `/${id}/entries/${letter}`, ANNA, { guess: { grapes: 'Nebbiolo' } })).status).toBe(400);

      // A guess alone counts as done for the host's progress; nobody sees an answer or another's guess yet.
      const host = (await api('GET', `/${id}`, HOST)).body.tasting;
      expect(host.glasses.find((g) => g.letter === letter).scoredBy).toHaveLength(2);
      const anna = (await api('GET', `/${id}`, ANNA)).body.tasting;
      const before = anna.glasses.find((g) => g.letter === letter);
      expect(before.my.guess.vintage).toBe('2014');
      expect(before.answer).toBeUndefined();
      expect(anna.leaderboard).toEqual([]);
      expect(JSON.stringify(anna)).not.toMatch(/Piedmont|Chardonnay|Brovia/);

      // The rules of the game do not change once it is under way.
      expect((await api('PATCH', `/${id}`, HOST, { guessFields: [{ field: 'grape', points: 50 }] })).body.code).toBe('tasting_not_planned');

      const revealed = (await api('POST', `/${id}/reveal`, HOST, { letters: [letter] })).body.tasting;
      const glass = revealed.glasses.find((g) => g.letter === letter);
      expect(glass.answer).toMatchObject({ region: { name: 'Piedmont' }, grapes: [{ name: 'Nebbiolo' }], vintage: '2016', price: 600 });
      const annaRow = revealed.tasters.find((t) => t.name === 'Anna');
      const carlaRow = revealed.tasters.find((t) => t.name === 'Carla');
      expect(glass.scores.find((s) => s.taster === annaRow.id).points).toEqual({
        points: 25,
        of: 40,
        fields: {
          grape: { points: 10, of: 10, known: true }, region: { points: 5, of: 10, known: true },
          vintage: { points: 5, of: 10, known: true }, price: { points: 5, of: 10, known: true },
        },
      });
      expect(revealed.leaderboard).toEqual([{ taster: annaRow.id, points: 25, of: 40 }, { taster: carlaRow.id, points: 0, of: 40 }]);
      // Judged: the answer and the guesses are fixed.
      const row = revealed.flight.find((r) => r.letter === letter);
      expect((await api('PATCH', `/${id}/wines/${row.id}`, HOST, { answer: { vintage: '2014' } })).body.code).toBe('tasting_wine_revealed');
    });

    test('only what was asked is told at the reveal: what a bottle cost reaches no taster and no guest', async () => {
      const id = await newTasting({ guessFields: [{ field: 'grape', points: 10 }] });
      const code = await openLink(id);
      await api('POST', '/join', ANNA, { code });
      const { guestKey } = await joinGuest(code, 'Carla');
      await api('POST', `/${id}/start`, HOST);
      const host = (await api('POST', `/${id}/reveal`, HOST, { all: true })).body.tasting;
      // The answer is the host's to check: their flight has the price the bottle brought along.
      expect(host.flight.find((row) => row.wine.name === 'Barolo Cannubi').answer).toMatchObject({ price: 600, currency: 'SEK', region: { name: 'Piedmont' } });

      for (const view of [(await api('GET', `/${id}`, ANNA)).body.tasting, (await guestApi('GET', `/${id}`, guestKey)).body.tasting]) {
        expect(view.glasses.find((g) => g.wine.name === 'Barolo Cannubi').answer).toEqual({ grapes: [{ id: String(NEBBIOLO), name: 'Nebbiolo' }] });
        // The whole answer as text, whatever field a price might sit in.
        const text = JSON.stringify(view);
        expect(text).not.toMatch(/"price":\s*\d/);
        expect(text).not.toContain('SEK');
        expect(text).not.toContain('Piedmont');
      }
    });

    test('a price is judged in the tasting\'s currency: a bottle keeps its own, and a price the host sets is in the tasting\'s', async () => {
      const id = await newTasting({ guessFields: [{ field: 'price', points: 10 }], currency: 'EUR' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      const { flight } = (await api('GET', `/${id}`, HOST)).body.tasting;
      const [barolo, chablis, rioja] = flight;
      // The bottle was bought in another currency: the host is shown it.
      expect(barolo.answer).toMatchObject({ price: 600, currency: 'SEK' });

      const typed = await api('PATCH', `/${id}/wines/${rioja.id}`, HOST, { answer: { price: 20 } });
      expect(typed.body.tasting.flight[2].answer).toMatchObject({ price: 20, currency: 'EUR' });
      // Another currency for the tasting does not rewrite what is stored.
      const moved = await api('PATCH', `/${id}`, HOST, { currency: 'USD' });
      expect(moved.body.tasting.flight[2].answer).toMatchObject({ price: 20, currency: 'EUR' });
      await api('PATCH', `/${id}`, HOST, { currency: 'EUR' });
      // A price taken away takes its currency along.
      await api('PATCH', `/${id}/wines/${chablis.id}`, HOST, { answer: { price: 30 } });
      const cleared = await api('PATCH', `/${id}/wines/${chablis.id}`, HOST, { answer: { price: null } });
      expect(cleared.body.tasting.flight[1].answer).toMatchObject({ price: null, currency: null });

      const started = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      const letterOf = (name) => started.flight.find((row) => row.wine.name === name).letter;
      await api('PUT', `/${id}/entries/${letterOf('Barolo Cannubi')}`, ANNA, { guess: { price: 600 } });
      await api('PUT', `/${id}/entries/${letterOf('Mystery Rioja')}`, ANNA, { guess: { price: 21 } });
      const done = (await api('POST', `/${id}/reveal`, HOST, { all: true })).body.tasting;
      const anna = done.tasters.find((t) => t.name === 'Anna');
      const pointsFor = (name) => done.glasses.find((g) => g.wine.name === name).scores.find((s) => s.taster === anna.id).points;
      // 600 against 600 SEK in a tasting counted in EUR: no answer, nothing earned, nothing counted.
      expect(pointsFor('Barolo Cannubi')).toEqual({ points: 0, of: 0, fields: { price: { points: 0, of: 0, known: false } } });
      expect(pointsFor('Mystery Rioja')).toEqual({ points: 10, of: 10, fields: { price: { points: 10, of: 10, known: true } } });
      expect(done.leaderboard).toEqual([{ taster: anna.id, points: 10, of: 10 }]);

      // The host corrects the bottle's price by sending it: it is then in the tasting's currency.
      const next = await newTasting({ guessFields: [{ field: 'price', points: 10 }], currency: 'EUR' });
      const row = (await api('GET', `/${next}`, HOST)).body.tasting.flight[0];
      const fixed = await api('PATCH', `/${next}/wines/${row.id}`, HOST, { answer: { price: 55 } });
      expect(fixed.body.tasting.flight[0].answer).toMatchObject({ price: 55, currency: 'EUR' });
    });

    test('a tasting without guessing takes no guess', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', `/${id}/start`, HOST);
      expect((await api('PUT', `/${id}/entries/A`, HOST, { guess: { vintage: '2016' } })).status).toBe(400);
    });

    test('"which wine is this?" belongs to a semi-blind tasting: the line-up can be picked from, and a right match earns its points', async () => {
      expect((await api('POST', '', HOST, { name: 'x', mode: 'blind', guessFields: ['wine'] })).status).toBe(400);
      const id = await newTasting({ mode: 'semi_blind', guessFields: [{ field: 'wine', points: 20 }] });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      const started = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      const anna = (await api('GET', `/${id}`, ANNA)).body.tasting;
      expect(anna.flight.every((row) => row.id && row.wine.name)).toBe(true);
      // No glass carries an id that would give the match away.
      const lineupIds = anna.flight.map((row) => row.id);
      expect(lineupIds.some((wineId) => JSON.stringify(anna.glasses).includes(wineId))).toBe(false);
      // A row goes by a random key. The wine's own id, which sorts in the order the wines were added, stays with the host.
      expect(lineupIds.every((key) => /^[a-f0-9]{32}$/.test(key))).toBe(true);
      expect(started.flight.some((row) => JSON.stringify(anna).includes(row.id))).toBe(false);

      const barolo = started.flight.find((row) => row.wine.name === 'Barolo Cannubi');
      const other = started.flight.find((row) => row.wine.name === 'Chablis Les Clos');
      const pickOf = (name) => anna.flight.find((row) => row.wine.name === name).id;
      const saved = await api('PUT', `/${id}/entries/${barolo.letter}`, ANNA, { guess: { wine: pickOf('Barolo Cannubi') } });
      expect(saved.body.entry.guess.wine).toBe(pickOf('Barolo Cannubi'));
      await api('PUT', `/${id}/entries/${other.letter}`, ANNA, { guess: { wine: pickOf('Barolo Cannubi') } });
      expect((await api('PUT', `/${id}/entries/${other.letter}`, ANNA, { guess: { wine: String(oid()) } })).status).toBe(400);
      // The wine's own id picks nothing.
      expect((await api('PUT', `/${id}/entries/${other.letter}`, ANNA, { guess: { wine: barolo.id } })).status).toBe(400);
      // What is kept is the wine itself, so a match is still a match.
      expect((await Tasting.findById(id).lean()).entries.map((e) => String(e.guess.wine))).toEqual([barolo.id, barolo.id]);
      const mine = (await api('GET', `/${id}`, ANNA)).body.tasting.glasses.find((g) => g.letter === other.letter).my.guess.wine;
      expect(mine).toBe(pickOf('Barolo Cannubi'));
      // The host picks from their own flight by the same key.
      expect(started.flight.map((row) => row.pick).sort()).toEqual([...lineupIds].sort());
      expect((await api('PUT', `/${id}/entries/${barolo.letter}`, HOST, { guess: { wine: barolo.pick } })).body.entry.guess.wine).toBe(barolo.pick);

      const done = (await api('POST', `/${id}/reveal`, HOST, { all: true })).body.tasting;
      expect(done.leaderboard[0]).toMatchObject({ points: 20, of: 60 });
      // With everything revealed, and after the close, the line-up is still there to name what was guessed.
      for (const close of [false, true]) {
        if (close) await api('POST', `/${id}/close`, HOST);
        const after = (await api('GET', `/${id}`, ANNA)).body.tasting;
        expect(after.status).toBe(close ? 'closed' : 'revealed');
        const annaRow = after.tasters.find((t) => t.name === 'Anna');
        const guessed = after.glasses.find((g) => g.letter === other.letter).scores.find((s) => s.taster === annaRow.id).guess.wine;
        expect(after.flight.find((row) => row.id === guessed).wine.name).toBe('Barolo Cannubi');
        expect(started.flight.some((row) => JSON.stringify(after).includes(row.id))).toBe(false);
      }
      // Leaving the mode drops the field with it.
      const next = await newTasting({ mode: 'semi_blind', guessFields: ['wine', 'grape'] });
      expect((await api('PATCH', `/${next}`, HOST, { mode: 'blind' })).body.tasting.guessFields).toEqual([{ field: 'grape', points: 10 }]);
    });
  });

  describe('double blind', () => {
    afterAll(clearTastings);
    test('it starts only with a helper, and the helper, not the host, gets the key', async () => {
      const id = await newTasting({ mode: 'double_blind' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      expect((await api('POST', `/${id}/start`, HOST)).body.code).toBe('tasting_helper_needed');

      const anna = (await api('GET', `/${id}`, HOST)).body.tasting.tasters.find((t) => t.name === 'Anna');
      const hostRow = (await api('GET', `/${id}`, HOST)).body.tasting.tasters.find((t) => t.role === 'host');
      expect((await api('PUT', `/${id}/helper`, HOST, { tasterId: hostRow.id })).status).toBe(400);
      expect((await api('PUT', `/${id}/helper`, HOST, { tasterId: anna.id })).body.tasting.tasters.find((t) => t.name === 'Anna').role).toBe('helper');

      const started = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      expect(started.flight.every((row) => row.letter === null)).toBe(true);
      expect(started.glasses.every((g) => g.wine === null)).toBe(true);
      const helper = (await api('GET', `/${id}`, ANNA)).body.tasting;
      expect(helper.glasses.every((g) => g.wine && g.wine.name)).toBe(true);
      // The helper is fixed once it has started.
      expect((await api('PUT', `/${id}/helper`, HOST, { tasterId: null })).body.code).toBe('tasting_not_planned');
    });

    test('split: the helper gets a card from bag number to letter and no names', async () => {
      const id = await newTasting({ mode: 'double_blind', keyHolder: 'split' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      const anna = (await api('GET', `/${id}`, HOST)).body.tasting.tasters.find((t) => t.name === 'Anna');
      await api('PUT', `/${id}/helper`, HOST, { tasterId: anna.id });
      const host = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      expect(host.card).toBeNull();
      expect(host.flight.map((row) => row.bag)).toEqual([1, 2, 3]);
      const helper = (await api('GET', `/${id}`, ANNA)).body.tasting;
      expect(helper.card.map((row) => row.bag)).toEqual([1, 2, 3]);
      expect(helper.card.map((row) => row.letter).sort()).toEqual(['A', 'B', 'C']);
      expect(JSON.stringify(helper)).not.toContain('Barolo');
    });

    test('once the letters are dealt a wine cannot be taken out, scored or not: the answer would say which glass it was', async () => {
      for (const keyHolder of ['helper', 'split']) {
        const id = await newTasting({ mode: 'double_blind', keyHolder });
        await withHelper(id);
        // Before the start nothing is dealt, and any wine may go.
        const planned = (await api('GET', `/${id}`, HOST)).body.tasting;
        expect((await api('DELETE', `/${id}/wines/${planned.flight[2].id}`, HOST)).body.tasting.flight).toHaveLength(2);

        const started = (await api('POST', `/${id}/start`, HOST)).body.tasting;
        await api('PUT', `/${id}/entries/A`, ANNA, { score: 88 });
        for (const row of started.flight) {
          expect(await api('DELETE', `/${id}/wines/${row.id}`, HOST)).toMatchObject({ status: 409, body: { code: 'tasting_wine_locked' } });
        }
        const stored = await Tasting.findById(id).lean();
        expect(stored.wines).toHaveLength(2);
        expect(stored.version).toBe(started.version + 1);
      }
    });
  });

  describe('a late bottle', () => {
    afterAll(clearTastings);
    test('a wine added to a running tasting gets the next letter; one nobody scored can be taken out', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', `/${id}/start`, HOST);
      const added = await api('POST', `/${id}/wines`, HOST, { wines: [{ name: 'The late bottle' }] });
      expect(added.body).toMatchObject({ added: 1 });
      const late = added.body.tasting.flight.find((row) => row.wine.name === 'The late bottle');
      expect(late.letter).toBe('D');

      await api('PUT', `/${id}/entries/A`, HOST, { score: 85 });
      const scored = added.body.tasting.flight.find((row) => row.letter === 'A');
      expect((await api('DELETE', `/${id}/wines/${scored.id}`, HOST)).status).toBe(400);
      expect((await api('DELETE', `/${id}/wines/${late.id}`, HOST)).body.tasting.flight).toHaveLength(3);
    });

    test('a late bottle never gets a letter that is on the table, nor one that was: letters and bag numbers are dealt once', async () => {
      const id = await newTasting({ mode: 'open' });
      const started = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      expect(started.flight.map((row) => [row.bag, row.letter])).toEqual([[1, 'A'], [2, 'B'], [3, 'C']]);

      // The second bottle is corked and nobody scored it: out it goes, and the spare comes in.
      const corked = started.flight.find((row) => row.letter === 'B');
      expect((await api('DELETE', `/${id}/wines/${corked.id}`, HOST)).body.tasting.flight.map((row) => [row.bag, row.letter])).toEqual([[1, 'A'], [3, 'C']]);
      const added = (await api('POST', `/${id}/wines`, HOST, { wines: [{ name: 'The spare' }] })).body.tasting;
      expect(added.flight.map((row) => [row.bag, row.letter, row.wine.name])).toEqual([
        [1, 'A', 'Barolo Cannubi'], [3, 'C', 'Mystery Rioja'], [4, 'D', 'The spare'],
      ]);
      expect(added.glasses.map((g) => g.letter)).toEqual(['A', 'C', 'D']);

      // The spare is taken out again before anyone scored it: its letter is not handed to the next bottle either.
      const spare = added.flight.find((row) => row.letter === 'D');
      await api('DELETE', `/${id}/wines/${spare.id}`, HOST);
      const again = (await api('POST', `/${id}/wines`, HOST, { wines: [{ name: 'Another spare' }, { name: 'And one more' }] })).body.tasting;
      expect(again.flight.map((row) => [row.bag, row.letter])).toEqual([[1, 'A'], [3, 'C'], [5, 'E'], [6, 'F']]);

      // A score for a letter lands on the one wine that has it.
      await api('PUT', `/${id}/entries/E`, HOST, { score: 91 });
      const stored = await Tasting.findById(id).lean();
      expect(stored.lettersDealt).toBe(6);
      expect(stored.entries.map((e) => String(e.wine))).toEqual([String(stored.wines.find((w) => w.label.name === 'Another spare')._id)]);
      // Somebody scored it now, so it stays, and the refusal says why.
      const scored = again.flight.find((row) => row.letter === 'E');
      expect(await api('DELETE', `/${id}/wines/${scored.id}`, HOST)).toMatchObject({ status: 400, body: { code: 'tasting_wine_scored' } });
    });

    test('bottles added at the same moment never share a letter or a bag number', async () => {
      const id = await newTasting({ mode: 'blind' });
      await api('POST', `/${id}/start`, HOST);
      const results = await Promise.all(['One', 'Two', 'Three', 'Four'].map((name) => api('POST', `/${id}/wines`, HOST, { wines: [{ name }] })));
      // One that lost the race is told to look again; none is dealt a letter twice.
      for (const res of results) expect([200, 409]).toContain(res.status);
      expect(results.filter((res) => res.status === 409).every((res) => res.body.code === 'tasting_changed')).toBe(true);
      const stored = await Tasting.findById(id).lean();
      const added = results.filter((res) => res.status === 200).length;
      expect(added).toBeGreaterThanOrEqual(1);
      expect(stored.wines).toHaveLength(3 + added);
      expect(stored.lettersDealt).toBe(3 + added);
      expect(stored.wines.map((w) => w.letter).sort()).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G'].slice(0, 3 + added));
      expect(stored.wines.map((w) => w.bag).sort()).toEqual([1, 2, 3, 4, 5, 6, 7].slice(0, 3 + added));
    });

    test('a running tasting whose document holds no counter is read by the letters on its wines', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', `/${id}/start`, HOST);
      await Tasting.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $unset: { lettersDealt: '' } });
      const added = (await api('POST', `/${id}/wines`, HOST, { wines: [{ name: 'The late bottle' }] })).body.tasting;
      expect(added.flight.map((row) => [row.bag, row.letter])).toEqual([[1, 'A'], [2, 'B'], [3, 'C'], [4, 'D']]);
      expect((await Tasting.findById(id).lean()).lettersDealt).toBe(4);
    });

    test('taking out the last hidden wine reveals the tasting and tells the members, as the last reveal does', async () => {
      const id = await newTasting({ mode: 'blind', revealStep: 'wine' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, ANNA, { score: 90 });
      await api('POST', `/${id}/reveal`, HOST, { letters: ['A', 'B'] });
      await settle();
      expect(notifications.createNotifications).not.toHaveBeenCalled();
      expect((await api('GET', `/${id}`, ANNA)).body.tasting.prompts.notes).toBe(false);

      // The bottle for C never arrived.
      const last = (await api('GET', `/${id}`, HOST)).body.tasting.flight.find((row) => row.letter === 'C');
      const res = await api('DELETE', `/${id}/wines/${last.id}`, HOST);
      expect(res.body.tasting).toMatchObject({ status: 'revealed', counts: { wines: 2, revealed: 2 } });
      expect(res.body.tasting.revealedAt).toBeTruthy();
      const told = await sentNotifications();
      expect(told.map((n) => [String(n.userId), n.type])).toEqual([[String(ANNA), 'tasting_results']]);
      expect((await api('GET', `/${id}`, ANNA)).body.tasting.prompts.notes).toBe(true);
    });

    test('taking out a hidden wine while another is still hidden, or the only wine there is, leaves the tasting running', async () => {
      const id = await newTasting({ mode: 'blind' });
      await api('POST', `/${id}/start`, HOST);
      await api('POST', `/${id}/reveal`, HOST, { letters: ['A'] });
      const { flight } = (await api('GET', `/${id}`, HOST)).body.tasting;
      const res = await api('DELETE', `/${id}/wines/${flight.find((row) => row.letter === 'B').id}`, HOST);
      expect(res.body.tasting).toMatchObject({ status: 'running', counts: { wines: 2, revealed: 1 } });

      const single = (await api('POST', '', HOST, { name: 'One bottle', wines: [{ name: 'The only one' }] })).body.tasting;
      await api('POST', `/${single.id}/start`, HOST);
      const emptied = await api('DELETE', `/${single.id}/wines/${single.flight[0].id}`, HOST);
      expect(emptied.body.tasting).toMatchObject({ status: 'running', counts: { wines: 0 } });
      await settle();
      expect(notifications.createNotifications).not.toHaveBeenCalled();
    });
  });

  describe('a tasting closed before it started', () => {
    afterAll(clearTastings);
    test('each wine still gets a letter and a bag number, dealt once, and nobody is asked to mark an unopened bottle as drunk', async () => {
      const UNOPENED = oid();
      await mongoose.connection.collection('bottles').insertOne({
        _id: UNOPENED, user: HOST, cellar: CELLAR, wineDefinition: BAROLO, vintage: '2018', status: 'active', bottleSize: '750ml',
      });
      const created = await api('POST', '', HOST, { name: 'Called off', wines: [{ bottleId: String(UNOPENED) }, { name: 'Second' }] });
      const { id } = created.body.tasting;
      const closed = (await api('POST', `/${id}/close`, HOST)).body.tasting;
      expect(closed).toMatchObject({ status: 'closed', startedAt: null });
      expect(closed.glasses.map((g) => [g.letter, g.wine.name, g.askDrunk])).toEqual([['A', 'Barolo Cannubi', false], ['B', 'Second', false]]);
      expect(closed.flight.map((row) => [row.bag, row.letter])).toEqual([[1, 'A'], [2, 'B']]);
      const stored = await Tasting.findById(id).lean();
      expect(stored.lettersDealt).toBe(2);
      expect(stored.wines.map((w) => [w.bag, w.letter])).toEqual([[1, 'A'], [2, 'B']]);
      // One write closes it and deals the letters: no screen polls a closed tasting whose wines have none.
      expect(stored.version).toBe(closed.version);
      expect(stored.version).toBe(created.body.tasting.version + 1);

      // Answering the question that was never asked changes nothing in the cellar.
      expect(await api('POST', `/${id}/bottles/A`, HOST, { drunk: true })).toMatchObject({ status: 409, body: { code: 'tasting_not_your_bottle' } });
      expect((await Bottle.findById(UNOPENED).lean()).status).toBe('active');
      expect((await Tasting.findById(id).lean()).wines[0].drunkAnsweredAt).toBeNull();
    });
  });

  describe('retention', () => {
    afterAll(clearTastings);
    test('guests are deleted 30 days after the tasting closed, and the figures stay', async () => {
      const { runTastingRetention } = require('../services/tastingRetentionJob');
      const id = await newTasting({ mode: 'open' });
      const code = await openLink(id);
      const { guestKey } = await joinGuest(code, 'Carla');
      await api('POST', `/${id}/start`, HOST);
      await guestApi('PUT', `/${id}/entries/A`, guestKey, { score: 90 });
      await api('PUT', `/${id}/entries/A`, HOST, { score: 80 });
      await api('POST', `/${id}/close`, HOST);

      const day = 24 * 60 * 60 * 1000;
      expect((await runTastingRetention({ now: Date.now() + 29 * day })).guests).toBe(0);
      expect((await guestApi('GET', `/${id}`, guestKey)).status).toBe(200);

      const pass = await runTastingRetention({ now: Date.now() + 31 * day });
      expect(pass.guests).toBeGreaterThanOrEqual(1);
      expect((await guestApi('GET', `/${id}`, guestKey)).status).toBe(404);
      const stored = await Tasting.findById(id).lean();
      expect(stored.tasters.every((t) => t.user)).toBe(true);
      expect(stored.entries).toHaveLength(1);
      expect(stored.guestsPurgedAt).toBeTruthy();
      const view = (await api('GET', `/${id}`, HOST)).body.tasting;
      expect(view.glasses.find((g) => g.letter === 'A').result).toMatchObject({ average: 85, count: 2 });
      expect(view.guestsDeletedAt).toBeNull();
    });

    test('a revealed tasting nobody closes is closed a week later; one of members only that never finished is left alone', async () => {
      const { runTastingRetention } = require('../services/tastingRetentionJob');
      const revealed = await newTasting({ mode: 'open' });
      await api('POST', `/${revealed}/start`, HOST);
      await api('POST', `/${revealed}/reveal`, HOST, { all: true });
      const unfinished = await newTasting({ mode: 'open' });

      const day = 24 * 60 * 60 * 1000;
      await runTastingRetention({ now: Date.now() + 8 * day });
      expect((await Tasting.findById(revealed).lean()).status).toBe('closed');
      await runTastingRetention({ now: Date.now() + 400 * day });
      expect((await Tasting.findById(unfinished).lean()).status).toBe('planned');
    });
  });

  describe('account erasure and export', () => {
    afterAll(clearTastings);
    test('a taster\'s row and entries go and the others stay; a host\'s tasting passes on, or goes when no member is left', async () => {
      const { eraseMemberFromTastings, tastingExportRow } = require('../services/tastingErasure');
      const TEMP_HOST = oid();
      const TEMP_TASTER = oid();
      await mongoose.connection.collection('users').insertMany([
        { _id: TEMP_HOST, username: 'temphost', displayName: 'Temp Host', email: 'temphost@example.invalid' },
        { _id: TEMP_TASTER, username: 'temptaster', displayName: 'Temp Taster', email: 'temptaster@example.invalid' },
      ]);
      const shared = (await api('POST', '', TEMP_HOST, { name: 'Shared', mode: 'open', wines: [{ name: 'One' }] })).body.tasting.id;
      const alone = (await api('POST', '', TEMP_HOST, { name: 'Alone', wines: [{ name: 'One' }] })).body.tasting.id;
      const code = (await api('PUT', `/${shared}/join-link`, TEMP_HOST, { open: true })).body.tasting.join.code;
      await api('POST', '/join', TEMP_TASTER, { code });
      await api('POST', '/join', ANNA, { code });
      await api('POST', `/${shared}/start`, TEMP_HOST);
      await api('PUT', `/${shared}/entries/A`, TEMP_TASTER, { score: 77, note: 'mine' });
      await api('PUT', `/${shared}/entries/A`, ANNA, { score: 88, note: 'hers' });
      await api('PUT', `/${shared}/entries/A`, TEMP_HOST, { score: 66 });

      // The export of one member holds their own entry and nobody else's.
      const row = tastingExportRow(await Tasting.findById(shared).lean(), String(TEMP_TASTER));
      expect(row.myEntries).toEqual([expect.objectContaining({ letter: 'A', score: 77, note: 'mine' })]);
      // (Their scores are not looked for as bare digits: a timestamp can hold any two.)
      expect(JSON.stringify(row)).not.toMatch(/hers|Anna|Temp Host/);
      expect(Object.keys(row).sort()).toEqual([
        'bring', 'closedAt', 'cost', 'createdAt', 'currency', 'date', 'drill', 'flavourMode', 'flight', 'glasses', 'gridFields', 'group', 'guessFields', 'hostedByMe', 'invitedAt', 'joinedAt', 'keyHolder', 'method', 'mode',
        'myEntries', 'myScale', 'name', 'notesSaved', 'ownScale', 'place', 'placeInLine', 'revealStep', 'revealedAt', 'role', 'scale', 'seats', 'showPrices', 'startedAt', 'state', 'status',
        'theme', 'waitingSince',
      ]);
      // An open tasting names its wines for everyone, and so does the export.
      expect(row.glasses).toEqual([{ letter: 'A', flight: 1, revealed: false, revealedAt: null, wine: { name: 'One', producer: '', vintage: '', type: null, addedByMe: false } }]);

      expect(await eraseMemberFromTastings(TEMP_TASTER)).toMatchObject({ left: 1 });
      let stored = await Tasting.findById(shared).lean();
      expect(stored.tasters.map((t) => String(t.user)).sort()).toEqual([String(TEMP_HOST), String(ANNA)].sort());
      expect(stored.entries.map((e) => e.score).sort()).toEqual([66, 88]);

      expect(await eraseMemberFromTastings(TEMP_HOST)).toMatchObject({ handedOver: 1, deleted: 1 });
      stored = await Tasting.findById(shared).lean();
      expect(String(stored.host)).toBe(String(ANNA));
      expect(stored.tasters.map((t) => [String(t.user), t.role])).toEqual([[String(ANNA), 'host']]);
      expect(stored.entries.map((e) => e.score)).toEqual([88]);
      expect(stored.wines.every((w) => w.addedBy === null)).toBe(true);
      expect(await Tasting.findById(alone).lean()).toBeNull();
      expect((await api('GET', `/${shared}`, ANNA)).body.tasting.can.reveal).toBe(true);
    });

    test('the wines an erased member added are found by an index, not by reading every tasting', async () => {
      const indexes = await Tasting.collection.indexes();
      expect(indexes.map((index) => Object.keys(index.key).join(','))).toContain('wines.addedBy');
    });

    test('the export of the host of a running double-blind tasting holds no letter beside a wine; the helper\'s holds what their screen does', async () => {
      const { tastingExportRow } = require('../services/tastingErasure');
      const id = await newTasting({ mode: 'double_blind', guessFields: [{ field: 'vintage', points: 10 }] });
      await withHelper(id);
      await api('POST', `/${id}/start`, HOST);
      const stored = await Tasting.findById(id).lean();

      const row = tastingExportRow(stored, String(HOST));
      expect(row).toMatchObject({ hostedByMe: true, role: 'host', mode: 'double_blind', keyHolder: 'helper', status: 'running', guessFields: [{ field: 'vintage', points: 10 }] });
      // The host put the wines there: each is named in the flight's order, with the answer that is theirs to correct.
      expect(row.flight.map((r) => [r.bag, r.wine.name, r.letter])).toEqual([[1, 'Barolo Cannubi', null], [2, 'Chablis Les Clos', null], [3, 'Mystery Rioja', null]]);
      expect(row.flight[0].answer).toEqual({
        country: 'Italy', region: 'Piedmont', appellation: 'Barolo', grapes: ['Nebbiolo'], producer: 'Brovia', vintage: '2016', price: 600, currency: 'SEK',
      });
      expect(row.glasses.map((g) => [g.letter, g.wine])).toEqual([['A', null], ['B', null], ['C', null]]);
      expect(keyedRows(row)).toEqual([]);
      // No id either, by which a glass could be matched to a wine.
      expect(JSON.stringify(row)).not.toMatch(new RegExp(stored.wines.flatMap((w) => [String(w._id), w.pick]).join('|')));

      // The helper holds the key at the table, and their export says what their screen says.
      const helper = tastingExportRow(stored, String(ANNA));
      expect(helper.flight).toBeNull();
      expect(keyedRows(helper).map((g) => g.letter)).toEqual(['A', 'B', 'C']);
      expect(JSON.stringify(helper)).not.toMatch(/"price"|SEK|"answer"/);
    });

    test('a taster\'s export of a running blind tasting names no hidden wine and lists the glasses by letter; their guesses are in it, nobody else\'s name, score or note is', async () => {
      const { tastingExportRow } = require('../services/tastingErasure');
      const id = await newTasting({ guessFields: [{ field: 'grape', points: 10 }, { field: 'vintage', points: 10 }] });
      const code = await openLink(id);
      await api('POST', '/join', ANNA, { code });
      await api('POST', '/join', BEN, { code });
      const started = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      const letter = started.flight.find((r) => r.wine.name === 'Barolo Cannubi').letter;
      await api('PUT', `/${id}/entries/${letter}`, ANNA, { score: 91, note: 'tar', guess: { grapes: [{ name: 'Spanna' }], vintage: '2014' } });
      await api('PUT', `/${id}/entries/${letter}`, BEN, { score: 70, note: 'thin', guess: { vintage: '1999' } });
      const stored = await Tasting.findById(id).lean();
      // Whatever order the document keeps its wines in, the export goes by letter.
      stored.wines.sort((a, b) => b.letter.localeCompare(a.letter));

      const row = tastingExportRow(stored, String(ANNA));
      const text = JSON.stringify(row);
      const secrets = ['Barolo', 'Brovia', 'Chablis', 'Dauvissat', 'Rioja', 'bodega', 'Piedmont', String(BAROLO), String(CHABLIS), String(BOTTLE),
        ...stored.wines.flatMap((w) => [String(w._id), w.pick])];
      expect(secrets.filter((secret) => text.includes(secret))).toEqual([]);
      expect(row.flight).toBeNull();
      expect(row.glasses.map((g) => [g.letter, g.wine])).toEqual([['A', null], ['B', null], ['C', null]]);
      expect(row.myEntries).toEqual([{ letter, score: 91, scale: '100', note: 'tar', guess: { grapes: ['Nebbiolo'], vintage: '2014' }, updatedAt: expect.any(Date) }]);
      expect(text).not.toMatch(/thin|\b1999\b|Ben|Hanna/);
      for (const others of ['tasters', 'leaderboard', 'host']) expect(row).not.toHaveProperty(others);

      // Once the host reveals the wine the glass is named as the results screen names it, with the answer to what was asked.
      await api('POST', `/${id}/reveal`, HOST, { letters: [letter] });
      const after = tastingExportRow(await Tasting.findById(id).lean(), String(ANNA));
      const glass = after.glasses.find((g) => g.letter === letter);
      expect(glass).toEqual({
        letter, flight: 1, revealed: true, revealedAt: expect.any(Date),
        wine: { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016', type: 'red', addedByMe: false },
        answer: { grapes: ['Nebbiolo'], vintage: '2016' },
      });
      expect(after.glasses.filter((g) => g.wine)).toHaveLength(1);
      expect(JSON.stringify(after)).not.toMatch(/thin|\b1999\b|Ben|Hanna|"price"|SEK/);
    });

    test('a "which wine" guess is exported by the name that was picked; a declined invitation as no more than that', async () => {
      const { tastingExportRow } = require('../services/tastingErasure');
      const id = await newTasting({ mode: 'semi_blind', guessFields: [{ field: 'wine', points: 10 }], place: 'At home', theme: 'Bring a bottle' });
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN)] });
      await api('POST', `/${id}/respond`, BEN, { accept: false });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      const started = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      const lineup = (await api('GET', `/${id}`, ANNA)).body.tasting.flight;
      const glass = started.flight.find((r) => r.wine.name === 'Chablis Les Clos').letter;
      await api('PUT', `/${id}/entries/${glass}`, ANNA, { guess: { wine: lineup.find((r) => r.wine.name === 'Barolo Cannubi').id } });

      const stored = await Tasting.findById(id).lean();
      const row = tastingExportRow(stored, String(ANNA));
      expect(row.myEntries).toEqual([expect.objectContaining({ letter: glass, guess: { wine: { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016' } } })]);
      // The line-up is hers to read and the glasses are letters: nothing ties one to the other.
      expect(row.flight.map((r) => r.wine.name)).toEqual(['Barolo Cannubi', 'Chablis Les Clos', 'Mystery Rioja']);
      expect(row.glasses.map((g) => [g.letter, g.wine])).toEqual([['A', null], ['B', null], ['C', null]]);
      expect(keyedRows(row)).toEqual([]);
      expect(JSON.stringify(row)).not.toMatch(new RegExp(stored.wines.flatMap((w) => [String(w._id), w.pick]).join('|')));

      // Ben said no. His export says he was asked and declined, and nothing of the evening he is not at.
      const declined = { name: 'Friday flight', date: null, state: 'declined', invitedAt: expect.any(Date) };
      expect(tastingExportRow(stored, String(BEN))).toEqual(declined);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect(tastingExportRow(await Tasting.findById(id).lean(), String(BEN))).toEqual(declined);
      // The no is kept until the tasting closes. After that the tasting holds nothing of his, so his export has none of it.
      await api('POST', `/${id}/close`, HOST);
      expect(await Tasting.exists({ _id: id, $or: [{ 'tasters.user': BEN }, { keptOut: BEN }] })).toBeNull();
    });
  });

  describe('deleting', () => {
    afterAll(clearTastings);
    test('the host deletes a tasting and it is gone for everyone', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      const { guestKey } = await joinGuest(code, 'Carla');
      expect(await api('DELETE', `/${id}`, HOST)).toEqual({ status: 200, body: { deleted: true } });
      expect((await api('GET', `/${id}`, HOST)).status).toBe(404);
      expect((await guestApi('GET', `/${id}`, guestKey)).status).toBe(404);
    });
  });
});
