/**
 * MCP wine_fit, the twin of POST /api/wines/check: what it takes, what it
 * hands to services/wineCheck, and what it says back.
 *
 * WHY THIS TEST EXISTS:
 * An assistant reads the answer aloud. A rank that comes out as a rating, a
 * "you own none" about a wine nobody looked up, or an average over vintages
 * would be told to the member as fact, and a tool or a field cannot be renamed
 * once assistants use it. The facts themselves are in
 * services/wineCheck.mongo.test.js.
 */
jest.mock('../services/wineCheck', () => ({ checkWine: jest.fn() }));

const z = require('zod');
const { checkWine } = require('../services/wineCheck');
const { allTools, toolsForScopes } = require('./registry');
const { INSTRUCTIONS } = require('./instructions');
require('./tools/wineFit');

const tool = allTools().find((t) => t.name === 'wine_fit');
const oid = (c) => c.repeat(24);
const REQ = { ip: '1.2.3.4' };
const CTX = { user: { id: oid('a') }, scopes: ['read'], req: REQ };
const ask = async (args) => JSON.parse((await tool.handler(args, CTX)).content[0].text);
const answers = (data) => checkWine.mockResolvedValue({ ok: true, data });

const IDENTITY = {
  _id: oid('f'), name: 'Bandol Rouge', producer: 'Domaine Tempier', appellation: 'Bandol', type: 'red',
  country: { _id: oid('1'), name: 'France' }, region: { _id: oid('2'), name: 'Provence' },
};
const TOLD = {
  wine_id: oid('f'), name: 'Bandol Rouge', producer: 'Domaine Tempier', type: 'red', country: 'France', region: 'Provence', appellation: 'Bandol',
};
const URL = 'https://cellarion.example/wines/tempier-bandol';
const KNOWN = {
  wine: { ...IDENTITY, url: URL },
  candidates: [],
  owned: { bottles: 3, onOrder: 6, vintages: [{ vintage: '2015', bottles: 3, onOrder: 0 }, { vintage: '2020', bottles: 0, onOrder: 6 }] },
  rated: { ratingScale: '100', vintages: [{ vintage: '2012', average: 91, count: 2 }] },
  wished: { onWishlist: true, vintages: ['2016', '2018'] },
  fit: { percentile: 85, missing: null },
};
const UNKNOWN = { wine: null, candidates: [], owned: null, rated: null, wished: null, fit: { percentile: 40, missing: null } };

beforeEach(() => { jest.clearAllMocks(); answers(KNOWN); });

test('is a read tool: listed for a read token, never on the anonymous surface, and spends no change budget', () => {
  expect(tool.scope).toBe('read');
  expect(tool.annotations.readOnlyHint).toBe(true);
  expect(toolsForScopes(['read']).map((t) => t.name)).toContain('wine_fit');
  expect(toolsForScopes([]).map((t) => t.name)).not.toContain('wine_fit');
});

test('is named early in the instructions, inside what a client that cuts them short still delivers', () => {
  expect(INSTRUCTIONS.indexOf('wine_fit')).toBeGreaterThan(-1);
  expect(INSTRUCTIONS.indexOf('wine_fit')).toBeLessThan(4000);
});

test('hands the caller and the wine to the shared service, by id or as described, never both', async () => {
  const caller = { req: REQ, userId: oid('a'), via: 'mcp' };
  await ask({ wine_id: oid('f') });
  expect(checkWine).toHaveBeenLastCalledWith(caller, { wineDefinition: oid('f') });

  const described = { name: 'Bandol', producer: 'Domaine Tempier', country: 'France', grapes: ['Mourvèdre'] };
  await ask(described);
  expect(checkWine).toHaveBeenLastCalledWith(caller, { newWine: described });
  await ask({ ...described, none_of_candidates: true });
  expect(checkWine).toHaveBeenLastCalledWith(caller, { newWine: { ...described, confirmCreate: true } });

  checkWine.mockClear();
  for (const args of [{}, { none_of_candidates: true }, { wine_id: oid('f'), name: 'Bandol' }]) {
    expect((await ask(args)).error.code).toBe('invalid_input');
  }
  expect(checkWine).not.toHaveBeenCalled();
});

test('says what the user owns, how they rated it and which years they wish for, and the closeness in words', async () => {
  const { summary, data } = await ask({ wine_id: oid('f') });
  expect(data).toEqual({
    wine: { ...TOLD, public_url: URL },
    owned: { bottles: 3, on_order: 6, vintages: [{ vintage: '2015', bottles: 3, on_order: 0 }, { vintage: '2020', bottles: 0, on_order: 6 }] },
    rated: { rating_scale: '100', vintages: [{ vintage: '2012', average: 91, count: 2 }] },
    wished: { on_wishlist: true, vintages: ['2016', '2018'] },
    fit: { percentile: 85 },
    fit_missing: null,
  });
  // Not "the user rated": in a shared cellar somebody else may have.
  expect(summary).toBe('Bandol Rouge — Domaine Tempier: 3 bottle(s) in cellars the user owns or may edit, 6 on order, '
    + "1 vintage(s) of it rated there, on the wishlist (years named: 2016, 2018), closer to the user's wines than 85 % of the registry");
});

test('a wish that tells no year is on the wishlist, and nothing is said of a year', async () => {
  answers({ ...KNOWN, wished: { onWishlist: true, vintages: [] } });
  const { summary, data } = await ask({ wine_id: oid('f') });
  expect(data.wished).toEqual({ on_wishlist: true, vintages: [] });
  expect(summary).toContain(', on the wishlist, closer to');
});

test('a wine the user has nothing of, and a closeness that cannot be told', async () => {
  answers({
    ...KNOWN, wine: { ...KNOWN.wine, producer: null, url: null },
    owned: { bottles: 0, onOrder: 0, vintages: [] }, rated: { ratingScale: '5', vintages: [] },
    wished: { onWishlist: false, vintages: [] }, fit: { percentile: null, missing: 'too_few_wines' },
  });
  const { summary, data } = await ask({ wine_id: oid('f') });
  expect(data).toMatchObject({ wine: { public_url: null }, owned: { bottles: 0 }, wished: { on_wishlist: false, vintages: [] }, fit: null, fit_missing: 'too_few_wines' });
  // The bottle may stand in a cellar they may only view, and they may have rated the wine in a review.
  expect(summary).toBe('Bandol Rouge: none in cellars the user owns or may edit, no bottle of it rated there, not on the wishlist, closeness not known');
});

test('the furthest place of all is a closeness, not a missing one', async () => {
  answers({ ...KNOWN, fit: { percentile: 0, missing: null } });
  expect((await ask({ wine_id: oid('f') })).data).toMatchObject({ fit: { percentile: 0 }, fit_missing: null });
});

test('several close wines are candidates with their ids, and nothing is said about the user', async () => {
  answers({ wine: null, candidates: [{ wine: IDENTITY, score: 0.91 }], owned: null, rated: null, wished: null, fit: null });
  const { data } = await ask({ name: 'Bandol', country: 'France' });
  expect(data).toEqual({ candidates: [{ ...TOLD, score: 0.91 }], guidance: expect.stringMatching(/that wine_id.*none_of_candidates/) });
});

test('a wine the registry does not know: its closeness, and no claim about owning it', async () => {
  answers(UNKNOWN);
  const { summary, data } = await ask({ name: 'Ukänt', country: 'France' });
  expect(data).toEqual({
    wine: null, owned: null, rated: null, wished: null, fit: { percentile: 40 }, fit_missing: null, guidance: expect.stringMatching(/rated and wished cannot be told.*search_bottles/),
  });
  expect(summary).toBe("Not in the registry: closer to the user's wines than 40 % of the registry");
});

test('a refusal of the service keeps its reason', async () => {
  for (const [status, code] of [[400, 'invalid_input'], [404, 'not_found'], [409, 'conflict'], [500, 'unavailable']]) {
    checkWine.mockResolvedValue({ ok: false, status, body: { error: 'why' } });
    const res = await tool.handler({ wine_id: oid('f') }, CTX);
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.content[0].text).error).toEqual({ code, message: 'why' });
  }
});

test('its description keeps a closeness from being read out as a rating', () => {
  expect(tool.description).toMatch(/closeness, NOT a rating/);
  expect(tool.description).toMatch(/never as points or a predicted rating/);
});

test('its description says which cellars count, and how to find the bottles of one that is shared', () => {
  expect(tool.description).toMatch(/in cellars the user owns or may edit/);
  expect(tool.description).toMatch(/search_bottles, with cellar_id for a shared cellar; one the user may only view is not counted here/);
});

test('its description and the instructions say that it tells of the wishlist for one wine, and which tool reads the list', () => {
  expect(tool.description).toMatch(/is it on their wishlist/);
  expect(tool.description).toMatch(/list_wishlist has each wish, and the rest of the list/);
  expect(INSTRUCTIONS).toMatch(/wine_fit = [^,]+, by id or[^:]+: does the user have it, how is it rated, is it on their wishlist/);
});

test('its description lets nobody conclude from the years that any year will do, or that another year is the wrong one', () => {
  expect(tool.description).toMatch(/empty beside on_wishlist:true means that no single year is known, so say only that it is on the wishlist/);
  expect(tool.description).toMatch(/A year that is not among them may still be wished for/);
  expect(tool.description).not.toMatch(/any year/);
});

test('its input is what the schema takes', () => {
  const schema = z.object(tool.inputSchema);
  expect(schema.safeParse({ name: 'Bandol', country: 'France', type: 'red', grapes: ['Mourvèdre'], none_of_candidates: true }).success).toBe(true);
  expect(schema.safeParse({ name: 'Bandol', type: 'orange' }).success).toBe(false);
});
