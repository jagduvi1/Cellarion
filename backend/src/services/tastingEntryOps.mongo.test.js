/**
 * What a taster writes in a tasting (services/tastingEntryOps), through both
 * routers against a REAL MongoDB: the scale a taster chooses, the refusals a
 * stale or early tap gets, and the two questions after the evening with what
 * they may change in a cellar.
 *
 * WHY THIS TEST EXISTS:
 * "Nothing in anyone's cellar changes without that member's own yes" is a
 * promise about real bottles in real cellars with real roles: an owner, an
 * editor of somebody else's cellar, a bottle that is gone. Only stored
 * bottles and cellars can show whose rating a "save my notes" touched.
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

const suite = tastingSuite('cellarion_contract_tastings_entries');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingEntryOps.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('what a taster writes (real MongoDB)', () => {
  const {
    oid, api, guestApi, HOST, ANNA, BEN, CARL, CHABLIS, newTasting, newBottle, openLink, joinGuest, beforeNextWrite, clearTastings,
  } = suite;

  let Tasting; let Bottle; let JournalEntry; let audit;

  beforeAll(async () => {
    await suite.start();
    ({ Tasting, Bottle, JournalEntry } = suite.models);
    audit = require('./audit');
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  afterEach(suite.tidy);
  afterEach(clearTastings);

  /** A cellar of `owner`'s that `editor` may change too, under a name of its own; returns its id. */
  const sharedCellar = async (owner, editor) => {
    const _id = oid();
    await mongoose.connection.collection('cellars').insertOne({
      _id, user: owner, name: `Shared ${_id}`, members: [{ user: editor, role: 'editor' }], deletedAt: null,
    });
    return _id;
  };
  const glassOf = async (id, as, letter) => (await api('GET', `/${id}`, as)).body.tasting.glasses.find((g) => g.letter === letter);

  describe('"save your notes" and the bottles of a flight', () => {
    test('a taster who may edit the host\'s cellar leaves the host\'s bottle as it is', async () => {
      const household = await sharedCellar(HOST, ANNA);
      const bottle = await newBottle({ cellar: household });
      const id = await newTasting({ mode: 'open', wines: [{ bottleId: String(bottle) }] });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, HOST, { score: 92 });
      await api('PUT', `/${id}/entries/A`, ANNA, { score: 85 });
      await api('POST', `/${id}/reveal`, HOST, { all: true });

      expect((await api('POST', `/${id}/notes`, HOST, { save: true })).body).toMatchObject({ saved: true, bottlesRated: 1 });
      expect(await Bottle.findById(bottle).lean()).toMatchObject({ rating: 92, ratingScale: '100' });
      // Anna may change that bottle by hand. Her yes was about her notes, not about the host's rating.
      const annas = await api('POST', `/${id}/notes`, ANNA, { save: true });
      expect(annas.body).toMatchObject({ saved: true, bottlesRated: 0 });
      expect(annas.body.journalEntries).toHaveLength(1);
      expect(await Bottle.findById(bottle).lean()).toMatchObject({ rating: 92, ratingScale: '100' });
      // "Mark it as drunk?" stays the question of the one who put the bottle in.
      expect((await glassOf(id, HOST, 'A')).askDrunk).toBe(true);
      expect((await glassOf(id, ANNA, 'A')).askDrunk).toBe(false);
    });

    test('a bottle that belongs to somebody else is not rated by the member who put it in the flight', async () => {
      const annasCellar = await sharedCellar(ANNA, HOST);
      const bottle = await newBottle({ user: ANNA, cellar: annasCellar });
      const id = await newTasting({ mode: 'open', wines: [{ bottleId: String(bottle) }] });
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, HOST, { score: 77 });
      await api('POST', `/${id}/reveal`, HOST, { all: true });

      expect((await api('POST', `/${id}/notes`, HOST, { save: true })).body).toMatchObject({ saved: true, bottlesRated: 0 });
      const stored = await Bottle.findById(bottle).lean();
      expect(stored.rating ?? null).toBeNull();
      // The host poured it and may change it: marking it as drunk is still theirs to answer.
      expect((await glassOf(id, HOST, 'A')).askDrunk).toBe(true);
    });

    test('a bottle the member owns but did not put in the flight is not rated by their yes', async () => {
      // Anna's bottle, in a cellar of hers the host may see: the host is the one who put it in the flight.
      const annasCellar = await sharedCellar(ANNA, HOST);
      const bottle = await newBottle({ user: ANNA, cellar: annasCellar });
      const id = await newTasting({ mode: 'open', wines: [{ bottleId: String(bottle) }] });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, ANNA, { score: 85 });
      await api('POST', `/${id}/reveal`, HOST, { all: true });

      const annas = await api('POST', `/${id}/notes`, ANNA, { save: true });
      expect(annas.body).toMatchObject({ saved: true, bottlesRated: 0 });
      expect(annas.body.journalEntries).toHaveLength(1);
      expect((await Bottle.findById(bottle).lean()).rating ?? null).toBeNull();
    });

    test('a flight longer than a journal entry holds becomes two entries', async () => {
      const wines = Array.from({ length: 21 }, (_, i) => ({ name: `Wine ${i + 1}` }));
      const id = (await api('POST', '', HOST, { name: 'The long evening', mode: 'open', wines })).body.tasting.id;
      const { glasses } = (await api('POST', `/${id}/start`, HOST)).body.tasting;
      for (const [i, glass] of glasses.entries()) await api('PUT', `/${id}/entries/${glass.letter}`, HOST, { score: 70 + i });
      await api('POST', `/${id}/reveal`, HOST, { all: true });

      const saved = await api('POST', `/${id}/notes`, HOST, { save: true });
      expect(saved.body).toMatchObject({ saved: true, bottlesRated: 0 });
      expect(saved.body.journalEntries).toHaveLength(2);
      const entries = await JournalEntry.find({ _id: { $in: saved.body.journalEntries } }).sort({ title: 1 }).lean();
      expect(entries.map((e) => [e.title, e.pairings.length, e.visibility])).toEqual([
        ['The long evening (1/2)', 20, 'private'], ['The long evening (2/2)', 1, 'private'],
      ]);
      expect(entries[1].pairings[0]).toMatchObject({ wineName: 'Wine 21', notes: '90/100' });
    });

    test('a member who only guessed is not asked, and a yes of theirs all the same writes nothing', async () => {
      const id = await newTasting({ mode: 'blind', guessFields: [{ field: 'vintage', points: 10 }] });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      await api('POST', `/${id}/start`, HOST);
      expect((await api('PUT', `/${id}/entries/A`, ANNA, { guess: { vintage: '2016' } })).status).toBe(200);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      const before = await JournalEntry.countDocuments({ user: ANNA });
      expect((await api('GET', `/${id}`, ANNA)).body.tasting.prompts).toEqual({ notes: false, notesSaved: false });
      expect((await api('POST', `/${id}/notes`, ANNA, { save: true })).body).toEqual({ saved: true, journalEntries: [], bottlesRated: 0 });
      expect(await JournalEntry.countDocuments({ user: ANNA })).toBe(before);
    });

    test('when the journal cannot be written, the question is asked again', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/A`, HOST, { score: 88 });
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      const before = await JournalEntry.countDocuments({ user: HOST });

      const away = jest.spyOn(JournalEntry, 'create').mockRejectedValueOnce(new Error('the journal is away'));
      expect((await api('POST', `/${id}/notes`, HOST, { save: true })).status).toBe(500);
      away.mockRestore();
      expect(await JournalEntry.countDocuments({ user: HOST })).toBe(before);
      expect((await api('GET', `/${id}`, HOST)).body.tasting.prompts).toEqual({ notes: true, notesSaved: false });

      expect((await api('POST', `/${id}/notes`, HOST, { save: true })).body).toMatchObject({ saved: true });
      expect(await JournalEntry.countDocuments({ user: HOST })).toBe(before + 1);
    });
  });

  describe('"mark it as drunk?"', () => {
    test('no leaves the bottle where it is and is not asked again; yes marks it drunk on the day of the tasting', async () => {
      const [kept, poured] = [await newBottle(), await newBottle()];
      // The evening was ten days ago; the answers come today.
      const evening = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
      const id = await newTasting({ mode: 'open', date: evening, wines: [{ bottleId: String(kept) }, { bottleId: String(poured) }] });
      await api('POST', `/${id}/start`, HOST);
      await api('PUT', `/${id}/entries/B`, HOST, { score: 91, note: 'at its best' });
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect((await glassOf(id, HOST, 'A')).askDrunk).toBe(true);

      expect((await api('POST', `/${id}/bottles/A`, HOST, { drunk: false })).body).toEqual({ drunk: false, bottleId: String(kept) });
      expect((await Bottle.findById(kept).lean()).status).toBe('active');
      expect((await glassOf(id, HOST, 'A')).askDrunk).toBe(false);
      expect((await Tasting.findById(id).lean()).wines[0].drunkAnsweredAt).toBeInstanceOf(Date);
      // A yes that comes after the no is not a second question.
      expect((await api('POST', `/${id}/bottles/A`, HOST, { drunk: true })).body).toMatchObject({ drunk: false, already: true });
      expect((await Bottle.findById(kept).lean()).status).toBe('active');

      expect((await api('POST', `/${id}/bottles/B`, HOST, { drunk: true })).body).toEqual({ drunk: true, bottleId: String(poured) });
      const drunk = await Bottle.findById(poured).lean();
      expect(drunk).toMatchObject({ status: 'drank', consumedRating: 91, consumedRatingScale: '100' });
      expect(drunk.consumedAt.toISOString()).toBe(evening);
      expect(audit.logAudit.mock.calls.filter((c) => c[1] === 'tasting.bottle_answer').map((c) => c[3])).toEqual([
        { via: 'rest', letter: 'A', drunk: false }, { via: 'rest', letter: 'B', drunk: true },
      ]);
    });

    test('a glass that is not the asker\'s bottle, not revealed yet, or whose bottle is gone, each says so', async () => {
      const bottle = await newBottle();
      const id = await newTasting({ mode: 'open', wines: [{ bottleId: String(bottle) }, { wineId: String(CHABLIS) }] });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      await api('POST', `/${id}/start`, HOST);
      const notYours = { status: 409, body: { code: 'tasting_not_your_bottle', error: 'That is not a bottle of yours to mark, or its wine is not revealed yet.' } };

      // Not revealed yet.
      expect(await api('POST', `/${id}/bottles/A`, HOST, { drunk: true })).toMatchObject(notYours);
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      // Somebody else's bottle, and a wine that came with no bottle.
      expect(await api('POST', `/${id}/bottles/A`, ANNA, { drunk: true })).toMatchObject(notYours);
      expect(await api('POST', `/${id}/bottles/B`, HOST, { drunk: true })).toMatchObject(notYours);
      // No such glass is another matter.
      expect(await api('POST', `/${id}/bottles/Q`, HOST, { drunk: true })).toMatchObject({ status: 404, body: { code: 'tasting_no_such_glass', letter: 'Q' } });
      expect((await Bottle.findById(bottle).lean()).status).toBe('active');

      // The bottle left the cellar since.
      await Bottle.deleteOne({ _id: bottle });
      expect(await api('POST', `/${id}/bottles/A`, HOST, { drunk: true })).toMatchObject({
        status: 409, body: { code: 'tasting_bottle_gone', error: 'That bottle is no longer in a cellar you can change.' },
      });
      expect((await Tasting.findById(id).lean()).wines[0].drunkAnsweredAt).toBeNull();
    });

    describe('answered once, whatever happens on the way', () => {
      /** One bottle of the host's, poured and revealed. */
      const poured = async (fields) => {
        const bottle = await newBottle(fields);
        const id = await newTasting({ mode: 'open', wines: [{ bottleId: String(bottle) }] });
        await api('POST', `/${id}/start`, HOST);
        await api('POST', `/${id}/reveal`, HOST, { all: true });
        return { id, bottle, yes: () => api('POST', `/${id}/bottles/A`, HOST, { drunk: true }) };
      };
      const written = (action) => audit.logAudit.mock.calls.filter((c) => c[1] === action).map((c) => c[3]);
      const statusOf = async (bottle) => (await Bottle.findById(bottle).lean()).status;

      test('two yeses in one moment mark the bottle once, and only one of them says that it did', async () => {
        const { bottle, yes } = await poured();
        const both = await Promise.all([yes(), yes()]);
        expect(both.map((res) => res.status)).toEqual([200, 200]);
        expect(both.map((res) => res.body).sort((a, b) => b.drunk - a.drunk)).toEqual([
          { drunk: true, bottleId: String(bottle) }, { drunk: false, bottleId: String(bottle), already: true },
        ]);
        expect(await statusOf(bottle)).toBe('drank');
        expect(written('bottle.consume')).toHaveLength(1);
        expect(written('tasting.bottle_answer')).toEqual([{ via: 'rest', letter: 'A', drunk: true }]);
      });

      test('a bottle that could not be marked is asked about again', async () => {
        const { id, bottle, yes } = await poured();
        const away = jest.spyOn(Bottle.prototype, 'save').mockRejectedValueOnce(new Error('the database is away'));
        expect((await yes()).status).toBe(500);
        away.mockRestore();
        expect([await statusOf(bottle), (await glassOf(id, HOST, 'A')).askDrunk]).toEqual(['active', true]);

        // On order it is not in the cellar yet: refused, and nothing is answered.
        await Bottle.updateOne({ _id: bottle }, { $set: { status: 'ordered' } });
        expect((await yes()).status).toBe(409);
        expect((await Tasting.findById(id).lean()).wines[0].drunkAnsweredAt).toBeNull();
        expect(written('tasting.bottle_answer')).toEqual([]);

        await Bottle.updateOne({ _id: bottle }, { $set: { status: 'active' } });
        expect((await yes()).body).toEqual({ drunk: true, bottleId: String(bottle) });
      });

      test('where the bottle was marked and what follows from it failed, the answer says that it was', async () => {
        const { bottle, yes } = await poured();
        const away = jest.spyOn(require('../models/Rack'), 'updateMany').mockRejectedValueOnce(new Error('the database is away'));
        expect(await yes()).toEqual({ status: 200, body: { drunk: true, bottleId: String(bottle) } });
        away.mockRestore();
        expect(await statusOf(bottle)).toBe('drank');
        expect(written('tasting.bottle_answer')).toEqual([{ via: 'rest', letter: 'A', drunk: true }]);
        expect(audit.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ bottle: String(bottle) }), expect.any(String));
        expect((await yes()).body).toEqual({ drunk: false, bottleId: String(bottle), already: true });
      });
    });
  });

  describe('each on their own scale', () => {
    test('a scale chosen before anything is scored is remembered, and the taster\'s own screens are told', async () => {
      const id = await newTasting({ mode: 'open', ownScale: true, scale: '100' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      await api('POST', `/${id}/start`, HOST);
      const { version } = (await api('GET', `/${id}`, ANNA)).body.tasting;

      // The scale alone.
      expect(await api('PUT', `/${id}/entries/A`, ANNA, { scale: '20' })).toMatchObject({ status: 200, body: { entry: null } });
      const told = await api('GET', `/${id}?v=${version}`, ANNA);
      expect(told.body.tasting.me.scale).toBe('20');
      // The scale with an empty score, as the scale picker sends it.
      expect(await api('PUT', `/${id}/entries/A`, ANNA, { scale: '5', score: null })).toMatchObject({ status: 200, body: { entry: null } });
      expect((await api('GET', `/${id}`, ANNA)).body.tasting.me.scale).toBe('5');
      expect((await Tasting.findById(id).lean()).entries).toEqual([]);
      // The next glass is scored on it without saying so again.
      expect((await api('PUT', `/${id}/entries/B`, ANNA, { score: 4.5 })).body.entry).toMatchObject({ score: 4.5, scale: '5' });

      // A scale chosen on a glass that has a score leaves that score as it was given.
      expect((await api('PUT', `/${id}/entries/B`, ANNA, { scale: '100' })).body.entry).toMatchObject({ score: 4.5, scale: '5' });
      expect((await api('GET', `/${id}`, ANNA)).body.tasting.me.scale).toBe('100');
      expect(audit.logAudit.mock.calls.filter((c) => c[1] === 'tasting.scale').map((c) => c[3].scale)).toEqual(['20', '5', '100']);

      expect((await api('PUT', `/${id}/entries/A`, ANNA, { scale: '7' })).status).toBe(400);
      expect((await api('PUT', `/${id}/entries/A`, ANNA, {})).status).toBe(400);
    });

    test('a scale chosen together with a note is remembered too, and the taster\'s own screens are told', async () => {
      const id = await newTasting({ mode: 'open', ownScale: true, scale: '100' });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      await api('POST', `/${id}/start`, HOST);
      // The first thing saved remembers the scale it was given on.
      expect((await api('PUT', `/${id}/entries/A`, ANNA, { note: 'tight' })).status).toBe(200);
      const { version } = (await api('GET', `/${id}`, ANNA)).body.tasting;

      // A note alone tells the others nothing; with a new scale the taster's own screens must read it.
      expect((await api('PUT', `/${id}/entries/A`, ANNA, { note: 'tight, closed' })).status).toBe(200);
      expect((await api('GET', `/${id}?v=${version}`, ANNA)).body).toMatchObject({ unchanged: true });
      expect((await api('PUT', `/${id}/entries/A`, ANNA, { note: 'tight, young', scale: '20' })).status).toBe(200);
      const told = await api('GET', `/${id}?v=${version}`, ANNA);
      expect(told.body.tasting.me.scale).toBe('20');
      expect(told.body.tasting.version).toBeGreaterThan(version);
    });

    test('where the tasting has one scale, a scale alone is nothing to save', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', `/${id}/start`, HOST);
      expect((await api('PUT', `/${id}/entries/A`, HOST, { scale: '100' })).status).toBe(400);
      expect((await api('PUT', `/${id}/entries/A`, HOST, { scale: '5' })).status).toBe(400);
    });
  });

  describe('two devices of one taster at the same glass in the same moment', () => {
    const SETTINGS = { mode: 'open', wines: [{ name: 'One' }, { name: 'Two' }], guessFields: ['grape'] };
    const NEBBIOLO = { grapes: [{ name: 'Nebbiolo' }] };
    const started = async (settings) => {
      const id = await newTasting({ ...SETTINGS, ...settings });
      await api('POST', '/join', ANNA, { code: await openLink(id) });
      await api('POST', `/${id}/start`, HOST);
      return id;
    };
    const save = (id, fields) => api('PUT', `/${id}/entries/A`, ANNA, fields);
    /** Her phone has read the entry; before it writes, her laptop saves the same glass. → what is stored then */
    const crossing = async (id, { standing, laptop, phone }) => {
      if (standing) await save(id, standing);
      const waylaid = beforeNextWrite('findOneAndUpdate', async () => { expect((await save(id, laptop)).status).toBe(200); });
      const answered = await save(id, phone);
      expect(waylaid.used).toBe(true);
      expect(answered.status).toBe(200);
      const entries = (await Tasting.findById(id).lean()).entries.map(({ score, note, guess }) => ({ score, note, grapes: (guess?.grapes || []).map((g) => g.name) }));
      // The phone is told what is stored, the laptop's part of it too.
      const { entry } = answered.body;
      expect(entry && { score: entry.score, note: entry.note }).toEqual(entries.length ? { score: entries[0].score, note: entries[0].note } : null);
      return entries;
    };

    test.each([
      ['a note, while a score is put right and a guess made', { standing: { score: 80 }, laptop: { score: 95, guess: NEBBIOLO }, phone: { note: 'tar' } }, { score: 95, note: 'tar', grapes: ['Nebbiolo'] }],
      ['a score, while the note is written', { standing: { score: 80, guess: NEBBIOLO }, laptop: { note: 'tar' }, phone: { score: 95 } }, { score: 95, note: 'tar', grapes: ['Nebbiolo'] }],
      ['the first note, while the first score is given', { laptop: { score: 95 }, phone: { note: 'tar' } }, { score: 95, note: 'tar', grapes: [] }],
      ['a score, while the note is taken away', { standing: { note: 'tar' }, laptop: { note: '' }, phone: { score: 95 } }, { score: 95, note: '', grapes: [] }],
      ['a note taken away, while the first score is given', { standing: { note: 'tar' }, laptop: { score: 95 }, phone: { note: '' } }, { score: 95, note: '', grapes: [] }],
    ])('%s: both are kept, and nothing older is put back', async (_, saves, expected) => {
      expect(await crossing(await started(), saves)).toEqual([expected]);
    });

    test('one takes the score away and the other the note: nothing is left of the entry, so the host can take the wine out', async () => {
      const id = await started();
      expect(await crossing(id, { standing: { score: 80, note: 'tar' }, laptop: { score: null }, phone: { note: '' } })).toEqual([]);
      const wine = (await Tasting.findById(id).lean()).wines.find((w) => w.letter === 'A');
      expect((await api('DELETE', `/${id}/wines/${wine._id}`, HOST)).status).toBe(200);
    });

    test('one takes the score away and the other the guess: the others are told that she is not done', async () => {
      const id = await started();
      await save(id, { score: 80, note: 'tar', guess: NEBBIOLO });
      const { version } = (await api('GET', `/${id}`, HOST)).body.tasting;
      expect(await crossing(id, { laptop: { score: null }, phone: { guess: null } })).toEqual([{ score: null, note: 'tar', grapes: [] }]);
      const { tasting } = (await api('GET', `/${id}?v=${version}`, HOST)).body;
      expect(tasting.glasses.find((g) => g.letter === 'A').scoredBy).toEqual([]);
    });

    test('a scale chosen on the one is not put back by a note from the other; of two that are chosen the later counts', async () => {
      const id = await started({ ownScale: true, scale: '100', guessFields: [] });
      const scale = async () => (await api('GET', `/${id}`, ANNA)).body.tasting.me.scale;
      // Clearing a glass with nothing in it is no choice of a scale.
      expect((await save(id, { note: '' })).status).toBe(200);
      expect((await Tasting.findById(id).lean()).tasters.map((t) => t.scale)).toEqual([null, null]);
      expect(await crossing(id, { laptop: { scale: '20' }, phone: { note: 'tar' } })).toEqual([{ score: null, note: 'tar', grapes: [] }]);
      expect(await scale()).toBe('20');
      await crossing(id, { laptop: { scale: '5' }, phone: { note: 'tar, roses', scale: '100' } });
      expect(await scale()).toBe('100');
    });

    test('two saves inside one millisecond are two saves', async () => {
      const id = await started();
      await save(id, { score: 80 });
      const at = Date.now();
      const clock = jest.spyOn(Date, 'now').mockReturnValue(at);
      try {
        expect(await crossing(id, { standing: { score: 81 }, laptop: { score: 95 }, phone: { note: 'tar' } })).toEqual([{ score: 95, note: 'tar', grapes: [] }]);
      } finally {
        clock.mockRestore();
      }
    });
  });

  describe('a tap that comes too early', () => {
    test('an invited member who scores, or saves notes, before accepting is told to accept first', async () => {
      const id = await newTasting({ mode: 'open' });
      await api('POST', `/${id}/invitations`, HOST, { userIds: [String(BEN), String(CARL)] });
      await api('POST', `/${id}/start`, HOST);
      const acceptFirst = { status: 409, body: { code: 'tasting_not_joined', error: 'Accept the invitation first.' } };
      for (const user of [BEN, CARL]) expect(await api('PUT', `/${id}/entries/A`, user, { score: 90 })).toMatchObject(acceptFirst);
      // Ben does, while the wines are still to be tasted; Carl never does.
      await api('POST', `/${id}/respond`, BEN, { accept: true });
      await api('POST', `/${id}/reveal`, HOST, { all: true });
      expect(await api('POST', `/${id}/notes`, CARL, { save: true })).toMatchObject(acceptFirst);
      expect((await Tasting.findById(id).lean()).entries).toEqual([]);
      expect((await api('POST', `/${id}/notes`, BEN, { save: false })).body).toMatchObject({ saved: false });
    });
  });

  describe('a body that is not what it should be', () => {
    test('a value that cannot be turned into text is refused like any wrong value, for a member and for a guest', async () => {
      const id = await newTasting({ mode: 'open', guessFields: ['grape', 'country', 'vintage', 'price'], currency: 'SEK' });
      const { guestKey } = await joinGuest(await openLink(id), 'Carla');
      await api('POST', `/${id}/start`, HOST);
      // JSON can carry an object whose toString is not a function: String() of it throws.
      const broken = { toString: 1 };
      const send = [(body) => api('PUT', `/${id}/entries/A`, HOST, body), (body) => guestApi('PUT', `/${id}/entries/A`, guestKey, body)];
      for (const put of send) {
        expect(await put({ score: broken })).toMatchObject({ status: 400, body: { code: 'tasting_score_invalid' } });
        expect(await put({ score: [90] })).toMatchObject({ status: 400, body: { code: 'tasting_score_invalid' } });
        for (const guess of [{ vintage: broken }, { price: broken }, { price: [20] }, { country: { id: broken } }, { grapes: [{ id: broken }] }, { wine: broken }]) {
          expect([guess, (await put({ guess })).status]).toEqual([guess, 400]);
        }
      }
      expect((await Tasting.findById(id).lean()).entries).toEqual([]);
      // What a screen does send still lands.
      expect((await guestApi('PUT', `/${id}/entries/A`, guestKey, { score: '88', guess: { vintage: 2016, price: '120' } })).body.entry)
        .toMatchObject({ score: 88, guess: { vintage: '2016', price: 120 } });
    });
  });
});
