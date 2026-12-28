/**
 * Cellar chat — honest scoping of the RAG context.
 *
 * The model only ever sees the chatMaxResults most relevant bottles. Without
 * being told the cellar's true size it presents that selection AS the cellar,
 * and the user concludes the AI knows only a handful of their bottles. These
 * tests pin the three context shapes: matches (total + selection disclaimer),
 * empty search over a non-empty cellar (explicitly not empty), and a genuinely
 * empty cellar.
 */

const chain = (result) => {
  const c = {};
  for (const m of ['populate', 'sort', 'skip', 'limit', 'select']) c[m] = jest.fn(() => c);
  c.lean = jest.fn(() => Promise.resolve(result));
  c.then = (res, rej) => Promise.resolve(result).then(res, rej);
  return c;
};

jest.mock('../config/aiConfig', () => ({
  get: jest.fn(() => ({
    chatEnabled: true,
    chatSystemPrompt: 'sys',
    chatModel: 'model-x',
    chatModelFallback: null,
    chatMaxTokens: 800,
    chatTopK: 30,
    chatMaxResults: 5,
    chatMaxHistoryTurns: 10,
    vectorIndex: 'v1',
    embeddingModel: 'embed-x',
  })),
}));
jest.mock('./aiProvider', () => ({
  assertConfigured: jest.fn(),
  getChatClient: jest.fn(),
}));
jest.mock('../utils/aiResponse', () => ({
  textFromResponse: jest.fn(() => 'answer'),
  thinkingOff: jest.fn(() => ({})),
}));
jest.mock('./embedding', () => ({
  isEmbeddingConfigured: jest.fn(() => true),
  embedSingle: jest.fn(async () => [0.1, 0.2]),
}));
jest.mock('./vectorStore', () => ({ search: jest.fn(async () => []) }));
jest.mock('../models/Bottle', () => ({
  distinct: jest.fn(), countDocuments: jest.fn(), find: jest.fn(), aggregate: jest.fn(async () => []),
}));
// Cellar.find({...}).distinct('_id') — the live-cellar resolution (see
// 'deleted cellars are not the cellar' below).
jest.mock('../models/Cellar', () => ({
  find: jest.fn(() => ({ distinct: jest.fn(async () => []) })),
}));
jest.mock('../models/WineVintagePrice', () => ({ aggregate: jest.fn(async () => []) }));
jest.mock('../utils/maturityUtils', () => ({
  buildProfileMap: jest.fn(async () => new Map()),
  classifyMaturity: jest.fn(() => null),
  maturityLabel: jest.fn(() => null),
}));

const mongoose = require('mongoose');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const vectorStore = require('./vectorStore');
const aiProvider = require('./aiProvider');
const { chat } = require('./aiChat');

const USER = 'a'.repeat(24);
const WD = new mongoose.Types.ObjectId();
const LIVE_CELLAR = new mongoose.Types.ObjectId();

/** What Cellar.find({deletedAt:null,...}).distinct('_id') should return. */
const withLiveCellars = (ids) => Cellar.find.mockReturnValue({ distinct: jest.fn(async () => ids) });

/** Wire the mocked Claude client; returns a getter for the sent user content. */
function wireClient() {
  const create = jest.fn(async () => ({ content: [{ type: 'text', text: 'answer' }] }));
  aiProvider.getChatClient.mockReturnValue({ messages: { create } });
  return () => {
    const params = create.mock.calls[0][0];
    return params.messages[params.messages.length - 1].content;
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  withLiveCellars([LIVE_CELLAR]);   // one live cellar unless a test says otherwise
});

describe('chat context honest scoping', () => {
  test('matches: context states the cellar total and that the list is a selection', async () => {
    const sent = wireClient();
    Bottle.distinct.mockResolvedValue([String(WD)]);
    Bottle.countDocuments.mockResolvedValue(71);
    vectorStore.search.mockResolvedValue([
      { score: 0.9, wineDefinitionId: String(WD), vintage: '2015' },
    ]);
    Bottle.find.mockReturnValue(chain([{
      _id: new mongoose.Types.ObjectId(),
      vintage: '2015',
      wineDefinition: { _id: WD, name: 'Barolo', producer: 'P', type: 'red', grapes: [], region: null, country: null },
    }]));

    await chat(USER, 'something red tonight?', { useQueryExpansion: false });
    const content = sent();
    expect(content).toMatch(/holds 71 active bottle\(s\)/);
    expect(content).toMatch(/only the most relevant to this question — NOT the whole cellar/);
    expect(content).toMatch(/Available wines from the user's cellar/);
  });

  test('the notes an add-on may have written are not read to the model, the member\'s own are', async () => {
    const sent = wireClient();
    Bottle.distinct.mockResolvedValue([String(WD)]);
    Bottle.countDocuments.mockResolvedValue(3);
    vectorStore.search.mockResolvedValue([{ score: 0.9, wineDefinitionId: String(WD), vintage: '2015' }]);
    const wine = { _id: WD, name: 'Barolo', producer: 'P', type: 'red', grapes: [], region: null, country: null };
    const bottle = (over) => ({ _id: new mongoose.Types.ObjectId(), vintage: '2015', wineDefinition: wine, ...over });
    for (const [over, isRead] of [[{}, true], [{ addOn: 'addon_1' }, false], [{ editedAddOn: 'addon_1' }, false]]) {
      Bottle.find.mockReturnValue(chain([bottle({ notes: 'For the summer house', ...over })]));
      await chat(USER, 'something red tonight?', { useQueryExpansion: false });
      const create = aiProvider.getChatClient.mock.results.at(-1).value.messages.create;
      expect([over, JSON.stringify(create.mock.calls.at(-1)[0].messages).includes('summer house')]).toEqual([over, isRead]);
    }
    expect(Bottle.find.mock.calls.at(-1)[1]).toBe('+addOn +editedAddOn');
    expect(sent()).toMatch(/Barolo/);
  });

  test('empty search over a non-empty cellar: context says the cellar is NOT empty', async () => {
    const sent = wireClient();
    Bottle.distinct.mockResolvedValue([String(WD)]);
    Bottle.countDocuments.mockResolvedValue(71);
    vectorStore.search.mockResolvedValue([]);

    await chat(USER, 'wines from the moon?', { useQueryExpansion: false });
    const content = sent();
    expect(content).toMatch(/holds 71 active bottle\(s\)/);
    expect(content).toMatch(/the cellar is not empty/);
  });

  test('genuinely empty cellar: context says so without inventing a total', async () => {
    const sent = wireClient();
    Bottle.distinct.mockResolvedValue([]);
    Bottle.countDocuments.mockResolvedValue(0);

    await chat(USER, 'what do I own?', { useQueryExpansion: false });
    expect(sent()).toMatch(/no active bottles in their cellar/);
    expect(vectorStore.search).not.toHaveBeenCalled();
  });
});

/**
 * Deleting a cellar is a SOFT delete: the bottles keep deletedAt: null so a
 * restore can bring them back. Scoping by `user` alone therefore counts wine
 * the user believes they threw away, and a small cellar is reported many
 * times its size. Making the total prominent without this scoping only
 * publishes the wrong number more loudly.
 */
describe('deleted cellars are not the cellar', () => {
  test('every bottle query is scoped to LIVE cellars', async () => {
    wireClient();
    Bottle.distinct.mockResolvedValue([String(WD)]);
    Bottle.countDocuments.mockResolvedValue(71);
    vectorStore.search.mockResolvedValue([
      { score: 0.9, wineDefinitionId: String(WD), vintage: '2015' },
    ]);
    Bottle.find.mockReturnValue(chain([{
      _id: new mongoose.Types.ObjectId(), vintage: '2015',
      wineDefinition: { _id: WD, name: 'Barolo', producer: 'P', type: 'red', grapes: [], region: null, country: null },
    }]));

    await chat(USER, 'something red?', { useQueryExpansion: false });

    // Only live cellars are ever asked for.
    expect(Cellar.find).toHaveBeenCalledWith(expect.objectContaining({ deletedAt: null }));
    // The wine pre-filter, the total, and the wine list all carry the same
    // cellar constraint — if they ever diverge the model is told two different
    // cellars in one prompt.
    expect(Bottle.distinct.mock.calls[0][1]).toMatchObject({ cellar: { $in: [LIVE_CELLAR] } });
    expect(Bottle.countDocuments.mock.calls[0][0]).toMatchObject({ cellar: { $in: [LIVE_CELLAR] } });
    expect(Bottle.find.mock.calls[0][0]).toMatchObject({ cellar: { $in: [LIVE_CELLAR] } });
    // The vector search itself only ever compares the user's own wines.
    expect(vectorStore.search.mock.calls[0][1]).toMatchObject({ wineIds: [String(WD)] });
  });

  test('per-wine bottle counts are scoped too, so "you have N" cannot overstate', async () => {
    wireClient();
    Bottle.distinct.mockResolvedValue([String(WD)]);
    Bottle.countDocuments.mockResolvedValue(71);
    vectorStore.search.mockResolvedValue([
      { score: 0.9, wineDefinitionId: String(WD), vintage: '2015' },
    ]);
    Bottle.find.mockReturnValue(chain([{
      _id: new mongoose.Types.ObjectId(), vintage: '2015',
      wineDefinition: { _id: WD, name: 'Barolo', producer: 'P', type: 'red', grapes: [], region: null, country: null },
    }]));

    await chat(USER, 'how many Barolo?', { useQueryExpansion: false });

    const countStage = Bottle.aggregate.mock.calls[0][0][0].$match;
    expect(countStage).toMatchObject({ cellar: { $in: [LIVE_CELLAR] } });
  });

  test('a user whose only cellars are deleted matches NOTHING, not everything', async () => {
    // The empty-array trap: `if (cellarIds?.length)` would skip the filter and
    // silently widen the scope back to every bottle the user has ever owned.
    // One prod user is in exactly this state — 0 live bottles, 132 stranded.
    withLiveCellars([]);
    const sent = wireClient();
    Bottle.distinct.mockResolvedValue([]);
    Bottle.countDocuments.mockResolvedValue(0);

    await chat(USER, 'what do I own?', { useQueryExpansion: false });

    expect(Bottle.distinct.mock.calls[0][1]).toMatchObject({ cellar: { $in: [] } });
    expect(sent()).toMatch(/no active bottles in their cellar/);
  });
});

/**
 * Issue #1421: a cellar shared with an editor was reported as EMPTY by Cellar
 * Chat, although the editor could see, place, add and remove every bottle.
 * The live-cellar list already included shared cellars (members.user), but
 * every bottle query ALSO required `user: <asker>` — and in a shared cellar the
 * owner added the bottles. The cellar list is the scope; the bottle's owner is
 * not.
 */
describe('shared cellars', () => {
  const SHARED_CELLAR = new mongoose.Types.ObjectId();
  const EDITOR = 'b'.repeat(24);

  test('an editor of a shared cellar gets the owner\'s bottles', async () => {
    withLiveCellars([SHARED_CELLAR]);
    const sent = wireClient();
    Bottle.distinct.mockResolvedValue([String(WD)]);
    Bottle.countDocuments.mockResolvedValue(12);
    vectorStore.search.mockResolvedValue([
      { score: 0.9, wineDefinitionId: String(WD), vintage: '2015' },
    ]);
    Bottle.find.mockReturnValue(chain([{
      _id: new mongoose.Types.ObjectId(), vintage: '2015', user: 'c'.repeat(24), // added by the owner
      wineDefinition: { _id: WD, name: 'Chablis', producer: 'P', type: 'white', grapes: [], region: null, country: null },
    }]));

    await chat(EDITOR, 'what pairs with grilled salmon?', { useQueryExpansion: false });

    // Shared cellars are resolved through membership.
    expect(Cellar.find).toHaveBeenCalledWith(expect.objectContaining({
      $or: expect.arrayContaining([{ 'members.user': EDITOR }]),
    }));
    const content = sent();
    expect(content).toMatch(/holds 12 active bottle\(s\)/);
    expect(content).toMatch(/Chablis/);
    expect(content).not.toMatch(/no active bottles/);
  });

  test('no bottle query filters on the bottle owner', async () => {
    withLiveCellars([SHARED_CELLAR]);
    wireClient();
    Bottle.distinct.mockResolvedValue([String(WD)]);
    Bottle.countDocuments.mockResolvedValue(12);
    vectorStore.search.mockResolvedValue([
      { score: 0.9, wineDefinitionId: String(WD), vintage: '2015' },
    ]);
    Bottle.find.mockReturnValue(chain([{
      _id: new mongoose.Types.ObjectId(), vintage: '2015',
      wineDefinition: { _id: WD, name: 'Chablis', producer: 'P', type: 'white', grapes: [], region: null, country: null },
    }]));

    await chat(EDITOR, 'something white?', { useQueryExpansion: false });

    const filters = [
      Bottle.distinct.mock.calls[0][1],
      Bottle.countDocuments.mock.calls[0][0],
      Bottle.find.mock.calls[0][0],
      Bottle.aggregate.mock.calls[0][0][0].$match,
    ];
    for (const f of filters) {
      expect(f).not.toHaveProperty('user');
      expect(f.cellar.$in.map(String)).toEqual([String(SHARED_CELLAR)]);
    }
  });
});
