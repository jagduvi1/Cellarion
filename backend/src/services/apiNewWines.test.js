/**
 * services/apiNewWines — what a program may send through a personal API token
 * when it adds a bottle, its daily allowance of new registry wines, and how
 * the wine and the candidates are told back.
 */
jest.mock('../models/WineDefinition', () => ({ countDocuments: jest.fn() }));
jest.mock('../config/contributionReview', () => ({ isOn: jest.fn(() => true) }));

const WineDefinition = require('../models/WineDefinition');
const contributionReview = require('../config/contributionReview');
const rateLimitsConfig = require('../config/rateLimits');
const {
  apiNewWine, apiBottleFields, apiBottleSize, newWineAllowance, apiWinesWaitForCheck,
  apiWineIdentity, apiCandidates, publicWineUrl, apiAddedWine, newWineLimitBody, registryWineIds,
  NEW_WINE_FIELDS, BOTTLE_FIELDS,
} = require('./apiNewWines');
const { buildOpenApiDocument } = require('../openapi/document');

const USER = '64b000000000000000000001';

beforeEach(() => {
  jest.clearAllMocks();
  rateLimitsConfig.set(JSON.parse(JSON.stringify(rateLimitsConfig.defaults)));
});

describe('apiNewWine / apiBottleFields', () => {
  test('keeps the documented newWine fields and drops the rest', () => {
    const out = apiNewWine({
      name: 'Cuvée A', producer: 'Domaine B', country: 'France', grapes: ['Syrah'], confirmCreate: true,
      draft: true, category: 'other', scanImageIds: ['x'], source: 'ai', createdVia: 'ui',
    });
    expect(out).toEqual({ name: 'Cuvée A', producer: 'Domaine B', country: 'France', grapes: ['Syrah'], confirmCreate: true });
  });

  test('passes anything that is not an object through, for the shared validation to refuse', () => {
    expect(apiNewWine('Cuvée A')).toBe('Cuvée A');
    expect(apiNewWine(['a'])).toEqual(['a']);
    expect(apiNewWine(null)).toBeNull();
  });

  test('the kept fields are exactly the documented ones', () => {
    const { schemas } = buildOpenApiDocument({ version: 'test' }).components;
    expect([...NEW_WINE_FIELDS].sort()).toEqual(Object.keys(schemas.NewWine.properties).sort());
    const readByRoute = ['cellar', 'wineDefinition', 'newWine'];
    expect([...BOTTLE_FIELDS].sort())
      .toEqual(Object.keys(schemas.AddBottleRequest.properties).filter((k) => !readByRoute.includes(k)).sort());
  });

  test('keeps the documented bottle fields and drops personal data, photos and the like', () => {
    const out = apiBottleFields({
      cellar: 'c', wineDefinition: 'w', newWine: {}, vintage: '2019', price: 25, currency: 'EUR', onOrder: true,
      personalData: [{ key: 'k', value: 'v' }], defaultImage: 'img', status: 'drank', user: 'someone',
    });
    expect(out).toEqual({ vintage: '2019', price: 25, currency: 'EUR', onOrder: true });
    expect(apiBottleFields(undefined)).toEqual({});
  });
});

describe('newWineAllowance', () => {
  test('counts today\'s (UTC) API wines of this member against the configured limit', async () => {
    WineDefinition.countDocuments.mockResolvedValue(40);
    const now = new Date('2026-12-06T22:00:00Z');
    const a = await newWineAllowance(USER, now);
    expect(a).toEqual({ limit: 1000, used: 40, left: 960, resetsInS: 2 * 3600 });
    expect(WineDefinition.countDocuments).toHaveBeenCalledWith({
      createdBy: USER, createdVia: 'api', createdAt: { $gte: new Date('2026-12-06T00:00:00Z') },
    });
  });

  test('left never goes below 0 when requests in flight together passed the limit', async () => {
    rateLimitsConfig.set({ ...rateLimitsConfig.get(), apiWines: { dailyMax: 10 } });
    WineDefinition.countDocuments.mockResolvedValue(12);
    expect((await newWineAllowance(USER)).left).toBe(0);
  });

  test('a limit of 0 leaves nothing and reads nothing', async () => {
    rateLimitsConfig.set({ ...rateLimitsConfig.get(), apiWines: { dailyMax: 0 } });
    const a = await newWineAllowance(USER, new Date('2026-12-06T23:59:59.900Z'));
    expect(a).toEqual({ limit: 0, used: 0, left: 0, resetsInS: 1 });
    expect(WineDefinition.countDocuments).not.toHaveBeenCalled();
  });
});

test('a size is a volume or a format name; anything else is refused with the names', () => {
  expect(apiBottleSize('Magnum')).toEqual({ code: '1500ml' });
  expect(apiBottleSize('double  magnum')).toEqual({ code: '3000ml' });
  expect(apiBottleSize('1.5L')).toEqual({ code: '1500ml' });
  expect(apiBottleSize('37.5cl')).toEqual({ code: '375ml' });
  expect(apiBottleSize(750)).toEqual({ code: '750ml' });
  const refused = apiBottleSize('a big one');
  expect(refused.error).toContain('bottleSize "a big one"');
  expect(refused.error).toContain('magnum');
});

test('only wines in the shared registry count as registry reads', () => {
  expect(registryWineIds([{ _id: 'w1' }, { _id: 'w2', pendingIdentity: true }, { _id: 'w3', pendingIdentity: false }]))
    .toEqual(['w1', 'w3']);
});

test('API wines wait for a check exactly when the server reviews contributions', () => {
  contributionReview.isOn.mockReturnValueOnce(true);
  expect(apiWinesWaitForCheck()).toBe(true);
  contributionReview.isOn.mockReturnValueOnce(false);
  expect(apiWinesWaitForCheck()).toBe(false);
});

test('candidates carry the identity and the score, never the whole record', () => {
  const out = apiCandidates([{
    score: 0.81,
    wine: {
      _id: 'w1', name: 'Cuvée A', producer: 'Domaine B', appellation: null, type: 'red',
      country: { _id: 'c1', name: 'France', code: 'FR' }, region: null, image: '/api/uploads/processed/a-1.png',
      description: 'long prose', createdBy: USER, nameNormalized: 'cuvee a',
    },
  }]);
  expect(out).toEqual([{
    score: 0.81,
    wine: {
      _id: 'w1', name: 'Cuvée A', producer: 'Domaine B', otherProducers: [], appellation: null, type: 'red',
      country: { _id: 'c1', name: 'France' }, region: null, image: '/api/uploads/thumbs/processed/a-1.png.webp',
    },
  }]);
});

test('a wine nobody else sees yet has no image: it could only be the photo its member took', () => {
  const image = '/api/uploads/processed/a-1.png';
  expect(apiWineIdentity({ _id: 'w1', name: 'A', image }).image).not.toBeNull();
  for (const state of [{ pendingIdentity: true }, { draft: true }]) expect(apiWineIdentity({ _id: 'w1', name: 'A', image, ...state }).image).toBeNull();
});

test('the image of a wine is a thumbnail of this server or null, never an address somebody stored', () => {
  for (const image of [undefined, null, '', 'https://elsewhere.example/a.jpg', 'data:image/png;base64,AAAA']) {
    expect([image, apiWineIdentity({ _id: 'w1', name: 'A', image }).image]).toEqual([image, null]);
  }
});

test('the added wine says whether it was created, whether it waits for a check, and where its page is', () => {
  expect(apiAddedWine({ _id: 'w1', name: 'A', producer: 'B', slug: 'a-b', pendingIdentity: true, createdBy: USER }, true))
    .toEqual({ _id: 'w1', name: 'A', producer: 'B', created: true, waitsForCheck: true, url: null });
  expect(apiAddedWine({ _id: 'w2', name: 'C', slug: 'c' }, false))
    .toEqual({ _id: 'w2', name: 'C', producer: null, created: false, waitsForCheck: false, url: expect.stringMatching(/\/wines\/c$/) });
  // The caller's own private draft waits for the caller, not for a curator.
  expect(apiAddedWine({ _id: 'w3', name: 'D', producer: 'E', pendingIdentity: true, draft: true }, false).waitsForCheck)
    .toBe(false);
});

test('a wine has a public address only when it has a public page', () => {
  expect(publicWineUrl({ _id: 'w1', slug: 'a-b' })).toMatch(/^https?:\/\/[^/]+\/wines\/a-b$/);
  expect(publicWineUrl({ _id: 'w1' })).toMatch(/\/wines\/w1$/);
  for (const hidden of [{ pendingIdentity: true }, { draft: true }, { nonWine: true }]) {
    expect([hidden, publicWineUrl({ _id: 'w1', slug: 'a-b', ...hidden })]).toEqual([hidden, null]);
  }
});

test('the limit body names the code and the limit, with its own words for 0', () => {
  expect(newWineLimitBody(1000)).toMatchObject({ code: 'new_wine_limit', limit: 1000, error: expect.stringContaining('1000 new wines') });
  expect(newWineLimitBody(0)).toMatchObject({ code: 'new_wine_limit', limit: 0, error: expect.stringContaining('does not create wines') });
  // It is sent for a wish too.
  for (const limit of [1000, 0]) expect(newWineLimitBody(limit).error).toContain('Wines the registry already has can still be added.');
});
