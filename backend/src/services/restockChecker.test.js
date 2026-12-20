/**
 * Restock alerts after a bottle is drunk (vectors in MongoDB, 2026-09).
 *
 * WHY THIS TEST EXISTS:
 * The check used to take the registry's ten closest wines and look for the
 * user's bottles among them — mostly other vintages of the drunk wine, so a
 * similar bottle the user did own could be missed and the alert fired
 * anyway. Now it compares the drunk wine with every wine still in the
 * user's cellar(s) first. Pinned: no alert while a similar wine is left
 * (scoped to the drunk bottle's cellar when the user chose that); an alert
 * with the registry's closest distinct wines otherwise; no alert when the
 * registry has nothing similar; the stored vector is reused (no embedding
 * call) and only a wine without one is embedded.
 */
jest.mock('./embedding', () => ({
  isEmbeddingConfigured: () => true,
  buildEmbeddingText: jest.fn(() => 'Name: Barolo'),
  embedSingle: jest.fn(),
}));
jest.mock('./vectorStore', () => ({ getVector: jest.fn(), search: jest.fn() }));
jest.mock('../config/aiConfig', () => ({ get: () => ({ embeddingModel: 'voyage-4-large', vectorIndex: 'v1' }) }));
jest.mock('../models/Bottle', () => ({ findById: jest.fn(), distinct: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({ distinct: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/RestockAlert', () => ({ findOne: jest.fn(), create: jest.fn(), find: jest.fn() }));
jest.mock('./notifications', () => ({ createNotification: jest.fn() }));
// English as shipped, plus a test language with part of the strings.
jest.mock('../utils/serverI18n', () => {
  const actual = jest.requireActual('../utils/serverI18n');
  const nb = { server: { notifications: { cellar: { restock: {
    messageWithProducer: 'Siste flaske lik {{wine}} fra {{producer}} (test)',
  } } } } };
  const { tFor } = actual.createServerI18n({ en: actual.loadResources().en, nb });
  return { ...actual, tFor };
});

const embedding = require('./embedding');
const vectorStore = require('./vectorStore');
const Bottle = require('../models/Bottle');
const WineDefinition = require('../models/WineDefinition');
const User = require('../models/User');
const RestockAlert = require('../models/RestockAlert');
const { createNotification } = require('./notifications');
const { checkRestockGap } = require('./restockChecker');

const WINE = { _id: 'wBarolo', name: 'Barolo', producer: 'Mascarello', type: 'red' };
const lean = (v) => ({ select: () => ({ lean: async () => v }), populate: () => ({ lean: async () => v }), lean: async () => v });
const VECTOR = Float32Array.from([0.1, 0.2, 0.3]);

beforeEach(() => {
  jest.clearAllMocks();
  User.findById.mockReturnValue(lean({ username: 'u', preferences: {} }));
  Bottle.findById.mockReturnValue(lean({ _id: 'b1', vintage: '2016', wineDefinition: WINE }));
  vectorStore.getVector.mockResolvedValue(VECTOR);
  Bottle.distinct.mockResolvedValue(['wOther1', 'wOther2']);
  // The registry shows every hit unless a test says otherwise.
  WineDefinition.distinct.mockImplementation(async (_field, q) => q._id.$in);
  RestockAlert.findOne.mockResolvedValue(null);
});

test('a similar wine is still in the cellar → no alert, and the stored vector was reused', async () => {
  vectorStore.search.mockResolvedValueOnce([{ wineDefinitionId: 'wOther2', vintage: '2015', score: 0.83 }]);
  await checkRestockGap('u1', 'b1', 'c1');
  const [query, opts] = vectorStore.search.mock.calls[0];
  expect(query).toBe(VECTOR);
  expect(opts).toMatchObject({ model: 'voyage-4-large', indexVersion: 'v1', wineIds: ['wOther1', 'wOther2'], limit: 1, minScore: 0.78 });
  expect(Bottle.distinct.mock.calls[0][1]).toMatchObject({ user: 'u1', status: { $nin: expect.any(Array) } });
  expect(embedding.embedSingle).not.toHaveBeenCalled();
  expect(RestockAlert.create).not.toHaveBeenCalled();
  expect(createNotification).not.toHaveBeenCalled();
});

test('nothing similar left → an alert with the registry\'s closest distinct wines', async () => {
  vectorStore.search
    .mockResolvedValueOnce([]) // the user's own wines
    .mockResolvedValueOnce([
      { wineDefinitionId: 'wBarolo', vintage: '2015', score: 0.97 },
      { wineDefinitionId: 'wBarbaresco', vintage: '2016', score: 0.86 },
    ]);
  await checkRestockGap('u1', 'b1', 'c1');
  const registry = vectorStore.search.mock.calls[1][1];
  expect(registry).toMatchObject({ limit: 10, minScore: 0.78, distinctWines: true });
  expect(registry.wineIds).toBeUndefined();
  expect(RestockAlert.create).toHaveBeenCalledWith(expect.objectContaining({
    user: 'u1', wine: 'wBarolo', vintage: '2016', similarWineIds: ['wBarolo', 'wBarbaresco'],
  }));
  expect(createNotification).toHaveBeenCalledWith('u1', 'restock_alert', 'Restock Suggestion', expect.stringContaining('Barolo'), '/restock');
  // Hits are filtered to rows the registry shows.
  expect(WineDefinition.distinct).toHaveBeenCalledWith('_id', expect.objectContaining({
    _id: { $in: ['wBarolo', 'wBarbaresco'] }, nonWine: { $ne: true }, pendingIdentity: { $ne: true }, canary: { $ne: true },
  }));
});

test('the notification is in the member\'s language, English per key where it is missing', async () => {
  User.findById.mockReturnValue(lean({ username: 'u', preferences: { language: 'nb' } }));
  vectorStore.search
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ wineDefinitionId: 'wBarbaresco', vintage: '2016', score: 0.86 }]);
  await checkRestockGap('u1', 'b1', 'c1');
  expect(createNotification).toHaveBeenCalledWith('u1', 'restock_alert', 'Restock Suggestion',
    'Siste flaske lik Barolo fra Mascarello (test)', '/restock');
});

test('in English, the notification reads as before', async () => {
  vectorStore.search
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ wineDefinitionId: 'wBarbaresco', vintage: '2016', score: 0.86 }]);
  await checkRestockGap('u1', 'b1', 'c1');
  expect(createNotification.mock.calls[0][3])
    .toBe('You just finished your last bottle similar to Barolo by Mascarello. Time to restock?');
});

test('a quarantined non-wine among the hits is never named as a similar wine; none left → no alert', async () => {
  vectorStore.search
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([
      { wineDefinitionId: 'wCider', vintage: 'NV', score: 0.9 },
      { wineDefinitionId: 'wBarbaresco', vintage: '2016', score: 0.86 },
    ]);
  WineDefinition.distinct.mockResolvedValueOnce(['wBarbaresco']);
  await checkRestockGap('u1', 'b1', 'c1');
  expect(RestockAlert.create).toHaveBeenCalledWith(expect.objectContaining({ similarWineIds: ['wBarbaresco'] }));

  jest.clearAllMocks();
  User.findById.mockReturnValue(lean({ username: 'u', preferences: {} }));
  Bottle.findById.mockReturnValue(lean({ _id: 'b1', vintage: '2016', wineDefinition: WINE }));
  vectorStore.getVector.mockResolvedValue(VECTOR);
  Bottle.distinct.mockResolvedValue([]);
  RestockAlert.findOne.mockResolvedValue(null);
  vectorStore.search.mockResolvedValue([{ wineDefinitionId: 'wCider', vintage: 'NV', score: 0.9 }]);
  WineDefinition.distinct.mockResolvedValue([]);
  await checkRestockGap('u1', 'b1', 'c1');
  expect(RestockAlert.create).not.toHaveBeenCalled();
  expect(createNotification).not.toHaveBeenCalled();
});

test('nothing in the registry is really like it → no alert', async () => {
  vectorStore.search.mockResolvedValue([]);
  await checkRestockGap('u1', 'b1', 'c1');
  expect(RestockAlert.create).not.toHaveBeenCalled();
});

test('scope "cellar": only the drunk bottle\'s cellar counts; an empty cellar skips the first search', async () => {
  User.findById.mockReturnValue(lean({ username: 'u', preferences: { restockScope: 'cellar' } }));
  Bottle.distinct.mockResolvedValue([]);
  vectorStore.search.mockResolvedValue([{ wineDefinitionId: 'wBarbaresco', vintage: '2016', score: 0.86 }]);
  await checkRestockGap('u1', 'b1', 'c1');
  expect(Bottle.distinct.mock.calls[0][1]).toMatchObject({ cellar: 'c1' });
  expect(vectorStore.search).toHaveBeenCalledTimes(1); // registry only
  expect(RestockAlert.create).toHaveBeenCalled();
});

test('a wine without a stored vector is embedded once, with the active model', async () => {
  vectorStore.getVector.mockResolvedValue(null);
  embedding.embedSingle.mockResolvedValue([0.5, 0.5, 0.5]);
  vectorStore.search.mockResolvedValueOnce([{ wineDefinitionId: 'wOther1', vintage: 'NV', score: 0.9 }]);
  await checkRestockGap('u1', 'b1', 'c1');
  expect(embedding.embedSingle).toHaveBeenCalledWith('Name: Barolo', { model: 'voyage-4-large' });
  expect(vectorStore.search.mock.calls[0][0]).toEqual([0.5, 0.5, 0.5]);
});

// A consume made with an API or OAuth token (Home Assistant, a connected AI)
// must never spend AI money (Johan, 2026-10-21): bottleOps passes
// storedVectorOnly, and then a wine without a stored vector is skipped
// silently instead of embedded.
test('stored vectors only (a token consume): no vector → no embedding call, no alert', async () => {
  vectorStore.getVector.mockResolvedValue(null);
  embedding.embedSingle.mockResolvedValue([0.5, 0.5, 0.5]);
  await checkRestockGap('u1', 'b1', 'c1', { storedVectorOnly: true });
  expect(vectorStore.getVector).toHaveBeenCalledTimes(1);
  expect(embedding.embedSingle).not.toHaveBeenCalled();
  expect(embedding.buildEmbeddingText).not.toHaveBeenCalled();
  expect(vectorStore.search).not.toHaveBeenCalled();
  expect(RestockAlert.create).not.toHaveBeenCalled();
});

test('stored vectors only, with a stored vector: the check runs as usual — still no embedding call', async () => {
  vectorStore.search.mockResolvedValueOnce([]).mockResolvedValueOnce([{ wineDefinitionId: 'wBarbaresco', vintage: '2016', score: 0.86 }]);
  await checkRestockGap('u1', 'b1', 'c1', { storedVectorOnly: true });
  expect(vectorStore.search.mock.calls[0][0]).toBe(VECTOR);
  expect(embedding.embedSingle).not.toHaveBeenCalled();
  expect(RestockAlert.create).toHaveBeenCalledWith(expect.objectContaining({ wine: 'wBarolo', similarWineIds: ['wBarbaresco'] }));
});

test('an active alert for the same wine is not duplicated', async () => {
  vectorStore.search.mockResolvedValueOnce([]).mockResolvedValueOnce([{ wineDefinitionId: 'wX', vintage: 'NV', score: 0.8 }]);
  RestockAlert.findOne.mockResolvedValue({ _id: 'existing' });
  await checkRestockGap('u1', 'b1', 'c1');
  expect(RestockAlert.create).not.toHaveBeenCalled();
});

test('checks run one at a time, however many are started at once (a bulk "mark as drunk")', async () => {
  let running = 0;
  let most = 0;
  vectorStore.getVector.mockImplementation(async () => {
    running += 1;
    most = Math.max(most, running);
    await new Promise((r) => setTimeout(r, 5));
    running -= 1;
    return VECTOR;
  });
  vectorStore.search.mockResolvedValue([{ wineDefinitionId: 'wOther1', vintage: 'NV', score: 0.9 }]);
  await Promise.all(Array.from({ length: 12 }, (_, i) => checkRestockGap('u1', `b${i}`, 'c1')));
  expect(vectorStore.getVector).toHaveBeenCalledTimes(12);
  expect(most).toBe(1);
});

describe('a drink logged after the fact', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const nothingSimilarLeft = () => vectorStore.search
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ wineDefinitionId: 'wBarbaresco', vintage: '2016', score: 0.86 }]);

  test('drunk more than 30 days ago (a history typed in from another app) → no alert, no notification, no lookup', async () => {
    Bottle.findById.mockReturnValue(lean({
      _id: 'b1', vintage: '2016', wineDefinition: WINE, consumedAt: new Date(Date.now() - 40 * DAY),
    }));
    nothingSimilarLeft();
    await checkRestockGap('u1', 'b1', 'c1');
    expect(vectorStore.getVector).not.toHaveBeenCalled();
    expect(RestockAlert.create).not.toHaveBeenCalled();
    expect(createNotification).not.toHaveBeenCalled();
  });

  test('drunk last week and logged today → the suggestion still comes', async () => {
    Bottle.findById.mockReturnValue(lean({
      _id: 'b1', vintage: '2016', wineDefinition: WINE, consumedAt: new Date(Date.now() - 7 * DAY),
    }));
    nothingSimilarLeft();
    await checkRestockGap('u1', 'b1', 'c1');
    expect(RestockAlert.create).toHaveBeenCalled();
    expect(createNotification).toHaveBeenCalledWith('u1', 'restock_alert', 'Restock Suggestion', expect.any(String), '/restock');
  });
});
