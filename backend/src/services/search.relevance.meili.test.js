/**
 * The registry search on a REAL Meilisearch: the queries people type into the
 * bottle picker, against a small registry that holds both the wine they mean
 * and the wines a literal reading of the query would put first (a sparkling
 * wine with a year in its name, every "Weingut" and "Domaine", "Ch'nin",
 * "St Henri").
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
