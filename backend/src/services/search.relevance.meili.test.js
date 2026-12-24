/**
 * The registry search on a REAL Meilisearch: the queries people type into the
 * bottle picker, against a small registry that holds both the wine they mean
 * and the wines a literal reading of the query would put first (a sparkling
 * wine with a year in its name, every "Weingut" and "Domaine", "Ch'nin",
 * "St Henri"). And the lines a phone reads off a label, searched and ranked as
 * services/labelWineMatch does it.
 *
 * Needs a Meilisearch: SEARCH_MEILI_URL (and SEARCH_MEILI_KEY when the server
 * has a master key). The suite replaces the server's `wines` index, so it
 * refuses a server whose `wines` index it did not create itself. CI provides
 * one; a local run without it skips the suite with a notice. Locally:
 *   docker run -d --name meili-relevance -p 7711:7700 getmeili/meilisearch:v1.58.0
 *   docker run --rm -e SEARCH_MEILI_URL=http://host.docker.internal:7711 \
 *     -v "<repo>/backend:/app" -w /app node:24-alpine \
 *     node node_modules/jest/bin/jest.js src/services/search.relevance.meili.test.js
 */
jest.mock('../models/WineDefinition', () => ({}));
jest.mock('../models/Discussion', () => ({}));

const { LIMITS, readLabel, judge, isSure } = require('../utils/labelRanking');

const MEILI_URL = process.env.SEARCH_MEILI_URL;
const MEILI_KEY = process.env.SEARCH_MEILI_KEY || '';
const describeWithMeili = MEILI_URL ? describe : describe.skip;
if (!MEILI_URL) {
  if (process.env.CI) throw new Error('CI must set SEARCH_MEILI_URL: the search relevance cases need a Meilisearch');
  console.warn('services/search.relevance.meili.test.js skipped: set SEARCH_MEILI_URL to a throwaway Meilisearch to run it');
}

// The document that says this suite built the index (see the guard below).
const MARKER = { id: 'relevance-suite-marker', name: 'zzrelevancesuitezz', producer: 'zzrelevancesuitezz' };

let seq = 0;
const wine = (producer, name, { appellation = '', region = '', grapes = '', country = '', type = 'red' } = {}) => ({
  id: `w${++seq}`, producer, name, appellation, regionName: region, grapeNames: grapes, countryName: country, type,
});

const W = {
  einaudiBussia: wine('Luigi Einaudi', 'Barolo Bussia', { appellation: 'Barolo', region: 'Piedmont', grapes: 'Nebbiolo', country: 'Italy' }),
  cerettoBussia: wine('Ceretto', 'Barolo Bussia', { appellation: 'Barolo', region: 'Piedmont', grapes: 'Nebbiolo', country: 'Italy' }),
  vajraAlbe: wine('G.D. Vajra', 'Barolo Albe', { appellation: 'Barolo', region: 'Piedmont', grapes: 'Nebbiolo', country: 'Italy' }),
  cognoBarolo: wine('Elvio Cogno', 'Barolo Cascina Nuova', { appellation: 'Barolo', region: 'Piedmont', grapes: 'Nebbiolo', country: 'Italy' }),
  gajaBarbaresco: wine('Gaja', 'Barbaresco', { appellation: 'Barbaresco', region: 'Piedmont', grapes: 'Nebbiolo', country: 'Italy' }),
  fontanafreddaBarbera: wine('Fontanafredda', 'Briccotondo Piemonte Barbera', { appellation: 'Piemonte', region: 'Piedmont', grapes: 'Barbera', country: 'Italy' }),
  trento2019: wine('Etyssa Spumanti', 'Trento DOC Extra Brut 2019 (Cuvée N° 8)', { appellation: 'Trento', region: 'Trentino', grapes: 'Chardonnay', country: 'Italy', type: 'sparkling' }),
  biondiSanti: wine('Biondi-Santi', 'Brunello di Montalcino', { appellation: 'Brunello di Montalcino', region: 'Tuscany', grapes: 'Sangiovese', country: 'Italy' }),
  tignanello: wine('Marchesi Antinori', 'Tignanello', { appellation: 'Toscana', region: 'Tuscany', grapes: 'Sangiovese, Cabernet Sauvignon', country: 'Italy' }),
  sassicaia: wine('Tenuta San Guido', 'Sassicaia', { appellation: 'Bolgheri Sassicaia', region: 'Tuscany', grapes: 'Cabernet Sauvignon', country: 'Italy' }),
  wittmann: wine('Wittmann', 'Spätburgunder', { appellation: 'Rheinhessen', region: 'Rheinhessen', grapes: 'Pinot Noir, Spätburgunder', country: 'Germany' }),
  schmittsKinder: wine('Weingut Schmitts Kinder', 'Scheurebe trocken Randersacker', { region: 'Franken', grapes: 'Scheurebe', country: 'Germany', type: 'white' }),
  philippKuhn: wine('Weingut Philipp Kuhn', 'Riesling Tradition', { region: 'Pfalz', grapes: 'Riesling', country: 'Germany', type: 'white' }),
  keller: wine('Weingut Keller', 'Riesling von der Fels', { region: 'Rheinhessen', grapes: 'Riesling', country: 'Germany', type: 'white' }),
  guigal: wine('E. Guigal', 'Côte-Rôtie Brune et Blonde de Guigal', { appellation: 'Côte-Rôtie', region: 'Rhône Valley', grapes: 'Syrah, Viognier', country: 'France' }),
  pothiers: wine('Domaine des Pothiers', 'Domaine', { appellation: 'Côte Roannaise', region: 'Loire Valley', grapes: 'Gamay', country: 'France' }),
  riffault: wine('Domaine Claude Riffault', 'Sancerre Mosaïque Calcaire Domaine', { appellation: 'Sancerre', region: 'Loire Valley', grapes: 'Sauvignon Blanc', country: 'France', type: 'white' }),
  leflaive: wine('Domaine Leflaive', 'Puligny-Montrachet', { appellation: 'Puligny-Montrachet', region: 'Burgundy', grapes: 'Chardonnay', country: 'France', type: 'white' }),
  margaux: wine('Château Margaux', 'Château Margaux', { appellation: 'Margaux', region: 'Bordeaux', grapes: 'Cabernet Sauvignon, Merlot', country: 'France' }),
  siran: wine('Château Siran', 'Château Siran', { appellation: 'Margaux', region: 'Bordeaux', grapes: 'Merlot, Cabernet Sauvignon', country: 'France' }),
  lynchBages: wine('Château Lynch-Bages', 'Château Lynch-Bages', { appellation: 'Pauillac', region: 'Bordeaux', grapes: 'Cabernet Sauvignon', country: 'France' }),
  figeac: wine('Château Figeac', 'Château Figeac', { appellation: 'Saint-Émilion Grand Cru', region: 'Bordeaux', grapes: 'Merlot, Cabernet Franc', country: 'France' }),
  chnin: wine('Domaine du Chasne', "Ch'nin", { region: 'Île-de-France', grapes: 'Chenin Blanc', country: 'France', type: 'white' }),
  auche: wine("Ch. de l'Auche", 'Brut Sélection Blanc de Noirs', { appellation: 'Champagne', region: 'Champagne', grapes: 'Pinot Noir', country: 'France', type: 'sparkling' }),
  bourgogneRouge: wine('Bouchard Aîné & Fils', 'Bourgogne Pinot Noir', { appellation: 'Bourgogne', region: 'Burgundy', grapes: 'Pinot Noir', country: 'France' }),
  stHenri: wine('Penfolds', 'St Henri', { appellation: 'South Australia', region: 'South Australia', grapes: 'Shiraz', country: 'Australia' }),
  grange: wine('Penfolds', 'Grange', { appellation: 'South Australia', region: 'South Australia', grapes: 'Shiraz', country: 'Australia' }),
  stClare: wine('Jim Barry Wines', 'St Clare Dry Red Cabernet Malbec', { appellation: 'Clare Valley', region: 'Clare Valley', grapes: 'Cabernet Sauvignon, Malbec', country: 'Australia' }),
  mtLangi: wine('Mount Langi Ghiran', 'Cliff Edge Shiraz', { appellation: 'Grampians', region: 'Victoria', grapes: 'Shiraz', country: 'Australia' }),
  moet: wine('Moët & Chandon', 'Impérial Brut', { appellation: 'Champagne', region: 'Champagne', grapes: 'Pinot Noir, Chardonnay, Pinot Meunier', country: 'France', type: 'sparkling' }),
};
const FIXTURE = Object.values(W);

describeWithMeili('registry search relevance (real Meilisearch)', () => {
  let client;
  let service;

  beforeAll(async () => {
    process.env.MEILI_URL = MEILI_URL;
    process.env.MEILI_MASTER_KEY = MEILI_KEY;
    const { Meilisearch } = require('meilisearch');
    client = new Meilisearch({ host: MEILI_URL, apiKey: MEILI_KEY });

    // Refuse to replace a `wines` index this suite did not build: pointed at a
    // dev stack's Meilisearch by mistake, it would wipe that registry's index.
    let stats = null;
    try { stats = await client.index('wines').getStats(); } catch (err) {
      if (err?.cause?.code !== 'index_not_found' && err?.code !== 'index_not_found') throw err;
    }
    if (stats && stats.numberOfDocuments > 0) {
      try { await client.index('wines').getDocument(MARKER.id); } catch {
        throw new Error(`Refusing to replace the 'wines' index at ${MEILI_URL}: this suite did not create it`);
      }
    }
    if (stats) await client.tasks.waitForTask(await client.deleteIndex('wines'));

    jest.spyOn(console, 'log').mockImplementation(() => {});
    service = require('./search');
    await service.initialize({ sync: false });
    await client.tasks.waitForTask(await client.index('wines').addDocuments([...FIXTURE, MARKER]));
    // The settings tasks initialize() queued run before the documents' task.
    const { results } = await client.tasks.getTasks({ statuses: ['failed'] });
    expect(results).toEqual([]);
  }, 60000);

  afterAll(() => jest.restoreAllMocks());

  const top = async (query) => {
    const { ids } = await service.searchTyped(query, { limit: 5 });
    return ids[0];
  };

  test.each([
    // A vintage year is not part of a registry wine: it must not pick the one
    // wine that has the year in its name.
    ['2019 Barolo', [W.einaudiBussia, W.cerettoBussia, W.vajraAlbe, W.cognoBarolo]],
    ['2016 Brunello di Montalcino', [W.biondiSanti]],
    ['Barolo 2019', [W.einaudiBussia, W.cerettoBussia, W.vajraAlbe, W.cognoBarolo]],
    ['Chateau Lynch-Bages Pauillac 2015', [W.lynchBages]],
    // A producer word the registry does not store gives way to the wine's own name.
    ['Weingut Wittmann Spätburgunder', [W.wittmann]],
    ['Domaine Guigal Cote Rotie', [W.guigal]],
    // Label abbreviations and names in other languages.
    ['Ch Margaux', [W.margaux]],
    ['St Emilion Grand Cru', [W.figeac]],
    ['Mt Langi Shiraz', [W.mtLangi]],
    ['Piemonte Nebbiolo', [W.einaudiBussia, W.cerettoBussia, W.vajraAlbe, W.cognoBarolo, W.gajaBarbaresco]],
    ['Toscana Sangiovese', [W.tignanello, W.biondiSanti]],
    ['Burgund Pinot Noir', [W.bourgogneRouge]],
    // What already worked keeps working: typos, accents, word order, prefixes.
    ['Chateu Margaux', [W.margaux]],
    ['Sassicia', [W.sassicaia]],
    ['Tignanelo', [W.tignanello]],
    ['Tignan', [W.tignanello]],
    ['Moet Chandon', [W.moet]],
    ['Bussia Barolo', [W.einaudiBussia, W.cerettoBussia]],
    ['Domaine Leflaive Puligny Montrachet', [W.leflaive]],
    ['Penfolds Grange', [W.grange]],
    ['Penfolds Grange 95', [W.grange]],
  ])('"%s" finds the wine it means first', async (query, expected) => {
    expect(expected.map((w) => w.id)).toContain(await top(query));
  });

  test('a query that is only a year still searches for that year', async () => {
    expect(await top('2019')).toBe(W.trento2019.id);
  });

  // ── Labels ────────────────────────────────────────────────────────────────

  /** The wines a label is taken for, best first, and whether the first is sure. */
  const readOff = async (text) => {
    const label = readLabel(text.split(' / '));
    const { ranked, ahead } = judge(await service.searchLines(label.queries, { limit: LIMITS.hitsPerQuery, max: LIMITS.ranked }), label);
    return { sure: ahead && isSure(ranked[0]), ids: ranked.map(({ wine: { id } }) => id) };
  };

  // Clean labels, their lines in no order, with the words of the law, a motto
  // or an address between them.
  test.each([
    ['MIS EN BOUTEILLE AU CHATEAU / 2015 / LYNCH-BAGES / CHÂTEAU / GRAND CRU CLASSÉ / PAUILLAC / APPELLATION PAUILLAC CONTRÔLÉE / 13% vol. 750 ml', W.lynchBages],
    ['GRAND VIN / CHÂTEAU MARGAUX / 2005 / PREMIER GRAND CRU CLASSÉ / APPELLATION MARGAUX CONTROLÉE / 750 ml 13% vol', W.margaux],
    ['CHATEAU-FIGEAC / PREMIER GRAND CRU CLASSÉ / ST-EMILION / 2012 / APPELLATION SAINT-ÉMILION GRAND CRU CONTRÔLÉE', W.figeac],
    ['SASSICAIA / 2016 / BOLGHERI SASSICAIA / DENOMINAZIONE DI ORIGINE CONTROLLATA / TENUTA SAN GUIDO / 750 ml e 14% vol', W.sassicaia],
    ['TIGNANELLO / DA UVE SELEZIONATE NEL VIGNETO OMONIMO / 2018 / Marchesi Antinori / TOSCANA / INDICAZIONE GEOGRAFICA TIPICA', W.tignanello],
    ['LUIGI EINAUDI / BUSSIA / BAROLO / DENOMINAZIONE DI ORIGINE CONTROLLATA E GARANTITA / 2016', W.einaudiBussia],
    ['G.D. VAJRA / ALBE / BAROLO / 2018 / Imbottigliato all\'origine', W.vajraAlbe],
    ['Penfolds / ST HENRI / SHIRAZ / SOUTH AUSTRALIA / VINTAGE 2017 / WINE OF AUSTRALIA', W.stHenri],
    ['Penfolds / GRANGE / VINTAGE 2010 / BOTTLED 2011 / SOUTH AUSTRALIA / SHIRAZ / BIN 95', W.grange],
    ['JIM BARRY / ST CLARE / CLARE VALLEY / CABERNET MALBEC / 2016 / 750ml', W.stClare],
    ['CÔTE-RÔTIE / APPELLATION CÔTE-RÔTIE CONTRÔLÉE / BRUNE ET BLONDE DE GUIGAL / E. GUIGAL / 2016 / AMPUIS RHÔNE FRANCE', W.guigal],
    ['MOËT & CHANDON / CHAMPAGNE / IMPÉRIAL / BRUT / FONDÉ EN 1743 / ÉPERNAY FRANCE', W.moet],
    ['DOMAINE LEFLAIVE / PULIGNY-MONTRACHET / 2019 / MIS EN BOUTEILLE AU DOMAINE', W.leflaive],
    ['RIESLING / VON DER FELS / KELLER / TROCKEN / 2020 / RHEINHESSEN / GUTSABFÜLLUNG WEINGUT KELLER FLÖRSHEIM-DALSHEIM', W.keller],
    ['WITTMANN / SPÄTBURGUNDER / RHEINHESSEN / DEUTSCHER QUALITÄTSWEIN / 2019', W.wittmann],
  ])('the label "%s" is its wine first', async (text, expected) => {
    expect((await readOff(text)).ids[0]).toBe(expected.id);
  });

  // As a phone reads them in bad light: letters wrong, words broken or run
  // together, a line lost.
  test.each([
    ['CHATEAU / LVNCH-BAGES / PAU1LLAC / MIS EN B0UTEILLE AU CHATEAU / 2O15', W.lynchBages],
    ['SASS1CAIA / B0LGHERI / TENUTA SAN GUID0 / DEN0MINAZIONE DI ORIGINE', W.sassicaia],
    ['TIGNANELL0 / Marchesi Antinorl / T0SCANA', W.tignanello],
    ['LUIGI EINAUDl / BUS SIA / BAR0LO / 2016', W.einaudiBussia],
    ['Penfo1ds / GRANCE / SOUTH AUSTRALlA / SH1RAZ', W.grange],
    ['COTE-ROTIE / BRUNE ET BL0NDE / GUICAL / 2016', W.guigal],
    ['DOMAlNE LEFLAlVE / PULICNY-MONTRACHET / 2O19', W.leflaive],
    ['ELVI0 COGNO / BARQLO / CASCINANUOVA', W.cognoBarolo],
    ['MONTALClNO / BIONDl-SANTI / BRUNELL0 Dl', W.biondiSanti],
  ])('the badly read label "%s" has its wine among the first three', async (text, expected) => {
    expect((await readOff(text)).ids.slice(0, 3)).toContain(expected.id);
  });

  // The barcode is usually on the back, so a program often sends both sides.
  test.each([
    ['LUIGI EINAUDI / BUSSIA / BAROLO / 2016', W.einaudiBussia],
    ['CHÂTEAU / LYNCH-BAGES / PAUILLAC / 2015', W.lynchBages],
    ['Penfolds / GRANGE / SHIRAZ / 2010', W.grange],
  ])('the front "%s" is its wine first with a long back label before it and after it', async (front, expected) => {
    const back = [
      'A blend of grapes from several small parcels / on south facing slopes, picked by hand and / fermented slowly before ageing in large casks. / Aromas of dark fruit, violets and warm spice',
      'lead to a long, elegant and balanced finish. / Enjoy with roast lamb, game or mature cheese. / Imported by Exemple Selections, New York, NY / GOVERNMENT WARNING: (1) According to / the Surgeon General, women',
      'should not drink alcoholic / beverages during pregnancy / because of the risk of / birth defects. (2) Consumption / of alcoholic beverages impairs / your ability to drive a car / or operate machinery',
    ].join(' / ');
    expect((await readOff(`${front} / ${back}`)).ids[0]).toBe(expected.id);
    expect((await readOff(`${back} / ${front}`)).ids[0]).toBe(expected.id);
  });

  test('a long word of letters outside the basic plane does not make it refuse the other lines', async () => {
    expect((await readOff(`LUIGI EINAUDI / BUSSIA / BAROLO / a${'\u{20000}'.repeat(40)}`)).ids[0]).toBe(W.einaudiBussia.id);
  });

  test('sure where name and producer are both on the label, and a question where the registry has only a sister', async () => {
    const { sure } = await readOff('Penfolds / GRANGE / VINTAGE 2010 / SOUTH AUSTRALIA / SHIRAZ');
    expect(sure).toBe(true);
    const sister = await readOff('Penfolds / BIN 28 KALIMNA SHIRAZ / SOUTH AUSTRALIA / 2018');
    expect(sister.sure).toBe(false);
    expect(sister.ids).toEqual(expect.arrayContaining([W.grange.id, W.stHenri.id]));
  });
});

// Dependabot moves the image in docker-compose.yml; the CI service that runs
// this suite has to move with it, or the cases above pass on another version.
// Skipped where only backend/ is mounted; CI checks out the whole repository.
const fs = require('fs');
const path = require('path');
const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const testWithRepo = fs.existsSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml')) ? test : test.skip;
testWithRepo('CI runs this suite on the Meilisearch image docker-compose.yml runs', () => {
  const image = (file) => (fs.readFileSync(path.join(REPO_ROOT, file), 'utf8').match(/getmeili\/meilisearch:\S+/) || [])[0];
  expect(image('docker-compose.yml')).toBeDefined();
  expect(image('.github/workflows/ci.yml')).toBe(image('docker-compose.yml'));
});
