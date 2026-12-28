/**
 * The rules of the wine fit (services/wineFit), with the vectors replaced by
 * plain numbers: which sample a wine is ranked in, when there is no answer,
 * and what is paid for and remembered.
 *
 * WHY THIS TEST EXISTS:
 * A fit is a number no reader can check, so what makes it wrong must be
 * pinned: a wine known from its label ranked in the sample made of tasting
 * profiles, a wine compared with itself, a rank from a sample too small to
 * mean anything. And it runs inside a member's request: it must not wait for
 * a provider that is down, pay for an answer that cannot come, or answer from
 * a cellar that has changed. The vectors themselves are in
 * vectorStore.test.js, the member's set and the stored sample in
 * wineFit.mongo.test.js.
 */
jest.mock('../config/aiConfig', () => ({ get: jest.fn() }));
jest.mock('./embedding', () => ({
  ...jest.requireActual('./embedding'),
  embedSingle: jest.fn(), isEmbeddingConfigured: jest.fn(), getEmbeddingDimension: () => 1,
}));
jest.mock('./vectorStore', () => ({ closeness: jest.fn(), rowsOf: jest.fn(), encodeVector: jest.fn(), storeVector: jest.fn() }));
jest.mock('../models/Cellar', () => ({ find: jest.fn() }));
jest.mock('../models/Bottle', () => ({ find: jest.fn() }));

const aiConfig = require('../config/aiConfig');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const { logger } = require('./audit');
const { bumpDataVersion } = require('./dataVersion');
const { embedSingle, isEmbeddingConfigured } = require('./embedding');
const vectorStore = require('./vectorStore');
const { fitFor, forget } = require('./wineFit');

const ANNA = 'anna';
const PROFILE = { body: 'full', flavors: ['cherry'] };
const wine = (over = {}) => ({ _id: 'asked', name: 'Bandol', producer: 'Tempier', type: 'red', country: { name: 'France' }, ...over });
const label = (over = {}) => ({ ...wine(over), _id: undefined });

let stored;  // wine id -> the closeness of its stored vector
let sample;  // the label sample: [{ wine, vector: { score } }]
let bottles; // Anna's

const asBottles = (ids) => ids.map((id) => ({ wineDefinition: id, status: 'active' }));

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-06-01T12:00:00Z'), doNotFake: ['setImmediate', 'nextTick', 'performance', 'queueMicrotask'] });
  forget();
  jest.clearAllMocks();
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  aiConfig.get.mockReturnValue({ embeddingModel: 'voyage-4-large', vectorIndex: 'v1' });
  isEmbeddingConfigured.mockReturnValue(true);

  // Label vectors of the sample lie at 0.00 to 0.99, its profile vectors at 1.00 to 1.99.
  sample = Array.from({ length: 100 }, (_, i) => ({ wine: `s${i}`, vector: { score: i / 100 }, norm: 1 }));
  stored = new Map(sample.map(({ wine: id }, i) => [id, 1 + i / 100]));
  bottles = asBottles(['w1', 'w2', 'w3', 'w4', 'w5']);
  for (const { wineDefinition } of bottles) stored.set(wineDefinition, 0.5);

  Cellar.find.mockReturnValue({ distinct: async () => ['cellar'] });
  Bottle.find.mockImplementation(() => ({ select: () => ({ lean: async () => bottles }) }));
  vectorStore.rowsOf.mockImplementation(async () => sample);
  vectorStore.encodeVector.mockImplementation(([score]) => ({ vector: { score }, norm: 1 }));
  vectorStore.closeness.mockImplementation(async (asked, set) => asked.map((q) => ({
    score: q.vector ? q.vector.score : stored.get(q.wine) ?? null,
    compared: set.filter((w) => stored.has(w) && w !== q.wine).length,
  })));
  embedSingle.mockResolvedValue([0.8]);
});
afterEach(() => { jest.useRealTimers(); });

describe('the rank', () => {
  test('the share of the sample that lies further away, ties half, in steps of 5', async () => {
    const at = async (score) => { stored.set('asked', score); return fitFor(ANNA, wine({ aiProfile: PROFILE })); };
    expect(await at(1.8)).toEqual({ percentile: 80, missing: null });   // 80 further, 1 tied
    expect(await at(1.87)).toEqual({ percentile: 90, missing: null });  // 87.5 rounds up
    expect(await at(1.86)).toEqual({ percentile: 85, missing: null });  // 86.5
    expect(await at(3)).toEqual({ percentile: 100, missing: null });
    expect(await at(0)).toEqual({ percentile: 0, missing: null });
    sample.forEach((row) => stored.set(row.wine, 1.5));
    forget();
    expect(await at(1.5)).toEqual({ percentile: 50, missing: null });   // all tied
  });

  test('a wine with a profile is ranked among stored vectors, one without a profile among label vectors', async () => {
    stored.set('asked', 0.7);
    expect((await fitFor(ANNA, wine({ aiProfile: PROFILE }))).percentile).toBe(0);
    expect((await fitFor(ANNA, wine())).percentile).toBe(70);
    // Held back or never written: the fields are there and empty.
    expect((await fitFor(ANNA, wine({ aiProfile: { body: null, flavors: [], foodPairings: [], heldAt: new Date() } }))).percentile).toBe(70);
    expect(embedSingle).not.toHaveBeenCalled();
  });

  test('a wine without a stored vector is ranked by its label text, whatever profile its row has', async () => {
    for (const asked of [label(), wine({ aiProfile: PROFILE })]) {
      expect(await fitFor(ANNA, asked)).toEqual({ percentile: 80, missing: null });
    }
    expect(embedSingle.mock.calls).toEqual([[
      'Name: Bandol\nProducer: Tempier\nType: red\nVintage: NV\nCountry: France', { model: 'voyage-4-large', maxRetries: 0 },
    ]]);
  });

  test('a wine without a type is not compared: a described one asks for it, and nothing is embedded', async () => {
    expect(await fitFor(ANNA, label({ type: null }))).toEqual({ percentile: null, missing: 'type_needed' });
    expect(await fitFor(ANNA, wine({ type: undefined }))).toEqual({ percentile: null, missing: 'not_available' });
    expect(embedSingle).not.toHaveBeenCalled();
  });

  test('a label without a producer says so with an empty line, never the word undefined', async () => {
    await fitFor(ANNA, label({ producer: undefined }));
    expect(embedSingle.mock.calls[0][0]).toBe('Name: Bandol\nProducer: \nType: red\nVintage: NV\nCountry: France');
  });

  test("the member's own wines are no part of the sample, and the asked wine is no part of their set", async () => {
    // Anna has every sample wine that lies nearer than 0.75.
    bottles = asBottles([...sample.slice(75).map((row) => row.wine), 'asked']);
    stored.set('asked', 0.6);
    expect((await fitFor(ANNA, wine())).percentile).toBe(80); // 60 of the 75 left, not 60 of 100
    const [, set] = vectorStore.closeness.mock.calls[0];
    expect(set).toHaveLength(25);
    expect(set).not.toContain('asked');
  });
});

describe('no answer', () => {
  test('fewer than five OTHER wines', async () => {
    bottles = asBottles(['w1', 'w2', 'w3', 'w4', 'asked']);
    stored.set('asked', 1.8);
    expect(await fitFor(ANNA, wine({ aiProfile: PROFILE }))).toEqual({ percentile: null, missing: 'too_few_wines' });
    expect(vectorStore.closeness).not.toHaveBeenCalled();
  });

  test.each([
    ['five wines, four of them with a vector', () => stored.delete('w5')],
    ['fewer than fifty sample wines', () => { sample = sample.slice(0, 49); }],
    ['no sample at all', () => { sample = []; }],
    ['no embedding provider', () => isEmbeddingConfigured.mockReturnValue(false)],
  ])('%s: not available, and nothing is embedded for it', async (_, arrange) => {
    arrange();
    expect(await fitFor(ANNA, label())).toEqual({ percentile: null, missing: 'not_available' });
    expect(embedSingle).not.toHaveBeenCalled();
  });

  test('a failure is logged, told as not available, and worked out again next time', async () => {
    stored.set('asked', 0.7);
    Bottle.find.mockImplementationOnce(() => { throw new Error('no database'); });
    expect(await fitFor(ANNA, wine())).toEqual({ percentile: null, missing: 'not_available' });
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ err: 'no database' }), expect.any(String));
    expect((await fitFor(ANNA, wine())).percentile).toBe(70);

    forget();
    vectorStore.rowsOf.mockRejectedValueOnce(new Error('no sample'));
    expect((await fitFor(ANNA, wine())).missing).toBe('not_available');
    expect((await fitFor(ANNA, wine())).percentile).toBe(70);
  });
});

describe('what is paid for', () => {
  const asks = (name, user = ANNA) => fitFor(user, label({ name }));

  test('the same label is embedded once an hour, also when two ask at the same moment', async () => {
    await Promise.all([asks('Bandol'), asks('Bandol')]);
    await asks('Bandol', 'ben');
    expect(embedSingle).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(61 * 60 * 1000);
    await asks('Bandol');
    expect(embedSingle).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['no answer at all', undefined], ['a wrong key', 401], ['too many requests', 429], ['a fault', 500], ['a timeout', 504],
  ])('after a provider in trouble (%s) nothing is sent for a minute; a wine with a vector is still answered', async (_, status) => {
    embedSingle.mockRejectedValueOnce(Object.assign(new Error('voyage down'), { status }));
    expect(await asks('Bandol')).toEqual({ percentile: null, missing: 'not_available' });
    expect(await asks('Cassis')).toEqual({ percentile: null, missing: 'not_available' });
    expect(embedSingle).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    stored.set('asked', 0.7);
    expect((await fitFor(ANNA, wine())).percentile).toBe(70);

    jest.advanceTimersByTime(61 * 1000);
    expect((await asks('Bandol')).percentile).toBe(80);
    expect(embedSingle).toHaveBeenCalledTimes(2);
  });

  test.each([400, 413, 422])('a text the provider refuses (%i) fails that check and no other', async (status) => {
    embedSingle.mockRejectedValueOnce(Object.assign(new Error('not this text'), { status }));
    expect(await asks('Clos \ud800')).toEqual({ percentile: null, missing: 'not_available' });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect((await asks('Bandol', 'ben')).percentile).toBe(80);
    expect(embedSingle).toHaveBeenCalledTimes(2);
  });

  test('300 new labels a day for one member, counted by the UTC day', async () => {
    for (let i = 0; i < 300; i++) await asks(`Wine ${i}`);
    expect(await asks('One more')).toEqual({ percentile: null, missing: 'not_available' });
    expect((await asks('Wine 299')).percentile).toBe(80); // known already
    expect((await asks('One more', 'ben')).percentile).toBe(80);
    expect(embedSingle).toHaveBeenCalledTimes(301);
    jest.setSystemTime(new Date('2026-06-02T00:00:01Z'));
    expect((await asks('Tomorrow')).percentile).toBe(80);
  });
});

describe("what is remembered of the member's cellar", () => {
  const reads = () => Bottle.find.mock.calls.length;

  test('one reading serves later checks, also those that arrive together, until the cellar changes', async () => {
    stored.set('asked', 0.7);
    await Promise.all([fitFor(ANNA, wine()), fitFor(ANNA, wine())]);
    await fitFor(ANNA, wine({ name: 'Another' }));
    expect(reads()).toBe(1);
    expect(vectorStore.rowsOf).toHaveBeenCalledTimes(1);
    bumpDataVersion('ben');
    await fitFor(ANNA, wine());
    expect(reads()).toBe(1);
    bumpDataVersion(ANNA);
    await fitFor(ANNA, wine());
    expect(reads()).toBe(2);
  });

  test('a change that lands while the wines are read counts at the next check', async () => {
    Bottle.find.mockImplementationOnce(() => ({ select: () => ({ lean: async () => { bumpDataVersion(ANNA); return []; } }) }));
    expect((await fitFor(ANNA, wine())).missing).toBe('too_few_wines');
    stored.set('asked', 0.7);
    expect((await fitFor(ANNA, wine())).percentile).toBe(70);
  });

  test('half an hour at most, and not across a change of model', async () => {
    await fitFor(ANNA, wine());
    jest.advanceTimersByTime(31 * 60 * 1000);
    await fitFor(ANNA, wine());
    expect(reads()).toBe(2);
    aiConfig.get.mockReturnValue({ embeddingModel: 'voyage-5', vectorIndex: 'v1' });
    await fitFor(ANNA, wine());
    expect(reads()).toBe(3);
  });

  test('200 members at most: the one read longest ago is let go', async () => {
    for (let i = 0; i <= 200; i++) await fitFor(`member${i}`, wine());
    expect(reads()).toBe(201);
    await fitFor('member200', wine());
    expect(reads()).toBe(201);
    await fitFor('member0', wine());
    expect(reads()).toBe(202);
  });
});
