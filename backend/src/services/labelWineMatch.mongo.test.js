/**
 * Which registry wine a label is (services/labelWineMatch), on REAL documents
 * in a REAL MongoDB. The search index is a stand-in, or away, and then
 * MongoDB's own text index answers.
 *
 * WHY THIS TEST EXISTS:
 * What comes back here is shown to another program, so the promises are about
 * who may see what: a wine somebody else waits with, a drink that is not wine
 * and a canary are never told, whatever the index still holds, the wines are
 * the same for a member who has one of them as for one who has none, and a
 * member's own waiting wines do not come out by a list of guesses. The other
 * half is the barcode, which one mistaken scan can tie to a wrong wine.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_label_match`, dropped before and after. Skipped without
 * it.
 */
jest.mock('./search', () => ({ getIsAvailable: jest.fn(), searchLines: jest.fn() }));

const mongoose = require('mongoose');
const { assertContractDb } = require('../openapi/contract.fixtures');
const { gs1CheckDigit } = require('../utils/barcode');
const { LIMITS } = require('../utils/labelRanking');
const search = require('./search');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_label_match'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/labelWineMatch.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
jest.setTimeout(90000);

const code = (body) => `${body}${gs1CheckDigit(body)}`;
const CODES = { crais: code('301000000001'), waiting: code('301000000002'), cider: code('301000000003'), taught: code('301000000004'), barolo: code('301000000005'), echezeaux: code('301000000006'), freisa: code('301000000007'), nobody: code('301000000009') };

describeWithMongo('the wine of a label (real MongoDB)', () => {
  const oid = () => new mongoose.Types.ObjectId();
  const [ANNA, BEN] = [oid(), oid()];
  let WineDefinition; let wineOfLabel; let logger; let place;
  const wines = {};
  const make = (key, over) => {
    const wine = { producer: 'Domaine Exemple', type: 'red', createdBy: BEN, ...place, ...over };
    return WineDefinition.create({ normalizedKey: `${key}|${wine.producer}|`, ...wine }).then((row) => { wines[key] = row; return row; });
  };
  const waits = { pendingIdentity: true, uncheckedIdentity: true };

  /** The answer by names, for a member. */
  const read = async (label, user = ANNA) => {
    const { wine, candidates, read: seen } = await wineOfLabel(label, String(user));
    return { wine: wine && wine.name, candidates: candidates.map((c) => c.wine.name), read: seen };
  };
  const CRAIS = ['DOMAINE EXEMPLE', 'LES CRAIS', 'FIXIN', '2019', 'Mis en bouteille au domaine', '13 % vol 75 cl'];

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    const Country = require('../models/Country');
    const Region = require('../models/Region');
    WineDefinition = require('../models/WineDefinition');
    await Promise.all([WineDefinition, Country, Region, require('../models/Grape')].map((model) => model.syncIndexes()));
    ({ logger } = require('./audit'));
    ({ wineOfLabel } = require('./labelWineMatch'));

    const france = await Country.create({ name: 'France', normalizedName: 'france', createdBy: BEN });
    const burgundy = await Region.create({ name: 'Burgundy', normalizedName: 'burgundy', country: france._id, createdBy: BEN });
    place = { country: france._id, region: burgundy._id };
    await make('crais', { name: 'Les Crais', appellation: 'Fixin', barcodes: [{ code: CODES.crais, source: 'bottle' }] });
    await make('craisBlanc', { name: 'Les Crais Blanc', appellation: 'Fixin', type: 'white' });
    for (const letter of 'ABCDEF') await make(`climat${letter}`, { name: `Fixin Climat ${letter.repeat(4)}`, appellation: 'Fixin' });
    await make('solo', { name: 'Clos Solitaire', producer: 'Maison Unique', appellation: 'Volnay' });
    await make('herWaiting', { name: 'Cuvée Lune', producer: 'Domaine Lunaire', ...waits, createdBy: ANNA });
    await make('hisWaiting', { name: 'Cuvée Soleil', producer: 'Domaine Solaire', ...waits, barcodes: [{ code: CODES.waiting, source: 'bottle' }] });
    await make('herDraft', { name: 'Parcelle Secrète', producer: 'Maison Privée', draft: true, pendingIdentity: true, createdBy: ANNA });
    await make('cider', { name: 'Cidre Brut', producer: 'Ferme Pommier', nonWine: true, type: undefined, barcodes: [{ code: CODES.cider, source: 'bottle' }] });
    await make('canary', { name: 'Clos Canari', producer: 'Domaine Oiseau', canary: true });

    await mongoose.connection.db.collection('cellars').insertOne({ _id: wines.cellar = oid(), user: BEN, name: 'His', members: [], deletedAt: null });
    // Two members agree on the vintage of a wine that only their bottles tie to a barcode.
    await mongoose.connection.db.collection('bottles').insertMany([ANNA, BEN].map((user) => (
      { _id: oid(), user, cellar: wines.cellar, wineDefinition: wines.solo._id, vintage: '2011', status: 'active', barcode: CODES.taught })));
  });
  beforeEach(() => {
    search.getIsAvailable.mockReset().mockReturnValue(false);
    search.searchLines.mockReset();
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    if (mongoose.connection.readyState !== 1) return;
    assertContractDb();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  describe('the text', () => {
    test('sure: the wine with everything a caller needs of it, and at most four others for "not this wine?"', async () => {
      const { wine, candidates, read: seen } = await wineOfLabel({ lines: CRAIS }, String(ANNA));
      expect([wine.name, wine.country.name, wine.region.name, wine.slug]).toEqual(['Les Crais', 'France', 'Burgundy', expect.any(String)]);
      expect(candidates).toHaveLength(LIMITS.candidates - 1);
      expect(candidates[0]).toEqual({ wine: expect.objectContaining({ name: 'Les Crais Blanc' }), score: expect.any(Number) });
      expect(candidates.map((c) => c.wine.name)).not.toContain('Les Crais');
      expect(seen).toEqual({ by: 'text', vintage: '2019' });
    });

    test('not sure: five to choose from; nothing close, and nothing on it: none', async () => {
      const several = await read({ lines: ['DOMAINE EXEMPLE', 'FIXIN'] });
      expect([several.wine, several.candidates.length, several.read]).toEqual([null, LIMITS.candidates, { by: 'text', vintage: null }]);
      const none = { wine: null, candidates: [], read: { by: 'text', vintage: null } };
      expect(await read({ lines: ['Riesling Kabinett', 'Weingut Beispiel'] })).toEqual(none);
      expect(await read({ lines: ['', '75 cl', 'Mis en bouteille'] })).toEqual(none);
      expect(await read({ barcode: CODES.nobody })).toEqual(none);
    });

    test('a member who has one of the wines and one who has none are told the same', async () => {
      const told = async (user) => {
        const { wine, candidates } = await wineOfLabel({ lines: ['DOMAINE EXEMPLE', 'FIXIN'] }, String(user));
        return { wine, candidates: candidates.map((c) => ({ name: c.wine.name, ...c, wine: undefined })) };
      };
      const before = await told(BEN);
      // The last one that is shown, and one that just is not.
      const owned = ['climatC', 'climatD'];
      const names = before.candidates.map((c) => c.name);
      expect([names.at(-1), names.includes(wines.climatD.name)]).toEqual([wines.climatC.name, false]);
      const { insertedIds } = await mongoose.connection.db.collection('bottles').insertMany(owned.map((key) => (
        { _id: oid(), user: BEN, cellar: wines.cellar, wineDefinition: wines[key]._id, vintage: '2015', status: 'active', rating: 5, ratingScale: '5' })));
      expect(await told(BEN)).toEqual(before);
      expect(await told(oid())).toEqual(before);
      await mongoose.connection.db.collection('bottles').deleteMany({ _id: { $in: Object.values(insertedIds) } });
    });
  });

  describe('a wine that waits for a check', () => {
    const LUNE = { lines: ['CUVÉE LUNE', 'DOMAINE LUNAIRE'] };

    test('is found by the member it is of, with their private drafts, and by nobody else', async () => {
      expect(await read(LUNE)).toMatchObject({ wine: 'Cuvée Lune', candidates: [] });
      expect(await read({ lines: ['PARCELLE SECRÈTE', 'MAISON PRIVÉE'] })).toMatchObject({ wine: 'Parcelle Secrète' });
      for (const label of [LUNE, { lines: ['PARCELLE SECRÈTE', 'MAISON PRIVÉE'] }]) {
        expect(await read(label, BEN)).toMatchObject({ wine: null, candidates: [] });
      }
      expect(await read({ lines: ['CUVÉE SOLEIL', 'DOMAINE SOLAIRE'] })).toMatchObject({ wine: null, candidates: [] });
      expect(await read({ barcode: CODES.waiting })).toMatchObject({ wine: null, candidates: [] });
      expect(await read({ barcode: CODES.waiting }, BEN)).toMatchObject({ wine: 'Cuvée Soleil' });
    });

    test('is one to choose when its label has more on it, as real ones do', async () => {
      await make('herGarage', { name: 'Vinterljus', producer: 'Norrgården', ...waits, createdBy: ANNA });
      const label = { lines: ['VINTERLJUS', 'Norrgården', 'Egen odling', 'Söderköping', 'Lars & Anna', 'Etikett: Studio Nord'] };
      expect(await read(label)).toMatchObject({ wine: null, candidates: ['Vinterljus'] });
      expect(await read(label, BEN)).toMatchObject({ wine: null, candidates: [] });
      await WineDefinition.deleteOne({ _id: wines.herGarage._id });
    });

    // Two rows of one wine end in a question, so a stranger's would show itself by that.
    test('of somebody else does not make a wine less sure either', async () => {
      const [twin] = await WineDefinition.insertMany([
        { ...place, ...waits, name: 'Clos Solitaire', producer: 'Maison Unique', appellation: 'Volnay', normalizedKey: 'a twin', createdBy: ANNA },
      ]);
      const label = { lines: ['CLOS SOLITAIRE', 'MAISON UNIQUE', 'VOLNAY'] };
      expect((await read(label, BEN)).wine).toBe('Clos Solitaire');
      expect(await read(label, ANNA)).toMatchObject({ wine: null, candidates: ['Clos Solitaire', 'Clos Solitaire'] });
      await WineDefinition.deleteOne({ _id: twin._id });
    });

    test('is found also among more of them than are ranked, as after an import', async () => {
      const imported = await WineDefinition.insertMany(Array.from({ length: 130 }, (_, i) => (
        { ...place, ...waits, name: i === 110 ? 'Cuvée Étoile' : `Lot ${i} Rouge`, producer: 'Domaine Lunaire', normalizedKey: `lot ${i}`, createdBy: ANNA })));
      search.getIsAvailable.mockReturnValue(true);
      const hits = Array.from({ length: LIMITS.ranked }, (_, i) => ({ id: String(oid()), name: `Climat ${i}`, producer: 'Domaine Lunaire' }));
      search.searchLines.mockResolvedValue(hits);
      const ranking = jest.spyOn(Array.prototype, 'sort');
      const answer = await read({ lines: ['CUVÉE ÉTOILE', 'DOMAINE LUNAIRE'] });
      // What is ranked is sorted by rank; no list that long may be ranked.
      const ranked = ranking.mock.contexts.filter((list) => list[0]?.rank !== undefined).map((list) => list.length);
      ranking.mockRestore();
      expect(ranked.length).toBeGreaterThan(0);
      expect(Math.max(...ranked)).toBeLessThanOrEqual(LIMITS.ranked);
      expect(answer.wine || answer.candidates[0]).toBe('Cuvée Étoile');
      await WineDefinition.deleteMany({ _id: { $in: imported.map((wine) => wine._id) } });
    });

    // The consent screen promises that the program gets no list of the member's wines.
    test('does not come out by a list of guesses: the answer is the one of a member who has none', async () => {
      const guesses = [
        ['qxzvjwkpt', '5 % cuvee parcelle domaine maison lune lunaire', '5 % secrete privee etoile clos solitaire'],
        ['cuvee parcelle clos lot etoile mistral sirocco', 'lune secrete soleil lunaire privee', 'domaine maison chateau weingut solaire'],
        'cuvee lune soleil etoile mistral sirocco parcelle secrete domaine lunaire solaire maison privee clos crais'.split(' '),
        ['qxzvjwkpt', 'cuvee lune and parcelle secrete with many other small words', 'domaine lunaire or maison privee among other words again'],
      ];
      for (const lines of guesses) {
        // Whatever else the index finds, or nothing.
        for (const hits of [[], [{ id: String(wines.herWaiting._id), name: 'Cuvée Lune', producer: 'Domaine Lunaire' }]]) {
          search.getIsAvailable.mockReturnValue(true);
          search.searchLines.mockResolvedValue(hits);
          expect(await read({ lines })).toEqual({ wine: null, candidates: [], read: { by: 'text', vintage: null } });
          expect(await read({ lines }, oid())).toEqual({ wine: null, candidates: [], read: { by: 'text', vintage: null } });
        }
      }
    });

    test('is looked for among the newest of the member\'s own, and no other member\'s row is read for it', async () => {
      const MANY = oid();
      await WineDefinition.insertMany(Array.from({ length: 501 }, (_, i) => (
        { ...place, ...waits, name: i === 0 ? 'Zonda' : i === 1 ? 'Sirocco' : `Mistral ${i}`, producer: 'Maison Import', normalizedKey: `many ${i}`, createdBy: MANY })));
      expect(await read({ lines: ['MISTRAL 500', 'MAISON IMPORT'] }, MANY)).toMatchObject({ wine: 'Mistral 500' });
      expect(await read({ lines: ['SIROCCO', 'MAISON IMPORT'] }, MANY)).toMatchObject({ wine: 'Sirocco' });
      expect(await read({ lines: ['ZONDA', 'MAISON IMPORT'] }, MANY)).toMatchObject({ wine: null, candidates: [] });

      const { db } = mongoose.connection;
      await db.command({ profile: 2 });
      let profiled = null;
      try {
        // The profiler's row is not always there with the answer: read until it is.
        for (let i = 0; i < 20 && !profiled; i++) {
          expect(await read({ lines: ['MISTRAL 500', 'MAISON IMPORT'] })).toMatchObject({ wine: null, candidates: [] });
          profiled = await db.collection('system.profile').findOne({ 'command.filter.createdBy': ANNA });
        }
      } finally {
        await db.command({ profile: 0 });
      }
      expect(profiled.docsExamined).toBeLessThan(5); // her own
      await db.collection('system.profile').drop();
      await WineDefinition.deleteMany({ createdBy: MANY });
    });
  });

  test('what only the record says of a wine, its tier and its sweetness, counts before it is taken for another', async () => {
    const SweetnessTerm = require('../models/SweetnessTerm');
    const trocken = await SweetnessTerm.create({ name: 'trocken', normalizedName: 'trocken', scale: 'still', band: 'dry' });
    require('./sweetnessOps').invalidateSweetnessCache();
    await make('premier', { name: 'Montmains', producer: 'Domaine Pinson', appellation: 'Chablis', type: 'white' });
    await make('kabinett', { name: 'Domprobst Kabinett', producer: 'Weingut Selbach', type: 'white' });
    const labels = [['premier', ['DOMAINE PINSON', 'MONTMAINS', 'CHABLIS', 'PREMIER CRU']], ['kabinett', ['WEINGUT SELBACH', 'DOMPROBST', 'KABINETT', 'TROCKEN']]];
    // The index has neither.
    search.getIsAvailable.mockReturnValue(true);
    search.searchLines.mockResolvedValue(['premier', 'kabinett'].map((key) => ({ id: String(wines[key]._id), name: wines[key].name, producer: wines[key].producer, type: 'white' })));
    for (const [key, lines] of labels) expect(await read({ lines })).toMatchObject({ wine: null, candidates: [wines[key].name] });
    await WineDefinition.collection.updateOne({ _id: wines.premier._id }, { $set: { classification: '1er Cru' } });
    await WineDefinition.collection.updateOne({ _id: wines.kabinett._id }, { $set: { labelSweetness: trocken._id } });
    for (const [key, lines] of labels) expect(await read({ lines })).toMatchObject({ wine: wines[key].name });
    await WineDefinition.deleteMany({ _id: { $in: labels.map(([key]) => wines[key]._id) } });
  });

  test('a drink that is not wine and a canary are not told, by text or by barcode', async () => {
    expect(await read({ lines: ['CIDRE BRUT', 'FERME POMMIER'] })).toMatchObject({ wine: null, candidates: [] });
    expect(await read({ lines: ['CLOS CANARI', 'DOMAINE OISEAU'] })).toMatchObject({ wine: null, candidates: [] });
    expect(await read({ barcode: CODES.cider })).toMatchObject({ wine: null, candidates: [] });
  });

  describe('the search index', () => {
    const hit = (key) => ({ id: String(wines[key]._id), name: wines[key].name, producer: wines[key].producer, appellation: wines[key].appellation || '' });
    beforeEach(() => search.getIsAvailable.mockReturnValue(true));

    test('is asked for the cleaned lines, within the limits, and its wines are the ones that are ranked', async () => {
      search.searchLines.mockResolvedValue([hit('climatA'), hit('crais')]);
      expect(await read({ lines: CRAIS })).toMatchObject({ wine: 'Les Crais', candidates: ['Fixin Climat AAAA'] });
      expect(search.searchLines.mock.calls).toEqual([[['fixin', 'les crais', 'domaine exemple'], { limit: LIMITS.hitsPerQuery, max: LIMITS.ranked }]]);
    });

    test('a wine it still has and nobody may see is left out, and what comes next is not sure in its place', async () => {
      const gone = { ...hit('crais'), id: String(oid()) };
      search.searchLines.mockResolvedValue([gone, hit('climatA'), hit('hisWaiting'), hit('cider'), hit('canary')]);
      expect(await read({ lines: CRAIS })).toMatchObject({ wine: null, candidates: ['Fixin Climat AAAA'] });
      for (const [key, lines] of [['hisWaiting', ['CUVÉE SOLEIL', 'DOMAINE SOLAIRE']], ['cider', ['CIDRE BRUT', 'FERME POMMIER']], ['canary', ['CLOS CANARI', 'DOMAINE OISEAU']]]) {
        search.searchLines.mockResolvedValue([hit(key)]);
        expect([key, await read({ lines })]).toEqual([key, { wine: null, candidates: [], read: { by: 'text', vintage: null } }]);
      }
    });

    test('a waiting wine it still has is told once, and to its member alone', async () => {
      search.searchLines.mockResolvedValue([hit('herWaiting')]);
      const label = { lines: ['CUVÉE LUNE', 'DOMAINE LUNAIRE'] };
      expect(await read(label)).toMatchObject({ wine: 'Cuvée Lune', candidates: [] });
      expect(await read(label, BEN)).toMatchObject({ wine: null, candidates: [] });
    });

    test('when it fails, MongoDB answers, and the log says so without a word of the label', async () => {
      const warned = jest.spyOn(logger, 'warn').mockImplementation(() => {});
      search.searchLines.mockRejectedValue(Object.assign(new Error('Invalid query: domaine exemple'), { code: 'invalid_search_q' }));
      expect(await read({ lines: CRAIS })).toMatchObject({ wine: 'Les Crais' });
      expect(warned.mock.calls).toEqual([[{ code: 'invalid_search_q' }, 'A label was matched without Meilisearch']]);
    });

    test('is not asked when no line can name a wine', async () => {
      await read({ lines: ['75 cl', '13 % vol'], barcode: CODES.crais });
      expect(search.searchLines).not.toHaveBeenCalled();
    });
  });

  describe('the barcode', () => {
    test('answers alone, and with text that names its wine; the others of the text stand beside it', async () => {
      expect(await read({ barcode: CODES.crais })).toEqual({ wine: 'Les Crais', candidates: [], read: { by: 'barcode', vintage: null } });
      const both = await read({ barcode: ` ${CODES.crais.slice(0, 7)}-${CODES.crais.slice(7)}`, lines: ['DOMAINE EXEMPLE', 'FIXIN', '2019'] });
      expect([both.wine, both.candidates.length, both.read]).toEqual(['Les Crais', 4, { by: 'barcode', vintage: '2019' }]);
      expect(both.candidates).not.toContain('Les Crais');
      // Text without a name says nothing against it.
      expect(await read({ barcode: CODES.crais, lines: ['13 % vol', 'Contient des sulfites'] })).toMatchObject({ wine: 'Les Crais', read: { by: 'barcode' } });
    });

    test('whose wine the text does not name is asked about: that wine first, then those of the text', async () => {
      const { wine, candidates, read: seen } = await wineOfLabel({ barcode: CODES.crais, lines: ['CLOS SOLITAIRE', 'MAISON UNIQUE', 'VOLNAY'] }, String(ANNA));
      expect([wine, candidates.map((c) => c.wine.name), seen.by]).toEqual([null, ['Les Crais', 'Clos Solitaire'], 'text']);
      expect(candidates[0].score).toBeLessThan(0.4);
      expect(await read({ barcode: CODES.crais, lines: ['Riesling Kabinett'] })).toMatchObject({ wine: null, candidates: ['Les Crais'] });
    });

    // One member's mistaken scan ties a code to a wine for everybody.
    test('tied to a wrong wine is not taken for the wine the label names, nor for one of another house', async () => {
      await make('borgogno', { name: 'Barolo', producer: 'Borgogno', appellation: 'Barolo', barcodes: [{ code: CODES.barolo, source: 'bottle' }] });
      await make('borgognoRiserva', { name: 'Barolo Liste', producer: 'Borgogno', appellation: 'Barolo' });
      await make('vietti', { name: 'Barolo', producer: 'Vietti', appellation: 'Barolo' });
      await make('vougeraie', { name: 'Échezeaux', producer: 'Domaine de la Vougeraie', appellation: 'Échezeaux', barcodes: [{ code: CODES.echezeaux, source: 'bottle' }] });
      const told = async (lines, barcode) => { const { wine, candidates, read: { by } } = await wineOfLabel({ lines, barcode }, String(ANNA)); return [wine && wine.producer, candidates[0]?.wine.producer, by]; };
      // The text is sure of another wine.
      expect((await told(['VIETTI', 'BAROLO', '2015']))[0]).toBe('Vietti');
      expect(await told(['VIETTI', 'BAROLO', '2015'], CODES.barolo)).toEqual([null, 'Borgogno', 'text']);
      const sister = await read({ lines: ['BORGOGNO', 'BAROLO LISTE'], barcode: CODES.barolo });
      expect([sister.wine, sister.candidates.slice(0, 2)]).toEqual([null, ['Barolo', 'Barolo Liste']]);
      // Nor is a sister wine that the label does not name, when the text alone is not sure either.
      await make('borgognoFreisa', { name: 'Freisa', producer: 'Borgogno', barcodes: [{ code: CODES.freisa, source: 'bottle' }] });
      const front = ['BORGOGNO', 'BAROLO LISTE', 'Cantina Storica', 'Via Gioberti', 'Centro Alba', 'Famiglia Farinetti'];
      expect((await read({ lines: front })).wine).toBeNull();
      const freisa = await read({ lines: front, barcode: CODES.freisa });
      expect([freisa.wine, freisa.candidates.slice(0, 2)]).toEqual([null, ['Freisa', 'Barolo Liste']]);
      // The registry has no wine of the house on the label.
      expect(await told(['PIO CESARE', 'BAROLO', '2015'], CODES.barolo)).toEqual([null, 'Borgogno', 'text']);
      expect(await told(['DOMAINE DE LA ROMANÉE-CONTI', 'LA TÂCHE', '2005'], CODES.echezeaux)).toEqual([null, 'Domaine de la Vougeraie', 'text']);
      // Without a house on the label, or with the right one, the code still answers.
      expect((await told(['BAROLO', '2015'], CODES.barolo)).slice(0, 1)).toEqual(['Borgogno']);
      expect((await told(['BORGOGNO', 'Castello di Fontanafredda', '2015'], CODES.barolo)).slice(0, 1)).toEqual(['Borgogno']);
      await WineDefinition.deleteMany({ _id: { $in: ['borgogno', 'borgognoRiserva', 'borgognoFreisa', 'vietti', 'vougeraie'].map((key) => wines[key]._id) } });
    });

    test('known from members\' bottles only gives the wine, and not the year they agree on: it was not read', async () => {
      expect(await read({ barcode: CODES.taught })).toEqual({ wine: 'Clos Solitaire', candidates: [], read: { by: 'barcode', vintage: null } });
    });

    test('that is none, is a shop\'s own or is misread counts as not sent', async () => {
      for (const barcode of ['', 'QR code', `${CODES.crais.slice(0, 12)}${(Number(CODES.crais[12]) + 1) % 10}`, code('200000000001'), '9'.repeat(5000)]) {
        expect([barcode.slice(0, 13), await read({ barcode, lines: CRAIS })]).toEqual([barcode.slice(0, 13), expect.objectContaining({ wine: 'Les Crais', read: { by: 'text', vintage: '2019' } })]);
      }
    });
  });
});
