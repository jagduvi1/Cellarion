/**
 * Wine texts that still need a translation, and the two that write them: the
 * curation tools (list_texts_to_translate, save_text_translations) and this
 * install's own AI (services/wineTextJob). REAL MongoDB, a stand-in for the AI.
 *
 * WHY THIS TEST EXISTS:
 * Both work through a list that has to be right on two counts. A text that is
 * missing from it stays in English and nobody notices. A translation kept for a
 * text that has changed, or that is no translation, is shown to members as if it
 * were one. And on cellarion.app the server must never call an AI for it.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_wine_text_queue`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'wine-text-queue-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'queue-meili-key-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';

const mockAi = jest.fn();
jest.mock('./labelScan', () => ({ callClaudeJson: (...args) => mockAi(...args), getClient: (feature) => ({ feature }) }));
jest.mock('./aiProvider', () => ({ ...jest.requireActual('./aiProvider'), assertConfigured: jest.fn() }));

const mongoose = require('mongoose');

jest.setTimeout(60000);
const DB = '/cellarion_contract_wine_text_queue';
const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = DB; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/wineTextQueue.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

const HELD = 'A held note.';
const NOTES = { a: 'Dark fruit and cedar.', b: 'Crisp and saline.', other: 'Nobody has this one.' };
const WINDOWS = { a15: 'Ready from 2024, best around 2030.', a16: 'A lighter year.', b20: 'Drink it young.' };

describeWithMongo('wine texts to translate (real MongoDB)', () => {
  let queue; let job; let wineTexts; let aiConfig; let aiProvider; let tools; let Models; let wines; let WineTextTranslation;
  const short = (texts) => texts.map(({ wineId, kind, vintage, english }) => [Object.keys(wines).find((k) => String(wines[k]._id) === wineId), kind, vintage, english]);
  const settled = async () => { for (let i = 0; i < 200 && ['running', 'stopping'].includes(job.getStatus().status); i++) await new Promise((r) => { setTimeout(r, 25); }); return job.getStatus(); };
  /** The AI answers every text of its prompt with `[xx] <English>`. */
  const translating = ({ prompt }) => {
    const texts = JSON.parse(prompt.slice(prompt.lastIndexOf('\n{') + 1));
    return { data: Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, `[xx] ${v}`])) };
  };
  const call = async (name, args, roles = ['somm']) => {
    const res = await tools.find((tool) => tool.name === name).handler(args, { user: { id: String(new mongoose.Types.ObjectId()), roles }, scopes: ['read', 'write'], req: { user: { id: null } } });
    return { ...JSON.parse(res.content[0].text), isError: !!res.isError };
  };

  beforeAll(async () => {
    expect(new URL(URI).pathname).toBe(DB);
    await mongoose.connect(URI);
    await mongoose.connection.dropDatabase();
    Models = Object.fromEntries(['User', 'Country', 'Cellar', 'Bottle', 'WineDefinition', 'WineVintageProfile', 'WineTextTranslation'].map((name) => [name, require(`../models/${name}`)]));
    ({ WineTextTranslation } = Models);
    await Promise.all(Object.values(Models).map((M) => M.syncIndexes()));
    queue = require('./wineTextQueue'); job = require('./wineTextJob'); wineTexts = require('./wineTexts');
    aiConfig = require('../config/aiConfig'); aiProvider = require('./aiProvider');
    require('../mcp/tools/somm/wineTexts');
    tools = require('../mcp/registry').allTools();
    const { User, Country, Cellar, Bottle, WineDefinition, WineVintageProfile } = Models;
    const person = (username, language, extra = {}) => User.create({ username, email: `${username}@queue.test`, password: 'Queue-pass-1234!', preferences: { language }, ...extra });
    const [french, canadian, german, demo, english] = await Promise.all([person('claire', 'fr'), person('luc', 'fr-CA'), person('jonas', 'de'), person('demo1', 'fr', { isDemo: true }), person('ann', 'en')]);
    const country = await Country.create({ name: 'France', normalizedName: 'france', createdBy: english._id });
    const wine = (key, aiProfile, extra = {}) => WineDefinition.create({ name: `Cuvée ${key}`, producer: `Domaine ${key}`, type: 'red', country: country._id, normalizedKey: `domaine ${key}|cuvee ${key}|`, createdBy: english._id, aiProfile, ...extra });
    wines = {
      a: await wine('a', { description: NOTES.a, source: 'curator' }), b: await wine('b', { description: NOTES.b, source: 'curator' }),
      held: await wine('held', { description: HELD, heldAt: new Date() }), bare: await wine('bare', {}), other: await wine('other', { description: NOTES.other }),
      cider: await wine('cider', { description: 'Not a wine.' }, { nonWine: true }),
    };
    const windowOf = (w, vintage, sommNotes, status = 'reviewed') => WineVintageProfile.create({ wineDefinition: w._id, vintage, status, sommNotes });
    await windowOf(wines.a, '2015', WINDOWS.a15); await windowOf(wines.a, '2016', WINDOWS.a16); await windowOf(wines.b, '2020', WINDOWS.b20);
    await windowOf(wines.b, '2021', 'Not ready to be read.', 'pending'); await windowOf(wines.held, '2019', 'From the shared registry (cellarion.app)'); await windowOf(wines.bare, '2018', '');
    const cellarOf = (user, name, extra = {}) => Cellar.create({ name, user: user._id, ...extra });
    const bottle = (cellar, w, vintage, status = 'active') => Bottle.create({ user: cellar.user, cellar: cellar._id, wineDefinition: w._id, vintage, status });
    const claires = await cellarOf(french, 'Cave'); const jonass = await cellarOf(german, 'Keller', { members: [{ user: canadian._id, role: 'viewer' }] });
    const gone = await cellarOf(french, 'Gone', { deletedAt: new Date() }); const demos = await cellarOf(demo, 'Demo'); const anns = await cellarOf(english, 'Home');
    await bottle(claires, wines.a, '2015'); await bottle(claires, wines.held, '2019'); await bottle(claires, wines.b, '2021', 'drank');
    await bottle(jonass, wines.b, '2020');
    await bottle(gone, wines.other, '2015'); await bottle(demos, wines.other, '2015'); await bottle(anns, wines.other, '2015');
  }, 120000);
  afterAll(async () => { aiConfig?.set({}); await mongoose.connection.dropDatabase(); await mongoose.disconnect(); });
  beforeEach(async () => { await WineTextTranslation.deleteMany({}); aiConfig.set({}); mockAi.mockReset(); mockAi.mockImplementation(async (args) => translating(args)); });

  test('every text there is: not a held one, an empty one, the fixed line of a shared window, or a drink that is no wine', async () => {
    expect(short(await queue.textsWithout('fr')).sort()).toEqual([
      ['a', 'profile', '', NOTES.a], ['a', 'window', '2015', WINDOWS.a15], ['a', 'window', '2016', WINDOWS.a16],
      ['b', 'profile', '', NOTES.b], ['b', 'window', '2020', WINDOWS.b20], ['other', 'profile', '', NOTES.other],
    ]);
  });

  test('wanted in a language: what its readers have in a cellar they own or share, and of the windows only their vintages', async () => {
    const wanted = async (lang) => short(await queue.textsWithout(lang, { pairs: await queue.wantedBy(lang) })).sort();
    // Claire has a 2015; Luc (fr-CA) reads b in the cellar Jonas shares with him. Nobody's demo, deleted cellar or drunk bottle counts.
    expect(await wanted('fr')).toEqual([['a', 'profile', '', NOTES.a], ['a', 'window', '2015', WINDOWS.a15], ['b', 'profile', '', NOTES.b], ['b', 'window', '2020', WINDOWS.b20]]);
    expect(await wanted('de')).toEqual([['b', 'profile', '', NOTES.b], ['b', 'window', '2020', WINDOWS.b20]]);
    expect(await wanted('sv')).toEqual([]);
  });

  test('a text with a translation leaves the list of that language alone, and comes back when the English changes', async () => {
    await wineTexts.saveTranslation({ wineId: wines.b._id, kind: 'profile', lang: 'de', english: NOTES.b, text: 'Knackig und salzig.' });
    const has = async (lang) => short(await queue.textsWithout(lang)).some(([w, kind]) => w === 'b' && kind === 'profile');
    expect([await has('de'), await has('fr')]).toEqual([false, true]);
    await Models.WineDefinition.updateOne({ _id: wines.b._id }, { $set: { 'aiProfile.description': 'Rounder now.' } });
    expect(await has('de')).toBe(true);
    await Models.WineDefinition.updateOne({ _id: wines.b._id }, { $set: { 'aiProfile.description': NOTES.b } });
  });

  test('the tools: a curator lists, translates and saves; what is saved is not listed again', async () => {
    const first = await call('list_texts_to_translate', { language: 'fr', limit: 2 });
    expect(first.remaining).toBe(4);
    expect(first.data.map((d) => [d.kind, d.wine])).toEqual([['tasting_note', 'Domaine a — Cuvée a'], ['tasting_note', 'Domaine b — Cuvée b']]);
    const [note] = first.data; const [win] = (await call('list_texts_to_translate', { language: 'fr', kind: 'window_note' })).data;
    expect(win).toMatchObject({ vintage: '2015', english: WINDOWS.a15 });
    const send = (item, text) => ({ wine_id: item.wine_id, kind: item.kind, vintage: item.vintage, source: item.source, text });
    const saved = await call('save_text_translations', { language: 'fr', translations: [send(note, 'Fruits noirs et cèdre.'), send(win, 'Prêt dès 2024, au mieux vers 2030.')] });
    expect(saved.data).toEqual({ saved: 2, refused: [] });
    // The row of a translation keeps no author: the log says which texts an account wrote.
    const AuditLog = require('../models/AuditLog');
    let row = null;
    for (let tries = 0; tries < 60 && !row; tries += 1) {
      row = await AuditLog.findOne({ action: 'somm.texts.translate' }).lean();
      if (!row) await new Promise((r) => setTimeout(r, 50));
    }
    expect(row.detail.texts).toEqual([`${note.wine_id}:tasting_note`, `${win.wine_id}:window_note:2015`]);
    expect((await call('list_texts_to_translate', { language: 'fr' })).remaining).toBe(2);
    expect(await wineTexts.translationOf({ wineId: wines.a._id, kind: 'window', vintage: '2015', lang: 'fr', english: WINDOWS.a15 })).toBe('Prêt dès 2024, au mieux vers 2030.');
    expect((await call('list_texts_to_translate', { language: 'fr' }, ['user'])).isError).toBe(true);
    expect((await call('save_text_translations', { language: 'fr', translations: [send(note, 'x')] }, ['user'])).isError).toBe(true);
  });

  test('what is refused: another English text, a lost year, a link, markup, an essay, nothing', async () => {
    const texts = await queue.textsWithout('fr'); const of = (kind, english) => texts.find((x) => x.kind === kind && x.english === english);
    const win = of('window', WINDOWS.a15); const note = of('profile', NOTES.a);
    const { saved, refused } = await queue.keepTranslations('fr', [
      { ...note, source: 'f'.repeat(32), text: 'Fruits noirs.' }, { ...win, text: 'Prêt dès 2024.' }, { ...note, text: 'Voir https://example.com' },
      { ...note, text: 'mot '.repeat(200) }, { ...note, text: '  ' }, { ...note, wineId: String(new mongoose.Types.ObjectId()), text: 'Fruits noirs.' },
    ]);
    expect([saved, refused.map((r) => r.index)]).toEqual([0, [0, 1, 2, 3, 4, 5]]);
    expect(await WineTextTranslation.countDocuments({})).toBe(0);
  });

  test('a year with an ending on it is there, a longer number is not that year', () => {
    const english = 'A ripe 2021, best from 2030.';
    expect(queue.problemWith(english, 'Ein reifer 2021er, am besten ab 2030.')).toBeNull();
    expect(queue.problemWith(english, 'En mogen 2021:a, bäst från 2030.')).toBeNull();
    expect(queue.problemWith(english, 'Ein reifer 20210, am besten ab 2030.')).toBe('a year of the English is missing');
  });

  test('markup in an answer is taken out before it is kept', async () => {
    const note = (await queue.textsWithout('fr')).find((x) => x.english === NOTES.a);
    expect((await queue.keepTranslations('fr', [{ ...note, text: '<b>Fruits noirs</b> et cèdre.' }])).saved).toBe(1);
    expect((await WineTextTranslation.findOne({}).lean()).text).toBe('Fruits noirs et cèdre.');
  });

  test('the own AI: with no language set nothing starts and no AI is ever called, also when a note is written', async () => {
    expect(job.start()).toEqual({ refused: 'no_language' });
    expect(await job.missing()).toBeNull();
    job.translateSoon({ wineId: wines.a._id, kind: 'profile', english: NOTES.a });
    await new Promise((r) => { setTimeout(r, 100); });
    expect(mockAi).not.toHaveBeenCalled();
  });

  test('the own AI: every text there is, once, and then none is missing', async () => {
    aiConfig.set({ aiTextLanguage: 'de' });
    expect(await job.missing()).toBe(6);
    expect(job.start()).toEqual({ started: true });
    expect(job.start()).toEqual({ refused: 'running' });
    expect(await settled()).toMatchObject({ status: 'completed', language: 'de', total: 6, done: 6, saved: 6, failed: 0 });
    expect(mockAi).toHaveBeenCalledTimes(1);
    expect(mockAi.mock.calls[0][0].prompt).toContain('into German');
    expect(await job.missing()).toBe(0);
    expect(await wineTexts.translationOf({ wineId: wines.b._id, kind: 'window', vintage: '2020', lang: 'de', english: WINDOWS.b20 })).toBe(`[xx] ${WINDOWS.b20}`);
  });

  test('the own AI: a text it answers badly is counted and stays in English, the others are kept', async () => {
    aiConfig.set({ aiTextLanguage: 'de' });
    mockAi.mockImplementation(async (args) => { const { data } = translating(args); data['1'] = ''; delete data['2']; return { data }; });
    job.start();
    expect(await settled()).toMatchObject({ status: 'completed', saved: 4, failed: 2 });
    expect(await job.missing()).toBe(2);
  });

  test('the own AI: a provider that keeps failing stops the job with its reason, and it can be started again', async () => {
    aiConfig.set({ aiTextLanguage: 'de' });
    const long = await Promise.all(Array.from({ length: 40 }, (_, i) => Models.WineVintageProfile.create({ wineDefinition: wines.other._id, vintage: String(1960 + i), status: 'reviewed', sommNotes: `Note number ${i}.` })));
    try {
      mockAi.mockResolvedValue({ data: null, debugReason: 'rate_limit_exceeded' });
      job.start();
      expect(await settled()).toMatchObject({ status: 'error', lastError: 'rate_limit_exceeded', saved: 0 });
      expect(mockAi).toHaveBeenCalledTimes(3);
      aiProvider.assertConfigured.mockImplementationOnce(() => { throw new Error('no key'); });
      expect(job.start()).toEqual({ refused: 'no_ai' });
    } finally { await Models.WineVintageProfile.deleteMany({ _id: { $in: long.map((l) => l._id) } }); }
  });

  test('the own AI: a drink-window note is translated as it is written', async () => {
    aiConfig.set({ aiTextLanguage: 'de' });
    const row = await Models.WineVintageProfile.create({ wineDefinition: wines.other._id, vintage: '2022', status: 'pending' });
    const note = 'Best before 2032.';
    await require('./maturityOps').applyWindow(row, { peakFrom: 2026, peakUntil: 2032 }, { sommNotes: note, actorId: null, req: { user: null } });
    let kept = null;
    for (let i = 0; i < 80 && !kept; i++) { await new Promise((r) => { setTimeout(r, 25); }); kept = await WineTextTranslation.findOne({ vintage: '2022' }).lean(); }
    expect(kept).toMatchObject({ kind: 'window', lang: 'de', text: `[xx] ${note}` });
    await Models.WineVintageProfile.deleteOne({ _id: row._id });
  });
});
