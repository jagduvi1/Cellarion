/**
 * set_wine_profile and the 1–5 structure levels: the tool's own part.
 *
 * The rules live in services/wineProfileOps (covered in
 * wineProfileOps.levels.test.js) and run here for real. This suite holds what
 * the tool adds: the snake_case parameters and their bounds, the levels in
 * its answer, what it says happened to the provenance, and the refusals.
 */
jest.mock('../models/WineDefinition', () => ({ findById: jest.fn() }));
jest.mock('../models/Cellar', () => ({ find: jest.fn(), findById: jest.fn() }));
jest.mock('../models/Bottle', () => ({ find: jest.fn(), findById: jest.fn() }));
jest.mock('../models/Grape', () => ({ findOne: jest.fn() }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/search', () => ({ indexWine: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/embeddingJob', () => ({ reembedActiveVintages: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./actionLedger', () => ({ logAction: jest.fn().mockResolvedValue(undefined) }));

const { z } = require('zod');
const WineDefinition = require('../models/WineDefinition');
const { logAudit } = require('../services/audit');
const { logAction } = require('./actionLedger');
const { allTools } = require('./registry');
require('./tools/somm/wineProfile');

const tool = () => allTools().find((t) => t.name === 'set_wine_profile');
const parse = (res) => JSON.parse(res.content[0].text);
const WINE_ID = 'f'.repeat(24);
const ME = 'a'.repeat(24);
const SOMM_CTX = { user: { id: ME, roles: ['somm'] }, scopes: ['read', 'write'], req: { user: { id: ME, roles: ['somm'] }, headers: {} } };

const wine = (aiProfile) => {
  const w = {
    _id: WINE_ID, name: 'Cannubi', producer: 'Example Estate', type: 'red', grapes: [],
    aiProfile,
    markModified: jest.fn(),
    save: jest.fn().mockResolvedValue(undefined),
  };
  WineDefinition.findById.mockResolvedValue(w);
  return w;
};
const aiProfile = (over = {}) => ({
  body: 'full', tannin: 'high', acidity: 'medium', sweetness: 'dry',
  flavors: ['rose', 'tar'], foodPairings: [], description: 'Roses and tar.', source: 'ai', confidence: 0.8,
  ...over,
});
const call = async (args) => parse(await tool().handler({ wine_id: WINE_ID, ...args }, SOMM_CTX));

beforeEach(() => jest.clearAllMocks());

test('each axis has a level parameter: a whole number from 1 to 5, or null', () => {
  const input = z.object(tool().inputSchema);
  const ok = (args) => input.safeParse({ wine_id: WINE_ID, ...args }).success;
  for (const p of ['body_level', 'tannin_level', 'acidity_level', 'sweetness_level']) {
    expect(ok({ [p]: 1 })).toBe(true);
    expect(ok({ [p]: 5 })).toBe(true);
    expect(ok({ [p]: null })).toBe(true);
    expect(ok({ [p]: 0 })).toBe(false);
    expect(ok({ [p]: 6 })).toBe(false);
    expect(ok({ [p]: 2.5 })).toBe(false);
  }
  expect(tool().description).toMatch(/body_level, tannin_level, acidity_level and sweetness_level/);
});

test('levels alone refine a published profile: the words follow, the provenance stays', async () => {
  const w = wine(aiProfile());
  const res = await call({ body_level: 5, tannin_level: 4, acidity_level: 4, sweetness_level: 1 });

  expect(res.error).toBeUndefined();
  expect(w.aiProfile).toMatchObject({
    body: 'full', bodyLevel: 5, tannin: 'medium', tanninLevel: 4, acidity: 'medium', acidityLevel: 4, sweetness: 'dry', sweetnessLevel: 1,
    source: 'ai',
  });
  expect(w.save).toHaveBeenCalledTimes(1);
  expect(res.summary).toBe('Example Estate — Cannubi updated (levels or serving trait changed — provenance unchanged)');
  expect(res.data.updated_fields).toEqual(['bodyLevel', 'tanninLevel', 'acidityLevel', 'sweetnessLevel']);
  expect(res.data.profile).toMatchObject({
    body: 'full', tannin: 'medium', acidity: 'medium', sweetness: 'dry',
    body_level: 5, tannin_level: 4, acidity_level: 4, sweetness_level: 1,
    source: 'ai',
  });
  expect(res.data.note).toMatch(/do not verify the profile/);
  // Audited and undoable like every other profile write.
  expect(logAudit).toHaveBeenCalledWith(SOMM_CTX.req, 'somm.wineProfile.update', { type: 'wine', id: WINE_ID },
    expect.objectContaining({ fields: ['bodyLevel', 'tanninLevel', 'acidityLevel', 'sweetnessLevel'], previousSource: 'ai', via: 'mcp' }));
  expect(logAction).toHaveBeenCalledWith(SOMM_CTX, expect.objectContaining({
    tool: 'set_wine_profile',
    prev: expect.objectContaining({ tannin: 'high', tanninLevel: null }),
  }));
});

test('levels written with the profile are part of the curation', async () => {
  const w = wine({});
  const res = await call({ description: 'Authored from the estate\'s notes.', body: 'full', body_level: 5, tannin_level: 5 });
  expect(res.error).toBeUndefined();
  expect(w.aiProfile).toMatchObject({ source: 'curator', body: 'full', bodyLevel: 5, tannin: 'high', tanninLevel: 5 });
  expect(res.summary).toMatch(/now curator-verified/);
  expect(res.data.profile).toMatchObject({ body_level: 5, tannin_level: 5, acidity_level: null, sweetness_level: null });
});

test('a profile with no levels answers them as null', async () => {
  wine(aiProfile());
  const res = await call({ description: 'Rewritten.' });
  expect(res.data.profile).toMatchObject({ body_level: null, tannin_level: null, acidity_level: null, sweetness_level: null });
});

test('a word that disagrees with its level is refused and nothing is saved', async () => {
  const w = wine(aiProfile());
  const res = await call({ tannin: 'high', tannin_level: 4 });
  expect(res.error.code).toBe('invalid_input');
  expect(res.error.message).toBe('tanninLevel 4 is "medium+", which reads as tannin "medium": leave tannin out, or send "medium"');
  expect(w.save).not.toHaveBeenCalled();
});

test.each([
  ['no profile yet', {}, /no tasting profile yet/],
  ['a withheld profile', { heldAt: new Date(), heldReason: 'low_confidence', source: 'ai' }, /withheld/],
])('levels alone on a wine with %s are refused and nothing is saved', async (_, profile, message) => {
  const w = wine(profile);
  const res = await call({ tannin_level: 4 });
  expect(res.error.code).toBe('invalid_input');
  expect(res.error.message).toMatch(message);
  expect(w.save).not.toHaveBeenCalled();
  expect(logAudit).not.toHaveBeenCalled();
});

test('the serving trait alone also leaves the provenance, and says so', async () => {
  const w = wine(aiProfile());
  const res = await call({ serving_temperature_c: { min: 16, max: 18 } });
  expect(w.aiProfile.source).toBe('ai');
  expect(res.summary).toMatch(/provenance unchanged/);
});
