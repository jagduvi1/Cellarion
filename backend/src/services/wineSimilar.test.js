/**
 * services/wineSimilar — which wines at home count as "like this one".
 *
 * WHY THIS TEST EXISTS:
 * Some wine at home is always the nearest. Told without a measure, a member with three
 * Rieslings would hear "you have something like it" of every Barolo. The measure is a
 * sample of the registry, and where there is none, nothing may be said. That the whole
 * check tells the right wines is services/wineCheck.mongo.test.js.
 */
jest.mock('./audit', () => ({ logger: { warn: jest.fn() } }));
jest.mock('./embedding', () => ({ isEmbeddingConfigured: jest.fn(() => true) }));
jest.mock('./labelWineMatch', () => ({ WINE_POPULATE: [] }));
jest.mock('./vectorStore', () => ({ search: jest.fn() }));
jest.mock('./wineFit', () => ({ MIN_SAMPLE: 50, currentIndex: () => ({ model: 'm', indexVersion: 'v1', dim: 2 }), sampleWines: jest.fn(), vectorFor: jest.fn(async () => [1, 0]) }));
jest.mock('../models/WineDefinition', () => ({ find: jest.fn() }));

const WineDefinition = require('../models/WineDefinition');
const { logger } = require('./audit');
const { isEmbeddingConfigured } = require('./embedding');
const vectorStore = require('./vectorStore');
const { sampleWines, vectorFor } = require('./wineFit');
const { similarAtHome } = require('./wineSimilar');

const SAMPLE = Array.from({ length: 100 }, (_, i) => `sample${i}`);
const ASKED = { _id: 'asked', type: 'red' };
/** The sample lies at 0.00 to 0.99, the wines at home where the test puts them. */
function world(atHome) {
  const hits = [...SAMPLE.map((id, i) => [id, i / 100]), ...Object.entries(atHome)].map(([wineDefinitionId, score]) => ({ wineDefinitionId, score }));
  vectorStore.search.mockResolvedValue(hits.sort((a, b) => b.score - a.score));
  return Object.keys(atHome);
}
const ids = async (atHome) => (await similarAtHome('anna', ASKED, atHome))?.map((wine) => wine._id);

beforeEach(() => {
  jest.clearAllMocks();
  sampleWines.mockResolvedValue(SAMPLE);
  WineDefinition.find.mockImplementation(({ _id: { $in } }) => ({ populate: () => ({ lean: async () => $in.map((_id) => ({ _id, type: _id.startsWith('white') ? 'white' : 'red' })) }) }));
});

test('a wine counts when it lies nearer than 95 of 100 of the sample', async () => {
  expect(await ids(world({ near: 0.945, notNear: 0.94, far: 0.2 }))).toEqual(['near']);
});

test('three at most, of the same type, the nearest first', async () => {
  expect(await ids(world({ a: 0.95, b: 0.99, whiteOne: 0.98, c: 0.97, d: 0.96 }))).toEqual(['b', 'c', 'd']);
});

test('the search leaves out the asked wine and looks at nothing but the sample and the wines at home', async () => {
  await ids(world({ near: 0.99 }));
  const [query, options] = vectorStore.search.mock.calls[0];
  expect([query, options.excludeWineId, options.distinctWines, options.wineIds]).toEqual([[1, 0], 'asked', true, [...SAMPLE, 'near']]);
});

test('nobody at home, or only the asked wine: none is like it, and nothing is looked up', async () => {
  for (const atHome of [[], ['asked']]) expect(await similarAtHome('anna', ASKED, atHome)).toEqual([]);
  expect(vectorFor).not.toHaveBeenCalled();
});

test('null where nothing can be said: no embeddings here, no sample yet, no vector, or a failure, which is logged', async () => {
  const atHome = world({ near: 0.99 });
  isEmbeddingConfigured.mockReturnValueOnce(false);
  expect(await similarAtHome('anna', ASKED, atHome)).toBeNull();
  sampleWines.mockResolvedValueOnce(SAMPLE.slice(0, 49));
  expect(await similarAtHome('anna', ASKED, atHome)).toBeNull();
  vectorFor.mockResolvedValueOnce(null);
  expect(await similarAtHome('anna', ASKED, atHome)).toBeNull();
  expect(logger.warn).not.toHaveBeenCalled();
  vectorStore.search.mockRejectedValueOnce(new Error('no database'));
  expect(await similarAtHome('anna', ASKED, atHome)).toBeNull();
  expect(logger.warn).toHaveBeenCalledTimes(1);
});
