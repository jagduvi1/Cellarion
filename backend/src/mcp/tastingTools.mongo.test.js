/**
 * What the tasting tools leave in a member's activity trail (mcp/tastingTrail),
 * and a create_tasting that is sent twice, through the server's own wrapper
 * against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A row in the trail is what a member is told their assistant did. Whether a
 * call changed anything only the services know, from what was stored before, and
 * from which of two calls in one moment got there first; and
 * a key claimed by one call and completed by it is two writes on a unique
 * index. Neither shows with the services or the ledger mocked
 * (tastingTools.trail.test.js covers the words).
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
jest.mock('../services/tastingNotify', () => jest.requireActual('../routes/tastings.mongo.fixtures')
  .notifyThatCanBeAwaited(jest.requireActual('../services/tastingNotify')));
// How many writes a member has in a quarter of an hour is not what is asked here.
jest.mock('./mutationBudget', () => ({ ...jest.requireActual('./mutationBudget'), takeMutationSlot: () => true }));

const mongoose = require('mongoose');
const { tastingSuite } = require('../routes/tastings.mongo.fixtures');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_mcp');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('mcp/tastingTools.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('the tasting tools and the ledger (real MongoDB)', () => {
  const { api, call, HOST, ANNA, BOTTLE, newTasting, newBottle, openLink, beforeNextWrite, clearTastings } = suite;
  let McpActionLog; let Tasting; let allTools; let budgetedHandler;

  beforeAll(async () => {
    // The server brings every tool along, and with them every model there is:
    // the few indexes these cases go by are made below and by the suite.
    mongoose.set('autoIndex', false);
    await suite.start();
    ({ Tasting } = suite.models);
    McpActionLog = require('../models/McpActionLog');
    // One row for a member's key is what its unique index says.
    await McpActionLog.syncIndexes();
    require('./tools/tastings');
    ({ allTools } = require('./registry'));
    ({ budgetedHandler } = require('./server'));
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  beforeEach(() => McpActionLog.deleteMany({}));
  afterEach(suite.tidy);
  afterEach(clearTastings);

  /** One call of a tool, as the server runs it for this member. */
  const send = async (user, name, args) => {
    const member = { id: String(user), roles: ['user'] };
    const ctx = { user: member, req: { user: member, headers: {} }, scopes: ['read', 'write', 'consume'] };
    const sent = await budgetedHandler(allTools().find((t) => t.name === name), ctx, { calls: 0 })(args);
    return JSON.parse(sent.content[0].text);
  };
  const rows = () => McpActionLog.find({}).sort({ createdAt: 1, _id: 1 }).lean();
  /** What a call that went well was written down as, or null where it left no row. */
  const wrote = async (user, name, args) => {
    await McpActionLog.deleteMany({});
    const { error } = await send(user, name, args);
    if (error) throw new Error(`${name} was refused: ${error.message}`);
    const left = await rows();
    if (left.length > 1) throw new Error(`${name} left ${left.length} rows`);
    return left.length ? left[0].detail.did.join(', ') : null;
  };
  const viewed = async (id, as = HOST) => (await api('GET', `/${id}`, as)).body.tasting;

  describe('the trail tells what became another, and nothing else', () => {
    test('a setting that is what it was leaves no row; one that is cleared, or that another brings along, is a change', async () => {
      const id = await newTasting();
      const set = (settings) => wrote(HOST, 'update_tasting', { tasting_id: id, ...settings });
      expect(await set({ name: 'Friday flight', place: null, guess_fields: [], show_prices: false, date: null })).toBeNull();
      expect(await set({ name: 'Friday flight', place: 'Storgatan 5' })).toBe('settings changed (place)');
      expect(await set({ date: '2027-01-15T19:00:00+01:00' })).toBe('settings changed (date)');
      expect(await set({ date: '2027-01-15T18:00:00Z' })).toBeNull();
      expect(await set({ guess_fields: [{ field: 'grape' }] })).toBe('settings changed (guessFields)');
      expect(await set({ guess_fields: [{ field: 'grape' }] })).toBeNull();
      expect(await set({ place: null })).toBe('settings changed (place)');
      expect(await set({ show_prices: true })).toBe('settings changed (showPrices, currency)');

      const answer = await send(HOST, 'update_tasting', { tasting_id: id, name: 'Friday flight' });
      expect(answer.data.applied).toEqual({ settings: [] });
    });

    test('a join link opened, shut or replaced is a row; opening an open one or shutting a shut one is not', async () => {
      const id = await newTasting();
      const link = (what) => wrote(HOST, 'update_tasting', { tasting_id: id, join_link: what, confirm: true });
      expect(await link('closed')).toBeNull();
      // There was none to replace.
      expect(await link('reset')).toBe('join link opened');
      expect(await link('open')).toBeNull();
      expect(await link('reset')).toBe('join link replaced');
      expect(await link('closed')).toBe('join link closed');
      expect(await link('closed')).toBeNull();
      expect(await link('open')).toBe('join link opened');
      expect((await send(HOST, 'update_tasting', { tasting_id: id, join_link: 'open' })).data.applied).toEqual({ join_link: 'unchanged' });
    });

    test('a published page is taken down only after a yes: without it the call is refused, the link still works and no row is left', async () => {
      const id = await newTasting();
      await api('POST', `/${id}/start`, HOST);
      await api('POST', `/${id}/close`, HOST);
      const { data } = await send(HOST, 'publish_tasting_writeup', { tasting_id: id, text: 'C was the surprise.', publish: true, confirm: true });
      const page = async () => (await call('GET', `/api/tasting-writeups/${data.writeup.url.split('/').pop()}`)).status;
      await McpActionLog.deleteMany({});
      for (const args of [{}, { text: 'C was the surprise.', edited_at: data.writeup.edited_at }]) {
        const { error } = await send(HOST, 'publish_tasting_writeup', { tasting_id: id, publish: false, ...args });
        expect(error).toMatchObject({ code: 'invalid_input', message: expect.stringMatching(/ends its link for good.*needs confirm:true.*Nothing was changed/) });
        expect([await page(), await rows()]).toEqual([200, []]);
      }
      expect(await wrote(HOST, 'publish_tasting_writeup', { tasting_id: id, publish: false, confirm: true })).toBe('write-up taken down');
      expect(await page()).toBe(404);
    });

    test('an invitation is accepted once, and a member who is in it does not join again', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      await send(HOST, 'update_tasting', { tasting_id: id, invite_usernames: ['user1'] });
      expect(await wrote(ANNA, 'respond_to_tasting', { tasting_id: id, action: 'accept' })).toBe('invitation accepted');
      expect(await wrote(ANNA, 'respond_to_tasting', { tasting_id: id, action: 'accept' })).toBeNull();
      expect(await wrote(ANNA, 'respond_to_tasting', { join_code: code })).toBeNull();
      expect((await send(ANNA, 'respond_to_tasting', { join_code: code })).summary).toBe('The user had joined "Friday flight" already');
      expect(await wrote(HOST, 'update_tasting', { tasting_id: id, invite_usernames: ['user1'] })).toBeNull();

      await send(ANNA, 'respond_to_tasting', { tasting_id: id, action: 'leave', confirm: true });
      expect(await wrote(ANNA, 'respond_to_tasting', { join_code: code })).toBe('joined by its link');
      expect((await rows())[0].detail.tastingId).toBe(id);
    });

    test('the helper, the order and what a wine is: again the same is no change, and what is cleared reads as cleared', async () => {
      const id = await newTasting();
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      const host = (args) => wrote(HOST, 'update_tasting', { tasting_id: id, ...args });
      const { tasters, flight } = await viewed(id);
      const anna = tasters.find((t) => t.name === 'Anna').id;
      expect(await host({ helper_taster_id: null })).toBeNull();
      expect(await host({ helper_taster_id: anna })).toBe('helper set');
      expect(await host({ helper_taster_id: anna })).toBeNull();
      expect(await host({ helper_taster_id: null })).toBe('helper cleared');

      const order = flight.map((row) => ({ wine_entry_id: row.id }));
      expect(await host({ order })).toBeNull();
      expect(await host({ order: [{ ...order[0], flight: 2 }, order[1], order[2]] })).toBe('order of the wines set');
      expect(await host({ order: [order[2], order[1], order[0]] })).toBe('order of the wines set');

      const typed = flight[2].id;
      const facts = { country: 'Italy', region: 'Piedmont', grapes: ['Nebbiolo', 'Bovale'], vintage: 2016, price: 300 };
      expect(await host({ answers: [{ wine_entry_id: typed, ...facts }] })).toBe('answers set for 1 wine(s)');
      expect(await host({ answers: [{ wine_entry_id: typed, ...facts }] })).toBeNull();
      expect(await host({ answers: [{ wine_entry_id: typed, region: null, grapes: [] }, { wine_entry_id: flight[0].id, producer: 'Brovia' }] }))
        .toBe('answers cleared for 1 wine(s)');
      expect(await host({ answers: [{ wine_entry_id: typed, region: null }] })).toBeNull();
      // The same number in another currency is another price.
      await host({ currency: 'EUR' });
      expect(await host({ answers: [{ wine_entry_id: typed, price: 300 }] })).toBeNull();
      await host({ currency: 'SEK' });
      expect(await host({ answers: [{ wine_entry_id: typed, price: 300 }] })).toBe('answers set for 1 wine(s)');
    });

    test('what a taster says of their own bottle is a row where it says something new', async () => {
      const id = await newTasting({ bring: true, mode: 'blind' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      const bring = (args) => wrote(ANNA, 'bring_wine', { tasting_id: id, ...args });
      expect(await bring({ add: [{ name: 'Mystery Syrah' }] })).toBe('1 of your bottles added');
      const mine = (await viewed(id, ANNA)).myWines[0].id;
      expect(await bring({ answers: [{ wine_entry_id: mine, country: 'France' }] })).toBe('answers set for 1 of your bottles');
      expect(await bring({ answers: [{ wine_entry_id: mine, country: 'France' }] })).toBeNull();
      expect(await bring({ answers: [{ wine_entry_id: mine, country: null }] })).toBe('answers cleared for 1 of your bottles');
    });

    test('a score, a note, a guess and a scale: saved, cleared, or as they were', async () => {
      const id = await newTasting({ ownScale: true, guessFields: [{ field: 'country' }, { field: 'grape' }, { field: 'region' }] });
      await api('POST', `/${id}/start`, HOST);
      const enter = (fields) => wrote(HOST, 'score_wine', { tasting_id: id, letter: 'a', ...fields });
      expect(await enter({ note: '' })).toBeNull();
      expect(await enter({ score: null, guess: null })).toBeNull();
      expect((await send(HOST, 'score_wine', { tasting_id: id, letter: 'A', note: '' })).summary).toBe('Nothing is entered for that glass');
      expect(await enter({ score: 90, note: 'tar' })).toBe('wine A, score and note saved');
      expect(await enter({ score: 90, note: ' tar ' })).toBeNull();
      expect(await enter({ score: 90, note: 'tar and roses' })).toBe('wine A, note saved');
      const guess = { country: 'Italy', region: 'Piedmont', grapes: ['Spanna', 'Bovale'] };
      expect(await enter({ guess })).toBe('wine A, guess saved');
      expect(await enter({ guess })).toBeNull();
      expect(await enter({ score: 85, note: null })).toBe('wine A, score saved, note cleared');
      // The glass keeps its 85 out of 100: the scale is for the ones that follow.
      expect(await enter({ scale: '20' })).toBe('scale chosen for your scores');
      expect(await enter({ scale: '20' })).toBeNull();
      expect((await viewed(id)).glasses.find((g) => g.letter === 'A').my).toMatchObject({ score: 85, scale: '100' });
      expect(await enter({ score: 17, scale: '20' })).toBe('wine A, score saved');
      expect(await enter({ score: 4.5, scale: '5' })).toBe('wine A, score saved, scale chosen for your scores');
      expect(await enter({ score: null, guess: null })).toBe('wine A, score and guess cleared');
      expect(await enter({ score: null })).toBeNull();
    });

    test('a ranking that was given before, and one cleared where there was none, leave no row', async () => {
      const id = await newTasting({ method: 'rank' });
      await api('POST', `/${id}/start`, HOST);
      const rank = (order) => wrote(HOST, 'rank_wines', { tasting_id: id, flight: 1, order });
      expect(await rank([])).toBeNull();
      expect(await rank(['C', 'A', 'B'])).toBe('ranking of flight 1 saved');
      expect(await rank(['C', 'A', 'B'])).toBeNull();
      expect(await rank(['A', 'C', 'B'])).toBe('ranking of flight 1 saved');
      expect(await rank([])).toBe('ranking of flight 1 cleared');
    });

    test('taking out the last hidden wine says that it revealed the tasting', async () => {
      const id = await newTasting();
      await api('POST', `/${id}/start`, HOST);
      await api('POST', `/${id}/reveal`, HOST, { letters: ['A', 'B'] });
      const { flight, glasses } = await viewed(id);
      const last = flight.find((row) => row.letter === glasses.find((g) => !g.revealed).letter).id;
      expect(await wrote(HOST, 'update_tasting', { tasting_id: id, remove_wine_entry_ids: [last], confirm: true }))
        .toBe('1 wine(s) taken out, which revealed the tasting');
    });

    test('a yes for a bottle that has gone from the cellar, and one to saving notes nobody wrote, claim nothing', async () => {
      const [drunk, given, poured] = [await newBottle({ status: 'drank' }), await newBottle({ status: 'gifted' }), await newBottle()];
      const id = await newTasting({ mode: 'open', wines: [drunk, given, poured, BOTTLE].map((bottle) => ({ bottleId: String(bottle) })) });
      await api('POST', `/${id}/start`, HOST);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      const answered = await send(HOST, 'save_tasting_notes', {
        tasting_id: id, save: true, bottles: [['A', true], ['B', true], ['C', true], ['D', false]].map(([letter, yes]) => ({ letter, drunk: yes })),
      });
      expect(answered.data.notes).toEqual({ saved: true, journal_entries: 0, bottles_rated: 0 });
      expect(answered.data.bottles).toEqual([
        { letter: 'A', marked_drunk: false, bottle_id: String(drunk), already_gone: true },
        { letter: 'B', marked_drunk: false, bottle_id: String(given), already_gone: true },
        { letter: 'C', marked_drunk: true, bottle_id: String(poured) },
        { letter: 'D', marked_drunk: false, bottle_id: String(BOTTLE) },
      ]);
      const left = await rows();
      expect(left.map((row) => row.detail.did)).toEqual([[
        'the question about your notes answered, with nothing to save', '1 of your bottles marked as drunk',
        '2 of your bottles not marked as drunk, already gone from your cellar', '1 of your bottles not marked as drunk, as you answered',
      ]]);
      const statuses = await mongoose.connection.collection('bottles').find({ _id: { $in: [drunk, given, poured, BOTTLE] } }).sort({ _id: 1 }).toArray();
      expect(Object.fromEntries(statuses.map((b) => [String(b._id), b.status])))
        .toEqual({ [drunk]: 'drank', [given]: 'gifted', [poured]: 'drank', [BOTTLE]: 'active' });
    });

    test('a call sent twice in one moment changed it once: a seat taken by a link, a bottle marked as drunk, a link opened', async () => {
      const twice = async (user, name, args) => {
        await McpActionLog.deleteMany({});
        const both = await Promise.all([send(user, name, args), send(user, name, args)]);
        expect(both.map((sent) => sent.error)).toEqual([undefined, undefined]);
        return (await rows()).map((row) => row.detail.did.join(', '));
      };
      const bottle = await newBottle();
      const id = await newTasting({ mode: 'open', wines: [{ bottleId: String(bottle) }] });
      expect(await twice(HOST, 'update_tasting', { tasting_id: id, join_link: 'open' })).toEqual(['join link opened']);
      expect(await twice(ANNA, 'respond_to_tasting', { join_code: (await viewed(id)).join.code })).toEqual(['joined by its link']);
      await api('POST', `/${id}/start`, HOST);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect(await twice(HOST, 'save_tasting_notes', { tasting_id: id, bottles: [{ letter: 'A', drunk: true }] })).toEqual(['1 of your bottles marked as drunk']);
    });

    test('a seat found taken by the first of two joins is no second join, also where the second had read the list before', async () => {
      const id = await newTasting();
      const code = await openLink(id);
      let first;
      const waylaid = beforeNextWrite('findOneAndUpdate', async () => { first = await send(ANNA, 'respond_to_tasting', { join_code: code }); });
      expect((await send(ANNA, 'respond_to_tasting', { join_code: code })).summary).toBe('The user had joined "Friday flight" already');
      expect(waylaid.used).toBe(true);
      expect(first.summary).toBe('Joined "Friday flight"');
      expect((await rows()).map((row) => row.detail.did)).toEqual([['joined by its link']]);
    });

    test('a closing that failed, or never landed, is no row that says "closed": the tasting runs on, with none of its figures frozen', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', `/${id}/start`, HOST);
      await McpActionLog.deleteMany({});
      const closing = { tasting_id: id, close: true, confirm: true };
      const real = Tasting.findOneAndUpdate;
      const closes = (update) => Array.isArray(update) && update.some((stage) => stage.$set && 'headToHead' in stage.$set);
      let hit = 0;
      /** The write that closes ends like this; every other one is sent. */
      const closingEnds = (how) => jest.spyOn(Tasting, 'findOneAndUpdate').mockImplementation((...args) => {
        if (!closes(args[1])) return real.apply(Tasting, args);
        hit++;
        return how();
      });
      const away = closingEnds(() => { throw new Error('the database is away'); });
      await expect(send(HOST, 'update_tasting', closing)).rejects.toThrow('the database is away');
      away.mockRestore();
      expect(hit).toBe(1);
      // Each time something else had moved, as often as it is tried.
      const missed = closingEnds(() => ({ lean: async () => null }));
      expect((await send(HOST, 'update_tasting', closing)).error.code).toBe('conflict');
      missed.mockRestore();
      expect(hit).toBeGreaterThan(2);
      expect(await rows()).toEqual([]);
      const left = await Tasting.findById(id).lean();
      expect([left.status, left.headToHead, left.wines.map((wine) => wine.result)]).toEqual(['running', null, [null, null, null]]);

      expect(await wrote(HOST, 'update_tasting', closing)).toBe('closed');
      expect((await viewed(id)).status).toBe('closed');
    });
  });

  describe('create_tasting with an idempotency_key', () => {
    const CALL = { name: 'Two at once', place: 'Storgatan 5', show_prices: true, currency: 'SEK', wines: [{ bottle_id: String(BOTTLE) }], idempotency_key: 'k1' };
    const stored = () => Tasting.find({ host: HOST }).lean();

    test('sent twice at once and once more there is one tasting, and the ledger keeps its id and the line, not the answer', async () => {
      const both = await Promise.all([send(HOST, 'create_tasting', CALL), send(HOST, 'create_tasting', CALL)]);
      expect(both.filter((sent) => sent.data)).toHaveLength(1);
      expect(both.find((sent) => sent.error).error.code).toBe('busy');
      const { data } = both.find((sent) => sent.data);
      expect(data).toMatchObject({ place: 'Storgatan 5', host: 'Hanna Host', flight: [{ answer: { price: 600 } }] });

      expect((await send(HOST, 'create_tasting', CALL)).data.tasting_id).toBe(data.tasting_id);
      expect(await stored()).toHaveLength(1);
      const [row, ...more] = await rows();
      expect(more).toEqual([]);
      expect(row).toMatchObject({ idempotencyKey: 'k1', pending: false, detail: { tastingId: data.tasting_id, did: ['created'] } });
      expect(row.result).toEqual({ summary: 'Tasting "Two at once": created', data: { tasting_id: data.tasting_id } });
      // The price as a word of its own: three digits like it stand in an id now and then.
      expect(JSON.stringify(row)).not.toMatch(/Storgatan|Hanna|\b600\b|Barolo/);
    });

    test('the retry answers with the tasting as it is now', async () => {
      const { data: { tasting_id: id } } = await send(HOST, 'create_tasting', CALL);
      await send(HOST, 'update_tasting', { tasting_id: id, name: 'Moved to Saturday', place: null, start: true, confirm: true });
      const again = await send(HOST, 'create_tasting', CALL);
      expect(again.summary).toBe('"Moved to Saturday" was created before with this key, and no second one now — running, 1 wine(s)');
      expect(again.data).toEqual((await send(HOST, 'get_tasting', { tasting_id: id })).data);
      expect(await stored()).toHaveLength(1);
    });

    test('one deleted since is said to be, and none is made in its place however often the call comes', async () => {
      const { data: { tasting_id: id } } = await send(HOST, 'create_tasting', CALL);
      await send(HOST, 'update_tasting', { tasting_id: id, delete: true, confirm: true });
      for (let attempt = 0; attempt < 2; attempt++) {
        expect((await send(HOST, 'create_tasting', CALL)).error).toMatchObject({ code: 'not_found', message: expect.stringMatching(/deleted since, and no new one was created/) });
      }
      expect(await stored()).toEqual([]);
      expect((await send(HOST, 'create_tasting', { ...CALL, idempotency_key: 'k2' })).data.name).toBe('Two at once');
    });

    test('where it was created and could not be read back, the retry finds that one', async () => {
      const User = require('../models/User');
      const away = jest.spyOn(User, 'find').mockImplementationOnce(() => { throw new Error('the database is away'); });
      await expect(send(HOST, 'create_tasting', CALL)).rejects.toThrow('the database is away');
      away.mockRestore();
      const [made, ...more] = await stored();
      expect(more).toEqual([]);
      expect(await rows()).toMatchObject([{ idempotencyKey: 'k1', pending: false, detail: { tastingId: String(made._id) }, result: { summary: 'Tasting: created' } }]);

      expect((await send(HOST, 'create_tasting', CALL)).data).toMatchObject({ tasting_id: String(made._id), name: 'Two at once' });
      expect(await stored()).toHaveLength(1);
    });

    test('a call that was refused keeps nothing: its key is free for the corrected one', async () => {
      const refused = await send(HOST, 'create_tasting', { ...CALL, mode: 'double_blind', key_holder: 'host' });
      expect(refused.error.code).toBe('invalid_input');
      expect(await rows()).toEqual([]);
      expect((await send(HOST, 'create_tasting', CALL)).summary).toBe('Created "Two at once" with 1 wine(s)');
    });
  });
});
