/**
 * MCP wine_fit and menu_fit, the twins of POST /api/wines/check and /check-list:
 * what they take, what they hand to services/wineCheck, and what they say back.
 *
 * WHY THIS TEST EXISTS:
 * An assistant reads the answer aloud. A rank that comes out as a rating, a
 * "you own none" about a wine nobody looked up, or an average over vintages
 * would be told to the member as fact, and a tool or a field cannot be renamed
 * once assistants use it. The facts themselves are in
 * services/wineCheck.mongo.test.js.
 */
jest.mock('../services/wineCheck', () => ({ checkWine: jest.fn(), checkWines: jest.fn() }));

const z = require('zod');
const { checkWine, checkWines } = require('../services/wineCheck');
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

test('a wine found by its short name is told as a probable one, with the way to say that it is another', async () => {
  answers({ ...KNOWN, likely: true });
  const { summary, data } = await ask({ name: 'Bandol', producer: 'Tempier', country: 'France' });
  expect(summary).toMatch(/^Probably Bandol Rouge — Domaine Tempier: 3 bottle/);
  expect(data).toMatchObject({ wine: TOLD, likely: true, guidance: expect.stringMatching(/say its whole name.*none_of_candidates:true/) });
});

describe('menu_fit', () => {
  const menu = allTools().find((t) => t.name === 'menu_fit');
  const read = async (args) => JSON.parse((await menu.handler(args, CTX)).content[0].text);
  const M = (name, producer) => ({ name, producer, country: 'France' });

  test('is a read tool, and is named in the instructions beside the one for one wine', () => {
    expect(menu.scope).toBe('read');
    expect(menu.annotations.readOnlyHint).toBe(true);
    expect(toolsForScopes([]).map((t) => t.name)).not.toContain('menu_fit');
    expect(INSTRUCTIONS).toMatch(/menu_fit = the same for a whole wine list/);
  });

  // Counted as one call, a caller could have fifty wines looked up for the price of one.
  test('a list counts as its wines against the budget for calls, and past it nothing is looked up', async () => {
    const { withinCallBudget, USER_CALL_MAX } = require('./callBudget');
    const busy = { ...CTX, user: { id: oid('b') } };
    const wines = Array.from({ length: 10 }, (_, i) => M(`Cuvée ${i}`, 'Domaine Tempier'));
    checkWines.mockResolvedValue(wines.map(() => ({ ok: true, data: UNKNOWN })));
    // What mcp/server charges for the call itself, and all but the last nine of the window.
    expect(withinCallBudget(busy, USER_CALL_MAX - 9)).toBe(true);
    expect(JSON.parse((await menu.handler({ wines }, busy)).content[0].text).data.wines).toHaveLength(10);
    checkWines.mockClear();
    const refused = await menu.handler({ wines: wines.slice(0, 2) }, busy);
    expect([refused.isError, JSON.parse(refused.content[0].text).error.code]).toEqual([true, 'rate_limited']);
    expect(checkWines).not.toHaveBeenCalled();
  });

  test('hands the whole list over in one call and answers in its order, each wine short', async () => {
    const similar = [{ wine: { ...IDENTITY, name: 'La Migoua' } }];
    checkWines.mockResolvedValue([
      { ok: true, data: { ...KNOWN, similar } },
      { ok: true, data: { ...KNOWN, likely: true, wished: { onWishlist: false, vintages: [] } } },
      { ok: true, data: { ...UNKNOWN, candidates: [{ wine: IDENTITY, score: 0.8 }] } },
      { ok: true, data: { ...UNKNOWN, fit: { percentile: null, missing: 'type_needed' } } },
      { ok: false, status: 400, body: { error: 'country is required' } },
    ]);
    const wines = [M('Bandol Rouge', 'Domaine Tempier'), M('Bandol', 'Tempier'), M('Bandol', 'T.'), M('Cuvée X'), { name: 'Y' }];
    const { summary, data } = await read({ wines });
    expect(checkWines).toHaveBeenCalledWith({ req: REQ, userId: oid('a'), via: 'mcp' }, wines.map((newWine) => ({ newWine })));
    expect(summary).toBe('2 of 5 wine(s) in the registry, 1 unsure, see candidates, 1 not known, 1 could not be read, see error');
    expect(data.wines).toEqual([
      {
        n: 1, asked: 'Domaine Tempier — Bandol Rouge', match: 'sure', wine: TOLD, on_wishlist: true, closeness: 85, similar_at_home: ['Domaine Tempier — La Migoua'],
        owned: { bottles: 3, on_order: 6, vintages: [{ vintage: '2015', bottles: 3, on_order: 0 }, { vintage: '2020', bottles: 0, on_order: 6 }] },
        rated: { rating_scale: '100', vintages: [{ vintage: '2012', average: 91, count: 2 }] },
      },
      expect.objectContaining({ n: 2, match: 'likely', wine: TOLD, on_wishlist: false }),
      { n: 3, asked: 'T. — Bandol', match: 'unsure', candidates: [{ wine_id: oid('f'), name: 'Domaine Tempier — Bandol Rouge' }], closeness: 40, similar_at_home: [] },
      { n: 4, asked: 'Cuvée X', match: 'unknown', closeness: null, similar_at_home: [] },
      { n: 5, asked: 'Y', error: 'country is required' },
    ]);
  });

  test('takes a list of one to fifty wines', () => {
    const schema = z.object(menu.inputSchema);
    const of = (n) => schema.safeParse({ wines: Array.from({ length: n }, () => M('Bandol')) }).success;
    expect([0, 1, 50, 51].map(of)).toEqual([false, true, true, false]);
  });

  test('its description keeps a closeness from being read out as a rating, and a guess from being told as a fact', () => {
    expect(menu.description).toMatch(/closeness is how near[^.]+NOT a rating/);
    expect(menu.description).toMatch(/never as points/);
    expect(menu.description).toMatch(/likely: the registry wine a short name most probably means, so say its whole name/);
  });
});
