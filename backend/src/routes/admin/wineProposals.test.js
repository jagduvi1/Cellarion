/**
 * /api/admin/wine-proposals — the somm correction-proposal review contract.
 *
 * Pins: the pending-first list envelope with the per-field LIVE diff; the
 * atomic approve claim (double-decide → 409); field_correction apply with the
 * admin-PUT semantics (trim, normalizeAppellation, key regen, E11000 → 409
 * "merge instead", resolve-only country) and the claim REVERT on apply
 * failure; merge delegating to the extracted performWineMerge; non_wine
 * setting the flag AND clearing only PENDING maturity rows; reject requiring
 * a reason. Mock style follows wines.fragmentation.test.js.
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../../models/WineCorrectionProposal', () => ({
  aggregate: jest.fn(),
  countDocuments: jest.fn(),
  populate: jest.fn(),
  exists: jest.fn(),
  // The look at the proposal's own wine before a rejection that names a wine
  // to move the bottle to (rejectProposal).
  findById: jest.fn(),
  findOneAndUpdate: jest.fn(),
  updateOne: jest.fn(),
  // The read-only spelling look before the claim (approveProposal).
  findOne: jest.fn(),
}));
jest.mock('../../models/WineDefinition', () => ({ findById: jest.fn() }));
jest.mock('../../models/WineVintageProfile', () => ({ deleteMany: jest.fn() }));
jest.mock('../../models/WineEmbedding', () => ({ deleteMany: jest.fn().mockResolvedValue({ deletedCount: 0 }) }));
jest.mock('../../models/Bottle', () => ({ distinct: jest.fn() }));
jest.mock('../../models/Country', () => ({ findOne: jest.fn() }));
// Read by the list only, to flag a proposed variety the taxonomy lacks.
jest.mock('../../models/Grape', () => ({ find: jest.fn() }));
jest.mock('../../services/notifications', () => ({ createNotification: jest.fn().mockResolvedValue(undefined) }));
// A refusal's notification looks up the submitter's own bottle of the wine
// (services/wineCorrectionNotify); here they have none.
jest.mock('../../services/ownerInquiryOps', () => ({ liveBottleLink: jest.fn().mockResolvedValue(null) }));
// Which wine may be named as where a bottle belongs has its own suite
// (services/moveTarget.test.js); here it answers what a test says.
jest.mock('../../services/moveTarget', () => ({ ...jest.requireActual('../../services/moveTarget'), findMoveTarget: jest.fn() }));
jest.mock('../../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../../services/maturityOps', () => ({ releaseDeferred: jest.fn(async () => 0) }));
jest.mock('../../services/indexNow', () => ({ submitUrls: jest.fn() }));
jest.mock('../../services/search', () => ({ indexWine: jest.fn() }));
jest.mock('../../services/embeddingJob', () => ({ reembedActiveVintages: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../../services/enrichmentJob', () => ({
  reenrichAfterRecordEdit: jest.fn(),
  // The REAL snapshot — pure and dependency-free, so nothing is gained by
  // mirroring it, and a hand mirror rots the day the field list changes.
  profileInputsSnapshot: jest.requireActual('../../services/enrichmentJob').profileInputsSnapshot,
}));
jest.mock('../../services/findOrCreateWine', () => ({ findOrCreateRegion: jest.fn() }));
// Identity by default so the tier-strip assertions below still read the
// normalizeAppellation output; the curated-registry test overrides it.
jest.mock('../../services/appellationResolve', () => ({ resolveCanonicalAppellation: jest.fn(async (v) => v) }));
// The producer-spelling lookups are unit-tested in
// services/producerSpelling.test.js; here they are the seam. No split unless a
// test says so (reset in beforeEach), so every other test approves as before.
jest.mock('../../services/producerSpelling', () => ({
  otherProducerSpellings: jest.fn(),
  planProducerRename: jest.fn(),
  displaySpelling: (s) => String(s || '').trim().replace(/\s+/g, ' '),
}));
// The extracted merge helper — the whole point of the extraction is that this
// route invokes IT rather than re-implementing the machinery.
jest.mock('../../services/wineMergeOps', () => ({ performWineMerge: jest.fn() }));
// Grape resolution is the somm's own set_wine_profile helper; the route must
// call it rather than touching the Grape collection itself, so it is mocked
// and asserted on. WINE_TYPES stays real — it is a constant list.
jest.mock('../../services/wineProfileOps', () => ({
  WINE_TYPES: ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified'],
  resolveGrapeIdsStrict: jest.fn(),
}));
// The proposer's Cellar Cred is the helper's business (services/suggestionCred,
// unit-tested there); here it is the seam the approve must go through.
jest.mock('../../services/suggestionCred', () => ({
  awardProposal: jest.fn().mockResolvedValue(true),
  settleNonWineProposals: jest.fn().mockResolvedValue({ awarded: 0, reversed: 0 }),
}));
// The classification write rule reads the taxonomy; only its answer matters here.
jest.mock('../../services/classificationOps', () => ({
  ...jest.requireActual('../../services/classificationOps'),
  assignClassification: jest.fn(),
}));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const WineCorrectionProposal = require('../../models/WineCorrectionProposal');
const WineDefinition = require('../../models/WineDefinition');
const WineVintageProfile = require('../../models/WineVintageProfile');
const Bottle = require('../../models/Bottle');
const Country = require('../../models/Country');
const Grape = require('../../models/Grape');
const { createNotification } = require('../../services/notifications');
const { findMoveTarget } = require('../../services/moveTarget');
const { logAudit } = require('../../services/audit');
const { performWineMerge } = require('../../services/wineMergeOps');
const { resolveCanonicalAppellation } = require('../../services/appellationResolve');
const searchService = require('../../services/search');
const { generateWineKey } = require('../../utils/normalize');
const adminWineProposalsRouter = require('./wineProposals');

const ADMIN_ID = '64b000000000000000000001';
const adminToken = () => jwt.sign({ id: ADMIN_ID, roles: ['admin'] }, 'test-secret');

const P1 = '64b0000000000000000000a1';
const W1 = '64b0000000000000000000b1';
const W2 = '64b0000000000000000000b2';

let server, baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/admin/wine-proposals', adminWineProposalsRouter);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });

beforeEach(() => {
  jest.clearAllMocks();
  WineCorrectionProposal.populate.mockResolvedValue(undefined); // rows arrive pre-shaped below
  WineCorrectionProposal.updateOne.mockResolvedValue({});
  Bottle.distinct.mockResolvedValue([]);
  // Every proposed grape is a known variety unless a test says otherwise.
  Grape.find.mockImplementation((filter) => {
    const keys = filter.$or[0].normalizedName.$in;
    return { select: () => ({ lean: async () => keys.map((k) => ({ normalizedName: k, normalizedSynonyms: [] })) }) };
  });
  createNotification.mockResolvedValue(undefined);
  require('../../services/producerSpelling').otherProducerSpellings.mockResolvedValue([]);
  WineCorrectionProposal.findOne.mockImplementation(() => ({ lean: async () => null }));
});

const get = (qs = '') => fetch(`${baseUrl}/api/admin/wine-proposals${qs}`, {
  headers: { Authorization: `Bearer ${adminToken()}` },
});
const post = (path, body) => fetch(`${baseUrl}/api/admin/wine-proposals${path}`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${adminToken()}`, 'Content-Type': 'application/json' },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

describe('GET / (list)', () => {
  test('pending-first envelope with the per-field diff computed from LIVE wine values', async () => {
    // The wine's producer changed since the proposal was filed (snapshot says
    // 'Pira') — the diff must show the LIVE value, the snapshot rides along.
    WineCorrectionProposal.aggregate.mockResolvedValue([{
      _id: P1, kind: 'field_correction', status: 'pending',
      proposer: { _id: ADMIN_ID, username: 'somm1' },
      wineDefinition: {
        _id: W1, name: 'Barolo', producer: 'Pira Luigi', appellation: 'Barolo',
        classification: null, type: 'red', nonWine: false,
        country: { name: 'Italy' }, region: { name: 'Piedmont' },
      },
      proposedFields: { producer: 'E. Pira e Figli', country: 'Italy' },
      currentSnapshot: { producer: 'Pira', name: 'Barolo', appellation: 'Barolo', region: 'Piedmont', country: 'Italy', classification: null },
      evidenceUrl: 'https://pira-barolo.example',
      reason: 'Producer verified on the estate website.',
      createdAt: '2026-08-09T00:00:00.000Z',
    }]);
    WineCorrectionProposal.countDocuments.mockResolvedValueOnce(1).mockResolvedValueOnce(3);

    const res = await get('?status=pending');
    expect(res.status).toBe(200);
    const data = await res.json();

    expect(data.total).toBe(1);
    expect(data.page).toBe(1);
    expect(data.pages).toBe(1);
    expect(data.pendingCount).toBe(3); // cheap toolbar-badge meta
    const row = data.proposals[0];
    expect(row.diff).toEqual({
      producer: { current: 'Pira Luigi', proposed: 'E. Pira e Figli' },
      country: { current: 'Italy', proposed: 'Italy' },
    });
    expect(row.currentSnapshot.producer).toBe('Pira'); // drift is client-visible
    expect(row.proposer.username).toBe('somm1');
    expect(row.evidenceUrl).toBe('https://pira-barolo.example');
    expect(row.amendments).toEqual([]); // never amended → empty, so the modal maps without a guard

    // The status filter is a literal from the static array, and the sort key
    // is the derived pending-first field.
    const pipeline = WineCorrectionProposal.aggregate.mock.calls[0][0];
    expect(pipeline[0]).toEqual({ $match: { status: 'pending' } });
    expect(pipeline.some(s => s.$sort && s.$sort._pendingFirst === 1)).toBe(true);
  });

  // A proposal a merge or a delete closed is 'closed', not 'rejected'. The
  // decided tab shows all three non-pending states, and the status filter
  // accepts 'closed'.
  test('the decided view spans approved, rejected and closed; ?status=closed filters to the lifecycle closures', async () => {
    WineCorrectionProposal.aggregate.mockResolvedValue([]);
    WineCorrectionProposal.countDocuments.mockResolvedValue(0);

    expect((await get('?status=decided')).status).toBe(200);
    expect(WineCorrectionProposal.aggregate.mock.calls[0][0][0]).toEqual({ $match: { status: { $in: ['approved', 'rejected', 'closed'] } } });

    expect((await get('?status=closed')).status).toBe(200);
    expect(WineCorrectionProposal.aggregate.mock.calls[1][0][0]).toEqual({ $match: { status: 'closed' } });
  });

  // Later filings by the same proposer ride along with their own
  // reason/evidence; the original reason stays the original.
  test('amendments are projected with their own reason and evidence, fields defaulting to []', async () => {
    WineCorrectionProposal.aggregate.mockResolvedValue([{
      _id: P1, kind: 'field_correction', status: 'pending',
      proposer: { _id: ADMIN_ID, username: 'somm1' },
      wineDefinition: { _id: W1, name: 'Barolo', producer: 'Pira', country: { name: 'Italy' }, region: { name: 'Piedmont' } },
      proposedFields: { producer: 'E. Pira e Figli', grapes: ['Nebbiolo'] },
      reason: 'Producer verified on the estate website.',
      amendments: [
        { at: '2026-09-12T08:00:00.000Z', fields: ['grapes'], reason: 'Grapes from the back label.', evidenceUrl: 'https://label.example/back' },
        { at: '2026-09-12T09:00:00.000Z', reason: 'Second look.' },
      ],
      createdAt: '2026-08-09T00:00:00.000Z',
    }]);
    WineCorrectionProposal.countDocuments.mockResolvedValueOnce(1).mockResolvedValueOnce(1);

    const row = (await (await get('?status=pending')).json()).proposals[0];
    expect(row.reason).toBe('Producer verified on the estate website.');
    expect(row.amendments).toEqual([
      { at: '2026-09-12T08:00:00.000Z', fields: ['grapes'], reason: 'Grapes from the back label.', evidenceUrl: 'https://label.example/back' },
      { at: '2026-09-12T09:00:00.000Z', fields: [], reason: 'Second look.', evidenceUrl: null },
    ]);
  });

  // The web grape picker lets a user deliberately propose a variety the
  // taxonomy lacks. Approving refuses it until the
  // variety exists — so the list says which names those are, up front.
  describe('a proposed variety the taxonomy does not have', () => {
    const rowWith = (over) => ({
      _id: P1, kind: 'field_correction', status: 'pending',
      proposer: { _id: ADMIN_ID, username: 'rudi' },
      wineDefinition: { _id: W1, name: 'Cuvée', producer: 'Weingut X', grapes: [{ name: 'Riesling' }] },
      proposedFields: { grapes: ['Riesling', 'Souvignier Gris'] },
      reason: 'Named on the producer tech sheet.',
      createdAt: '2026-09-18T00:00:00.000Z',
      ...over,
    });
    const knownOnly = (...known) => Grape.find.mockReturnValue({
      select: () => ({ lean: async () => known.map((k) => ({ normalizedName: k, normalizedSynonyms: [] })) }),
    });

    test('is named on the grapes diff row, from ONE batched taxonomy lookup', async () => {
      WineCorrectionProposal.aggregate.mockResolvedValue([rowWith()]);
      WineCorrectionProposal.countDocuments.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
      knownOnly('riesling');

      const row = (await (await get('?status=pending')).json()).proposals[0];
      expect(row.diff.grapes).toEqual({ current: 'Riesling', proposed: 'Riesling, Souvignier Gris', unknown: ['Souvignier Gris'] });
      expect(Grape.find).toHaveBeenCalledTimes(1);
      expect(Grape.find.mock.calls[0][0].$or[0].normalizedName.$in.sort()).toEqual(['riesling', 'souvignier gris']);
    });

    test('a synonym counts as known; a decided row is not flagged; no grapes means no lookup at all', async () => {
      WineCorrectionProposal.aggregate.mockResolvedValue([rowWith({ proposedFields: { grapes: ['Tinta Roriz'] } })]);
      WineCorrectionProposal.countDocuments.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
      Grape.find.mockReturnValue({ select: () => ({ lean: async () => [{ normalizedName: 'tempranillo', normalizedSynonyms: ['tinta roriz'] }] }) });
      let row = (await (await get('?status=pending')).json()).proposals[0];
      expect(row.diff.grapes).not.toHaveProperty('unknown');

      WineCorrectionProposal.aggregate.mockResolvedValue([rowWith({ status: 'approved' })]);
      WineCorrectionProposal.countDocuments.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
      knownOnly('riesling');
      row = (await (await get('?status=decided')).json()).proposals[0];
      expect(row.diff.grapes).not.toHaveProperty('unknown');

      Grape.find.mockClear();
      WineCorrectionProposal.aggregate.mockResolvedValue([rowWith({ proposedFields: { producer: 'Weingut Y' } })]);
      WineCorrectionProposal.countDocuments.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
      await get('?status=pending');
      expect(Grape.find).not.toHaveBeenCalled();
    });
  });

  // A sweetness style is three values in one field: the diff row reads
  // "term (source)" on both sides, and the page that names the proposed term
  // rides along for the reviewer to open.
  describe('a proposed sweetness style', () => {
    const URL = 'https://merchant.example/kabinett';
    const rowWith = (wineStyle) => ({
      _id: P1, kind: 'field_correction', status: 'pending',
      proposer: { _id: ADMIN_ID, username: 'rudi' },
      wineDefinition: { _id: W1, name: 'Riesling Kabinett', producer: 'Weingut X', sweetnessStyle: wineStyle },
      proposedFields: { sweetnessStyle: { term: 'feinherb', source: 'trade', url: URL } },
      currentSnapshot: { producer: 'Weingut X', name: 'Riesling Kabinett', sweetnessStyle: null },
      reason: 'The merchant calls this cuvée feinherb.',
      createdAt: '2026-09-18T00:00:00.000Z',
    });

    test('reads as one diff row with its link, against a wine that has none', async () => {
      WineCorrectionProposal.aggregate.mockResolvedValue([rowWith(null)]);
      WineCorrectionProposal.countDocuments.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
      const row = (await (await get('?status=pending')).json()).proposals[0];
      expect(row.diff).toEqual({ sweetnessStyle: { current: null, proposed: 'feinherb (trade)', url: URL } });
      // The wine's sweetness style is asked for: the path is select: false.
      const winePopulate = WineCorrectionProposal.populate.mock.calls[0][1].find((p) => p.path === 'wineDefinition');
      expect(winePopulate.select.split(' ')).toContain('sweetnessStyle');
      expect(winePopulate.populate).toContainEqual({ path: 'sweetnessStyle.term', select: 'name' });
    });

    test('shows the style the wine carries now on the current side', async () => {
      WineCorrectionProposal.aggregate.mockResolvedValue([rowWith({ term: { name: 'fruchtsüß' }, source: 'producer', url: 'https://estate.example/' })]);
      WineCorrectionProposal.countDocuments.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
      const row = (await (await get('?status=pending')).json()).proposals[0];
      expect(row.diff.sweetnessStyle).toEqual({ current: 'fruchtsüß (producer)', proposed: 'feinherb (trade)', url: URL });
      expect(row.wineDefinition.sweetnessStyle).toBe('fruchtsüß (producer)');
    });
  });
});

// Like every other submitter-facing queue, a decided correction tells its
// submitter what happened — the bottle page promises "you'll see the
// outcome", so the decision must not live only where a GDPR export reaches.
describe('telling the submitter', () => {
  const USER_ID = '64b000000000000000000002';
  const userProposal = (over = {}) => ({
    _id: P1, kind: 'field_correction', wineDefinition: W1, proposer: USER_ID, via: 'ui',
    proposedFields: { producer: 'E. Pira e Figli', grapes: ['Nebbiolo'] },
    ...over,
  });
  const wine = () => ({ _id: W1, name: 'Barolo', producer: 'Pira', appellation: 'Barolo', country: 'c1', grapes: [], save: jest.fn().mockResolvedValue(undefined) });
  const { resolveGrapeIdsStrict } = require('../../services/wineProfileOps');

  test('an applied correction notifies its submitter, naming the wine and the fields, linking to it', async () => {
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(userProposal());
    WineDefinition.findById.mockResolvedValue(wine());
    resolveGrapeIdsStrict.mockResolvedValue({ ok: true, ids: ['g1'], names: ['Nebbiolo'], substitutions: [] });

    expect((await post(`/${P1}/approve`)).status).toBe(200);
    expect(createNotification).toHaveBeenCalledTimes(1);
    const [to, type, title, message, link] = createNotification.mock.calls[0];
    expect(to).toBe(USER_ID);
    expect(type).toBe('wine_correction_decided');
    expect(title).toBe('Wine correction applied');
    // The label is the wine AFTER the fix — what the submitter will find.
    expect(message).toMatch(/E\. Pira e Figli — Barolo \(producer, grapes\) is now live/);
    expect(link).toBe(`/wines/${W1}`);
  });

  test('a rejection carries the curator\'s reason', async () => {
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(userProposal());
    WineDefinition.findById.mockReturnValue({ select: () => ({ lean: async () => ({ _id: W1, name: 'Barolo', producer: 'Pira' }) }) });

    expect((await post(`/${P1}/reject`, { reason: 'The estate site still says Pira.' })).status).toBe(200);
    const [to, type, title, message, link] = createNotification.mock.calls[0];
    expect([to, type, title]).toEqual([USER_ID, 'wine_correction_decided', 'Wine correction not applied']);
    expect(message).toMatch(/Pira — Barolo \(producer, grapes\) was not applied\.\n\nThe estate site still says Pira\./);
    expect(link).toBe(`/wines/${W1}`);
  });

  test('a rejection opens the submitter\'s own bottle of the wine, where the fix form and "Change wine" are', async () => {
    require('../../services/ownerInquiryOps').liveBottleLink.mockResolvedValueOnce('/cellars/c1/bottles/b1');
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(userProposal());
    WineDefinition.findById.mockReturnValue({ select: () => ({ lean: async () => ({ _id: W1, name: 'Barolo', producer: 'Pira' }) }) });

    expect((await post(`/${P1}/reject`, { reason: 'This record is the white; your bottle is the red.' })).status).toBe(200);
    expect(createNotification.mock.calls[0][4]).toBe('/cellars/c1/bottles/b1');
  });

  test('a sommelier\'s own proposal (filed without an origin) notifies nobody — batches of a hundred would bury the inbox', async () => {
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(userProposal({ via: null }));
    WineDefinition.findById.mockResolvedValue(wine());
    resolveGrapeIdsStrict.mockResolvedValue({ ok: true, ids: ['g1'], names: ['Nebbiolo'], substitutions: [] });
    await post(`/${P1}/approve`);

    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(userProposal({ via: undefined }));
    await post(`/${P1}/reject`, { reason: 'Not convincing enough.' });
    expect(createNotification).not.toHaveBeenCalled();
  });

  test('deciding one\'s own suggestion notifies nobody; neither does a failed apply', async () => {
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(userProposal({ proposer: ADMIN_ID }));
    WineDefinition.findById.mockResolvedValue(wine());
    resolveGrapeIdsStrict.mockResolvedValue({ ok: true, ids: ['g1'], names: ['Nebbiolo'], substitutions: [] });
    await post(`/${P1}/approve`);
    expect(createNotification).not.toHaveBeenCalled();

    // An unknown variety reverts the claim: nothing was decided, nobody is told.
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(userProposal());
    WineDefinition.findById.mockResolvedValue(wine());
    resolveGrapeIdsStrict.mockResolvedValue({ ok: false, unmatched: ['Nebbiolo'] });
    expect((await post(`/${P1}/approve`)).status).toBe(400);
    expect(createNotification).not.toHaveBeenCalled();
  });

  // The decision is claimed and audited BEFORE the label is read. A failed read
  // must not bubble up as a 500: the admin would retry into a 409, and the
  // submitter would never hear.
  test('a failed label lookup on reject still answers 200 and still tells the submitter', async () => {
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(userProposal());
    WineDefinition.findById.mockReturnValue({ select: () => ({ lean: async () => { throw new Error('primary stepped down'); } }) });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await post(`/${P1}/reject`, { reason: 'The estate site still says Pira.' });
    expect(res.status).toBe(200);
    await new Promise((r) => setImmediate(r));
    warn.mockRestore();
    expect(createNotification).toHaveBeenCalledTimes(1);
    expect(createNotification.mock.calls[0][3].startsWith('Your suggested fix for a wine (producer, grapes) was not applied.')).toBe(true);
    expect(createNotification.mock.calls[0][4]).toBeNull();
  });

  test('a notification failure never undoes a recorded decision', async () => {
    createNotification.mockRejectedValue(new Error('push service down'));
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(userProposal({ proposedFields: { producer: 'E. Pira e Figli' } }));
    WineDefinition.findById.mockResolvedValue(wine());
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(200);
    await new Promise((r) => setImmediate(r));
    warn.mockRestore();
  });
});

describe('POST /:id/approve', () => {
  const claim = (proposal) => WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(proposal);

  test('field_correction: applies with PUT semantics — trim, normalizeAppellation, key regen — then indexes', async () => {
    claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { producer: '  E. Pira e Figli  ', appellation: 'Barolo DOCG' } });
    const wine = { _id: W1, name: 'Barolo', producer: 'Pira', appellation: 'Barolo', country: 'c1', save: jest.fn().mockResolvedValue(undefined) };
    WineDefinition.findById.mockResolvedValue(wine);

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.status).toBe('approved');
    expect(data.appliedNote).toMatch(/producer/);
    expect(data.appliedNote).toMatch(/appellation/);

    // The atomic claim: only a still-pending row can be approved.
    expect(WineCorrectionProposal.findOneAndUpdate.mock.calls[0][0]).toMatchObject({ status: 'pending' });

    expect(wine.producer).toBe('E. Pira e Figli');
    expect(wine.appellation).toBe('Barolo'); // tier stripped by normalizeAppellation
    // The dedup key follows name/producer/appellation, exactly like the PUT.
    expect(wine.normalizedKey).toBe(generateWineKey('Barolo', 'E. Pira e Figli', 'Barolo'));
    expect(wine.save).toHaveBeenCalled();
    expect(searchService.indexWine).toHaveBeenCalledWith(W1);
    // IndexNow parity with the PUT: an approved identity fix changes the
    // public wine page and must ping crawlers the same way.
    expect(require('../../services/indexNow').submitUrls).toHaveBeenCalledWith(`/wines/${W1}`);
    // The receipt lands on the row.
    const noteSet = WineCorrectionProposal.updateOne.mock.calls.at(-1);
    expect(noteSet[1].$set.appliedNote).toMatch(/Applied/);
  });

  // Parity with the admin PUT (otherwise a producer fix such as "Fabelhaft" →
  // "Niepoort" keeps the old profile attached until a manual force
  // re-enrich): an approved change to a profile-feeding field hands the wine
  // to the re-enrich follow-through — and ONLY a real change does.
  test('field_correction: a real producer change triggers the re-enrich follow-through', async () => {
    claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { producer: 'Niepoort' } });
    const wine = { _id: W1, name: 'Douro Tinto', producer: 'Fabelhaft', appellation: 'Douro', country: 'c1', save: jest.fn().mockResolvedValue(undefined) };
    WineDefinition.findById.mockResolvedValue(wine);

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(200);
    const { reenrichAfterRecordEdit } = require('../../services/enrichmentJob');
    expect(reenrichAfterRecordEdit).toHaveBeenCalledWith(wine, true);
  });

  // Type and grapes are proposable: a curator who SEES a wine stored red on
  // nothing but white grapes has a route to propose the fix instead of
  // handing every one back to an admin.
  describe('type and grapes (proposable fields)', () => {
    const { resolveGrapeIdsStrict } = require('../../services/wineProfileOps');

    test('applies a corrected type', async () => {
      claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { type: 'white' } });
      const wine = { _id: W1, name: 'Sauvignon Blanc', producer: 'Screaming Eagle', type: 'red', country: 'c1', save: jest.fn().mockResolvedValue(undefined) };
      WineDefinition.findById.mockResolvedValue(wine);

      const res = await post(`/${P1}/approve`);
      expect(res.status).toBe(200);
      expect(wine.type).toBe('white');
      expect((await res.json()).appliedNote).toMatch(/type/);
    });

    test('refuses a type outside the enum instead of letting save() reject it', async () => {
      claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { type: 'orange' } });
      const wine = { _id: W1, name: 'X', producer: 'Y', type: 'red', country: 'c1', save: jest.fn() };
      WineDefinition.findById.mockResolvedValue(wine);

      const res = await post(`/${P1}/approve`);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/Unknown wine type "orange"/);
      expect(wine.save).not.toHaveBeenCalled();
    });

    test('resolves grape NAMES to taxonomy ids and stores the ids', async () => {
      resolveGrapeIdsStrict.mockResolvedValue({ ok: true, ids: ['g1', 'g2'], names: ['Chenin Blanc', 'Chardonnay'], substitutions: [] });
      claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { grapes: ['Chenin Blanc', 'Chardonnay'] } });
      const wine = { _id: W1, name: 'Les Pélioches', producer: 'Clos des Bretèches', grapes: ['old'], country: 'c1', save: jest.fn().mockResolvedValue(undefined) };
      WineDefinition.findById.mockResolvedValue(wine);

      const res = await post(`/${P1}/approve`);
      expect(res.status).toBe(200);
      expect(resolveGrapeIdsStrict).toHaveBeenCalledWith(['Chenin Blanc', 'Chardonnay']);
      // REPLACES the list rather than appending to it.
      expect(wine.grapes).toEqual(['g1', 'g2']);
    });

    test('an unknown variety is a 400, never a minted Grape — same rule as country', async () => {
      resolveGrapeIdsStrict.mockResolvedValue({ ok: false, unmatched: ['Cabernet Blanc'] });
      claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { grapes: ['Cabernet Blanc'] } });
      const wine = { _id: W1, name: 'X', producer: 'Y', country: 'c1', save: jest.fn() };
      WineDefinition.findById.mockResolvedValue(wine);

      const res = await post(`/${P1}/approve`);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/Unknown grape "Cabernet Blanc" — add it in Admin → Taxonomy first/);
      expect(wine.save).not.toHaveBeenCalled();
    });

    test('says so in the receipt when a synonym was folded to its canonical name', async () => {
      resolveGrapeIdsStrict.mockResolvedValue({
        ok: true, ids: ['g1'], names: ['Tempranillo'],
        substitutions: [{ from: 'Tinta Roriz', to: 'Tempranillo' }],
      });
      claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { grapes: ['Tinta Roriz'] } });
      const wine = { _id: W1, name: 'X', producer: 'Y', country: 'c1', save: jest.fn().mockResolvedValue(undefined) };
      WineDefinition.findById.mockResolvedValue(wine);

      const res = await post(`/${P1}/approve`);
      expect(res.status).toBe(200);
      expect((await res.json()).appliedNote).toMatch(/Tinta Roriz → Tempranillo/);
    });

    test('both are profile-feeding, so a real change triggers the re-enrich follow-through', async () => {
      resolveGrapeIdsStrict.mockResolvedValue({ ok: true, ids: ['g1'], names: ['Chenin Blanc'], substitutions: [] });
      claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { type: 'white', grapes: ['Chenin Blanc'] } });
      const wine = { _id: W1, name: 'X', producer: 'Y', type: 'red', grapes: ['other'], country: 'c1', save: jest.fn().mockResolvedValue(undefined) };
      WineDefinition.findById.mockResolvedValue(wine);

      const res = await post(`/${P1}/approve`);
      expect(res.status).toBe(200);
      const { reenrichAfterRecordEdit } = require('../../services/enrichmentJob');
      expect(reenrichAfterRecordEdit).toHaveBeenCalledWith(wine, true);
    });
  });

  test('field_correction: values identical to the record do NOT regenerate the profile', async () => {
    claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { producer: 'Niepoort' } });
    const wine = { _id: W1, name: 'Douro Tinto', producer: 'Niepoort', appellation: 'Douro', country: 'c1', save: jest.fn().mockResolvedValue(undefined) };
    WineDefinition.findById.mockResolvedValue(wine);

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(200);
    const { reenrichAfterRecordEdit } = require('../../services/enrichmentJob');
    expect(reenrichAfterRecordEdit).toHaveBeenCalledWith(wine, false);
  });

  // The "Yecla DO" case: storing the tier-stripped string directly would let
  // a decoration normalizeAppellation deliberately cannot strip survive onto
  // the wine. The stored value comes from the curated-registry resolver, not
  // from the normalizer.
  test('field_correction: the STORED appellation is the resolver\'s canonical spelling', async () => {
    resolveCanonicalAppellation.mockResolvedValueOnce('Yecla');
    claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { appellation: ' Yecla DO ' } });
    const wine = { _id: W1, name: 'Barrica', producer: 'Castaño', appellation: null, country: 'c1', save: jest.fn().mockResolvedValue(undefined) };
    WineDefinition.findById.mockResolvedValue(wine);

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(200);
    // Trimmed + tier-stripped on the way IN, canonical spelling on the way OUT.
    expect(resolveCanonicalAppellation).toHaveBeenCalledWith('Yecla DO');
    expect(wine.appellation).toBe('Yecla');
    expect(wine.normalizedKey).toBe(generateWineKey('Barrica', 'Castaño', 'Yecla'));
  });

  test('field_correction E11000 → 409 "merge instead" and the claim is REVERTED (no half-approved state)', async () => {
    claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { name: 'Barolo' } });
    const wine = { _id: W1, name: 'Barolo Riserva', producer: 'Pira', appellation: null, save: jest.fn().mockRejectedValue(Object.assign(new Error('dup'), { code: 11000 })) };
    WineDefinition.findById.mockResolvedValue(wine);

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(409);
    const body409 = await res.json();
    expect(body409.error).toMatch(/merge proposal instead/);
    expect(body409.code).toBe('identical_wine');
    // Revert: the row goes back to pending with the decision fields cleared.
    const revert = WineCorrectionProposal.updateOne.mock.calls.find(c => c[1]?.$set?.status === 'pending');
    expect(revert).toBeTruthy();
    expect(revert[0]).toMatchObject({ _id: P1, status: 'approved' });
    expect(revert[1].$set).toEqual({ status: 'pending', decidedBy: null, decidedAt: null });
    expect(searchService.indexWine).not.toHaveBeenCalled();
  });

  test('field_correction with an unresolvable country → 400, never a minted Country, claim reverted', async () => {
    claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { country: 'Atlantis' } });
    WineDefinition.findById.mockResolvedValue({ _id: W1, name: 'Barolo', producer: 'Pira', country: 'c1', save: jest.fn() });
    Country.findOne.mockResolvedValue(null);

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Atlantis/);
    const revert = WineCorrectionProposal.updateOne.mock.calls.find(c => c[1]?.$set?.status === 'pending');
    expect(revert).toBeTruthy();
  });

  // A colour is judged against the type the wine has once THIS proposal's own
  // type is applied.
  test('field_correction: colour applies on a style type — including one the same proposal sets', async () => {
    claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { type: 'sparkling', colour: 'rosé' } });
    const wine = { _id: W1, name: 'Rosé Extra Brut', producer: 'Maso Martis', appellation: 'Trento', type: 'rosé', country: 'c1', save: jest.fn().mockResolvedValue(undefined) };
    WineDefinition.findById.mockResolvedValue(wine);

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(200);
    expect(wine.type).toBe('sparkling');
    expect(wine.colour).toBe('rosé');
    expect((await res.json()).appliedNote).toBe('Applied: type, colour');
  });

  test('field_correction: a colour on a red/white/rosé wine is skipped, and the receipt says so', async () => {
    claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { colour: 'rosé' } });
    const wine = { _id: W1, name: 'Te Koko', producer: 'Cloudy Bay', appellation: null, type: 'white', country: 'c1', save: jest.fn().mockResolvedValue(undefined) };
    WineDefinition.findById.mockResolvedValue(wine);

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(200);
    expect(wine.colour).toBeUndefined();
    expect((await res.json()).appliedNote).toMatch(/colour \(skipped — only sparkling, dessert and fortified/);
  });

  test('field_correction: an unknown colour → 400 and the claim is reverted', async () => {
    claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { colour: 'orange' } });
    WineDefinition.findById.mockResolvedValue({ _id: W1, name: 'X', producer: 'Y', type: 'sparkling', country: 'c1', save: jest.fn() });

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Unknown colour "orange"/);
    const revert = WineCorrectionProposal.updateOne.mock.calls.find(c => c[1]?.$set?.status === 'pending');
    expect(revert).toBeTruthy();
  });

  test('field_correction: a tier the classification list lacks → 400 and the claim is reverted', async () => {
    const { assignClassification } = require('../../services/classificationOps');
    claim({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { classification: 'Gran Cru Supremo' } });
    const wine = { _id: W1, name: 'X', producer: 'Y', country: 'c1', save: jest.fn() };
    WineDefinition.findById.mockResolvedValue(wine);
    assignClassification.mockResolvedValueOnce({ ok: false, message: '"Gran Cru Supremo" is not in the registry\'s classification list.' });

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/classification list/);
    // Back to the queue: an approved row with nothing applied is the
    // half-approved state the claim revert exists to prevent.
    const revert = WineCorrectionProposal.updateOne.mock.calls.find(c => c[1]?.$set?.status === 'pending');
    expect(revert).toBeTruthy();
    expect(wine.save).not.toHaveBeenCalled();
  });

  test('merge: invokes the EXTRACTED performWineMerge with source=proposal wine, target=mergeTargetId', async () => {
    claim({ _id: P1, kind: 'merge', wineDefinition: W1, mergeTargetId: W2 });
    performWineMerge.mockResolvedValue({ bottlesMoved: 3, imageAction: 'none', source: {}, target: { name: 'Barolo', producer: 'E. Pira e Figli' } });

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(performWineMerge).toHaveBeenCalledTimes(1);
    expect(performWineMerge.mock.calls[0][0]).toBe(W1);
    expect(performWineMerge.mock.calls[0][1]).toBe(W2);
    expect(data.appliedNote).toMatch(/Merged into E\. Pira e Figli — Barolo/);
    expect(data.appliedNote).toMatch(/3 bottle/);
  });

  test('merge helper error (target gone) propagates its status and reverts the claim', async () => {
    claim({ _id: P1, kind: 'merge', wineDefinition: W1, mergeTargetId: W2 });
    performWineMerge.mockResolvedValue({ error: { status: 404, message: 'Target wine not found' } });

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(404);
    const revert = WineCorrectionProposal.updateOne.mock.calls.find(c => c[1]?.$set?.status === 'pending');
    expect(revert).toBeTruthy();
  });

  test('non_wine: sets the quarantine flag and clears only PENDING maturity rows', async () => {
    claim({ _id: P1, kind: 'non_wine', wineDefinition: W1 });
    const wine = { _id: W1, name: 'Somerset Cider', producer: 'Orchard Co', nonWine: false, save: jest.fn().mockResolvedValue(undefined) };
    WineDefinition.findById.mockResolvedValue(wine);
    WineVintageProfile.deleteMany.mockResolvedValue({ deletedCount: 2 });

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(200);
    expect(wine.nonWine).toBe(true);
    expect(wine.save).toHaveBeenCalled();
    // Reviewed windows are curated data and stay — only pending stubs go.
    expect(WineVintageProfile.deleteMany).toHaveBeenCalledWith({ wineDefinition: W1, status: 'pending' });
    expect((await res.json()).appliedNote).toMatch(/2 pending/);
    expect(searchService.indexWine).toHaveBeenCalledWith(W1);
    // Earlier flags a restore took back stand again with the quarantine.
    expect(require('../../services/suggestionCred').settleNonWineProposals).toHaveBeenCalledWith(W1, true);
    // The vectors go with the row: nothing left for
    // semantic search or the similar-wines graph to find.
    expect(require('../../models/WineEmbedding').deleteMany).toHaveBeenCalledWith({ wineDefinition: W1 });
  });

  test('a second decide is a clean 409 (claim already taken), a bogus id is 404', async () => {
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(null);
    WineCorrectionProposal.exists.mockResolvedValueOnce({ _id: P1 }).mockResolvedValueOnce(null);

    let res = await post(`/${P1}/approve`);
    expect(res.status).toBe(409);
    res = await post(`/${P1}/approve`);
    expect(res.status).toBe(404);
    expect(WineDefinition.findById).not.toHaveBeenCalled();
  });
});

// An approved producer correction can give a wine a spelling the rest of its
// producer does not use ("Château Lagrézette" beside "Chateau Lagrezette"),
// a split the weekly registry-health check rings for. A producer change into
// a split needs the admin's pick.
describe('producer spelling splits', () => {
  const { otherProducerSpellings, planProducerRename } = require('../../services/producerSpelling');
  const { logAudit } = require('../../services/audit');
  const { findOrCreateRegion } = require('../../services/findOrCreateWine');
  const { profileInputsSnapshot } = require('../../services/enrichmentJob');
  const claim = (p) => WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(p);
  // The read-only look before the claim sees the same pending row.
  const pendingRow = (p) => WineCorrectionProposal.findOne.mockImplementation(() => ({ lean: async () => p }));
  const proposal = (fields = { producer: 'Château Lagrézette' }) => ({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: fields });
  const wineDoc = () => ({ _id: W1, name: 'Le Pigeonnier', producer: 'Lagrezette SA', appellation: 'Cahors', country: 'c1', save: jest.fn().mockResolvedValue(undefined) });
  const OTHERS = [{ spelling: 'Chateau Lagrezette', count: 3 }];
  const reverted = () => WineCorrectionProposal.updateOne.mock.calls.some((c) => c[1]?.$set?.status === 'pending');

  test('without a pick: 409 with the registry spellings — answered before any claim, nothing written', async () => {
    pendingRow(proposal({ producer: 'Château Lagrézette', region: 'Cahors' }));
    const wine = wineDoc();
    WineDefinition.findById.mockResolvedValue(wine);
    otherProducerSpellings.mockResolvedValue(OTHERS);

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(409);
    const data = await res.json();
    expect(data).toMatchObject({ code: 'producer_spelling_split', proposed: 'Château Lagrézette', spellings: OTHERS });
    expect(data.error).toMatch(/"Chateau Lagrezette" \(3 wines\)/);
    // No claim, so no revert that could collide with a re-filed proposal —
    // and no region minted for a refused approve.
    expect(WineCorrectionProposal.findOneAndUpdate).not.toHaveBeenCalled();
    expect(findOrCreateRegion).not.toHaveBeenCalled();
    expect(wine.save).not.toHaveBeenCalled();
    expect(otherProducerSpellings).toHaveBeenCalledWith('Château Lagrézette', 'c1', { excludeWineId: W1 });
  });

  test('a split that appears between the look and the claim is still caught — reverted, no region minted', async () => {
    pendingRow(proposal({ producer: 'Château Lagrézette', region: 'Cahors' }));
    claim(proposal({ producer: 'Château Lagrézette', region: 'Cahors' }));
    const wine = wineDoc();
    WineDefinition.findById.mockResolvedValue(wine);
    otherProducerSpellings.mockResolvedValueOnce([]).mockResolvedValueOnce(OTHERS);

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('producer_spelling_split');
    expect(reverted()).toBe(true);
    expect(findOrCreateRegion).not.toHaveBeenCalled();
    expect(wine.save).not.toHaveBeenCalled();
    // The authoritative re-check fails loudly rather than reading a failed lookup as "no split".
    expect(otherProducerSpellings.mock.calls[1][2]).toEqual({ excludeWineId: W1, strict: true });
  });

  test('a country-only correction that moves the wine beside another spelling asks too', async () => {
    const fields = { country: 'Germany' };
    pendingRow(proposal(fields));
    WineDefinition.findById.mockResolvedValue({ _id: W1, name: 'Riesling', producer: 'Philipp Kuhn', country: 'c-at', save: jest.fn() });
    Country.findOne.mockResolvedValueOnce({ _id: 'c-de' });
    otherProducerSpellings.mockResolvedValue([{ spelling: 'Weingut Philipp Kuhn', count: 11 }]);

    const res = await post(`/${P1}/approve`);
    expect(res.status).toBe(409);
    expect(otherProducerSpellings).toHaveBeenCalledWith('Philipp Kuhn', 'c-de', { excludeWineId: W1 });
  });

  test('a pick for a split that vanished meanwhile is refused (producer_spelling_gone) — reverted, nothing written', async () => {
    claim(proposal());
    const wine = wineDoc();
    WineDefinition.findById.mockResolvedValue(wine);
    otherProducerSpellings.mockResolvedValue([]);

    const res = await post(`/${P1}/approve`, { producerSpelling: 'existing', existingSpelling: 'Chateau Lagrezette' });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('producer_spelling_gone');
    expect(reverted()).toBe(true);
    // The proposed string the admin declined was never written: no save, no index.
    expect(wine.save).not.toHaveBeenCalled();
    expect(require('../../services/search').indexWine).not.toHaveBeenCalled();
  });

  test('"proposed" on a split that vanished meanwhile simply applies — nothing left to keep apart from', async () => {
    claim(proposal());
    const wine = wineDoc();
    WineDefinition.findById.mockResolvedValue(wine);
    otherProducerSpellings.mockResolvedValue([]);

    const res = await post(`/${P1}/approve`, { producerSpelling: 'proposed' });
    expect(res.status).toBe(200);
    expect(wine.producer).toBe('Château Lagrézette');
  });

  test('"existing" stores the registry\'s spelling instead of the proposed one', async () => {
    claim(proposal());
    const wine = wineDoc();
    WineDefinition.findById.mockResolvedValue(wine);
    otherProducerSpellings.mockResolvedValue(OTHERS);

    const res = await post(`/${P1}/approve`, { producerSpelling: 'existing', existingSpelling: 'Chateau Lagrezette' });
    expect(res.status).toBe(200);
    expect(wine.producer).toBe('Chateau Lagrezette');
    expect(wine.normalizedKey).toBe(generateWineKey('Le Pigeonnier', 'Chateau Lagrezette', 'Cahors'));
    expect((await res.json()).appliedNote).toMatch(/the registry's spelling "Chateau Lagrezette" rather than "Château Lagrézette"/);
  });

  test('"existing" has to name one of the listed spellings', async () => {
    claim(proposal());
    const wine = wineDoc();
    WineDefinition.findById.mockResolvedValue(wine);
    otherProducerSpellings.mockResolvedValue(OTHERS);

    const res = await post(`/${P1}/approve`, { producerSpelling: 'existing', existingSpelling: 'Lagrezette' });
    expect(res.status).toBe(400);
    expect(wine.save).not.toHaveBeenCalled();
    expect(reverted()).toBe(true);
  });

  test('a rename folds only the spellings the admin names, then renames those wines — profiles kept current', async () => {
    claim(proposal());
    const wine = wineDoc();
    WineDefinition.findById.mockResolvedValue(wine);
    otherProducerSpellings.mockResolvedValue([...OTHERS, { spelling: 'Domaine de Lagrezette', count: 2 }]);
    const sibling = { _id: W2, name: 'Chevalier', producer: 'Chateau Lagrezette', appellation: 'Cahors', country: 'c1', grapes: [], save: jest.fn().mockResolvedValue(undefined) };
    sibling.aiProfile = { inputsSnapshot: profileInputsSnapshot(sibling) };
    planProducerRename.mockResolvedValue({ wines: [{ doc: sibling, from: 'Chateau Lagrezette', newKey: 'chateau lagrezette:chevalier:cahors' }], clashes: [], tooMany: 0 });

    const res = await post(`/${P1}/approve`, { producerSpelling: 'renameAll', renameSpellings: ['Chateau Lagrezette'] });
    expect(res.status).toBe(200);
    // Only the named spelling — never the whole bucket (another estate can share it).
    expect(planProducerRename).toHaveBeenCalledWith(['Chateau Lagrezette'], 'Château Lagrézette', 'c1', {
      excludeWineId: W1,
      reservedKeys: [generateWineKey('Le Pigeonnier', 'Château Lagrézette', 'Cahors')],
    });
    expect(wine.producer).toBe('Château Lagrézette');
    expect(sibling.producer).toBe('Château Lagrézette');
    expect(sibling.normalizedKey).toBe('chateau lagrezette:chevalier:cahors');
    expect(sibling.save).toHaveBeenCalled();
    // A spelling is not a new identity: the profile still describes the record.
    expect(sibling.aiProfile.inputsSnapshot).toBe(profileInputsSnapshot(sibling));
    expect(sibling.aiProfile.inputsSnapshot).toMatch(/Château Lagrézette/);
    expect(searchService.indexWine).toHaveBeenCalledWith(W2);
    expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'admin.wine.producer_consolidate', { type: 'wine', id: W2 },
      expect.objectContaining({ from: 'Chateau Lagrezette', to: 'Château Lagrézette', via: 'wine-proposal' }));
    expect((await res.json()).appliedNote).toMatch(/1 other wine renamed to "Château Lagrézette"/);
  });

  // The corrected wine's own key is reserved so no sibling is renamed onto it.
  // A termed wine's key carries its term's word (the hook appends it at the
  // save): a bare reserved key would reserve a key nobody holds.
  test('the reserved key of a TERMED wine carries its term', async () => {
    const { primeSweetnessCache } = require('../../services/sweetnessOps');
    const SW = 'e'.repeat(24);
    primeSweetnessCache([{ _id: SW, name: 'trocken', scale: 'still', band: 'dry', country: null, synonyms: [] }]);
    try {
      claim(proposal());
      const wine = { ...wineDoc(), labelSweetness: SW };
      WineDefinition.findById.mockResolvedValue(wine);
      otherProducerSpellings.mockResolvedValue(OTHERS);
      planProducerRename.mockResolvedValue({ wines: [], clashes: [], tooMany: 0 });

      const res = await post(`/${P1}/approve`, { producerSpelling: 'renameAll', renameSpellings: ['Chateau Lagrezette'] });
      expect(res.status).toBe(200);
      expect(planProducerRename).toHaveBeenCalledWith(['Chateau Lagrezette'], 'Château Lagrézette', 'c1', {
        excludeWineId: W1,
        reservedKeys: [generateWineKey('Le Pigeonnier', 'Château Lagrézette', 'Cahors', { sweetness: 'trocken' })],
      });
      expect(planProducerRename.mock.calls[0][3].reservedKeys[0]).not.toBe(generateWineKey('Le Pigeonnier', 'Château Lagrézette', 'Cahors'));
    } finally {
      primeSweetnessCache(null);
    }
  });

  test('a rename has to name its spellings — and only listed ones', async () => {
    let res = await post(`/${P1}/approve`, { producerSpelling: 'renameAll' });
    expect(res.status).toBe(400);
    expect(WineCorrectionProposal.findOneAndUpdate).not.toHaveBeenCalled();

    claim(proposal());
    const wine = wineDoc();
    WineDefinition.findById.mockResolvedValue(wine);
    otherProducerSpellings.mockResolvedValue(OTHERS);
    res = await post(`/${P1}/approve`, { producerSpelling: 'renameAll', renameSpellings: ['Domaine de Bellevue'] });
    expect(res.status).toBe(400);
    expect(planProducerRename).not.toHaveBeenCalled();
    expect(wine.save).not.toHaveBeenCalled();
    expect(reverted()).toBe(true);
  });

  test('a rename that would make two wines one is refused whole — merge first', async () => {
    claim(proposal());
    const wine = wineDoc();
    WineDefinition.findById.mockResolvedValue(wine);
    otherProducerSpellings.mockResolvedValue(OTHERS);
    const sibling = { _id: W2, name: 'Le Pigeonnier', producer: 'Chateau Lagrezette', save: jest.fn() };
    planProducerRename.mockResolvedValue({ wines: [{ doc: sibling, from: 'Chateau Lagrezette', newKey: 'k' }], clashes: [{ wineId: W2, name: 'Le Pigeonnier', from: 'Chateau Lagrezette' }], tooMany: 0 });

    const res = await post(`/${P1}/approve`, { producerSpelling: 'renameAll', renameSpellings: ['Chateau Lagrezette'] });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('producer_rename_clash');
    expect(wine.save).not.toHaveBeenCalled();
    expect(sibling.save).not.toHaveBeenCalled();
    expect(reverted()).toBe(true);
  });

  test('"proposed" keeps both — for two real producers sharing a key', async () => {
    claim(proposal());
    const wine = wineDoc();
    WineDefinition.findById.mockResolvedValue(wine);
    otherProducerSpellings.mockResolvedValue(OTHERS);

    const res = await post(`/${P1}/approve`, { producerSpelling: 'proposed' });
    expect(res.status).toBe(200);
    expect(wine.producer).toBe('Château Lagrézette');
    expect(planProducerRename).not.toHaveBeenCalled();
    expect((await res.json()).appliedNote).toMatch(/kept apart from "Chateau Lagrezette"/);
  });

  test('a producer that does not change spelling is not asked about', async () => {
    pendingRow(proposal({ producer: ' Lagrezette  SA ', appellation: 'Cahors' }));
    claim(proposal({ producer: ' Lagrezette  SA ', appellation: 'Cahors' }));
    WineDefinition.findById.mockResolvedValue(wineDoc());
    expect((await post(`/${P1}/approve`)).status).toBe(200);
    expect(otherProducerSpellings).not.toHaveBeenCalled();
  });

  test('a malformed pick is a 400 before anything is claimed', async () => {
    const res = await post(`/${P1}/approve`, { producerSpelling: 'both' });
    expect(res.status).toBe(400);
    expect(WineCorrectionProposal.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('bulk: a split row stays pending, unclaimed, and its result carries the spellings for the modal', async () => {
    pendingRow(proposal());
    WineDefinition.findById.mockResolvedValue(wineDoc());
    otherProducerSpellings.mockResolvedValue(OTHERS);

    const res = await post('/bulk-approve', { ids: [P1] });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.approved).toBe(0);
    expect(data.results[0]).toMatchObject({ ok: false, status: 409, code: 'producer_spelling_split', proposed: 'Château Lagrézette', spellings: OTHERS });
    expect(WineCorrectionProposal.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('list: a pending producer change shows the registry spellings on its diff row', async () => {
    WineCorrectionProposal.aggregate.mockResolvedValue([{
      _id: P1, kind: 'field_correction', status: 'pending',
      proposer: { _id: ADMIN_ID, username: 'somm1' },
      wineDefinition: { _id: W1, name: 'Le Pigeonnier', producer: 'Lagrezette SA', country: { _id: 'c1', name: 'France' }, region: null },
      proposedFields: { producer: 'Château Lagrézette' },
      reason: 'Estate site.', createdAt: '2026-09-27T00:00:00.000Z',
    }]);
    WineCorrectionProposal.countDocuments.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    otherProducerSpellings.mockResolvedValue(OTHERS);

    const data = await (await get('?status=pending')).json();
    expect(data.proposals[0].diff.producer).toEqual({ current: 'Lagrezette SA', proposed: 'Château Lagrézette', otherSpellings: OTHERS });
    expect(otherProducerSpellings).toHaveBeenCalledWith('Château Lagrézette', 'c1', { excludeWineId: W1 });
  });
});

describe('POST /:id/reject', () => {
  test('requires a reason of at least 5 characters — nothing decided without one', async () => {
    let res = await post(`/${P1}/reject`, {});
    expect(res.status).toBe(400);
    res = await post(`/${P1}/reject`, { reason: 'no' });
    expect(res.status).toBe(400);
    expect(WineCorrectionProposal.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('rejects with the stored reason via the same atomic claim; double-decide → 409', async () => {
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValueOnce({ _id: P1, kind: 'merge', wineDefinition: W1 });
    let res = await post(`/${P1}/reject`, { reason: 'Target is a different cuvée — not a duplicate.' });
    expect(res.status).toBe(200);
    const [filter, update] = WineCorrectionProposal.findOneAndUpdate.mock.calls[0];
    expect(filter).toMatchObject({ status: 'pending' });
    expect(update.$set).toMatchObject({ status: 'rejected', rejectReason: 'Target is a different cuvée — not a duplicate.' });
    // The ruling settles what the wine's maturity rows waited for; a lost claim rules on nothing.
    const { releaseDeferred } = require('../../services/maturityOps');
    expect(releaseDeferred.mock.calls).toEqual([[[W1]]]);

    WineCorrectionProposal.findOneAndUpdate.mockResolvedValueOnce(null);
    WineCorrectionProposal.exists.mockResolvedValueOnce({ _id: P1 });
    res = await post(`/${P1}/reject`, { reason: 'Late second opinion.' });
    expect(res.status).toBe(409);
    expect(releaseDeferred).toHaveBeenCalledTimes(1);
  });

  // "Your bottle is another wine than this record" is the most common reason
  // a member's fix is not applied. The rejection can name that wine: it is
  // stored on the row, said in the notification, and offered on their bottle.
  describe('with a wine to move the bottle to', () => {
    const USER = '64b0000000000000000000c9';
    const REASON = 'This record is the white; your bottle is the red.';
    const red = { _id: W2, name: 'Barolo Rosso', producer: 'Pira', type: 'red' };
    const filed = (doc) => WineCorrectionProposal.findById.mockReturnValue({ select: () => ({ lean: async () => doc }) });
    const flush = () => new Promise((r) => setImmediate(r));

    test('the wine is checked against the proposal\'s own wine, stored, audited, answered and named in the notification', async () => {
      filed({ _id: P1, kind: 'field_correction', wineDefinition: W1 });
      findMoveTarget.mockResolvedValue({ ok: true, wine: red });
      // The submitter still has a bottle of the wine: the notification opens it.
      require('../../services/ownerInquiryOps').liveBottleLink.mockResolvedValueOnce('/cellars/c1/bottles/b1');
      WineCorrectionProposal.findOneAndUpdate.mockResolvedValue({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposer: USER, via: 'ui', proposedFields: { type: 'red' } });
      WineDefinition.findById.mockReturnValue({ select: () => ({ lean: async () => ({ _id: W1, name: 'Barolo Bianco', producer: 'Pira' }) }) });

      const res = await post(`/${P1}/reject`, { reason: REASON, moveToWineId: W2 });

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ status: 'rejected', moveBottleTo: { _id: W2, name: 'Barolo Rosso', producer: 'Pira' } });
      expect(String(findMoveTarget.mock.calls[0][0])).toBe(W1);
      expect(findMoveTarget.mock.calls[0][1]).toBe(W2);
      expect(WineCorrectionProposal.findOneAndUpdate.mock.calls[0][1].$set).toMatchObject({ status: 'rejected', rejectReason: REASON, moveBottleTo: W2 });
      expect(logAudit.mock.calls.find((c) => c[1] === 'admin.wineProposal.reject')[3]).toMatchObject({ moveToWineId: W2 });
      await flush();
      const [to, , title, message, link] = createNotification.mock.calls[0];
      expect([to, title, link]).toEqual([USER, 'Wine correction not applied', '/cellars/c1/bottles/b1']);
      expect(message).toBe(`Your suggested fix for Pira — Barolo Bianco (type) was not applied.\n\n${REASON}\n\nThe curators think your bottle is Pira — Barolo Rosso. Open your bottle to move it there in one step.`);
    });

    test('none named: nothing is looked up, the row stores none and the answer names none', async () => {
      WineCorrectionProposal.findOneAndUpdate.mockResolvedValue({ _id: P1, kind: 'field_correction', wineDefinition: W1 });
      const res = await post(`/${P1}/reject`, { reason: REASON });
      expect(res.status).toBe(200);
      expect(await res.json()).not.toHaveProperty('moveBottleTo');
      expect(WineCorrectionProposal.findById).not.toHaveBeenCalled();
      expect(findMoveTarget).not.toHaveBeenCalled();
      expect(WineCorrectionProposal.findOneAndUpdate.mock.calls[0][1].$set.moveBottleTo).toBeNull();
      expect(logAudit.mock.calls.find((c) => c[1] === 'admin.wineProposal.reject')[3]).not.toHaveProperty('moveToWineId');
    });

    test('a wine that may not be named decides nothing: 400 for a bad one, 404 for one that is not there', async () => {
      filed({ _id: P1, kind: 'field_correction', wineDefinition: W1 });
      findMoveTarget.mockResolvedValueOnce({ ok: false, code: 'invalid_input', message: 'The wine to move the bottle to is this wine itself: name the other wine.' });
      let res = await post(`/${P1}/reject`, { reason: REASON, moveToWineId: W1 });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/this wine itself/);

      findMoveTarget.mockResolvedValueOnce({ ok: false, code: 'not_found', message: 'No registry wine with that id to move the bottle to.' });
      res = await post(`/${P1}/reject`, { reason: REASON, moveToWineId: W2 });
      expect(res.status).toBe(404);
      expect(WineCorrectionProposal.findOneAndUpdate).not.toHaveBeenCalled();
      expect(createNotification).not.toHaveBeenCalled();
    });

    test('it goes with a field correction only: a merge or a not-wine proposal has no bottle of a submitter to move', async () => {
      filed({ _id: P1, kind: 'merge', wineDefinition: W1 });
      const res = await post(`/${P1}/reject`, { reason: REASON, moveToWineId: W2 });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/field correction only/);
      expect(findMoveTarget).not.toHaveBeenCalled();
      expect(WineCorrectionProposal.findOneAndUpdate).not.toHaveBeenCalled();
    });

    test('an unknown proposal is the same 404 as without one', async () => {
      filed(null);
      WineCorrectionProposal.exists.mockResolvedValueOnce(null);
      const res = await post(`/${P1}/reject`, { reason: REASON, moveToWineId: W2 });
      expect(res.status).toBe(404);
      expect(WineCorrectionProposal.findOneAndUpdate).not.toHaveBeenCalled();
    });

    test('the decided list names the wine a rejection suggested', async () => {
      WineCorrectionProposal.aggregate.mockResolvedValue([{
        _id: P1, kind: 'field_correction', status: 'rejected', rejectReason: REASON,
        wineDefinition: { _id: W1, name: 'Barolo Bianco', producer: 'Pira' },
        moveBottleTo: { _id: W2, name: 'Barolo Rosso', producer: 'Pira' },
        proposedFields: { type: 'red' }, createdAt: new Date(),
      }, {
        _id: P1, kind: 'field_correction', status: 'rejected', rejectReason: 'No source.',
        wineDefinition: { _id: W1, name: 'Barolo Bianco', producer: 'Pira' },
        moveBottleTo: null, proposedFields: { type: 'red' }, createdAt: new Date(),
      }]);
      WineCorrectionProposal.countDocuments.mockResolvedValue(2);

      const data = await (await get('?status=rejected')).json();

      expect(data.proposals.map((p) => p.moveBottleTo)).toEqual([{ _id: W2, name: 'Barolo Rosso', producer: 'Pira' }, null]);
      expect(WineCorrectionProposal.populate.mock.calls[0][1]).toEqual(expect.arrayContaining([{ path: 'moveBottleTo', select: 'name producer' }]));
    });
  });

  test('a reason may fill what the proposal row stores: 2000 characters are kept whole, 2001 are refused', async () => {
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValueOnce({ _id: P1, kind: 'merge', wineDefinition: W1 });
    const long = 'x'.repeat(2000);
    expect((await post(`/${P1}/reject`, { reason: long })).status).toBe(200);
    expect(WineCorrectionProposal.findOneAndUpdate.mock.calls[0][1].$set.rejectReason).toBe(long);

    const res = await post(`/${P1}/reject`, { reason: 'x'.repeat(2001) });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Reject reason must be at most 2000 characters');
    expect(WineCorrectionProposal.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });
});

/**
 * Bulk decisions: each id runs the
 * EXACT single-decision machinery, so what these pin is the batch envelope —
 * per-row outcomes, one row's failure never blocking the rest, dedupe, and
 * the bounds/reason gates deciding NOTHING when they fail.
 */
describe('POST /bulk-approve and /bulk-reject', () => {
  const P2 = '64b0000000000000000000a2';
  const claimSeq = (...proposals) => {
    for (const p of proposals) WineCorrectionProposal.findOneAndUpdate.mockResolvedValueOnce(p);
  };

  test('bulk-approve: per-row outcomes; a 409 on one row never blocks the rest', async () => {
    claimSeq(
      { _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { producer: 'Niepoort' } },
      null, // second claim fails → decided-elsewhere path
    );
    WineCorrectionProposal.exists.mockResolvedValueOnce(true); // → 409 for the second id
    const wine = { _id: W1, name: 'Douro Tinto', producer: 'Fabelhaft', appellation: 'Douro', country: 'c1', save: jest.fn().mockResolvedValue(undefined) };
    WineDefinition.findById.mockResolvedValue(wine);

    const res = await post('/bulk-approve', { ids: [P1, P2] });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.approved).toBe(1);
    expect(data.failed).toBe(1);
    expect(data.results[0]).toMatchObject({ proposalId: P1, ok: true, status: 200 });
    expect(data.results[0].appliedNote).toMatch(/producer/);
    expect(data.results[1]).toMatchObject({ proposalId: P2, ok: false, status: 409 });
    // The applied row went through the real machinery: claim + apply + index.
    expect(wine.save).toHaveBeenCalled();
    expect(searchService.indexWine).toHaveBeenCalledWith(W1);
  });

  test('bulk-approve: duplicate ids dedupe to one decision', async () => {
    claimSeq({ _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { producer: 'X' } });
    const wine = { _id: W1, name: 'N', producer: 'P', appellation: null, country: 'c1', save: jest.fn().mockResolvedValue(undefined) };
    WineDefinition.findById.mockResolvedValue(wine);

    const res = await post('/bulk-approve', { ids: [P1, P1] });
    const data = await res.json();
    expect(data.results).toHaveLength(1);
    expect(WineCorrectionProposal.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  test('bulk-approve bounds: empty, invalid and oversize id arrays are 400 with NOTHING decided', async () => {
    for (const body of [
      {},
      { ids: [] },
      { ids: ['not-an-id'] },
      { ids: Array.from({ length: 51 }, () => P1) }, // length gate fires before dedupe
    ]) {
      const res = await post('/bulk-approve', body);
      expect(res.status).toBe(400);
    }
    expect(WineCorrectionProposal.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('bulk-reject: one shared reason, per-row claims; a vanished row reports 404', async () => {
    claimSeq(
      { _id: P1, kind: 'field_correction', wineDefinition: W1 },
      null,
    );
    WineCorrectionProposal.exists.mockResolvedValueOnce(false); // → 404 for the second id

    const res = await post('/bulk-reject', { ids: [P1, P2], reason: 'Duplicate wave from one import session' });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.rejected).toBe(1);
    expect(data.results[0]).toMatchObject({ proposalId: P1, ok: true, status: 200 });
    expect(data.results[1]).toMatchObject({ proposalId: P2, ok: false, status: 404 });
    // The reason landed via the same claim write the single route uses.
    expect(WineCorrectionProposal.findOneAndUpdate.mock.calls[0][1].$set.rejectReason)
      .toBe('Duplicate wave from one import session');
  });

  test('bulk-reject: a bad shared reason is 400 and decides NOTHING', async () => {
    const res = await post('/bulk-reject', { ids: [P1], reason: 'x' });
    expect(res.status).toBe(400);
    expect(WineCorrectionProposal.findOneAndUpdate).not.toHaveBeenCalled();
    // The same upper bound as the single reject.
    expect((await post('/bulk-reject', { ids: [P1], reason: 'x'.repeat(2001) })).status).toBe(400);
    expect(WineCorrectionProposal.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

/**
 * Bulk follow-through is deferred and per-WINE: firing per
 * proposal would let an early re-enrich race later same-batch applies, and cost one
 * forced AI call per proposal instead of per wine.
 */
describe('bulk-approve follow-through', () => {
  const { reenrichAfterRecordEdit } = require('../../services/enrichmentJob');
  const { reembedActiveVintages } = require('../../services/embeddingJob');
  const claimSeq = (...proposals) => {
    for (const p of proposals) WineCorrectionProposal.findOneAndUpdate.mockResolvedValueOnce(p);
  };

  test('fires ONCE per wine after the loop; single approves still fire inline', async () => {
    const P2 = '64b0000000000000000000a2';
    claimSeq(
      { _id: P1, kind: 'field_correction', wineDefinition: W1, proposedFields: { producer: 'Niepoort' } },
      { _id: P2, kind: 'field_correction', wineDefinition: W2, proposedFields: { name: 'Margaux' } },
    );
    const mkWine = (id, over) => ({
      _id: id, name: 'N', producer: 'P', appellation: null, country: 'c1',
      save: jest.fn().mockResolvedValue(undefined), ...over,
    });
    const wine1 = mkWine(W1, { producer: 'Fabelhaft' });
    const wine2 = mkWine(W2, { name: 'Grand Cru Classé' });
    WineDefinition.findById
      .mockResolvedValueOnce(wine1)
      .mockResolvedValueOnce(wine2);

    const res = await post('/bulk-approve', { ids: [P1, P2] });
    expect(res.status).toBe(200);
    expect((await res.json()).approved).toBe(2);

    // One follow-through per distinct wine, with the real-change verdicts.
    expect(reenrichAfterRecordEdit).toHaveBeenCalledTimes(2);
    expect(reenrichAfterRecordEdit).toHaveBeenCalledWith(wine1, true);
    expect(reenrichAfterRecordEdit).toHaveBeenCalledWith(wine2, true);
    expect(reembedActiveVintages).toHaveBeenCalledTimes(2);
  });
});

// An accepted correction earns its proposer Cellar Cred — the daily
// suggestion budget rises with it. Who earns, and once only, is
// services/suggestionCred's rule; the route's job is to call it for every
// approve that applied, single or bulk, and for nothing else.
describe('Cellar Cred for the proposer', () => {
  const { awardProposal } = require('../../services/suggestionCred');
  const MEMBER_ID = '64b000000000000000000002';
  const P2 = '64b0000000000000000000a2';
  const P3 = '64b0000000000000000000a3';
  const fix = (id, over = {}) => ({
    _id: id, kind: 'field_correction', wineDefinition: W1, proposer: MEMBER_ID, decidedBy: ADMIN_ID,
    status: 'approved', proposedFields: { producer: 'Niepoort' }, ...over,
  });
  const wine = () => ({ _id: W1, name: 'Douro Tinto', producer: 'Fabelhaft', appellation: 'Douro', country: 'c1', save: jest.fn().mockResolvedValue(undefined) });

  test('a single approve that applied awards the approved row — after its receipt is written', async () => {
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(fix(P1));
    WineDefinition.findById.mockResolvedValue(wine());

    expect((await post(`/${P1}/approve`)).status).toBe(200);
    expect(awardProposal).toHaveBeenCalledTimes(1);
    expect(awardProposal.mock.calls[0][0]).toMatchObject({ _id: P1, proposer: MEMBER_ID, status: 'approved' });
    // The helper only pays a row that carries its appliedNote.
    const noteWrite = WineCorrectionProposal.updateOne.mock.calls.findIndex((c) => c[1]?.$set?.appliedNote);
    expect(WineCorrectionProposal.updateOne.mock.invocationCallOrder[noteWrite])
      .toBeLessThan(awardProposal.mock.invocationCallOrder[0]);
  });

  test('every kind goes through the same award — a merge and a non-wine flag too', async () => {
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValueOnce(fix(P1, { kind: 'merge', mergeTargetId: W2, proposedFields: undefined }));
    performWineMerge.mockResolvedValue({ bottlesMoved: 0, imageAction: 'none', source: {}, target: { name: 'Barolo', producer: 'Pira' } });
    expect((await post(`/${P1}/approve`)).status).toBe(200);

    WineCorrectionProposal.findOneAndUpdate.mockResolvedValueOnce(fix(P2, { kind: 'non_wine', proposedFields: undefined }));
    WineDefinition.findById.mockResolvedValue({ ...wine(), nonWine: false });
    WineVintageProfile.deleteMany.mockResolvedValue({ deletedCount: 0 });
    expect((await post(`/${P2}/approve`)).status).toBe(200);

    expect(awardProposal.mock.calls.map((c) => [c[0]._id, c[0].kind])).toEqual([[P1, 'merge'], [P2, 'non_wine']]);
  });

  test('bulk-approve awards each row that applied, and none that did not', async () => {
    WineCorrectionProposal.findOneAndUpdate
      .mockResolvedValueOnce(fix(P1))
      .mockResolvedValueOnce(null) // decided elsewhere → 409
      .mockResolvedValueOnce(fix(P3, { proposedFields: { name: 'Reserva' } }));
    WineCorrectionProposal.exists.mockResolvedValueOnce(true);
    WineDefinition.findById.mockImplementation(async () => wine());

    const data = await (await post('/bulk-approve', { ids: [P1, P2, P3] })).json();
    expect(data.approved).toBe(2);
    expect(awardProposal.mock.calls.map((c) => c[0]._id)).toEqual([P1, P3]);
  });

  test('an approve that could not apply — claim reverted — awards nothing', async () => {
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(fix(P1, { proposedFields: { name: 'Barolo' } }));
    WineDefinition.findById.mockResolvedValue({ ...wine(), save: jest.fn().mockRejectedValue(Object.assign(new Error('dup'), { code: 11000 })) });

    expect((await post(`/${P1}/approve`)).status).toBe(409);
    expect(awardProposal).not.toHaveBeenCalled();
  });

  test('a rejection awards nothing', async () => {
    WineCorrectionProposal.findOneAndUpdate.mockResolvedValue(fix(P1, { status: 'rejected' }));
    WineDefinition.findById.mockReturnValue({ select: () => ({ lean: async () => ({ _id: W1, name: 'Douro Tinto', producer: 'Fabelhaft' }) }) });

    expect((await post(`/${P1}/reject`, { reason: 'The label says otherwise.' })).status).toBe(200);
    expect(awardProposal).not.toHaveBeenCalled();
  });
});
