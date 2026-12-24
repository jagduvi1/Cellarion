/**
 * Which wines may be on a wine list: services/wineListData, listableWineFilter
 * for what the picker shows, addableWineFilter for what a person adds, and what
 * a list shows, to guests and members alike (loadWineMap).
 *
 * loadWineMap feeds routes/wineListPublic.js, which has NO auth at all, so the
 * wine query is the one place that decides what the open internet sees. The
 * rule (a member must be able to save a list of a cellar of theirs): every
 * published registry wine, plus the pending-identity rows of the people it is
 * asked for — created by one of them, or held by a bottle in a cellar one of
 * them owns or belongs to. A stranger's hidden row is never queried for, so it
 * drops out exactly like a deleted wine. Expressed as a QUERY filter on
 * purpose: pendingIdentity/createdBy are not in the projection, and a
 * post-filter on an absent field passes every row.
 */

jest.mock('../models/WineDefinition', () => ({ find: jest.fn() }));
jest.mock('../models/Bottle', () => ({ aggregate: jest.fn().mockResolvedValue([]), distinct: jest.fn() }));
jest.mock('../models/Cellar', () => ({ find: jest.fn() }));

const WineDefinition = require('../models/WineDefinition');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const { loadWineMap, listableWineFilter, addableWineFilter } = require('./wineListData');
const { editableCellars } = require('../utils/cellarAccess');

const oid = (c) => c.repeat(24);
const OWNER = oid('1');
const EDITOR = oid('2');
const VIEWER = oid('3');
const OK_WINE = oid('a');
const OWN_PENDING = oid('b');
const HELD_PENDING = oid('d');
const STRANGER_PENDING = oid('e');
const CELLAR = oid('c');
const SHARED_CELLAR = oid('f');
const ALL = [OK_WINE, OWN_PENDING, HELD_PENDING, STRANGER_PENDING];

const chain = (docs) => ({
  select: jest.fn().mockReturnValue({
    populate: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(docs) }),
  }),
});

const HOME = { _id: CELLAR, user: OWNER, members: [{ user: EDITOR, role: 'editor' }] };
const list = {
  user: OWNER,
  cellar: CELLAR,
  structureMode: 'custom',
  sections: [{
    entries: [
      { wine: OK_WINE, vintage: '2019', bottleSize: '750ml' },
      { wine: OWN_PENDING, vintage: '2020', bottleSize: '750ml' },
      { wine: HELD_PENDING, vintage: '2021', bottleSize: '750ml' },
      { wine: STRANGER_PENDING, vintage: '2022', bottleSize: '750ml' },
    ],
  }],
};

/** The one query for the hidden rows; with rows the documents a list is made of. */
const hiddenAre = (ids, docs = []) => WineDefinition.find.mockImplementation((filter) => (
  Object.keys(filter).length === 2 && filter.pendingIdentity === true ? { distinct: jest.fn().mockResolvedValue(ids) } : chain(docs)));

beforeEach(() => {
  jest.clearAllMocks();
  hiddenAre([OWN_PENDING, HELD_PENDING, STRANGER_PENDING]);
  Cellar.find.mockReturnValue({ distinct: jest.fn().mockResolvedValue([CELLAR, SHARED_CELLAR]) });
  Bottle.distinct.mockResolvedValue([HELD_PENDING]);
});

describe('listableWineFilter', () => {
  test("admits published wines, the member's own pending rows and pending rows held in their cellars — nothing else", async () => {
    const filter = await listableWineFilter(OWNER, ALL);

    // Cellars they own or belong to, live ones only...
    expect(Cellar.find).toHaveBeenCalledWith({ $or: [{ user: OWNER }, { 'members.user': OWNER }], deletedAt: null });
    // ...and which of the hidden wines a bottle in them holds
    expect(Bottle.distinct).toHaveBeenCalledWith('wineDefinition', {
      cellar: { $in: [CELLAR, SHARED_CELLAR] },
      wineDefinition: { $in: [OWN_PENDING, HELD_PENDING, STRANGER_PENDING] },
    });
    expect(filter).toEqual({
      _id: { $in: ALL },
      $or: [
        { pendingIdentity: { $ne: true } },
        // rows of their own making, private drafts included
        { pendingIdentity: true, createdBy: { $in: [OWNER] } },
        // held rows: another member's unread label yes, their PRIVATE DRAFT never
        { pendingIdentity: true, draft: { $ne: true }, _id: { $in: [HELD_PENDING] } },
      ],
    });
  });

  test('duplicate ids collapse; without a hidden wine among them no cellar and no bottle is asked', async () => {
    hiddenAre([]);
    const filter = await listableWineFilter(OWNER, []);
    expect(Cellar.find).not.toHaveBeenCalled();
    expect(Bottle.distinct).not.toHaveBeenCalled();
    expect(filter._id).toEqual({ $in: [] });

    expect(await listableWineFilter(OWNER, [OK_WINE, OK_WINE])).toEqual({ _id: { $in: [OK_WINE] }, pendingIdentity: { $ne: true } });
    expect(Cellar.find).not.toHaveBeenCalled();
  });

  test('somebody with no live cellar still gets the rows they created, and holds nothing', async () => {
    Cellar.find.mockReturnValue({ distinct: jest.fn().mockResolvedValue([]) });
    const filter = await listableWineFilter(OWNER, [OWN_PENDING]);
    expect(Bottle.distinct).not.toHaveBeenCalled();
    expect(filter.$or).toEqual([
      { pendingIdentity: { $ne: true } },
      { pendingIdentity: true, createdBy: { $in: [OWNER] } },
      { pendingIdentity: true, draft: { $ne: true }, _id: { $in: [] } },
    ]);
  });
});

test('what a person adds goes by the cellars they can edit, not by those they may only view', async () => {
  const filter = await addableWineFilter(OWNER, ALL);
  expect(Cellar.find).toHaveBeenCalledWith(editableCellars(OWNER));
  expect(filter).toEqual(await listableWineFilter(OWNER, ALL));
});

describe('loadWineMap', () => {
  test('queries the wines through that rule: the rows of everyone who has access now, the labels its owner and editors can put on it', async () => {
    await loadWineMap(list, { ...HOME, members: [...HOME.members, { user: VIEWER, role: 'viewer' }] });

    expect(Cellar.find).toHaveBeenCalledWith(editableCellars({ $in: [OWNER, EDITOR] }));

    expect(WineDefinition.find).toHaveBeenCalledWith(expect.objectContaining({
      _id: { $in: ALL },
      $or: expect.arrayContaining([{ pendingIdentity: true, createdBy: { $in: [OWNER, EDITOR, VIEWER] } }]),
    }));
  });

  test('a row Mongo does not return simply drops out — the same handling a deleted wine gets', async () => {
    // Mongo returns the rows the rule admits; the stranger's hidden one is absent.
    hiddenAre([OWN_PENDING, STRANGER_PENDING], [
      { _id: { toString: () => OK_WINE }, name: 'Barolo' },
      { _id: { toString: () => OWN_PENDING }, name: 'Rosato' },
    ]);

    const map = await loadWineMap(list, HOME);

    expect([...map.values()].map((v) => v.wine.name)).toEqual(['Barolo', 'Rosato']);
    expect([...map.keys()].some((k) => k.startsWith(STRANGER_PENDING))).toBe(false);
  });
});
