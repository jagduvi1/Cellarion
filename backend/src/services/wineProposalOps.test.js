/**
 * wineProposalOps (#985 Slice A) — the shared user-suggestion engine both the
 * REST route and the MCP tool suggest_wine_correction call.
 *
 * Pins: validation (reason bounds, URL shape, field whitelist, at-least-one),
 * the discussion ban, the per-tier daily budget, wine VISIBILITY (not
 * ownership) gating, the snapshot shape the admin diff depends on, the
 * E11000 → friendly conflict mapping, and the caller-scoped mine listing.
 */

jest.mock('../models/WineCorrectionProposal', () => ({
  create: jest.fn(), countDocuments: jest.fn(), find: jest.fn(), findOne: jest.fn(), findOneAndUpdate: jest.fn(),
}));
// The shared contribution gate counts across ALL suggestion collections.
jest.mock('../models/RegistryDataKey', () => ({ countDocuments: jest.fn() }));
jest.mock('../models/RegistryDataValue', () => ({ countDocuments: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('./wineVisibility', () => ({ findVisibleWine: jest.fn() }));
jest.mock('./audit', () => ({ logAudit: jest.fn() }));
jest.mock('./wineProfileOps', () => ({ resolveGrapeIdsStrict: jest.fn() }));

const WineCorrectionProposal = require('../models/WineCorrectionProposal');
const RegistryDataKey = require('../models/RegistryDataKey');
const RegistryDataValue = require('../models/RegistryDataValue');
const User = require('../models/User');
const { findVisibleWine } = require('./wineVisibility');
const { logAudit } = require('./audit');
const { resolveGrapeIdsStrict } = require('./wineProfileOps');
const ops = require('./wineProposalOps');

const oid = (c) => c.repeat(24);
const ME = oid('a');
const WINE = oid('b');

const wineDoc = {
  _id: WINE,
  producer: 'Cloudy Bay',
  name: 'Sauvignon Blanc',
  appellation: null,
  classification: null,
  region: { name: 'Marlborough' },
  country: { name: 'New Zealand' },
};

const mockUser = (tier = 'newcomer', banned = false) =>
  User.findById.mockReturnValue({
    select: jest.fn().mockResolvedValue({
      contribution: { tier },
      isDiscussionBanned: () => banned,
      username: 'johan',
    }),
  });

const GOOD = {
  wineId: WINE,
  fields: { appellation: 'Marlborough GI' },
  reason: 'Printed on the back label of my bottle.',
};

beforeEach(() => {
  jest.clearAllMocks();
  mockUser();
  WineCorrectionProposal.countDocuments.mockResolvedValue(0);
  RegistryDataKey.countDocuments.mockResolvedValue(0);
  RegistryDataValue.countDocuments.mockResolvedValue(0);
  findVisibleWine.mockResolvedValue(wineDoc);
  // No pending row on the wine unless a test says so. The lookup is awaited
  // as a plain document (saveable), not a select/lean chain.
  WineCorrectionProposal.findOne.mockResolvedValue(null);
  WineCorrectionProposal.create.mockResolvedValue({ _id: oid('9'), proposedFields: GOOD.fields, status: 'pending' });
});

/** A pending row as the amend path reads it. */
const pendingRow = (over = {}) => ({
  _id: oid('7'),
  proposer: ME,
  proposedFields: { toObject: () => ({ name: 'Château Martinat' }) },
  reason: 'Name field holds the label boilerplate.',
  evidenceUrl: 'https://old.example/x',
  currentSnapshot: { producer: 'Cloudy Bay', name: 'Sauvignon Blanc', grapes: null },
  status: 'pending',
  ...over,
});
/** What the atomic update hands back once it landed. */
const updatedRow = (over = {}) => ({
  _id: oid('7'),
  proposer: ME,
  proposedFields: { toObject: () => ({ name: 'Château Martinat', grapes: ['Merlot', 'Malbec'] }) },
  amendments: [{ fields: ['grapes'], reason: 'Importer data sheet: 80% Merlot, 20% Malbec.' }],
  status: 'pending',
  ...over,
});

describe('createFieldCorrection validation', () => {
  test('reason too short / too long', async () => {
    expect((await ops.createFieldCorrection(ME, { ...GOOD, reason: 'short' })).code).toBe('invalid');
    expect((await ops.createFieldCorrection(ME, { ...GOOD, reason: 'x'.repeat(1001) })).code).toBe('invalid');
  });

  test('HTML is stripped from the reason before length-checking', async () => {
    const res = await ops.createFieldCorrection(ME, { ...GOOD, reason: '<b></b><i></i>hey' });
    expect(res.code).toBe('invalid'); // 3 chars of real text left
  });

  test('bad evidence URL rejected; unknown field rejected; empty fields rejected', async () => {
    expect((await ops.createFieldCorrection(ME, { ...GOOD, evidenceUrl: 'ftp://x' })).code).toBe('invalid');
    expect((await ops.createFieldCorrection(ME, { ...GOOD, fields: { vintage: '2019' } })).code).toBe('invalid');
    expect((await ops.createFieldCorrection(ME, { ...GOOD, fields: { producer: '   ' } })).code).toBe('invalid');
  });

  test('a regulatory mark is no classification: alone it is nothing changed, beside a tier it is dropped', async () => {
    expect((await ops.createFieldCorrection(ME, { ...GOOD, fields: { classification: 'DOCG' } })).code).toBe('invalid');
    const res = await ops.createFieldCorrection(ME, { ...GOOD, fields: { classification: 'Riserva DOCG' } });
    expect(res.ok).toBe(true);
    expect(WineCorrectionProposal.create.mock.calls[0][0].proposedFields).toEqual({ classification: 'Riserva' });
  });

  test('with the taxonomy loaded, a tier files under its canonical name and an unknown word is refused at once', async () => {
    const cls = require('./classificationOps');
    cls.primeClassificationCache([{ _id: 's1', name: 'Spätlese', kind: 'ripeness', country: null, synonyms: ['Spatlese'] }]);
    try {
      const res = await ops.createFieldCorrection(ME, { ...GOOD, fields: { classification: 'spatlese' } });
      expect(res.ok).toBe(true);
      expect(WineCorrectionProposal.create.mock.calls[0][0].proposedFields).toEqual({ classification: 'Spätlese' });
      const bad = await ops.createFieldCorrection(ME, { ...GOOD, fields: { classification: 'Grand Vin' } });
      expect(bad.code).toBe('invalid');
      expect(bad.message).toMatch(/"Grand Vin" is not in the registry/);
    } finally {
      cls.primeClassificationCache(null);
    }
  });

  test('a word two systems share files as the tier of the wine\'s own country', async () => {
    // Seed order: VDP Ortswein (Germany, spelled "Ortswein" too) comes before
    // Austria's Ortswein, so without the country the word lands on Germany's.
    const cls = require('./classificationOps');
    cls.primeClassificationCache([
      { _id: 'de1', name: 'VDP Ortswein', kind: 'vineyard_rank', country: 'cDE', synonyms: ['Ortswein'] },
      { _id: 'at1', name: 'Ortswein', kind: 'vineyard_rank', country: 'cAT', synonyms: [] },
      { _id: 's1', name: 'Spätlese', kind: 'ripeness', country: null, synonyms: [] },
    ]);
    try {
      findVisibleWine.mockResolvedValue({ ...wineDoc, country: { _id: 'cAT', name: 'Austria' } });
      expect((await ops.createFieldCorrection(ME, { ...GOOD, fields: { classification: 'Ortswein, Spätlese' } })).ok).toBe(true);
      expect(WineCorrectionProposal.create.mock.calls[0][0].proposedFields).toEqual({ classification: 'Ortswein, Spätlese' });

      findVisibleWine.mockResolvedValue({ ...wineDoc, country: { _id: 'cDE', name: 'Germany' } });
      expect((await ops.createFieldCorrection(ME, { ...GOOD, fields: { classification: 'Ortswein' } })).ok).toBe(true);
      expect(WineCorrectionProposal.create.mock.calls[1][0].proposedFields).toEqual({ classification: 'VDP Ortswein' });
    } finally {
      cls.primeClassificationCache(null);
    }
  });

  test('discussion ban blocks the write before any query', async () => {
    mockUser('newcomer', true);
    const res = await ops.createFieldCorrection(ME, GOOD);
    expect(res.code).toBe('banned');
    expect(WineCorrectionProposal.create).not.toHaveBeenCalled();
  });
});

describe('tier budget (shared across ALL suggestion families)', () => {
  test('a newcomer stops at the newcomer number; an ambassador at theirs', async () => {
    WineCorrectionProposal.countDocuments.mockResolvedValue(ops.TIER_DAILY.newcomer);
    expect((await ops.createFieldCorrection(ME, GOOD)).code).toBe('limit');

    mockUser('ambassador');
    WineCorrectionProposal.countDocuments.mockResolvedValue(ops.TIER_DAILY.ambassador - 1);
    expect((await ops.createFieldCorrection(ME, GOOD)).ok).toBe(true);
    WineCorrectionProposal.countDocuments.mockResolvedValue(ops.TIER_DAILY.ambassador);
    expect((await ops.createFieldCorrection(ME, GOOD)).code).toBe('limit');
  });

  test('registry key/value suggestions consume the SAME pool as corrections', async () => {
    const third = ops.TIER_DAILY.newcomer / 3;
    WineCorrectionProposal.countDocuments.mockResolvedValue(third);
    RegistryDataKey.countDocuments.mockResolvedValue(third);
    RegistryDataValue.countDocuments.mockResolvedValue(third); // together: the newcomer number
    expect((await ops.createFieldCorrection(ME, GOOD)).code).toBe('limit');
  });

  test('the budget window is the last 24h of the proposer, any wine', async () => {
    await ops.createFieldCorrection(ME, GOOD);
    const q = WineCorrectionProposal.countDocuments.mock.calls[0][0];
    expect(String(q.proposer)).toBe(ME);
    expect(q.createdAt.$gt).toBeInstanceOf(Date);
  });
});

describe('creation', () => {
  test('invisible wine is not_found (visibility, not ownership)', async () => {
    findVisibleWine.mockResolvedValue(null);
    expect((await ops.createFieldCorrection(ME, GOOD)).code).toBe('not_found');
  });

  test('creates with snapshot, stripped values and audit trail', async () => {
    const res = await ops.createFieldCorrection(ME, {
      ...GOOD,
      fields: { appellation: ' <b>Marlborough GI</b> ' },
      evidenceUrl: 'https://cloudybay.example/wine',
    }, { via: 'web' });

    expect(res.ok).toBe(true);
    expect(WineCorrectionProposal.create).toHaveBeenCalledWith(expect.objectContaining({
      proposer: ME,
      wineDefinition: WINE,
      kind: 'field_correction',
      proposedFields: { appellation: 'Marlborough GI' },
      evidenceUrl: 'https://cloudybay.example/wine',
      currentSnapshot: {
        producer: 'Cloudy Bay',
        name: 'Sauvignon Blanc',
        appellation: null,
        region: 'Marlborough',
        country: 'New Zealand',
        classification: null,
        type: null,
        colour: null,
        grapes: null,
        sweetnessStyle: null,
      },
    }));
    expect(logAudit).toHaveBeenCalledWith(null, 'wine_proposal.user_create',
      expect.objectContaining({ type: 'wine' }),
      expect.objectContaining({ via: 'web', tier: 'newcomer', fields: ['appellation'] }));
  });

  // Type and grapes are correctable by any user,
  // exactly as through the sommelier tool — resolved at filing, canonical names stored.
  test('grapes are resolved against the taxonomy at filing and stored as canonical names', async () => {
    resolveGrapeIdsStrict.mockResolvedValue({ ok: true, ids: ['g1', 'g2'], names: ['Pinot Noir', 'Müller-Thurgau'], substitutions: [{ from: 'Riesling-Sylvaner', to: 'Müller-Thurgau' }] });
    const res = await ops.createFieldCorrection(ME, { ...GOOD, fields: { grapes: [' Pinot Noir ', 'Riesling-Sylvaner'], type: 'White' } });
    expect(res.ok).toBe(true);
    expect(resolveGrapeIdsStrict).toHaveBeenCalledWith(['Pinot Noir', 'Riesling-Sylvaner']);
    expect(WineCorrectionProposal.create).toHaveBeenCalledWith(expect.objectContaining({
      proposedFields: { type: 'white', grapes: ['Pinot Noir', 'Müller-Thurgau'] },
    }));
  });

  test('an unknown grape name is refused at filing, naming it', async () => {
    resolveGrapeIdsStrict.mockResolvedValue({ ok: false, unmatched: ['Muskat Olivierx'] });
    const res = await ops.createFieldCorrection(ME, { ...GOOD, fields: { grapes: ['Pinot Noir', 'Muskat Olivierx'] } });
    expect(res).toMatchObject({ ok: false, code: 'invalid' });
    expect(res.message).toMatch(/Muskat Olivierx/);
    expect(WineCorrectionProposal.create).not.toHaveBeenCalled();
  });

  test('a bad type, an empty grape list and an oversized list are refused', async () => {
    expect((await ops.createFieldCorrection(ME, { ...GOOD, fields: { type: 'orange' } })).message).toMatch(/type must be one of/);
    expect((await ops.createFieldCorrection(ME, { ...GOOD, fields: { grapes: [] } })).message).toMatch(/1 to 12/);
    expect((await ops.createFieldCorrection(ME, { ...GOOD, fields: { grapes: Array(13).fill('Syrah') } })).message).toMatch(/1 to 12/);
    expect(resolveGrapeIdsStrict).not.toHaveBeenCalled();
  });

  // Joined, not an array: the admin modal compares the snapshot against its
  // liveIdentity (joined names) to flag drift — an array read as permanent drift.
  test('the snapshot records the live type and JOINED grape names, the shape the admin diff compares', async () => {
    findVisibleWine.mockResolvedValue({ ...wineDoc, type: 'white', grapes: [{ name: 'Chardonnay' }, { name: 'Pinot Blanc' }] });
    await ops.createFieldCorrection(ME, GOOD);
    expect(WineCorrectionProposal.create).toHaveBeenCalledWith(expect.objectContaining({
      currentSnapshot: expect.objectContaining({ type: 'white', grapes: 'Chardonnay, Pinot Blanc' }),
    }));
  });

  test('E11000 (one pending per wine) from another user\'s racing row becomes a friendly conflict', async () => {
    WineCorrectionProposal.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 11000 }));
    WineCorrectionProposal.findOne
      .mockResolvedValueOnce(null)                          // before the insert: nothing
      .mockResolvedValueOnce(pendingRow({ proposer: oid('c') })); // after E11000: somebody else's
    const res = await ops.createFieldCorrection(ME, GOOD);
    expect(res).toMatchObject({ ok: false, code: 'conflict' });
    expect(res.message).toMatch(/another user/);
  });

  test('E11000 that keeps vanishing gives up after two rounds with a retry-able conflict', async () => {
    WineCorrectionProposal.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 11000 }));
    WineCorrectionProposal.findOne.mockResolvedValue(null);
    const res = await ops.createFieldCorrection(ME, GOOD);
    expect(res).toMatchObject({ ok: false, code: 'conflict' });
    expect(res.message).toMatch(/try again/);
    expect(WineCorrectionProposal.create).toHaveBeenCalledTimes(2);
  });

  test('a fresh filing reports amended: false', async () => {
    expect(await ops.createFieldCorrection(ME, GOOD)).toMatchObject({ ok: true, amended: false });
  });
});

// Sparkling, dessert and
// fortified say nothing about colour, so a suggestion can carry one — judged
// against the type the suggestion leaves the wine with.
describe('colour', () => {
  test('is accepted on a sparkling wine, normalized, with the live colour in the snapshot', async () => {
    findVisibleWine.mockResolvedValue({ ...wineDoc, type: 'sparkling', colour: null });
    const res = await ops.createFieldCorrection(ME, { ...GOOD, fields: { colour: ' Rosé ' } });
    expect(res.ok).toBe(true);
    expect(WineCorrectionProposal.create).toHaveBeenCalledWith(expect.objectContaining({
      proposedFields: { colour: 'rosé' },
      currentSnapshot: expect.objectContaining({ type: 'sparkling', colour: null }),
    }));
  });

  test('is refused on a wine that stays red, white or rosé — and the refusal says the way out', async () => {
    findVisibleWine.mockResolvedValue({ ...wineDoc, type: 'rosé' });
    const res = await ops.createFieldCorrection(ME, { ...GOOD, fields: { colour: 'rosé' } });
    expect(res).toMatchObject({ ok: false, code: 'invalid' });
    expect(res.message).toMatch(/only applies to sparkling, dessert and fortified/);
    expect(res.message).toMatch(/typed rosé/);
    expect(res.message).toMatch(/suggest the type/);
    expect(WineCorrectionProposal.create).not.toHaveBeenCalled();
  });

  test('rides along when the same suggestion retypes the wine to a style', async () => {
    findVisibleWine.mockResolvedValue({ ...wineDoc, type: 'rosé' });
    const res = await ops.createFieldCorrection(ME, { ...GOOD, fields: { type: 'sparkling', colour: 'rosé' } });
    expect(res.ok).toBe(true);
    expect(WineCorrectionProposal.create).toHaveBeenCalledWith(expect.objectContaining({
      proposedFields: { type: 'sparkling', colour: 'rosé' },
    }));
  });

  test('an amendment is judged against the type my pending suggestion already proposes', async () => {
    findVisibleWine.mockResolvedValue({ ...wineDoc, type: 'rosé' });
    WineCorrectionProposal.findOne.mockResolvedValue(pendingRow({ proposedFields: { toObject: () => ({ type: 'sparkling' }) } }));
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(updatedRow());
    const res = await ops.createFieldCorrection(ME, { ...GOOD, fields: { colour: 'rosé' } });
    expect(res).toMatchObject({ ok: true, amended: true, amendedFields: ['colour'] });
    const [, update] = WineCorrectionProposal.findOneAndUpdate.mock.calls[0];
    expect(update.$set['proposedFields.colour']).toBe('rosé');
  });

  test('an unknown colour is refused before anything is looked up', async () => {
    const res = await ops.createFieldCorrection(ME, { ...GOOD, fields: { colour: 'orange' } });
    expect(res).toMatchObject({ ok: false, code: 'invalid' });
    expect(res.message).toMatch(/colour must be one of red, white, rosé/);
    expect(findVisibleWine).not.toHaveBeenCalled();
  });
});

// The one-pending rule is per WINE, so the user's own suggestion must not
// block their follow-up. Own pending → amend; someone else's → conflict that
// says so. The amendment is ONE atomic update pinned to the pending row,
// never a hydrated save().
describe('amending the caller\'s own pending suggestion', () => {
  const dup = () => Object.assign(new Error('dup'), { code: 11000 });

  test('own pending row: one findOneAndUpdate pinned to {pending, proposer}, per-field $set, $push amendment — no insert', async () => {
    WineCorrectionProposal.findOne.mockResolvedValue(pendingRow());
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(updatedRow());
    resolveGrapeIdsStrict.mockResolvedValue({ ok: true, ids: ['1', '2'], names: ['Merlot', 'Malbec'], substitutions: [] });

    const res = await ops.createFieldCorrection(ME, {
      wineId: WINE,
      fields: { grapes: ['Merlot', 'Malbec'] },
      reason: 'Importer data sheet: 80% Merlot, 20% Malbec.',
      evidenceUrl: 'https://new.example/sheet',
    }, { via: 'mcp' });

    expect(res).toMatchObject({ ok: true, amended: true, amendedFields: ['grapes'] });
    expect(WineCorrectionProposal.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter, update, opts] = WineCorrectionProposal.findOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({ _id: oid('7'), status: 'pending', proposer: ME, kind: 'field_correction' });
    // Per-field paths, so a parallel amendment of another field also lands;
    // the snapshot is refreshed for the added field only; the original
    // reason and evidenceUrl are NOT touched.
    expect(update.$set).toEqual({ 'proposedFields.grapes': ['Merlot', 'Malbec'], 'currentSnapshot.grapes': null });
    expect(update.$set).not.toHaveProperty('reason');
    expect(update.$set).not.toHaveProperty('evidenceUrl');
    expect(update.$set).not.toHaveProperty('proposedFields');
    expect(update.$push.amendments).toEqual(expect.objectContaining({
      fields: ['grapes'], reason: 'Importer data sheet: 80% Merlot, 20% Malbec.', evidenceUrl: 'https://new.example/sheet',
    }));
    expect(update.$push.amendments.at).toBeInstanceOf(Date);
    expect(opts).toEqual({ returnDocument: 'after', runValidators: true, context: 'query' });
    expect(WineCorrectionProposal.create).not.toHaveBeenCalled();
    expect(logAudit).toHaveBeenCalledWith(null, 'wine_proposal.user_amend',
      expect.objectContaining({ type: 'wine' }),
      expect.objectContaining({ via: 'mcp', fields: ['grapes'], allFields: ['name', 'grapes'], amendments: 1 }));
  });

  test('an amendment without evidence pushes no evidenceUrl key; a null snapshot is set whole', async () => {
    WineCorrectionProposal.findOne.mockResolvedValue(pendingRow({ currentSnapshot: null }));
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(updatedRow());
    await ops.createFieldCorrection(ME, GOOD);
    const [, update] = WineCorrectionProposal.findOneAndUpdate.mock.calls[0];
    expect(update.$push.amendments).not.toHaveProperty('evidenceUrl');
    expect(update.$set.currentSnapshot).toEqual(expect.objectContaining({ producer: 'Cloudy Bay' }));
  });

  test('an amendment does NOT spend the daily budget (the ban still applies)', async () => {
    WineCorrectionProposal.findOne.mockResolvedValue(pendingRow());
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(updatedRow());
    WineCorrectionProposal.countDocuments.mockResolvedValue(3); // newcomer limit reached
    expect((await ops.createFieldCorrection(ME, GOOD)).amended).toBe(true);

    mockUser('newcomer', true);
    expect((await ops.createFieldCorrection(ME, GOOD)).code).toBe('banned');
  });

  test('the bypass is capped: the 11th amendment is a limit, without a write', async () => {
    WineCorrectionProposal.findOne.mockResolvedValue(pendingRow({ amendments: Array(ops.AMENDMENTS_MAX).fill({ fields: ['name'], reason: 'x'.repeat(10) }) }));
    const res = await ops.createFieldCorrection(ME, GOOD);
    expect(res).toMatchObject({ ok: false, code: 'limit' });
    expect(WineCorrectionProposal.findOneAndUpdate).not.toHaveBeenCalled();
    expect(WineCorrectionProposal.create).not.toHaveBeenCalled();
  });

  test('row decided while composing: the pinned update misses, the filing is fresh and BUDGETED', async () => {
    WineCorrectionProposal.findOne.mockResolvedValue(pendingRow());
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(null); // no longer pending
    WineCorrectionProposal.countDocuments.mockResolvedValue(ops.TIER_DAILY.newcomer); // and the budget is spent
    const res = await ops.createFieldCorrection(ME, GOOD);
    expect(res).toMatchObject({ ok: false, code: 'limit' });
    expect(WineCorrectionProposal.create).not.toHaveBeenCalled();

    WineCorrectionProposal.countDocuments.mockResolvedValue(0);
    const res2 = await ops.createFieldCorrection(ME, GOOD);
    expect(res2).toMatchObject({ ok: true, amended: false });
    expect(WineCorrectionProposal.create).toHaveBeenCalledTimes(1);
  });

  test('E11000 from the caller\'s OWN racing row is amended, never reported as "in the queue" (audit M-1)', async () => {
    WineCorrectionProposal.create.mockRejectedValue(dup());
    WineCorrectionProposal.findOne
      .mockResolvedValueOnce(null)          // before the insert: nothing
      .mockResolvedValueOnce(pendingRow()); // after E11000: the caller's parallel filing
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(updatedRow());
    const res = await ops.createFieldCorrection(ME, GOOD);
    expect(res).toMatchObject({ ok: true, amended: true, amendedFields: ['appellation'] });
    expect(WineCorrectionProposal.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  test('somebody else\'s pending row is a transport-neutral conflict that says the limit is per wine', async () => {
    WineCorrectionProposal.findOne.mockResolvedValue(pendingRow({ proposer: oid('c') }));
    const res = await ops.createFieldCorrection(ME, GOOD);
    expect(res).toMatchObject({ ok: false, code: 'conflict' });
    expect(res.message).toMatch(/another user/);
    expect(res.message).toMatch(/per wine/);
    expect(res.message).not.toMatch(/get_wine/); // the web bottle page shows this text too
    expect(WineCorrectionProposal.create).not.toHaveBeenCalled();
    expect(WineCorrectionProposal.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test.each([
    ['somebody else\'s', oid('c')],
    ['the caller\'s own', ME],
  ])('a hidden wine answers not_found even when its queue row is %s — no leak, no write', async (_label, proposer) => {
    WineCorrectionProposal.findOne.mockResolvedValue(pendingRow({ proposer }));
    findVisibleWine.mockResolvedValue(null);
    expect((await ops.createFieldCorrection(ME, GOOD)).code).toBe('not_found');
    expect(WineCorrectionProposal.findOneAndUpdate).not.toHaveBeenCalled();
    expect(WineCorrectionProposal.create).not.toHaveBeenCalled();
  });
});

// What the bottle page reads to show the caller their own corrections on the
// wine, and the wine a curator said their bottle belongs to when one was not
// applied.
describe('listMineForWine', () => {
  const chain = (rows) => {
    const c = {};
    for (const m of ['sort', 'limit', 'select', 'populate']) c[m] = jest.fn(() => c);
    c.lean = jest.fn(async () => rows);
    return c;
  };
  const red = { _id: oid('c'), name: 'Barolo Rosso', producer: 'Pira', type: 'red', pendingIdentity: false, draft: false };

  test('the caller\'s own field corrections on the wine, newest first, ten at most', async () => {
    const q = chain([]);
    WineCorrectionProposal.find.mockReturnValue(q);

    expect(await ops.listMineForWine(ME, WINE)).toEqual({ ok: true, proposals: [] });

    expect(WineCorrectionProposal.find).toHaveBeenCalledWith({ proposer: ME, wineDefinition: { $eq: WINE }, kind: 'field_correction' });
    expect(q.sort).toHaveBeenCalledWith({ createdAt: -1 });
    expect(q.limit).toHaveBeenCalledWith(10);
    expect(q.populate).toHaveBeenCalledWith('moveBottleTo', expect.stringContaining('pendingIdentity'));
  });

  test('a rejected one carries the wine the curator said the bottle belongs to, as moveTo; the stored reference never leaves', async () => {
    WineCorrectionProposal.find.mockReturnValue(chain([
      { _id: oid('1'), status: 'rejected', rejectReason: 'This record is the white.', moveBottleTo: red, proposedFields: { type: 'red' } },
      { _id: oid('2'), status: 'rejected', rejectReason: 'No source.', moveBottleTo: null },
      { _id: oid('3'), status: 'pending' },
    ]));

    const { proposals } = await ops.listMineForWine(ME, WINE);

    expect(proposals[0]).toEqual({
      _id: oid('1'), status: 'rejected', rejectReason: 'This record is the white.', proposedFields: { type: 'red' },
      moveTo: { _id: oid('c'), name: 'Barolo Rosso', producer: 'Pira', type: 'red' },
    });
    expect(proposals.map((p) => p.moveTo)).toEqual([expect.any(Object), null, null]);
    expect(JSON.stringify(proposals)).not.toContain('moveBottleTo');
  });

  test('a suggested wine that is gone, or no longer one every member can see, is not shown; nor one on a row that was not rejected', async () => {
    WineCorrectionProposal.find.mockReturnValue(chain([
      { _id: oid('1'), status: 'rejected', moveBottleTo: { ...red, pendingIdentity: true } },
      { _id: oid('2'), status: 'rejected', moveBottleTo: { ...red, draft: true } },
      { _id: oid('3'), status: 'closed', moveBottleTo: red },
    ]));
    expect((await ops.listMineForWine(ME, WINE)).proposals.map((p) => p.moveTo)).toEqual([null, null, null]);
  });

  test('a wine id that is not one is refused without a query', async () => {
    expect(await ops.listMineForWine(ME, 'nope')).toMatchObject({ ok: false, code: 'invalid' });
    expect(WineCorrectionProposal.find).not.toHaveBeenCalled();
  });

  // What MCP get_bottle hands an assistant, on the rule the bottle page's card
  // applies to the same list (frontend DeclinedFixCard.declinedWithOtherWine).
  describe('declinedFixWithOtherWine', () => {
    const NOW = new Date('2026-12-22T12:00:00Z');
    const declined = (over = {}) => ({
      _id: oid('1'), status: 'rejected', rejectReason: 'This record is the white.', decidedAt: new Date('2026-12-21T12:00:00Z'), moveBottleTo: red, ...over,
    });
    const fixFor = (rows) => { WineCorrectionProposal.find.mockReturnValue(chain(rows)); return ops.declinedFixWithOtherWine(ME, WINE, NOW); };

    test('the newest suggestion, when it was not applied and names a wine', async () => {
      expect(await fixFor([declined(), declined({ _id: oid('0'), moveBottleTo: null })])).toEqual({
        proposalId: oid('1'), reason: 'This record is the white.', decidedAt: new Date('2026-12-21T12:00:00Z'),
        moveTo: { _id: oid('c'), name: 'Barolo Rosso', producer: 'Pira', type: 'red' },
      });
    });

    test('a newer suggestion of theirs, waiting or decided, is the live one', async () => {
      expect(await fixFor([{ _id: oid('2'), status: 'pending' }, declined()])).toBeNull();
      expect(await fixFor([{ _id: oid('2'), status: 'approved', decidedAt: NOW }, declined()])).toBeNull();
    });

    test('not one that names no wine, whose wine is hidden by now, or that is older than thirty days', async () => {
      expect(await fixFor([declined({ moveBottleTo: null })])).toBeNull();
      expect(await fixFor([declined({ moveBottleTo: { ...red, pendingIdentity: true } })])).toBeNull();
      expect(await fixFor([declined({ decidedAt: new Date('2026-11-22T11:59:00Z') })])).toBeNull();
      expect(await fixFor([declined({ decidedAt: new Date('2026-11-22T12:01:00Z') })])).not.toBeNull();
      expect(await fixFor([declined({ decidedAt: undefined })])).toBeNull();
      expect(await fixFor([])).toBeNull();
    });

    test('a wine id that is not one is no fix, and no query', async () => {
      WineCorrectionProposal.find.mockClear();
      expect(await ops.declinedFixWithOtherWine(ME, 'nope', NOW)).toBeNull();
      expect(WineCorrectionProposal.find).not.toHaveBeenCalled();
    });
  });
});

describe('pendingForWine', () => {
  const chain = (doc) => ({ select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(doc) }) });

  test('null when nothing is pending or the id is malformed', async () => {
    WineCorrectionProposal.findOne.mockReturnValue(chain(null));
    expect(await ops.pendingForWine(WINE, ME)).toBeNull();
    expect(await ops.pendingForWine('nope', ME)).toBeNull();
  });

  test('field names and mine — filing time only on the caller\'s own row, never the proposer or the values', async () => {
    const filed = new Date('2026-09-11T19:14:12.715Z');
    WineCorrectionProposal.findOne.mockReturnValue(chain({
      proposer: ME, createdAt: filed,
      proposedFields: { producer: 'Château Martinat', name: 'Château Martinat', appellation: null, grapes: undefined },
    }));
    expect(await ops.pendingForWine(WINE, ME)).toEqual({ fields: ['producer', 'name'], filed_at: filed, mine: true });
    expect(await ops.pendingForWine(WINE, oid('c'))).toEqual({ fields: ['producer', 'name'], mine: false });
    expect(await ops.pendingForWine(WINE, null)).toEqual({ fields: ['producer', 'name'], mine: false });
    expect(WineCorrectionProposal.findOne).toHaveBeenCalledWith({
      wineDefinition: { $eq: WINE }, kind: 'field_correction', status: 'pending',
    });
  });
});

// The web bottle page reads the wine's review slot BEFORE a correction is
// typed — behind the same visibility rule as
// filing, so a hidden wine's queue state reads as "nothing pending".
describe('pendingForViewer', () => {
  const chain = (doc) => ({ select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(doc) }) });

  test('a wine the viewer cannot see answers null without ever reading the queue', async () => {
    findVisibleWine.mockResolvedValue(null);
    expect(await ops.pendingForViewer(ME, WINE, ['user'])).toBeNull();
    expect(WineCorrectionProposal.findOne).not.toHaveBeenCalled();
    expect(findVisibleWine).toHaveBeenCalledWith(WINE, expect.objectContaining({ userId: ME, roles: ['user'], noDrafts: true }));
  });

  test('a visible wine answers the slot: fields and mine, never whose', async () => {
    WineCorrectionProposal.findOne.mockReturnValue(chain({
      proposer: oid('c'), createdAt: new Date(), proposedFields: { grapes: ['Merlot'] },
    }));
    expect(await ops.pendingForViewer(ME, WINE, [])).toEqual({ fields: ['grapes'], mine: false });
  });

  test('a malformed id is null, not a query', async () => {
    expect(await ops.pendingForViewer(ME, 'nope', [])).toBeNull();
    expect(findVisibleWine).not.toHaveBeenCalled();
  });
});

// A variety the taxonomy lacks. The web grape picker can only produce an
// unknown name through its explicit "add as a new variety" action, and says
// so in `fields.newGrapes`; everything else about an unknown name stays
// strict.
describe('a deliberately-new grape variety', () => {
  const file = (fields) => ops.createFieldCorrection(ME, { ...GOOD, fields });

  test('a declared name is kept as typed, after the canonical names of the rest', async () => {
    resolveGrapeIdsStrict
      .mockResolvedValueOnce({ ok: false, unmatched: ['Souvignier  Gris'] })
      .mockResolvedValueOnce({ ok: true, ids: ['g1'], names: ['Syrah'], substitutions: [{ from: 'Shiraz', to: 'Syrah' }] });
    const res = await file({ grapes: ['Shiraz', 'Souvignier  Gris'], newGrapes: ['souvignier gris'] });
    expect(res.ok).toBe(true);
    // The second pass resolves only what the taxonomy knows.
    expect(resolveGrapeIdsStrict).toHaveBeenLastCalledWith(['Shiraz']);
    expect(WineCorrectionProposal.create).toHaveBeenCalledWith(expect.objectContaining({
      // `newGrapes` qualifies the list; it is never stored as a field.
      proposedFields: { grapes: ['Syrah', 'Souvignier Gris'] },
    }));
    expect(logAudit.mock.calls[0][1]).toBe('wine_proposal.user_create');
    expect(logAudit.mock.calls[0][3]).toMatchObject({ newGrapes: ['Souvignier Gris'], fields: ['grapes'] });
  });

  test('an unknown name that was NOT declared is still refused, naming only that one', async () => {
    resolveGrapeIdsStrict.mockResolvedValue({ ok: false, unmatched: ['Souvignier Gris', 'Muskat Olivierx'] });
    const res = await file({ grapes: ['Souvignier Gris', 'Muskat Olivierx'], newGrapes: ['Souvignier Gris'] });
    expect(res).toMatchObject({ ok: false, code: 'invalid' });
    expect(res.message).toMatch(/Muskat Olivierx/);
    expect(res.message).not.toMatch(/Souvignier/);
    expect(WineCorrectionProposal.create).not.toHaveBeenCalled();
  });

  test('declaring a name the taxonomy already has costs nothing — it resolves', async () => {
    resolveGrapeIdsStrict.mockResolvedValue({ ok: true, ids: ['g1'], names: ['Syrah'], substitutions: [] });
    const res = await file({ grapes: ['Syrah'], newGrapes: ['Syrah'] });
    expect(res.ok).toBe(true);
    expect(WineCorrectionProposal.create).toHaveBeenCalledWith(expect.objectContaining({ proposedFields: { grapes: ['Syrah'] } }));
    expect(logAudit.mock.calls[0][3]).not.toHaveProperty('newGrapes');
  });

  test.each([
    ['a percentage', '60% Merlot'],
    ['two varieties in one', 'Merlot & Cabernet'],
    ['a single letter', 'X'],
    ['a pasted sentence', 'mostly merlot I think with some cabernet'],
  ])('%s is not a variety name, declared or not', async (_label, junk) => {
    resolveGrapeIdsStrict.mockImplementation(async (names) => ({ ok: false, unmatched: names }));
    const res = await file({ grapes: [junk], newGrapes: [junk] });
    expect(res).toMatchObject({ ok: false, code: 'invalid' });
    expect(WineCorrectionProposal.create).not.toHaveBeenCalled();
  });

  test('a name in a script that normalizes to nothing can never be declared', async () => {
    resolveGrapeIdsStrict.mockResolvedValue({ ok: false, unmatched: ['Ркацители'] });
    const res = await file({ grapes: ['Ркацители'], newGrapes: ['Ркацители'] });
    expect(res).toMatchObject({ ok: false, code: 'invalid' });
    expect(res.message).toMatch(/not in the taxonomy/);
  });

  test('real variety names with their punctuation pass the name guard', async () => {
    for (const name of ['Müller-Thurgau', 'VB 32-7', 'Pinot Meunier (Auxerrois)', 'Cabernet Cortis', 'Saint-Macaire']) {
      jest.clearAllMocks();
      mockUser();
      WineCorrectionProposal.countDocuments.mockResolvedValue(0);
      WineCorrectionProposal.findOne.mockResolvedValue(null);
      WineCorrectionProposal.create.mockResolvedValue({ _id: oid('9'), proposedFields: {}, status: 'pending' });
      findVisibleWine.mockResolvedValue(wineDoc);
      resolveGrapeIdsStrict.mockResolvedValue({ ok: false, unmatched: [name] });
      const res = await file({ grapes: [name], newGrapes: [name] });
      expect(res.ok).toBe(true);
    }
  });

  test('newGrapes without a grapes list, or not a list, is refused', async () => {
    expect((await file({ producer: 'X', newGrapes: ['Solaris'] })).message).toMatch(/only qualifies a grapes list/);
    resolveGrapeIdsStrict.mockResolvedValue({ ok: false, unmatched: ['Solaris'] });
    expect((await file({ grapes: ['Solaris'], newGrapes: 'Solaris' })).message).toMatch(/newGrapes must be a list/);
  });

  // The REAL resolver skips a second spelling of a name it has already seen,
  // so only the FIRST comes back unmatched. This test used to mock both as
  // unmatched — a shape the resolver never produces — and so passed while the
  // real call failed forever with "the taxonomy changed" (pre-deploy audit
  // 2026-09-18): the repeat was read as a KNOWN variety and sent to the second
  // pass, which could not match it either.
  test('the same new variety typed twice is stored once — and never sent to the second pass as "known"', async () => {
    resolveGrapeIdsStrict.mockResolvedValue({ ok: false, unmatched: ['Solaris'] });
    const res = await file({ grapes: ['Solaris', 'solaris'], newGrapes: ['Solaris'] });
    expect(res.ok).toBe(true);
    expect(resolveGrapeIdsStrict).toHaveBeenCalledTimes(1); // nothing known → no second pass
    expect(WineCorrectionProposal.create).toHaveBeenCalledWith(expect.objectContaining({ proposedFields: { grapes: ['Solaris'] } }));
  });

  test('a repeat that differs only in punctuation is the same variety too; the known ones still resolve', async () => {
    resolveGrapeIdsStrict
      .mockResolvedValueOnce({ ok: false, unmatched: ['Foo-Bar'] })   // 'Foobar' skipped as a seen key
      .mockResolvedValueOnce({ ok: true, ids: ['g1'], names: ['Merlot'], substitutions: [] });
    const res = await file({ grapes: ['Merlot', 'Foo-Bar', 'Foobar'], newGrapes: ['Foo-Bar'] });
    expect(res.ok).toBe(true);
    expect(resolveGrapeIdsStrict).toHaveBeenLastCalledWith(['Merlot']);
    expect(WineCorrectionProposal.create).toHaveBeenCalledWith(expect.objectContaining({ proposedFields: { grapes: ['Merlot', 'Foo-Bar'] } }));
  });
});
