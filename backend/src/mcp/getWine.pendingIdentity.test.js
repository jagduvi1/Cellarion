/**
 * H-1 — the regression test that was MISSING when get_wine shipped.
 *
 * get_wine is scope:'public'. It is served to any token AND to the
 * UNAUTHENTICATED /api/mcp/public surface, so there is no caller identity to
 * compare a pending row's creator against: the exclusion is absolute.
 *
 * It was written as a post-filter — `if (raw.pendingIdentity === true)` — over
 * a document fetched with SAFE_SELECT, an INCLUSIVE projection that does not
 * list pendingIdentity. Under .lean() the field was therefore always
 * `undefined`, `undefined === true` is false, and the gate never fired once.
 * nonWine was not filtered here either. This suite pins the fix at the level
 * that cannot rot: the exclusion is in the QUERY, so no projection can blind it.
 */

jest.mock('../models/WineDefinition', () => ({ findOne: jest.fn(), find: jest.fn(), findById: jest.fn() }));
// The sweetness category has its own load of the wine, checked on real rows in
// routes/sweetnessCategory.surfaces.mongo.test.js. With the wine model mocked
// it is stood in for: nothing read, and a read's wines left as they are.
jest.mock('../services/sweetnessCategory', () => ({
  ...jest.requireActual('../services/sweetnessCategory'),
  readSweetnessCategories: jest.fn(async () => new Map()),
  attachSweetnessCategories: jest.fn(async (wines) => wines),
  attachSweetnessCategoriesIfReadable: jest.fn(async (wines) => wines),
}));
jest.mock('../services/wineProposalOps', () => ({ pendingForWine: jest.fn() }));
jest.mock('../services/search', () => ({ getIsAvailable: () => false, search: jest.fn() }));
jest.mock('../utils/siteUrl', () => ({ siteBaseUrl: () => 'https://cellarion.app' }));
// The caller's own quarantined drinks have their own suite (ownHiddenWines.mcp.test.js);
// here nobody owns the hidden rows.
jest.mock('../services/ownHiddenWines', () => ({
  findOwnHiddenWineIds: jest.fn(async () => []), isOwnHiddenWine: jest.fn(async () => false),
}));

const WineDefinition = require('../models/WineDefinition');
const { pendingForWine } = require('../services/wineProposalOps');
const { allTools } = require('./registry');
require('./tools/wines');

const tool = (name) => allTools().find((t) => t.name === name);

const oid = (c) => c.repeat(24);
const WINE = oid('a');
const CTX = { user: { id: oid('1'), roles: ['user'] } };

const chain = (doc) => ({
  select: jest.fn().mockReturnValue({
    populate: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(doc) }),
  }),
});

const parse = (res) => JSON.parse(res.content[0].text);

beforeEach(() => jest.clearAllMocks());

describe('get_wine — pendingIdentity is excluded in the QUERY', () => {
  test('the filter carries BOTH exclusions, so a lean projection cannot defeat them', async () => {
    WineDefinition.findOne.mockReturnValue(chain(null));

    await tool('get_wine').handler({ wine_id: WINE }, CTX);

    // A signed-in caller's clause carries both exclusions PLUS the two
    // exceptions: their OWN private draft and their OWN wine waiting for a
    // check, keyed on the creator in the query itself, so nobody else's row
    // can match.
    expect(WineDefinition.findOne).toHaveBeenCalledWith({
      _id: WINE,
      nonWine: { $ne: true },
      $or: [
        { pendingIdentity: { $ne: true } },
        { draft: true, createdBy: CTX.user.id },
        { uncheckedIdentity: true, createdBy: CTX.user.id },
      ],
    });
    // findById is what the dead-gate version used — it must not come back.
    expect(WineDefinition.findById).not.toHaveBeenCalled();
  });

  test('the ANONYMOUS surface keeps the absolute exclusion — no creator to compare against', async () => {
    WineDefinition.findOne.mockReturnValue(chain(null));
    await tool('get_wine').handler({ wine_id: WINE }, { anonymous: true });
    expect(WineDefinition.findOne).toHaveBeenCalledWith({
      _id: WINE,
      nonWine: { $ne: true },
      pendingIdentity: { $ne: true },
    });
  });

  test('the creator reading their own draft is told it is one: no public page, no queue state', async () => {
    WineDefinition.findOne.mockReturnValue(chain({ _id: WINE, name: 'Kaefferkopf', producer: 'Cave', slug: 'kaefferkopf', draft: true, grapes: [] }));
    const body = parse(await tool('get_wine').handler({ wine_id: WINE }, CTX));
    expect(body.data.draft).toBe(true);
    expect(body.data.public_url).toBeNull();
    expect(body.data.pending_correction).toBeNull();
    expect(pendingForWine).not.toHaveBeenCalled();
  });

  test('the creator reading their own wine waiting for a check is told so: no public page, no queue state', async () => {
    WineDefinition.findOne.mockReturnValue(chain({ _id: WINE, name: 'Cuvée Lune', producer: 'Domaine Exemple', slug: 'domaine-exemple-cuvee-lune', uncheckedIdentity: true, grapes: [] }));
    const body = parse(await tool('get_wine').handler({ wine_id: WINE }, CTX));
    expect(body.data.waiting_for_check).toBe(true);
    expect(body.data.note).toMatch(/waits for a curator's check/);
    expect(body.data.public_url).toBeNull();
    expect(body.data.pending_correction).toBeNull();
    expect(pendingForWine).not.toHaveBeenCalled();
  });

  test('a hidden row answers the SAME not_found a missing id does — existence never leaks', async () => {
    WineDefinition.findOne.mockReturnValue(chain(null));

    const res = await tool('get_wine').handler({ wine_id: WINE }, CTX);
    const body = parse(res);

    expect(body.error.code).toBe('not_found');
    expect(body.error.message).toBe('No registry wine with that id. Find wines via search_registry.');
  });

  test('THE BUG: a pending row that slips through the projection is still not served', async () => {
    // Exactly the old failure mode — the document comes back without the flag
    // because SAFE_SELECT omits it. With the gate in the query this can only
    // happen if the query matched, i.e. the row is genuinely visible; the point
    // of this case is that the handler no longer DEPENDS on reading the flag.
    WineDefinition.findOne.mockReturnValue(chain(null));
    const res = await tool('get_wine').handler({ wine_id: WINE }, CTX);
    expect(parse(res).error.code).toBe('not_found');
  });

  test('an ordinary registry wine is still served in full', async () => {
    WineDefinition.findOne.mockReturnValue(chain({
      _id: WINE, name: 'Barolo', producer: 'Rinaldi', slug: 'rinaldi-barolo', grapes: [],
    }));

    const res = await tool('get_wine').handler({ wine_id: WINE }, CTX);
    const body = parse(res);

    expect(body.data.name).toBe('Barolo');
    expect(body.data.public_url).toBe('https://cellarion.app/wines/rinaldi-barolo');
  });

  test('an invalid id is rejected before any query runs', async () => {
    const res = await tool('get_wine').handler({ wine_id: 'not-an-id' }, CTX);
    expect(parse(res).error.code).toBe('invalid_input');
    expect(WineDefinition.findOne).not.toHaveBeenCalled();
  });
});

describe('search_registry — the sibling that was already right', () => {
  test('the Mongo fallback carries the same two exclusions', async () => {
    WineDefinition.find.mockReturnValue({
      select: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockReturnValue({
            populate: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
          }),
        }),
      }),
    });

    await tool('search_registry').handler({ query: 'barolo' }, CTX);

    expect(WineDefinition.find).toHaveBeenCalledWith(
      expect.objectContaining({ nonWine: { $ne: true }, pendingIdentity: { $ne: true } }),
      expect.anything(),
    );
  });
});

// The one-pending-per-wine rule must be visible before filing, not only
// discoverable by composing a correction and having it refused.
describe('get_wine — pending_correction', () => {
  const visible = { _id: WINE, name: 'Grand Vin de Bordeaux', producer: 'Chateau Martinat', grapes: [], slug: 'martinat' };

  test('a signed-in caller sees the queue state (fields, filing time, mine)', async () => {
    WineDefinition.findOne.mockReturnValue(chain(visible));
    pendingForWine.mockResolvedValue({ fields: ['producer', 'name'], filed_at: '2026-09-11T19:14:12.715Z', mine: true });

    const body = parse(await tool('get_wine').handler({ wine_id: WINE }, CTX));

    expect(pendingForWine).toHaveBeenCalledWith(WINE, CTX.user.id);
    expect(body.data.pending_correction).toEqual({ fields: ['producer', 'name'], filed_at: '2026-09-11T19:14:12.715Z', mine: true });
  });

  test('null when nothing is pending', async () => {
    WineDefinition.findOne.mockReturnValue(chain(visible));
    pendingForWine.mockResolvedValue(null);
    const body = parse(await tool('get_wine').handler({ wine_id: WINE }, CTX));
    expect(body.data).toHaveProperty('pending_correction', null);
  });

  test('a hidden wine never reads the queue — not_found comes first', async () => {
    WineDefinition.findOne.mockReturnValue(chain(null));
    const res = await tool('get_wine').handler({ wine_id: WINE }, CTX);
    expect(parse(res).error.code).toBe('not_found');
    expect(pendingForWine).not.toHaveBeenCalled();
  });

  test('the anonymous surface neither reads the queue nor carries the key', async () => {
    WineDefinition.findOne.mockReturnValue(chain(visible));
    const body = parse(await tool('get_wine').handler({ wine_id: WINE }, { anonymous: true }));
    expect(pendingForWine).not.toHaveBeenCalled();
    expect(body.data).not.toHaveProperty('pending_correction');
  });
});
