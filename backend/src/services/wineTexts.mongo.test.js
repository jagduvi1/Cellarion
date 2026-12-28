/**
 * The registry's texts in the reader's language, through the REAL app on a REAL
 * MongoDB: the four routes the screens read a tasting note, its flavours and
 * pairings, and a drink-window note from (services/wineTexts).
 *
 * WHY THIS TEST EXISTS:
 * A translation is made of one English text. Shown to somebody who reads another
 * language, or after the English has changed, it is wrong and looks right. So
 * for each route: who asked in its language gets it beside the untouched
 * English, nobody else gets any, and a new English text retires it by itself.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_winetexts`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'wine-texts-suite-'.repeat(4);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'texts-meili-key-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';
process.env.FRONTEND_URL = 'http://127.0.0.1:9';

jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));

const http = require('http');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

jest.setTimeout(60000);
const DB = '/cellarion_contract_winetexts';
const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = DB; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/wineTexts.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

const NOTE = 'Deep and spicy, with cedar.';
const NOTE_FR = 'Profond et épicé, avec du cèdre.';
const WINDOW_NOTE = 'A structured wine for the next ten years.';
const WINDOW_NOTE_FR = 'Un vin structuré pour les dix prochaines années.';

describeWithMongo('texts about a wine in the reader\'s language (real app, real MongoDB)', () => {
  let server; let base; let token; let wineTexts;
  let WineDefinition; let WineVintageProfile; let WineTextTranslation; let ApiToken;
  let wine; let cellar; let bottle; let user;

  const get = async (path, { as = token } = {}) => {
    const res = await fetch(`${base}${path}`, { headers: as ? { authorization: `Bearer ${as}` } : {}, redirect: 'error' });
    return { status: res.status, body: await res.json() };
  };
  const q = (lang) => (lang ? `lang=${lang}` : '');
  /** The profile's translation as each of the three pages gets it. */
  const localized = async (lang, opts) => (await profiles(lang, opts)).map((ap) => ap?.localized ?? null);
  const profiles = async (lang, opts) => [
      (await get(`/api/bottles/${bottle._id}?${q(lang)}`, opts)).body.bottle?.wineDefinition.aiProfile,
      (await get(`/api/cellars/${cellar._id}/vintages/${wine._id}/2015?${q(lang)}`, opts)).body.wine?.aiProfile,
      (await get(`/api/wines/${wine._id}/public?${q(lang)}`, opts)).body.wine?.aiProfile,
  ];
  /** The tasting note alone: [English, its translation]. */
  const notes = async (lang, opts) => (await profiles(lang, opts)).map((ap) => [ap?.description, ap?.localized?.description ?? null]);
  const windowOf = async (lang, opts) => (await get(`/api/somm/maturity/lookup?wine=${wine._id}&vintage=2015&${q(lang)}`, opts)).body.profile;

  beforeAll(async () => {
    expect(new URL(URI).pathname).toBe(DB);
    await mongoose.connect(URI);
    await mongoose.connection.dropDatabase();
    const app = require('../app');
    WineDefinition = require('../models/WineDefinition');
    WineVintageProfile = require('../models/WineVintageProfile');
    WineTextTranslation = require('../models/WineTextTranslation');
    ApiToken = require('../models/ApiToken');
    const User = require('../models/User'); const Country = require('../models/Country');
    const Cellar = require('../models/Cellar'); const Bottle = require('../models/Bottle');
    wineTexts = require('./wineTexts');
    await Promise.all([User, Country, Cellar, Bottle, WineDefinition, WineVintageProfile, WineTextTranslation].map((M) => M.syncIndexes()));
    user = await User.create({ username: 'reader', email: 'reader@texts.test', password: 'Reader-pass-1234!' });
    const france = await Country.create({ name: 'France', normalizedName: 'france', createdBy: user._id });
    wine = await WineDefinition.create({
      name: 'Exemple', producer: 'Domaine Exemple', type: 'red', country: france._id, normalizedKey: 'domaine exemple|exemple|', createdBy: user._id,
      aiProfile: { body: 'full', flavors: ['Cedar', 'a word nobody uses'], foodPairings: ['roast lamb', 'goat’s cheese'], description: NOTE, source: 'curator', generatedAt: new Date() },
    });
    await WineVintageProfile.create({ wineDefinition: wine._id, vintage: '2015', status: 'reviewed', peakFrom: 2024, peakUntil: 2034, sommNotes: WINDOW_NOTE });
    cellar = await Cellar.create({ name: 'Home', user: user._id });
    bottle = await Bottle.create({ user: user._id, cellar: cellar._id, wineDefinition: wine._id, vintage: '2015' });
    token = jwt.sign({ id: String(user._id), roles: ['user'] }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }, 180000); // the whole app is loaded here
  afterAll(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    await WineTextTranslation.deleteMany({});
    await WineDefinition.updateOne({ _id: wine._id }, { $set: { 'aiProfile.description': NOTE } });
    await WineVintageProfile.updateOne({ wineDefinition: wine._id }, { $set: { sommNotes: WINDOW_NOTE } });
    await wineTexts.saveTranslation({ wineId: wine._id, kind: 'profile', lang: 'fr', english: NOTE, text: NOTE_FR });
    await wineTexts.saveTranslation({ wineId: wine._id, kind: 'window', vintage: '2015', lang: 'fr', english: WINDOW_NOTE, text: WINDOW_NOTE_FR });
  });

  test('a reader in French gets both notes in French, beside the untouched English', async () => {
    const french = [NOTE, NOTE_FR];
    expect(await notes('fr')).toEqual([french, french, french]);
    expect(await windowOf('fr')).toMatchObject({ sommNotes: WINDOW_NOTE, peakFrom: 2024, localized: { lang: 'fr', sommNotes: WINDOW_NOTE_FR } });
  });

  test('the flavours and pairings the files know are translated, also without a translated note; a rare one stays English', async () => {
    const words = { flavors: ['Zedernholz', 'a word nobody uses'], foodPairings: ['Lammbraten', 'Ziegenkäse'] };
    expect(await localized('de')).toEqual(Array(3).fill({ lang: 'de', ...words }));
    const english = (await profiles('de')).map((ap) => [ap.flavors, ap.foodPairings]);
    expect(english).toEqual(Array(3).fill([['Cedar', 'a word nobody uses'], ['roast lamb', 'goat’s cheese']]));
  });

  test('a language no file knows a word in, and no note is translated into, sends nothing beside the English', async () => {
    expect(await localized('et')).toEqual([null, null, null]);
  });

  test('a language with its region asks for the language', async () => {
    expect((await localized('fr-CA'))[0]).toMatchObject({ lang: 'fr', description: NOTE_FR });
  });

  test('a reader in German, in English, or in something that is no language gets the English alone', async () => {
    const english = [NOTE, null];
    for (const lang of ['de', 'en', '', 'constructor', '$ne']) {
      expect(await notes(encodeURIComponent(lang))).toEqual([english, english, english]);
      expect(await windowOf(encodeURIComponent(lang))).not.toHaveProperty('localized');
    }
    expect(await localized('en')).toEqual([null, null, null]);
  });

  test('a visitor reads the wine page in French too, and nothing more of the profile than before', async () => {
    const { body } = await get(`/api/wines/${wine._id}/public?lang=fr`, { as: null });
    expect(body.wine.aiProfile).toMatchObject({ description: NOTE, localized: { lang: 'fr', description: NOTE_FR } });
    expect(body.wine.aiProfile).not.toHaveProperty('flavors');
    expect(body.wine.aiProfile.localized).toEqual({ lang: 'fr', description: NOTE_FR });
  });

  test('an API token reads the English, whatever language it asks for', async () => {
    const raw = 'cel_texts_0123456789abcdef0123456789abcdef';
    await ApiToken.create({ user: user._id, name: 'dashboard', tokenHash: ApiToken.hashToken ? ApiToken.hashToken(raw) : require('crypto').createHash('sha256').update(raw).digest('hex'), scopes: ['read'] });
    const { status, body } = await get(`/api/bottles/${bottle._id}?lang=fr`, { as: raw });
    expect(status).toBe(200);
    expect(JSON.stringify(body)).not.toContain(NOTE_FR);
  });

  test('a new English text retires its translation, and the old text brings it back', async () => {
    await WineDefinition.updateOne({ _id: wine._id }, { $set: { 'aiProfile.description': 'Light and floral.' } });
    await WineVintageProfile.updateOne({ wineDefinition: wine._id }, { $set: { sommNotes: 'Drink it young.' } });
    const changed = ['Light and floral.', null];
    expect(await notes('fr')).toEqual([changed, changed, changed]);
    expect(await windowOf('fr')).not.toHaveProperty('localized');
    await WineDefinition.updateOne({ _id: wine._id }, { $set: { 'aiProfile.description': `  ${NOTE}\n` } });
    expect((await notes('fr'))[1][1]).toBe(NOTE_FR);
  });

  test('one translation for each text and language: a new one takes the place of the old', async () => {
    await wineTexts.saveTranslation({ wineId: wine._id, kind: 'profile', lang: 'fr', english: NOTE, text: 'Autre texte.' });
    expect((await notes('fr'))[0][1]).toBe('Autre texte.');
    expect(await WineTextTranslation.countDocuments({ kind: 'profile' })).toBe(1);
    expect(await wineTexts.saveTranslation({ wineId: wine._id, kind: 'profile', lang: 'de', english: '  ', text: 'Etwas.' })).toBeNull();
    await expect(wineTexts.saveTranslation({ wineId: wine._id, kind: 'window', vintage: '', lang: 'de', english: NOTE, text: 'Etwas.' })).rejects.toThrow();
  });

  test('a lookup that fails is logged and leaves the English', async () => {
    const broken = jest.spyOn(WineTextTranslation, 'findOne').mockImplementation(() => ({ select: () => ({ lean: async () => { throw new Error('no database'); } }) }));
    try {
      const english = [NOTE, null];
      expect(await notes('fr')).toEqual([english, english, english]);
    } finally { broken.mockRestore(); }
  });
});
