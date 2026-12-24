/**
 * personalData service — the shared engine both the REST routes and
 * the MCP tools call.
 *
 * Pins: wine-level visibility scoped to CURRENT cellar members (departed
 * members' entries vanish, non-members' never appear); key match-or-create
 * with the one-type-per-key conflict; both caps; typed validation before any
 * write; the discussion ban on writes; author-only update/delete with
 * not-found (never forbidden — no existence oracle); and the prevValue /
 * target snapshots the MCP undo path depends on.
 */

jest.mock('../models/PersonalDataKey', () => ({
  findOne: jest.fn(), find: jest.fn(), create: jest.fn(), countDocuments: jest.fn(), deleteOne: jest.fn(),
}));
jest.mock('../models/PersonalDataEntry', () => ({
  find: jest.fn(), findOne: jest.fn(), findOneAndDelete: jest.fn(),
  create: jest.fn(), countDocuments: jest.fn(),
  distinct: jest.fn(async () => []), exists: jest.fn(async () => null),
}));
// The data-version bump after a write resolves cellar owners
// (personalData.listForBottles.test.js pins who is bumped).
jest.mock('../models/Cellar', () => ({ distinct: jest.fn(async () => []) }));
jest.mock('../models/Bottle', () => ({ distinct: jest.fn(async () => []) }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/SavedDashboard', () => ({ find: jest.fn() }));
jest.mock('../models/SavedView', () => ({ find: jest.fn() }));
jest.mock('../models/WineList', () => ({ find: jest.fn(), updateMany: jest.fn() }));

const PersonalDataKey = require('../models/PersonalDataKey');
const PersonalDataEntry = require('../models/PersonalDataEntry');
const SavedDashboard = require('../models/SavedDashboard');
const SavedView = require('../models/SavedView');
const WineList = require('../models/WineList');
const Cellar = require('../models/Cellar');
const User = require('../models/User');
const svc = require('./personalData');

const oid = (c) => c.repeat(24);
const ME = oid('a');
const OTHER = oid('b');
const WINE = oid('c');
const BOTTLE_ID = oid('d');
const KEY_ID = oid('e');

const bottle = { _id: BOTTLE_ID, wineDefinition: WINE };
const cellar = { user: ME, members: [{ user: OTHER, role: 'editor' }] };

const abvKey = { _id: KEY_ID, name: 'ABV', nameKey: 'abv', type: 'decimal', unit: '%' };

// find() chain used by listForBottle / listKeys
const chain = (result) => {
  const c = {};
  for (const m of ['sort', 'populate', 'limit', 'select']) c[m] = jest.fn(() => c);
  c.lean = jest.fn(() => Promise.resolve(result));
  return c;
};

const notBanned = () => User.findById.mockReturnValue({
  select: jest.fn().mockResolvedValue({ isDiscussionBanned: () => false }),
});
const banned = () => User.findById.mockReturnValue({
  select: jest.fn().mockResolvedValue({ isDiscussionBanned: () => true }),
});

// An entry doc as the service sees it after create/findOne (populated).
const entryDoc = (over = {}) => ({
  _id: oid('f'),
  author: { _id: ME, username: 'johan', displayName: 'Johan' },
  key: abvKey,
  targetType: 'wine',
  wineDefinition: WINE,
  value: 13.5,
  createdAt: new Date('2026-08-17'),
  updatedAt: new Date('2026-08-17'),
  populate: jest.fn().mockResolvedValue(undefined),
  save: jest.fn().mockResolvedValue(undefined),
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  notBanned();
  PersonalDataEntry.countDocuments.mockResolvedValue(0);
  PersonalDataKey.countDocuments.mockResolvedValue(0);
  SavedDashboard.find.mockReturnValue(chain([]));
  SavedView.find.mockReturnValue(chain([]));
  WineList.find.mockReturnValue(chain([]));
});

describe('listForBottle', () => {
  test('bottle entries by bottle id; wine entries scoped to current cellar members only', async () => {
    PersonalDataEntry.find.mockReturnValue(chain([]));
    await svc.listForBottle(bottle, cellar);

    expect(PersonalDataEntry.find).toHaveBeenCalledWith({ bottle: BOTTLE_ID });
    expect(PersonalDataEntry.find).toHaveBeenCalledWith({
      wineDefinition: WINE,
      author: { $in: [ME, OTHER] },
      // Vintage-scoped entries only surface on matching-vintage bottles;
      // a vintage-less bottle sees only unscoped entries.
      $or: [{ vintage: null }, { vintage: null }],
    });
  });

  test('no wine query at all when the bottle has no wineDefinition', async () => {
    PersonalDataEntry.find.mockReturnValue(chain([]));
    const res = await svc.listForBottle({ _id: BOTTLE_ID, wineDefinition: null }, cellar);
    expect(res.wineEntries).toEqual([]);
    expect(PersonalDataEntry.find).toHaveBeenCalledTimes(1);
  });
});

describe('cellarMemberIds', () => {
  test('owner + members, handling populated and raw refs', () => {
    const ids = svc.cellarMemberIds({ user: { _id: ME }, members: [{ user: OTHER }] });
    expect(ids).toEqual([ME, OTHER]);
  });
});

describe('createEntry', () => {
  test('rejects a bad level and wine-level on a wineless bottle', async () => {
    expect((await svc.createEntry(ME, bottle, { level: 'rack' })).code).toBe('invalid');
    const res = await svc.createEntry(ME, { _id: BOTTLE_ID, wineDefinition: null }, { level: 'wine' });
    expect(res.code).toBe('invalid');
  });

  test('discussion ban blocks the write', async () => {
    banned();
    const res = await svc.createEntry(ME, bottle, {
      level: 'wine', newKey: { name: 'ABV', type: 'decimal' }, value: '13.5',
    });
    expect(res).toMatchObject({ ok: false, code: 'banned' });
    expect(PersonalDataEntry.create).not.toHaveBeenCalled();
  });

  test('reuses an existing same-type key (stored definition wins) and creates the entry', async () => {
    PersonalDataKey.findOne.mockResolvedValue(abvKey);
    PersonalDataEntry.create.mockResolvedValue(entryDoc());

    const res = await svc.createEntry(ME, bottle, {
      level: 'wine', newKey: { name: 'abv', type: 'decimal' }, value: '13,5',
    });

    expect(res.ok).toBe(true);
    expect(res.keyCreated).toBe(false);
    expect(PersonalDataKey.create).not.toHaveBeenCalled();
    expect(PersonalDataEntry.create).toHaveBeenCalledWith({
      author: ME, key: KEY_ID, targetType: 'wine', wineDefinition: WINE, value: 13.5,
    });
  });

  test('same name with a DIFFERENT type is a conflict, never a second key', async () => {
    PersonalDataKey.findOne.mockResolvedValue(abvKey);
    const res = await svc.createEntry(ME, bottle, {
      level: 'wine', newKey: { name: 'ABV', type: 'text' }, value: 'high',
    });
    expect(res).toMatchObject({ ok: false, code: 'type_conflict' });
    expect(PersonalDataKey.create).not.toHaveBeenCalled();
  });

  test('new key is created; key cap enforced', async () => {
    PersonalDataKey.findOne.mockResolvedValue(null);
    PersonalDataKey.create.mockResolvedValue(abvKey);
    PersonalDataEntry.create.mockResolvedValue(entryDoc());

    const ok = await svc.createEntry(ME, bottle, {
      level: 'bottle', newKey: { name: 'ABV', type: 'decimal', unit: '%' }, value: 13.5,
    });
    expect(ok.ok).toBe(true);
    expect(ok.keyCreated).toBe(true);
    expect(PersonalDataKey.create).toHaveBeenCalledWith({ user: ME, name: 'ABV', type: 'decimal', unit: '%' });
    // Bottle-level target
    expect(PersonalDataEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({ targetType: 'bottle', bottle: BOTTLE_ID })
    );

    PersonalDataKey.countDocuments.mockResolvedValue(svc.KEYS_PER_USER);
    const capped = await svc.createEntry(ME, bottle, {
      level: 'bottle', newKey: { name: 'New key', type: 'text' }, value: 'x',
    });
    expect(capped).toMatchObject({ ok: false, code: 'limit' });
  });

  test('value failing the key type is rejected before any write', async () => {
    PersonalDataKey.findOne.mockResolvedValue(abvKey);
    const res = await svc.createEntry(ME, bottle, {
      level: 'wine', newKey: { name: 'ABV', type: 'decimal' }, value: 'strong',
    });
    expect(res).toMatchObject({ ok: false, code: 'invalid' });
    expect(PersonalDataEntry.create).not.toHaveBeenCalled();
  });

  // Release audit 2026-09-27 (L): the key used to be minted before the value
  // and the target's room were checked — a refused value left an orphan typed
  // key with no entry, which then blocked the same name under another type.
  test('a value the NEW key would refuse leaves no key behind', async () => {
    PersonalDataKey.findOne.mockResolvedValue(null);
    const res = await svc.createEntry(ME, bottle, {
      level: 'wine', newKey: { name: 'ABV', type: 'decimal' }, value: 'strong',
    });
    expect(res).toMatchObject({ ok: false, code: 'invalid' });
    expect(PersonalDataKey.create).not.toHaveBeenCalled();
    expect(PersonalDataEntry.create).not.toHaveBeenCalled();
  });

  test('a full target refuses before a new key is minted', async () => {
    PersonalDataKey.findOne.mockResolvedValue(null);
    PersonalDataEntry.countDocuments.mockResolvedValue(svc.ENTRIES_PER_TARGET);
    const res = await svc.createEntry(ME, bottle, {
      level: 'wine', newKey: { name: 'ABV', type: 'decimal' }, value: 13.5,
    });
    expect(res).toMatchObject({ ok: false, code: 'limit' });
    expect(PersonalDataKey.create).not.toHaveBeenCalled();
  });

  test('per-target entry cap enforced', async () => {
    PersonalDataKey.findOne.mockResolvedValue(abvKey);
    PersonalDataEntry.countDocuments.mockResolvedValue(svc.ENTRIES_PER_TARGET);
    const res = await svc.createEntry(ME, bottle, {
      level: 'wine', newKey: { name: 'ABV', type: 'decimal' }, value: 13.5,
    });
    expect(res).toMatchObject({ ok: false, code: 'limit' });
  });

  test('existing keyId must belong to the caller', async () => {
    PersonalDataKey.findOne.mockResolvedValue(null);
    const res = await svc.createEntry(ME, bottle, { level: 'wine', keyId: KEY_ID, value: 13.5 });
    expect(res).toMatchObject({ ok: false, code: 'not_found' });
    expect(PersonalDataKey.findOne).toHaveBeenCalledWith({ _id: { $eq: KEY_ID }, user: ME });
  });
});

/**
 * The add-bottle form posts the same WINE-level field once per bottle of a
 * batch and re-posts it on a retry. Without this, a six-bottle add would
 * write six identical ABV rows onto one wine record.
 */
describe('createEntry — dedupe', () => {
  const vintageBottle = { _id: BOTTLE_ID, wineDefinition: WINE, vintage: '2019' };

  test('the SAME value in the same slot returns the existing row, not a second one', async () => {
    PersonalDataKey.findOne.mockResolvedValue(abvKey);
    PersonalDataEntry.findOne.mockReturnValue(chain(entryDoc()));

    const res = await svc.createEntry(
      ME, bottle, { level: 'wine', newKey: { name: 'ABV', type: 'decimal' }, value: 13.5 },
      { dedupe: true }
    );

    expect(res).toMatchObject({ ok: true, deduped: true });
    expect(res.entry.value).toBe(13.5);
    expect(PersonalDataEntry.create).not.toHaveBeenCalled();
  });

  test('a DIFFERENT value is a conflict, never a silent discard', async () => {
    // Swallowing it would lose what the user typed with no trace, and the add
    // form cannot show them the value already stored to choose between them.
    PersonalDataKey.findOne.mockResolvedValue(abvKey);
    PersonalDataEntry.findOne.mockReturnValue(chain(entryDoc({ value: 14 })));

    const res = await svc.createEntry(
      ME, bottle, { level: 'wine', newKey: { name: 'ABV', type: 'decimal' }, value: 13.5 },
      { dedupe: true }
    );

    expect(res).toMatchObject({ ok: false, code: 'conflict' });
    expect(res.message).toMatch(/already recorded "ABV" here as 14/);
    expect(PersonalDataEntry.create).not.toHaveBeenCalled();
  });

  test('the comparison is on the CAST value — "13,5" equals a stored 13.5', async () => {
    PersonalDataKey.findOne.mockResolvedValue(abvKey);
    PersonalDataEntry.findOne.mockReturnValue(chain(entryDoc({ value: 13.5 })));

    const res = await svc.createEntry(
      ME, bottle, { level: 'wine', newKey: { name: 'ABV', type: 'decimal' }, value: '13,5' },
      { dedupe: true }
    );

    expect(res).toMatchObject({ ok: true, deduped: true });
  });

  test('matches on the VINTAGE slot — a 2019 override does not satisfy the wine-wide default', async () => {
    PersonalDataKey.findOne.mockResolvedValue(abvKey);
    PersonalDataEntry.findOne.mockReturnValue(chain(null));
    PersonalDataEntry.create.mockResolvedValue(entryDoc({ vintage: '2019' }));

    const res = await svc.createEntry(
      ME, vintageBottle,
      { level: 'wine', newKey: { name: 'ABV', type: 'decimal' }, value: 13.5, vintageScoped: true },
      { dedupe: true }
    );

    expect(res.ok).toBe(true);
    expect(res.deduped).toBeUndefined();
    expect(PersonalDataEntry.findOne).toHaveBeenCalledWith({
      author: ME, key: KEY_ID, wineDefinition: WINE, vintage: '2019',
    });
    expect(PersonalDataEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({ vintage: '2019' })
    );
  });

  test('off by default — the bottle page keeps being allowed to repeat a key', async () => {
    PersonalDataKey.findOne.mockResolvedValue(abvKey);
    PersonalDataEntry.create.mockResolvedValue(entryDoc());

    const res = await svc.createEntry(ME, bottle, {
      level: 'wine', newKey: { name: 'ABV', type: 'decimal' }, value: 13.5,
    });

    expect(res.ok).toBe(true);
    expect(PersonalDataEntry.findOne).not.toHaveBeenCalled();
    expect(PersonalDataEntry.create).toHaveBeenCalled();
  });

  test('a deduped hit does not consume the per-target entry cap', async () => {
    PersonalDataKey.findOne.mockResolvedValue(abvKey);
    PersonalDataEntry.findOne.mockReturnValue(chain(entryDoc()));
    // At the cap already: a fresh write would fail, a dedupe hit must not.
    PersonalDataEntry.countDocuments.mockResolvedValue(20);

    const res = await svc.createEntry(
      ME, bottle, { level: 'wine', newKey: { name: 'ABV', type: 'decimal' }, value: 13.5 },
      { dedupe: true }
    );

    expect(res).toMatchObject({ ok: true, deduped: true });
  });
});

describe('updateEntry', () => {
  test('author-scoped query; returns prevValue for undo; validates against the key type', async () => {
    const doc = entryDoc({ value: 13.5 });
    PersonalDataEntry.findOne.mockReturnValue({ populate: jest.fn().mockResolvedValue(doc) });

    const res = await svc.updateEntry(ME, doc._id, '14,0');
    expect(PersonalDataEntry.findOne).toHaveBeenCalledWith({ _id: { $eq: String(doc._id) }, author: ME });
    expect(res.ok).toBe(true);
    expect(res.prevValue).toBe(13.5);
    expect(doc.value).toBe(14);
    expect(doc.save).toHaveBeenCalled();
  });

  test("someone else's entry is not_found, and a bad value never saves", async () => {
    PersonalDataEntry.findOne.mockReturnValue({ populate: jest.fn().mockResolvedValue(null) });
    expect((await svc.updateEntry(OTHER, oid('f'), 14)).code).toBe('not_found');

    const doc = entryDoc();
    PersonalDataEntry.findOne.mockReturnValue({ populate: jest.fn().mockResolvedValue(doc) });
    const res = await svc.updateEntry(ME, doc._id, 'not-a-number');
    expect(res.code).toBe('invalid');
    expect(doc.save).not.toHaveBeenCalled();
  });

  test('discussion ban blocks the update too', async () => {
    banned();
    const doc = entryDoc();
    PersonalDataEntry.findOne.mockReturnValue({ populate: jest.fn().mockResolvedValue(doc) });
    const res = await svc.updateEntry(ME, doc._id, 14);
    expect(res.code).toBe('banned');
    expect(doc.save).not.toHaveBeenCalled();
  });
});

describe('deleteEntry', () => {
  test('author-scoped delete returns the target snapshot for undo', async () => {
    const doc = entryDoc({ targetType: 'wine', wineDefinition: WINE, bottle: undefined });
    PersonalDataEntry.findOneAndDelete.mockReturnValue({ populate: jest.fn().mockResolvedValue(doc) });

    const res = await svc.deleteEntry(ME, doc._id);
    expect(PersonalDataEntry.findOneAndDelete).toHaveBeenCalledWith({ _id: { $eq: String(doc._id) }, author: ME });
    expect(res.ok).toBe(true);
    expect(res.target).toEqual({ wineDefinition: WINE, bottle: null });
  });

  test("someone else's entry is not_found", async () => {
    PersonalDataEntry.findOneAndDelete.mockReturnValue({ populate: jest.fn().mockResolvedValue(null) });
    expect((await svc.deleteEntry(OTHER, oid('f'))).code).toBe('not_found');
  });
});

describe('resolveKey by name (key_type only for a NEW key)', () => {
  test('an existing key is reused WITHOUT a type — the stored definition is the contract', async () => {
    PersonalDataKey.findOne.mockResolvedValue(abvKey);
    PersonalDataEntry.create.mockResolvedValue(entryDoc());

    const res = await svc.createEntry(ME, bottle, {
      level: 'wine', newKey: { name: ' ABV ' }, value: '13.5',
    });

    expect(res.ok).toBe(true);
    expect(res.keyCreated).toBe(false);
    expect(PersonalDataKey.findOne).toHaveBeenCalledWith({ user: ME, nameKey: { $eq: 'abv' } });
    expect(PersonalDataKey.create).not.toHaveBeenCalled();
  });

  test('a NEW key without a type is still refused with the type message', async () => {
    PersonalDataKey.findOne.mockResolvedValue(null);
    const res = await svc.createEntry(ME, bottle, {
      level: 'wine', newKey: { name: 'Falstaff' }, value: 91,
    });
    expect(res).toMatchObject({ ok: false, code: 'invalid' });
    expect(res.message).toMatch(/Key type must be one of/);
    expect(PersonalDataKey.create).not.toHaveBeenCalled();
  });

  test('an empty name is refused before any lookup', async () => {
    const res = await svc.createEntry(ME, bottle, { level: 'wine', newKey: { name: '   ' }, value: 1 });
    expect(res).toMatchObject({ ok: false, code: 'invalid', message: 'Key name is required' });
    expect(PersonalDataKey.findOne).not.toHaveBeenCalled();
  });
});

describe('updateKey / deleteKey', () => {
  const keyDoc = (over = {}) => ({
    _id: KEY_ID, user: ME, name: 'Falstaff', nameKey: 'falstaff', type: 'decimal', unit: '/100',
    save: jest.fn().mockResolvedValue(undefined),
    ...over,
  });

  test('rename keeps the id, rewrites nameKey, and returns the previous definition', async () => {
    const key = keyDoc();
    PersonalDataKey.findOne.mockResolvedValue(key);

    const res = await svc.updateKey(ME, KEY_ID, { name: '  Falstaff score ' });

    expect(res.ok).toBe(true);
    expect(key.name).toBe('Falstaff score');
    expect(key.nameKey).toBe('falstaff score');
    expect(key.save).toHaveBeenCalled();
    expect(res.prev).toEqual({ name: 'Falstaff', unit: '/100' });
    expect(res.key).toMatchObject({ _id: KEY_ID, name: 'Falstaff score', unit: '/100' });
    expect(PersonalDataKey.findOne).toHaveBeenCalledWith({ _id: { $eq: KEY_ID }, user: ME });
  });

  test('a rename onto another key\'s name is a conflict (unique index is the last word)', async () => {
    const dup = new Error('dup'); dup.code = 11000;
    const key = keyDoc({ save: jest.fn().mockRejectedValue(dup) });
    PersonalDataKey.findOne.mockResolvedValue(key);
    const res = await svc.updateKey(ME, KEY_ID, { name: 'ABV' });
    expect(res).toMatchObject({ ok: false, code: 'conflict' });
  });

  test('unit changes only on an EMPTY numeric key; "" clears it', async () => {
    const key = keyDoc();
    PersonalDataKey.findOne.mockResolvedValue(key);
    PersonalDataEntry.countDocuments.mockResolvedValue(0);
    const ok = await svc.updateKey(ME, KEY_ID, { unit: '/20' });
    expect(ok.ok).toBe(true);
    expect(key.unit).toBe('/20');

    PersonalDataEntry.countDocuments.mockResolvedValue(3);
    const inUse = await svc.updateKey(ME, KEY_ID, { unit: '/100' });
    expect(inUse).toMatchObject({ ok: false, code: 'in_use' });

    PersonalDataEntry.countDocuments.mockResolvedValue(0);
    const cleared = await svc.updateKey(ME, KEY_ID, { unit: '' });
    expect(cleared.ok).toBe(true);
    expect(key.unit).toBeUndefined();
  });

  test('a unit on a text key is refused; nothing-to-change is refused', async () => {
    PersonalDataKey.findOne.mockResolvedValue(keyDoc({ type: 'text', unit: undefined }));
    expect(await svc.updateKey(ME, KEY_ID, { unit: 'pts' })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await svc.updateKey(ME, KEY_ID, {})).toMatchObject({ ok: false, code: 'invalid' });
  });

  // A list key's allowed values can grow after its creation.
  test('the allowed values of a list key can grow; the old list rides in prev', async () => {
    const key = keyDoc({ type: 'enum', unit: undefined, enumOptions: ['cork', 'screwcap'] });
    PersonalDataKey.findOne.mockResolvedValue(key);

    const res = await svc.updateKey(ME, KEY_ID, { enumOptions: ['cork', 'screwcap', ' crown '] });

    expect(res.ok).toBe(true);
    expect(key.enumOptions).toEqual(['cork', 'screwcap', 'crown']);
    expect(key.save).toHaveBeenCalled();
    expect(res.prev).toEqual({ name: 'Falstaff', unit: null, enumOptions: ['cork', 'screwcap'] });
    expect(res.key.enumOptions).toEqual(['cork', 'screwcap', 'crown']);
    // Nothing left the list, so no entry's value had to be checked (the one
    // distinct call is the viewer bump's bottle lookup).
    expect(PersonalDataEntry.distinct).not.toHaveBeenCalledWith('value', expect.anything());
  });

  test('a value an entry still holds cannot leave the list; an unused one can', async () => {
    const key = keyDoc({ type: 'enum', unit: undefined, enumOptions: ['cork', 'screwcap', 'crown'] });
    PersonalDataKey.findOne.mockResolvedValue(key);

    PersonalDataEntry.distinct.mockResolvedValueOnce(['crown']);
    const refused = await svc.updateKey(ME, KEY_ID, { enumOptions: ['cork', 'screwcap'] });
    expect(refused).toMatchObject({ ok: false, code: 'in_use' });
    expect(refused.message).toMatch(/"crown" is still used by an entry/);
    expect(PersonalDataEntry.distinct).toHaveBeenCalledWith('value', { key: KEY_ID, value: { $in: ['crown'] } });
    expect(key.enumOptions).toEqual(['cork', 'screwcap', 'crown']);
    expect(key.save).not.toHaveBeenCalled();

    PersonalDataEntry.distinct.mockResolvedValueOnce([]);
    const ok = await svc.updateKey(ME, KEY_ID, { enumOptions: ['cork', 'screwcap'] });
    expect(ok.ok).toBe(true);
    expect(key.enumOptions).toEqual(['cork', 'screwcap']);
  });

  test('allowed values on a non-list key, or a list outside the creation rules, are refused', async () => {
    PersonalDataKey.findOne.mockResolvedValue(keyDoc());
    expect(await svc.updateKey(ME, KEY_ID, { enumOptions: ['a', 'b'] })).toMatchObject({ ok: false, code: 'invalid' });

    PersonalDataKey.findOne.mockResolvedValue(keyDoc({ type: 'enum', unit: undefined, enumOptions: ['a', 'b'] }));
    expect(await svc.updateKey(ME, KEY_ID, { enumOptions: ['a'] })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await svc.updateKey(ME, KEY_ID, { enumOptions: ['a', 'x'.repeat(41)] })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await svc.updateKey(ME, KEY_ID, { enumOptions: Array.from({ length: 21 }, (_, i) => `v${i}`) })).toMatchObject({ ok: false, code: 'invalid' });
  });

  test('someone else\'s key is not_found, never an existence oracle', async () => {
    PersonalDataKey.findOne.mockResolvedValue(null);
    expect(await svc.updateKey(OTHER, KEY_ID, { name: 'x' })).toMatchObject({ ok: false, code: 'not_found' });
    expect(await svc.deleteKey(OTHER, KEY_ID)).toMatchObject({ ok: false, code: 'not_found' });
    expect(PersonalDataKey.deleteOne).not.toHaveBeenCalled();
  });

  test('delete removes an EMPTY key and hands back its definition for undo', async () => {
    PersonalDataKey.findOne.mockResolvedValue(keyDoc());
    PersonalDataEntry.countDocuments.mockResolvedValue(0);
    PersonalDataKey.deleteOne.mockResolvedValue({ deletedCount: 1 });

    const res = await svc.deleteKey(ME, KEY_ID);

    expect(res.ok).toBe(true);
    expect(PersonalDataKey.deleteOne).toHaveBeenCalledWith({ _id: KEY_ID, user: ME });
    expect(res.definition).toEqual({ _id: KEY_ID, name: 'Falstaff', type: 'decimal', unit: '/100', enumOptions: undefined });
  });

  test('delete refuses a key that still holds entries', async () => {
    PersonalDataKey.findOne.mockResolvedValue(keyDoc());
    PersonalDataEntry.countDocuments.mockResolvedValue(2);
    const res = await svc.deleteKey(ME, KEY_ID);
    expect(res).toMatchObject({ ok: false, code: 'in_use' });
    expect(PersonalDataKey.deleteOne).not.toHaveBeenCalled();
  });
});

describe('audit 2026-09-14 findings on the key vocabulary', () => {
  const keyDoc = (over = {}) => ({
    _id: KEY_ID, user: ME, name: 'Falstaff', nameKey: 'falstaff', type: 'decimal', unit: '/100',
    save: jest.fn().mockResolvedValue(undefined),
    ...over,
  });

  test('M1: a rename is a write visible to co-members — the discussion ban applies', async () => {
    banned();
    PersonalDataKey.findOne.mockResolvedValue(keyDoc());
    const res = await svc.updateKey(ME, KEY_ID, { name: 'Falstaff score' });
    expect(res).toMatchObject({ ok: false, code: 'banned' });
    // …but a unit change on an empty key is not visible text and still goes through
    PersonalDataEntry.countDocuments.mockResolvedValue(0);
    expect((await svc.updateKey(ME, KEY_ID, { unit: '/20' })).ok).toBe(true);
  });

  test('L4: an invalid supplied type keeps the "must be one of" message, even on an existing key', async () => {
    PersonalDataKey.findOne.mockResolvedValue(abvKey);
    const res = await svc.createEntry(ME, bottle, { level: 'wine', newKey: { name: 'ABV', type: 'number' }, value: 13 });
    expect(res).toMatchObject({ ok: false, code: 'invalid' });
    expect(res.message).toMatch(/Key type must be one of/);
  });

  test('L2: needsType is set ONLY when the key is new and no type came along', async () => {
    PersonalDataKey.findOne.mockResolvedValue(null);
    const fresh = await svc.createEntry(ME, bottle, { level: 'wine', newKey: { name: 'Falstaff' }, value: 91 });
    expect(fresh).toMatchObject({ ok: false, code: 'invalid', needsType: true });

    PersonalDataKey.findOne.mockResolvedValue(abvKey);
    const badValue = await svc.createEntry(ME, bottle, { level: 'wine', newKey: { name: 'ABV' }, value: 'strong' });
    expect(badValue).toMatchObject({ ok: false, code: 'invalid' });
    expect(badValue.needsType).toBeUndefined();
  });

  test('L3: a key referenced by a saved board or table view cannot be deleted', async () => {
    PersonalDataKey.findOne.mockResolvedValue(keyDoc());
    PersonalDataEntry.countDocuments.mockResolvedValue(0);
    SavedDashboard.find.mockReturnValue(chain([{ name: 'Critic scores', query: { dimension: `personal.${KEY_ID}`, filters: [] } }]));
    const res = await svc.deleteKey(ME, KEY_ID);
    expect(res).toMatchObject({ ok: false, code: 'in_use' });
    expect(res.message).toMatch(/Critic scores/);
    expect(PersonalDataKey.deleteOne).not.toHaveBeenCalled();
  });

  test('a key a wine list refers to is refused, naming up to three of the lists', async () => {
    PersonalDataKey.findOne.mockResolvedValue(keyDoc());
    PersonalDataEntry.countDocuments.mockResolvedValue(0);
    WineList.find.mockReturnValue(chain(['Spring', 'Summer', 'Autumn', 'Winter'].map((name) => ({ name }))));
    Cellar.distinct.mockResolvedValueOnce([oid('9')]);
    const res = await svc.deleteKey(ME, KEY_ID);
    expect(res).toEqual({ ok: false, code: 'in_use', message: '"Falstaff" is used by wine lists (Spring, Summer, Autumn, …) — remove it there first' });
    // The lists of every cellar the caller can edit are asked about, whoever put
    // the field on them; a deleted cellar's are not.
    expect(WineList.find).toHaveBeenCalledWith(expect.objectContaining({ cellar: { $in: [oid('9')] } }));
    expect(WineList.find.mock.calls[0][0]).not.toHaveProperty('user');
    expect(Cellar.distinct).toHaveBeenLastCalledWith('_id', { $or: [{ user: ME }, { members: { $elemMatch: { user: ME, role: 'editor' } } }], deletedAt: null });
    expect(PersonalDataKey.deleteOne).not.toHaveBeenCalled();
  });

  test('L1: an entry that lands during the delete puts the key back under its id and reports in_use', async () => {
    PersonalDataKey.findOne.mockResolvedValue(keyDoc());
    PersonalDataEntry.countDocuments.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    PersonalDataKey.deleteOne.mockResolvedValue({ deletedCount: 1 });
    PersonalDataKey.create.mockResolvedValue({});
    const res = await svc.deleteKey(ME, KEY_ID);
    expect(res).toMatchObject({ ok: false, code: 'in_use' });
    expect(PersonalDataKey.create).toHaveBeenCalledWith(expect.objectContaining({ _id: KEY_ID, user: ME, name: 'Falstaff', type: 'decimal', unit: '/100' }));
  });
});

describe('listKeys', () => {
  test('only the caller’s keys, sorted by name', async () => {
    PersonalDataKey.find.mockReturnValue(chain([abvKey]));
    const res = await svc.listKeys(ME);
    expect(PersonalDataKey.find).toHaveBeenCalledWith({ user: ME });
    expect(res.keys).toEqual([{ _id: KEY_ID, name: 'ABV', type: 'decimal', unit: '%', enumOptions: null }]);
  });
});
