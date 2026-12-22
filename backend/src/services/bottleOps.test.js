/**
 * Shared consume/restore service — the ONE implementation behind both the REST
 * routes and the MCP tools. These tests pin the contract both surfaces rely
 * on: validation faults, exact field mutations, the save→rack-free ordering,
 * audit actions (which drive the SSE nudge), and the restore window.
 */

jest.mock('../models/Rack', () => ({
  updateMany: jest.fn().mockResolvedValue({}),
  findOne: jest.fn(),
  exists: jest.fn(),
}));
jest.mock('./audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
// "Change wine" tells the owner inquiries that a suggested move was made.
jest.mock('./ownerInquiryOps', () => ({ noteBottleMoved: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./restockChecker', () => ({ checkRestockGap: jest.fn().mockResolvedValue(undefined), resolveRestockAlerts: jest.fn().mockResolvedValue(undefined) }));

const Rack = require('../models/Rack');
const { logAudit } = require('./audit');
const { checkRestockGap } = require('./restockChecker');
const { consumeBottle, restoreBottle, RESTORE_WINDOW_MS } = require('./bottleOps');

const REQ = { user: { id: 'u1', roles: ['user'] }, headers: {} };
const freshBottle = (over = {}) => ({
  _id: 'b1', cellar: 'c1', status: 'active', vintage: '2015',
  save: jest.fn().mockResolvedValue(undefined),
  ...over,
});

beforeEach(() => jest.clearAllMocks());

describe('consumeBottle', () => {
  test('rejects a bad reason, an oversized note, and an unresolvable rating', async () => {
    expect((await consumeBottle(freshBottle(), { reason: 'evaporated' }, REQ)).error.status).toBe(400);
    expect((await consumeBottle(freshBottle(), { note: 'x'.repeat(1001) }, REQ)).error.status).toBe(400);
    // Rating out of range for its scale (missing scale defaults to '5', same as REST).
    expect((await consumeBottle(freshBottle(), { rating: 9 }, REQ)).error.status).toBe(400);
  });

  test('sets the consumed fields, saves, THEN frees the rack slot, audits', async () => {
    const bottle = freshBottle();
    const callOrder = [];
    bottle.save.mockImplementation(async () => callOrder.push('save'));
    Rack.updateMany.mockImplementation(async () => callOrder.push('rack'));

    const res = await consumeBottle(bottle, { reason: 'gifted', note: 'to Anna <b>x</b>', rating: 4, ratingScale: '5' }, REQ);

    expect(res.error).toBeUndefined();
    expect(bottle.status).toBe('gifted');
    expect(bottle.consumedReason).toBe('gifted');
    expect(bottle.consumedAt).toBeInstanceOf(Date);
    expect(bottle.consumedNote).toBe('to Anna x'); // stripHtml applied
    expect(bottle.consumedRating).toBe(4);
    expect(bottle.consumedRatingScale).toBe('5');
    expect(callOrder).toEqual(['save', 'rack']); // failed save must not orphan a slot
    // $inc __v: the slot-freeing $pull must bump the rack version so a
    // concurrent whole-slots save() (auto_arrange) VersionErrors instead of
    // resurrecting the consumed bottle into a slot.
    expect(Rack.updateMany).toHaveBeenCalledWith(
      { 'slots.bottle': 'b1' }, { $pull: { slots: { bottle: 'b1' } }, $inc: { __v: 1 } }
    );
    expect(logAudit).toHaveBeenCalledWith(REQ, 'bottle.consume',
      { type: 'bottle', id: 'b1', cellarId: 'c1' }, { reason: 'gifted' });
  });

  test('restock check fires only for "drank" and never for demo users', async () => {
    await consumeBottle(freshBottle(), { reason: 'gifted' }, REQ);
    expect(checkRestockGap).not.toHaveBeenCalled();

    await consumeBottle(freshBottle(), { reason: 'drank' }, REQ);
    expect(checkRestockGap).toHaveBeenCalledWith('u1', 'b1', 'c1', { storedVectorOnly: false });

    checkRestockGap.mockClear();
    await consumeBottle(freshBottle(), { reason: 'drank' }, { user: { id: 'd1', isDemo: true }, headers: {} });
    expect(checkRestockGap).not.toHaveBeenCalled();
  });

  // Nothing a token can reach may spend AI money: a
  // consume from Home Assistant or a connected AI (an API or OAuth token —
  // req.apiToken) compares stored vectors only and never embeds. A session
  // consume from the web app keeps the full check.
  test('a token consume asks the restock check for stored vectors only', async () => {
    const TOKEN_REQ = { ...REQ, apiToken: { id: 't1', scopes: ['consume'] } };
    await consumeBottle(freshBottle(), { reason: 'drank' }, TOKEN_REQ);
    expect(checkRestockGap).toHaveBeenCalledWith('u1', 'b1', 'c1', { storedVectorOnly: true });
  });
});

describe('restoreBottle', () => {
  const consumed = (over = {}) => freshBottle({
    status: 'drank', consumedAt: new Date(), consumedReason: 'drank',
    consumedNote: 'n', consumedRating: 4, consumedRatingScale: '5', ...over,
  });

  test('guards: active bottle, non-consumed status, expired window (with code)', async () => {
    expect((await restoreBottle(freshBottle(), REQ)).error.message).toMatch(/already active/);
    expect((await restoreBottle(freshBottle({ status: 'weird' }), REQ)).error.message).toMatch(/Only a consumed/);
    const old = consumed({ consumedAt: new Date(Date.now() - RESTORE_WINDOW_MS - 1000) });
    const res = await restoreBottle(old, REQ);
    expect(res.error.code).toBe('restore_window_expired');
  });

  test('clears every consumed-* field, audits with the previous status', async () => {
    const bottle = consumed({ status: 'gifted', consumedReason: 'gifted' });
    const res = await restoreBottle(bottle, REQ);
    expect(res.error).toBeUndefined();
    expect(res.from).toBe('gifted');
    expect(bottle.status).toBe('active');
    for (const f of ['consumedAt', 'consumedReason', 'consumedNote', 'consumedRating', 'consumedRatingScale']) {
      expect(bottle[f]).toBeUndefined();
    }
    expect(bottle.save).toHaveBeenCalled();
    expect(logAudit).toHaveBeenCalledWith(REQ, 'bottle.restore',
      { type: 'bottle', id: 'b1', cellarId: 'c1' }, { from: 'gifted' });
  });
});

// ── Write-path ops (Phase 2b) — REAL execution, mocked I/O only ─────────────
// The 2b audit found the first version of these functions had never been
// executed (the tool suite mocks bottleOps wholesale). These tests run the
// real code against the real validation utils.

jest.mock('../models/Bottle', () => {
  const M = jest.fn(function (doc) {
    Object.assign(this, doc);
    this._id = 'new-bottle';
    this.createdAt = new Date('2026-07-01T00:00:00Z');
    this.save = jest.fn().mockResolvedValue(undefined);
    this.deleteOne = jest.fn().mockResolvedValue(undefined);
  });
  // The shared-request guard counts remaining siblings after the delete.
  M.countDocuments = jest.fn().mockResolvedValue(0);
  return M;
});
jest.mock('../models/BottleImage', () => ({
  find: jest.fn().mockResolvedValue([]),
  deleteMany: jest.fn().mockResolvedValue({}),
  updateMany: jest.fn().mockResolvedValue({}),
}));
jest.mock('../models/WineRequest', () => ({ deleteOne: jest.fn().mockResolvedValue({}) }));
jest.mock('./embeddingJob', () => ({ embedSinglePair: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./enrichmentJob', () => ({ enrichWineById: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../utils/exchangeRates', () => ({ getOrCreateDailySnapshot: jest.fn().mockResolvedValue({}) }));
jest.mock('../utils/vintageProfile', () => ({ ensurePendingVintageProfile: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./imageProcessor', () => ({ unlinkImageFiles: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../models/WineDefinition', () => ({ findById: jest.fn(() => ({ select: () => ({ lean: async () => ({ producer: 'Old Estate', name: 'Old Wine' }) }) })) }));

const BottleModel = require('../models/Bottle');
const BottleImage = require('../models/BottleImage');
const WineRequest = require('../models/WineRequest');
const { embedSinglePair } = require('./embeddingJob');
const { ensurePendingVintageProfile } = require('../utils/vintageProfile');
const { enrichWineById } = require('./enrichmentJob');
const { getOrCreateDailySnapshot } = require('../utils/exchangeRates');
const { addBottle, updateBottleFields, removeBottleCascade, validateBottleCommitFields } = require('./bottleOps');

const CELLAR = { _id: 'c1', user: 'owner1', name: 'Main Cellar' };
const WINE = { _id: 'w1', name: 'Barolo' };

describe('addBottle (real execution)', () => {
  test('stores the PARSED vintage (not NV), drink years, journey seed, and fires gated AI calls', async () => {
    const res = await addBottle(CELLAR, WINE, {
      vintage: '2019', price: 25, notes: 'lovely <b>x</b>', drinkFrom: 2026, drinkTo: 2030,
    }, REQ);
    expect(res.error).toBeUndefined();
    const b = res.bottle;
    expect(b.vintage).toBe('2019');            // the H2 regression: was silently 'NV'
    expect(b.drinkFrom).toBe(2026);            // was silently dropped
    expect(b.drinkTo).toBe(2030);
    expect(b.notes).toBe('lovely x');
    expect(b.price).toBe(25);
    expect(b.priceSetAt).toBeInstanceOf(Date);
    expect(b.purchaseDate).toBeInstanceOf(Date); // REST default parity
    expect(b.addedToCellarAt).toEqual(b.createdAt);
    expect(b.cellarHistory).toEqual([{ cellar: 'c1', cellarName: 'Main Cellar', enteredAt: b.createdAt }]);
    expect(b.user).toBe('owner1');             // owner = cellar owner
    expect(embedSinglePair).toHaveBeenCalledWith('w1', '2019');
    // trigger:'add' marks this as the automatic per-add hook, which the
    // enrichmentOnAdd policy gates (aiConfig, 2026-08-21). Deliberate calls
    // — release, identity-edit re-enrich, batch — pass no trigger and always
    // run, so this argument is what separates incidental spend from chosen.
    expect(enrichWineById).toHaveBeenCalledWith('w1', { budgetUserId: 'u1', trigger: 'add' });
    // wineName rides along so the Cellar Audit page shows what was added (M5).
    expect(logAudit).toHaveBeenCalledWith(REQ, 'bottle.add', expect.anything(), { wineName: 'Barolo', vintage: '2019' });
  });

  test('rejects bad vintage / reversed drink window / oversized notes', async () => {
    expect((await addBottle(CELLAR, WINE, { vintage: '20x9' }, REQ)).error.status).toBe(400);
    expect((await addBottle(CELLAR, WINE, { drinkFrom: 2030, drinkTo: 2026 }, REQ)).error.status).toBe(400);
    expect((await addBottle(CELLAR, WINE, { notes: 'x'.repeat(5001) }, REQ)).error.status).toBe(400);
  });

  test('empty vintage defaults to NV; no price → no priceSetAt', async () => {
    const res = await addBottle(CELLAR, WINE, {}, REQ);
    expect(res.bottle.vintage).toBe('NV');
    expect(res.bottle.priceSetAt).toBeUndefined();
  });

  // ── REST-parity surface (POST /api/bottles delegates here — MCP-audit H1) ──

  test('currency is kept even WITHOUT a price (the audit-proven drift), snapshot only when priced', async () => {
    const res = await addBottle(CELLAR, WINE, { currency: 'EUR' }, REQ);
    expect(res.bottle.currency).toBe('EUR');
    expect(res.bottle.price).toBeUndefined();
    expect(res.bottle.priceSetAt).toBeUndefined();
    expect(getOrCreateDailySnapshot).not.toHaveBeenCalled();

    await addBottle(CELLAR, WINE, { price: 25, currency: 'EUR' }, REQ);
    expect(getOrCreateDailySnapshot).toHaveBeenCalledTimes(1); // awaited pre-save, REST parity
  });

  // 2026-10-13: Chrome's page translation made the add form send "EURO".
  test('currency: an alias is stored as its code, an unsupported code is refused', async () => {
    expect((await addBottle(CELLAR, WINE, { currency: 'EURO' }, REQ)).bottle.currency).toBe('EUR');
    expect((await addBottle(CELLAR, WINE, { currency: 'eur' }, REQ)).bottle.currency).toBe('EUR');
    expect((await addBottle(CELLAR, WINE, {}, REQ)).bottle.currency).toBe('USD');
    expect((await addBottle(CELLAR, WINE, { currency: 'XYZ' }, REQ)).error.status).toBe(400);
    expect((await addBottle(CELLAR, WINE, { currency: 42 }, REQ)).error.status).toBe(400);
    // The route's pre-check (before a new wine is minted) applies the same rule.
    expect(validateBottleCommitFields({ currency: 'XYZ' }).error.status).toBe(400);
    expect(validateBottleCommitFields({ currency: 'EURO' }).error).toBeUndefined();
  });

  test('the pre-mint check refuses a price or purchase day the save would refuse', () => {
    for (const price of ['395,00', -1, 'cheap', [5], {}]) {
      expect(validateBottleCommitFields({ price }).error).toEqual({ status: 400, message: 'Price must be a number of 0 or more' });
    }
    for (const purchaseDate of ['20/11/2026', 'yesterday', {}, '2026-02-31', '2026-02-31T10:00:00Z', 20261120]) {
      expect(validateBottleCommitFields({ purchaseDate }).error).toEqual({ status: 400, message: 'purchaseDate is not a valid date' });
    }
    for (const fields of [{ price: 395 }, { price: '395.50' }, { price: 0 }, { price: '' }, { price: null },
      { purchaseDate: '2026-11-20' }, { purchaseDate: '2026-11-20T10:00:00Z' }, { purchaseDate: '' }]) {
      expect(validateBottleCommitFields(fields).error).toBeUndefined();
    }
  });

  test('a purchase date outside 1900 to next year is refused before the mint and on the add', async () => {
    const nextYear = new Date().getUTCFullYear() + 1;
    for (const purchaseDate of ['20244-03-01', '1899-06-01', `${nextYear + 1}-01-01`]) {
      expect(validateBottleCommitFields({ purchaseDate }).error.message).toMatch(/^purchaseDate \d+ is out of range/);
      const res = await addBottle(CELLAR, WINE, { purchaseDate }, REQ);
      expect(res.error.status).toBe(400);
      expect(res.error.message).toMatch(/^purchaseDate \d+ is out of range/);
    }
    // An order for delivery next year is a date the app takes.
    expect((await addBottle(CELLAR, WINE, { purchaseDate: `${nextYear}-03-01` }, REQ)).error).toBeUndefined();
  });

  test('a scanned barcode is stored in its canonical form; a bad one never refuses the add', async () => {
    expect((await addBottle(CELLAR, WINE, { barcode: '036000291452' }, REQ)).bottle.barcode).toBe('0036000291452'); // UPC-A → EAN-13
    const misread = await addBottle(CELLAR, WINE, { barcode: '4006381333932' }, REQ); // wrong check digit
    expect(misread.error).toBeUndefined();
    expect(misread.bottle.barcode).toBeUndefined();
    expect((await addBottle(CELLAR, WINE, {}, REQ)).bottle.barcode).toBeUndefined();
  });

  test('location is stored HTML-stripped and capped with the REST message', async () => {
    const res = await addBottle(CELLAR, WINE, { location: 'Shelf <i>2</i>' }, REQ);
    expect(res.bottle.location).toBe('Shelf 2');
    const err = (await addBottle(CELLAR, WINE, { location: 'x'.repeat(501) }, REQ)).error;
    expect(err.status).toBe(400);
    expect(err.message).toBe('Location is too long (max 500 characters)');
  });

  test('purchaseUrl: too-long and non-http(s) each get their REST message', async () => {
    const long = (await addBottle(CELLAR, WINE, { purchaseUrl: 'https://x.com/' + 'a'.repeat(2050) }, REQ)).error;
    expect(long.message).toBe('purchaseUrl is too long (max 2048 characters)');
    const unsafe = (await addBottle(CELLAR, WINE, { purchaseUrl: 'javascript:alert(1)' }, REQ)).error;
    expect(unsafe.message).toBe('purchaseUrl must be a valid http or https URL');
  });

  test('dateAdded backdates createdAt AND the journey seed', async () => {
    const res = await addBottle(CELLAR, WINE, { dateAdded: '2024-03-01' }, REQ);
    expect(res.bottle.createdAt).toEqual(new Date('2024-03-01'));
    expect(res.bottle.addedToCellarAt).toEqual(new Date('2024-03-01'));
    expect(res.bottle.cellarHistory[0].enteredAt).toEqual(new Date('2024-03-01'));
  });

  test('addToHistory creates the bottle directly as consumed, with its own audit action', async () => {
    const res = await addBottle(CELLAR, WINE, {
      addToHistory: true, consumedReason: 'gifted', consumedAt: '2025-12-31',
      consumedNote: 'to Anna <b>x</b>', consumedRating: 4, consumedRatingScale: '5',
    }, REQ);
    const b = res.bottle;
    expect(b.status).toBe('gifted');
    expect(b.consumedReason).toBe('gifted');
    // A bare day is stored as NOON UTC so every zone renders the same calendar day.
    expect(b.consumedAt).toEqual(new Date('2025-12-31T12:00:00Z'));
    expect(b.consumedNote).toBe('to Anna x');
    expect(b.consumedRating).toBe(4);
    expect(b.consumedRatingScale).toBe('5');
    expect(logAudit).toHaveBeenCalledWith(REQ, 'bottle.addToHistory', expect.anything(),
      { wineName: 'Barolo', vintage: 'NV' });
  });

  test('addToHistory defaults the reason to drank; rejects an invalid reason / rating', async () => {
    const res = await addBottle(CELLAR, WINE, { addToHistory: true }, REQ);
    expect(res.bottle.status).toBe('drank');
    expect(res.bottle.consumedAt).toBeInstanceOf(Date);
    expect((await addBottle(CELLAR, WINE, { addToHistory: true, consumedReason: 'evaporated' }, REQ)).error.status).toBe(400);
    expect((await addBottle(CELLAR, WINE, { addToHistory: true, consumedRating: 9 }, REQ)).error.status).toBe(400);
  });
});

describe('updateBottleFields (real execution)', () => {
  const liveBottle = (over = {}) => {
    const b = new BottleModel({
      cellar: 'c1', status: 'active', vintage: '2019',
      price: 25, currency: 'USD', ratingScale: '5', ...over,
    });
    b.save.mockClear();
    return b;
  };

  test('drink-year SET actually sets (the H2 clear-instead-of-set regression)', async () => {
    const b = liveBottle();
    const res = await updateBottleFields(b, { drinkFrom: 2027 }, REQ);
    expect(res.error).toBeUndefined();
    expect(b.drinkFrom).toBe(2027);
    expect(res.changes).toEqual({ drinkFrom: 2027 });
    expect(res.prev).toEqual({ drinkFrom: null });
    expect(b.drinkWindowNotifiedStatus).toBeNull();
  });

  test('currency: an alias is stored as its code; only a CHANGE to an unsupported code is refused', async () => {
    // Stored as "EURO" before writes normalised it: the form sends it back.
    let b = liveBottle({ currency: 'EURO' });
    let res = await updateBottleFields(b, { currency: 'EURO', price: 25 }, REQ);
    expect(res.error).toBeUndefined();
    expect(b.currency).toBe('EUR');
    // An older import's code outside the list: the bottle keeps it on any save.
    b = liveBottle({ currency: 'ILS' });
    res = await updateBottleFields(b, { currency: 'ILS', notes: 'kept' }, REQ);
    expect(res.error).toBeUndefined();
    expect(b.currency).toBe('ILS');
    expect(b.notes).toBe('kept');
    // A change to an unsupported code, or a non-string, is refused.
    expect((await updateBottleFields(liveBottle(), { currency: 'XYZ' }, REQ)).error.status).toBe(400);
    expect((await updateBottleFields(liveBottle(), { currency: 7 }, REQ)).error.status).toBe(400);
  });

  // Undoing a change away from an old import's code was refused.
  test('currency: an undo (restoringPrev) puts back a previous code that is not supported', async () => {
    const b = liveBottle({ currency: 'SEK' });
    const res = await updateBottleFields(b, { currency: 'ILS' }, REQ, { restoringPrev: true });
    expect(res.error).toBeUndefined();
    expect(b.currency).toBe('ILS');
    // Without the flag the same change is refused.
    expect((await updateBottleFields(liveBottle({ currency: 'SEK' }), { currency: 'ILS' }, REQ)).error.status).toBe(400);
  });

  test('a barcode added to a bottle already in the cellar is stored in canonical form; a bad one is refused', async () => {
    // The bottle page's "Add barcode": UPC-A becomes its EAN-13 form, as on add.
    const b = liveBottle();
    let res = await updateBottleFields(b, { barcode: '0 12345 67890 5' }, REQ);
    expect(res.error).toBeUndefined();
    expect(b.barcode).toBe('0012345678905');
    expect(res.changes).toEqual({ barcode: '0012345678905' });

    // Unlike on add, the user asked for exactly this — a typo is an error.
    res = await updateBottleFields(liveBottle(), { barcode: '7310070000001' }, REQ); // wrong check digit
    expect(res.error.status).toBe(400);
    res = await updateBottleFields(liveBottle(), { barcode: '2001234567893' }, REQ); // shop-internal prefix
    expect(res.error.status).toBe(400);
  });

  test('an empty barcode clears it; a demo account cannot add one (each code is a vote in the shared lookup)', async () => {
    const b = liveBottle({ barcode: '7310070000002' });
    const res = await updateBottleFields(b, { barcode: '' }, REQ);
    expect(res.error).toBeUndefined();
    expect(b.barcode).toBeNull();
    expect(res.changes).toEqual({ barcode: null });

    const demo = await updateBottleFields(liveBottle(), { barcode: '7310070000002' }, { ...REQ, user: { ...REQ.user, isDemo: true } });
    expect(demo.error.status).toBe(403);
  });

  test('audit log uses the { field: { from, to } } shape CellarAudit renders (grand-audit H2)', async () => {
    const b = liveBottle({ rating: 92, ratingScale: '100' });
    await updateBottleFields(b, { rating: null, ratingScale: '5' }, REQ);
    const call = logAudit.mock.calls.find((c) => c[1] === 'bottle.update');
    // A CLEAR must log { from: <old>, to: null } — the bare { rating: null }
    // shape is what crashed the audit page.
    expect(call[3].changes.rating).toEqual({ from: 92, to: null });
    expect(call[3].changes.ratingScale).toEqual({ from: '100', to: '5' });
  });

  test('rating null CLEARS the rating (undo-of-rating-set path) with the ride-along scale', async () => {
    const b = liveBottle({ rating: 92, ratingScale: '100' });
    const res = await updateBottleFields(b, { rating: null, ratingScale: '5' }, REQ);
    expect(res.error).toBeUndefined();
    expect(b.rating).toBeNull();
    expect(b.ratingScale).toBe('5');
    expect(res.prev).toEqual({ rating: 92, ratingScale: '100' });
  });

  test('price clear also clears priceSetAt; price change re-anchors it', async () => {
    const b = liveBottle({ priceSetAt: new Date('2026-01-01') });
    await updateBottleFields(b, { price: null }, REQ);
    expect(b.priceSetAt).toBeUndefined();

    const b2 = liveBottle();
    await updateBottleFields(b2, { price: 30 }, REQ);
    expect(b2.price).toBe(30);
    expect(b2.priceSetAt.getTime()).toBeGreaterThan(Date.now() - 5000);
  });

  test('no-op update returns empty changes without saving', async () => {
    const b = liveBottle();
    const res = await updateBottleFields(b, { price: 25 }, REQ);
    expect(res.changes).toEqual({});
    expect(b.save).not.toHaveBeenCalled();
  });

  // ── REST-parity surface (PUT /api/bottles/:id delegates here — MCP-audit H1) ──

  test('vintage is canonicalized, audited, and re-embeds the new (wine, vintage) pair', async () => {
    const b = liveBottle({ wineDefinition: 'w9' });
    const res = await updateBottleFields(b, { vintage: 2021 }, REQ);
    expect(res.error).toBeUndefined();
    expect(b.vintage).toBe('2021');
    expect(res.changes.vintage).toBe('2021');
    expect(embedSinglePair).toHaveBeenCalledWith('w9', '2021');
    expect((await updateBottleFields(liveBottle(), { vintage: '20x9' }, REQ)).error.status).toBe(400);
  });

  test('a changed vintage enters the sommelier maturity queue, like adding a bottle of it', async () => {
    const b = liveBottle({ wineDefinition: 'w9' });
    await updateBottleFields(b, { vintage: 'NV' }, REQ);
    expect(ensurePendingVintageProfile).toHaveBeenCalledWith('w9', 'NV');
  });

  test('…but not for a bottle on order (queued when it arrives), nor when the vintage did not change', async () => {
    await updateBottleFields(liveBottle({ wineDefinition: 'w9', status: 'ordered' }), { vintage: 2021 }, REQ);
    await updateBottleFields(liveBottle({ wineDefinition: 'w9' }), { vintage: '2019', price: 30 }, REQ);
    expect(ensurePendingVintageProfile).not.toHaveBeenCalled();
  });

  test('a queue failure never fails the edit', async () => {
    ensurePendingVintageProfile.mockRejectedValueOnce(new Error('db down'));
    const b = liveBottle({ wineDefinition: 'w9' });
    const res = await updateBottleFields(b, { vintage: 2020 }, REQ);
    expect(res.error).toBeUndefined();
    expect(b.vintage).toBe('2020');
  });

  test('vintage re-embed is skipped for demo users (zero AI spend guarantee)', async () => {
    const b = liveBottle({ wineDefinition: 'w9' });
    await updateBottleFields(b, { vintage: 2022 }, { user: { id: 'd1', isDemo: true }, headers: {} });
    expect(b.vintage).toBe('2022');
    expect(embedSinglePair).not.toHaveBeenCalled();
  });

  test('a changed vintage moves the bottle\'s photos to that vintage; an unchanged one leaves them alone', async () => {
    const b = liveBottle({ wineDefinition: 'w9' });
    await updateBottleFields(b, { vintage: 2021 }, REQ);
    expect(BottleImage.updateMany).toHaveBeenCalledWith({ bottle: b._id }, { $set: { vintage: '2021', assignedToVintage: false } });
    BottleImage.updateMany.mockClear();
    await updateBottleFields(liveBottle({ wineDefinition: 'w9' }), { vintage: '2019', price: 30 }, REQ);
    expect(BottleImage.updateMany).not.toHaveBeenCalled();
    // A failed sync never fails the edit.
    BottleImage.updateMany.mockRejectedValueOnce(new Error('db down'));
    const res = await updateBottleFields(liveBottle({ wineDefinition: 'w9' }), { vintage: 'NV' }, REQ);
    expect(res.error).toBeUndefined();
  });

  test('bottleSize is canonicalized on the way in', async () => {
    const b = liveBottle({ bottleSize: '750ml' });
    const res = await updateBottleFields(b, { bottleSize: '1.5L (Magnum)' }, REQ);
    expect(b.bottleSize).toBe('1500ml');
    expect(res.changes.bottleSize).toBe('1500ml');
  });

  test('re-sending an unchanged purchaseDate (ISO string vs stored Date) records NO phantom change', async () => {
    const b = liveBottle({ purchaseDate: new Date('2026-05-01T00:00:00Z') });
    const res = await updateBottleFields(b, { purchaseDate: '2026-05-01' }, REQ);
    expect(res.changes).toEqual({});
    expect(b.save).not.toHaveBeenCalled();
  });

  test('purchaseDate: a CHANGE to a date outside 1900 to next year is refused', async () => {
    const b = liveBottle({ purchaseDate: new Date('2024-03-01T00:00:00Z') });
    for (const purchaseDate of ['20244-03-01', '1899-06-01', '2026-02-31']) {
      const res = await updateBottleFields(b, { purchaseDate }, REQ);
      expect([purchaseDate, res.error && res.error.status]).toEqual([purchaseDate, 400]);
    }
    expect(b.purchaseDate).toEqual(new Date('2024-03-01T00:00:00Z'));
    expect(b.save).not.toHaveBeenCalled();
  });

  test('purchaseDate: a stored date outside the years never blocks saving the rest of the form', async () => {
    // The edit form sends every field back, the old date included.
    const old = liveBottle({ purchaseDate: new Date('1850-05-01T00:00:00Z') });
    let res = await updateBottleFields(old, { purchaseDate: '1850-05-01', notes: 'kept' }, REQ);
    expect(res.error).toBeUndefined();
    expect(old.notes).toBe('kept');
    // A five-digit year comes back from the form as the same cut-off text.
    const typo = liveBottle({ purchaseDate: new Date('+020244-03-01T00:00:00Z') });
    res = await updateBottleFields(typo, { purchaseDate: '+020244-03', notes: 'kept' }, REQ);
    expect(res.error).toBeUndefined();
    expect(typo.notes).toBe('kept');
  });

  test('purchaseDate: an undo (restoringPrev) puts back a previous date the rule would refuse', async () => {
    const b = liveBottle({ purchaseDate: new Date('2024-03-01T00:00:00Z') });
    const res = await updateBottleFields(b, { purchaseDate: '1850-05-01' }, REQ, { restoringPrev: true });
    expect(res.error).toBeUndefined();
    expect(new Date(b.purchaseDate).toISOString().slice(0, 10)).toBe('1850-05-01');
    expect(res.changes).toHaveProperty('purchaseDate');
  });

  test('a full-form re-send with no real edits does NOT move priceSetAt (the FX-anchor drift fix)', async () => {
    const anchor = new Date('2026-01-01');
    const b = liveBottle({
      priceSetAt: anchor, bottleSize: '750ml', notes: 'x',
      purchaseDate: new Date('2026-05-01T00:00:00Z'),
    });
    // Exactly what the web edit form sends on save: every field, changed or not.
    const res = await updateBottleFields(b, {
      vintage: '2019', price: 25, currency: 'USD', bottleSize: '750ml',
      purchaseDate: '2026-05-01', purchaseLocation: '', purchaseUrl: '',
      notes: 'x', occasion: '', rating: null, ratingScale: '5',
      drinkFrom: null, drinkTo: null,
    }, REQ);
    expect(res.changes).toEqual({});
    expect(b.priceSetAt).toBe(anchor);
    expect(getOrCreateDailySnapshot).not.toHaveBeenCalled();
    expect(b.save).not.toHaveBeenCalled();
  });

  test('ratingScale alone: 400 on a RATED bottle, allowed on an unrated one (web-form parity)', async () => {
    const rated = liveBottle({ rating: 4, ratingScale: '5' });
    const err = (await updateBottleFields(rated, { ratingScale: '100' }, REQ)).error;
    expect(err.status).toBe(400);
    expect(err.message).toBe('Send rating together with ratingScale when changing the rating scale');

    const unrated = liveBottle();
    const res = await updateBottleFields(unrated, { ratingScale: '100' }, REQ);
    expect(res.error).toBeUndefined();
    expect(res.changes.ratingScale).toBe('100');
  });

  test("rating '' clears exactly like rating null", async () => {
    const b = liveBottle({ rating: 4 });
    const res = await updateBottleFields(b, { rating: '' }, REQ);
    expect(b.rating).toBeNull();
    expect(res.changes.rating).toBeNull();
    expect(res.prev.rating).toBe(4);
  });

  test('VersionError on save → 409 with the REST retry message (PUT delegates the mapping here)', async () => {
    const b = liveBottle();
    b.save.mockRejectedValue({ name: 'VersionError' });
    const res = await updateBottleFields(b, { price: 30 }, REQ);
    expect(res.error.status).toBe(409);
    expect(res.error.message).toBe('This bottle was modified by another request. Please refresh and try again.');
  });

  test('purchaseUrl and location validate with the REST messages; location is HTML-stripped', async () => {
    expect((await updateBottleFields(liveBottle(), { purchaseUrl: 'javascript:alert(1)' }, REQ)).error.message)
      .toBe('purchaseUrl must be a valid http or https URL');
    expect((await updateBottleFields(liveBottle(), { location: 'x'.repeat(501) }, REQ)).error.message)
      .toBe('Location is too long (max 500 characters)');
    const b = liveBottle();
    const res = await updateBottleFields(b, { location: 'Rack <b>3</b>' }, REQ);
    expect(b.location).toBe('Rack 3');
    expect(res.changes.location).toBe('Rack 3');
  });

  // ── Reservation ("spoken for") fields ─────────────────────────────────────

  test('reservation SET: stores stripped reservedFor + year, re-arms the notifier marker, audits from/to', async () => {
    const b = liveBottle({ reservationNotifiedAt: new Date('2026-01-01') });
    const res = await updateBottleFields(b, {
      reservedFor: "Elias's <b>18th</b> birthday", reservedUntil: 2034,
    }, REQ);
    expect(res.error).toBeUndefined();
    expect(b.reservedFor).toBe("Elias's 18th birthday"); // stripHtml applied
    expect(b.reservedUntil).toBe(2034);
    expect(res.changes).toEqual({ reservedFor: "Elias's 18th birthday", reservedUntil: 2034 });
    expect(res.prev).toEqual({ reservedFor: null, reservedUntil: null });
    // A reservedUntil change re-arms the one-shot alert.
    expect(b.reservationNotifiedAt).toBeNull();
    const call = logAudit.mock.calls.find((c) => c[1] === 'bottle.update');
    expect(call[3].changes.reservedUntil).toEqual({ from: null, to: 2034 });
  });

  test('reservation CLEAR: null clears both fields and logs { from, to: null }', async () => {
    const b = liveBottle({ reservedFor: 'Anna', reservedUntil: 2030 });
    const res = await updateBottleFields(b, { reservedFor: null, reservedUntil: null }, REQ);
    expect(res.error).toBeUndefined();
    expect(b.reservedFor).toBeNull();
    expect(b.reservedUntil).toBeNull();
    expect(res.changes).toEqual({ reservedFor: null, reservedUntil: null });
    expect(res.prev).toEqual({ reservedFor: 'Anna', reservedUntil: 2030 });
    const call = logAudit.mock.calls.find((c) => c[1] === 'bottle.update');
    expect(call[3].changes.reservedFor).toEqual({ from: 'Anna', to: null });
  });

  test('reservedFor-only change does NOT touch the reservedUntil notifier marker', async () => {
    const marker = new Date('2026-01-01');
    const b = liveBottle({ reservedFor: 'Anna', reservedUntil: 2030, reservationNotifiedAt: marker });
    const res = await updateBottleFields(b, { reservedFor: 'Anna & Erik' }, REQ);
    expect(res.changes).toEqual({ reservedFor: 'Anna & Erik' });
    expect(b.reservationNotifiedAt).toBe(marker); // year unchanged → alert stays fired
  });

  test('reservation validation: oversized reservedFor and a non-year reservedUntil are 400s', async () => {
    expect((await updateBottleFields(liveBottle(), { reservedFor: 'x'.repeat(201) }, REQ)).error.message)
      .toBe('Reserved-for note is too long (max 200 characters)');
    expect((await updateBottleFields(liveBottle(), { reservedUntil: 'someday' }, REQ)).error.status).toBe(400);
    expect((await updateBottleFields(liveBottle(), { reservedUntil: 1850 }, REQ)).error.status).toBe(400);
    expect((await updateBottleFields(liveBottle(), { reservedUntil: 2034.5 }, REQ)).error.status).toBe(400);
  });

  test('full-form re-send with unchanged reservation records NO phantom change', async () => {
    const b = liveBottle({ reservedFor: 'Anna', reservedUntil: 2030 });
    const res = await updateBottleFields(b, { reservedFor: 'Anna', reservedUntil: 2030 }, REQ);
    expect(res.changes).toEqual({});
    expect(b.save).not.toHaveBeenCalled();
  });
});

describe('removeBottleCascade (real execution)', () => {
  test('active bottle: full cascade in order, then audit', async () => {
    const b = new BottleModel({ cellar: 'c1', status: 'active', pendingWineRequest: null });
    const res = await removeBottleCascade(b, REQ, 'bottle.undo');
    expect(res.removed).toBe(true);
    expect(Rack.updateMany).toHaveBeenCalled();          // slot freed
    // Only the user's own photos go with the bottle; registry photos (the
    // wine's picture, or any photo approved as public) are detached instead.
    const { OWN_PHOTO, REGISTRY_PHOTO } = require('./photoRetention');
    expect(BottleImage.deleteMany).toHaveBeenCalledWith({ bottle: 'new-bottle', ...OWN_PHOTO });
    expect(BottleImage.updateMany).toHaveBeenCalledWith({ bottle: 'new-bottle', ...REGISTRY_PHOTO }, { $set: { bottle: null } });
    expect(b.deleteOne).toHaveBeenCalled();
    expect(logAudit).toHaveBeenCalledWith(REQ, 'bottle.undo', expect.anything(), { reason: 'mistake' });
  });

  test('non-active bottle refuses', async () => {
    const b = new BottleModel({ cellar: 'c1', status: 'drank' });
    const res = await removeBottleCascade(b, REQ, 'bottle.undo');
    expect(res.error.status).toBe(400);
    expect(b.deleteOne).not.toHaveBeenCalled();
  });

  // ── The shared wine request (prod 2026-08-30) ────────────────────────────
  // One import request covers EVERY bottle of that wine, so deleting it with
  // a single bottle orphaned the siblings: no wineDefinition, no live
  // request — nameless in the cellar and invisible to the admin queue.

  test('a request with siblings still waiting is kept', async () => {
    BottleModel.countDocuments.mockResolvedValueOnce(3);
    const b = new BottleModel({ cellar: 'c1', status: 'active', pendingWineRequest: 'req-1' });
    await removeBottleCascade(b, REQ, 'bottle.undo');

    expect(BottleModel.countDocuments).toHaveBeenCalledWith({ pendingWineRequest: 'req-1' });
    expect(WineRequest.deleteOne).not.toHaveBeenCalled();
  });

  test('the last bottle waiting takes the request with it', async () => {
    BottleModel.countDocuments.mockResolvedValueOnce(0);
    const b = new BottleModel({ cellar: 'c1', status: 'active', pendingWineRequest: 'req-1' });
    await removeBottleCascade(b, REQ, 'bottle.undo');

    expect(WineRequest.deleteOne).toHaveBeenCalledWith({ _id: 'req-1', status: 'pending' });
  });

  test('the count runs AFTER the delete, so the row cannot count itself', async () => {
    BottleModel.countDocuments.mockResolvedValueOnce(0);
    const b = new BottleModel({ cellar: 'c1', status: 'active', pendingWineRequest: 'req-1' });
    await removeBottleCascade(b, REQ, 'bottle.undo');

    expect(b.deleteOne.mock.invocationCallOrder[0])
      .toBeLessThan(BottleModel.countDocuments.mock.invocationCallOrder[0]);
  });

  test('a bottle with no request never queries or deletes one', async () => {
    const b = new BottleModel({ cellar: 'c1', status: 'active', pendingWineRequest: null });
    await removeBottleCascade(b, REQ, 'bottle.undo');
    expect(BottleModel.countDocuments).not.toHaveBeenCalled();
    expect(WineRequest.deleteOne).not.toHaveBeenCalled();
  });
});

describe('open-bottle ops (openBottle / pourFromBottle / closeBottle)', () => {
  const { openBottle, pourFromBottle, closeBottle } = require('./bottleOps');
  const openDoc = (over = {}) => freshBottle({
    openedAt: new Date('2026-07-28T19:00:00Z'), preservationMethod: 'vacuum',
    pours: [], openBottleNotifiedAt: null, ...over,
  });

  test('openBottle guards: consumed, already open (with code), bad method, bad/future/ancient openedAt', async () => {
    expect((await openBottle(freshBottle({ status: 'drank' }), { preservationMethod: 'vacuum' }, REQ)).error.message).toMatch(/already consumed/);
    const already = await openBottle(openDoc(), { preservationMethod: 'vacuum' }, REQ);
    expect(already.error.code).toBe('already_open');
    expect((await openBottle(freshBottle(), { preservationMethod: 'freezer' }, REQ)).error.message).toMatch(/Invalid preservation method/);
    expect((await openBottle(freshBottle(), { preservationMethod: 'vacuum', openedAt: 'not-a-date' }, REQ)).error.message).toMatch(/not a valid date/);
    expect((await openBottle(freshBottle(), { preservationMethod: 'vacuum', openedAt: new Date(Date.now() + 86400000) }, REQ)).error.message).toMatch(/future/);
    expect((await openBottle(freshBottle(), { preservationMethod: 'vacuum', openedAt: new Date(Date.now() - 91 * 86400000) }, REQ)).error.message).toMatch(/too far in the past/);
  });

  test('openBottle sets the open state, re-arms the expiry alert, saves, audits', async () => {
    const bottle = freshBottle({ pours: [{ ml: 999 }], openBottleNotifiedAt: new Date() });
    // Relative to today: a fixed day falls outside the 90-day back-date window
    // as the calendar moves on ('2026-07-20' started failing on 2026-10-20).
    const openedAt = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const res = await openBottle(bottle, { preservationMethod: 'coravin', openedAt }, REQ);
    expect(res.error).toBeUndefined();
    expect(bottle.openedAt).toEqual(new Date(openedAt));
    expect(bottle.preservationMethod).toBe('coravin');
    expect(bottle.pours).toEqual([]); // a fresh opening starts a fresh pour log
    expect(bottle.openBottleNotifiedAt).toBeNull();
    expect(bottle.save).toHaveBeenCalled();
    expect(logAudit).toHaveBeenCalledWith(REQ, 'bottle.open',
      { type: 'bottle', id: 'b1', cellarId: 'c1' }, { preservationMethod: 'coravin' });
  });

  test('pourFromBottle guards: consumed, not open (with code), ml bounds, MAX_POURS cap', async () => {
    expect((await pourFromBottle(openDoc({ status: 'drank' }), {}, REQ)).error.message).toMatch(/already consumed/);
    const closed = await pourFromBottle(freshBottle({ openedAt: null, pours: [] }), {}, REQ);
    expect(closed.error.code).toBe('not_open');
    expect((await pourFromBottle(openDoc(), { ml: 0 }, REQ)).error.message).toMatch(/between 1 and 6000/);
    expect((await pourFromBottle(openDoc(), { ml: 6001 }, REQ)).error.message).toMatch(/between 1 and 6000/);
    const full = openDoc({ pours: Array.from({ length: 100 }, () => ({ ml: 10 })) });
    expect((await pourFromBottle(full, {}, REQ)).error.message).toMatch(/Too many pours/);
  });

  test('pourFromBottle defaults to a 125 ml glass, rounds, saves, audits with the ml', async () => {
    const bottle = openDoc();
    await pourFromBottle(bottle, {}, REQ);
    expect(bottle.pours).toHaveLength(1);
    expect(bottle.pours[0].ml).toBe(125);
    expect(bottle.pours[0].at).toBeInstanceOf(Date);

    await pourFromBottle(bottle, { ml: 99.6 }, REQ);
    expect(bottle.pours[1].ml).toBe(100); // rounded
    expect(logAudit).toHaveBeenLastCalledWith(REQ, 'bottle.pour',
      { type: 'bottle', id: 'b1', cellarId: 'c1' }, { ml: 100 });
  });

  test('pourFromBottle count batches ALL-OR-NOTHING: one save, full-batch cap check, audited with count', async () => {
    const bottle = openDoc();
    const res = await pourFromBottle(bottle, { ml: 150, count: 3 }, REQ);
    expect(res.error).toBeUndefined();
    expect(bottle.pours).toHaveLength(3);
    expect(bottle.pours.every((p) => p.ml === 150)).toBe(true);
    expect(bottle.save).toHaveBeenCalledTimes(1); // the whole batch is one commit
    expect(logAudit).toHaveBeenLastCalledWith(REQ, 'bottle.pour',
      { type: 'bottle', id: 'b1', cellarId: 'c1' }, { ml: 150, count: 3 });

    // A batch that would cross MAX_POURS is refused up front — nothing partial.
    const nearFull = openDoc({ pours: Array.from({ length: 98 }, () => ({ ml: 10 })) });
    const capped = await pourFromBottle(nearFull, { count: 3 }, REQ);
    expect(capped.error.message).toMatch(/Too many pours/);
    expect(nearFull.pours).toHaveLength(98);
    expect(nearFull.save).not.toHaveBeenCalled();

    expect((await pourFromBottle(openDoc(), { count: 0 }, REQ)).error.message).toMatch(/between 1 and 10/);
    expect((await pourFromBottle(openDoc(), { count: 11 }, REQ)).error.message).toMatch(/between 1 and 10/);
    expect((await pourFromBottle(openDoc(), { count: 2.5 }, REQ)).error.message).toMatch(/between 1 and 10/);
  });

  test('closeBottle refuses an unopened bottle (with code)', async () => {
    const res = await closeBottle(freshBottle({ openedAt: null }), REQ);
    expect(res.error.code).toBe('not_open');
  });

  // Security audit 2026-07-30 M-1. A consumed bottle KEEPS its open-bottle
  // fields as drinking history on the consumption record, so closing it
  // destroys data instead of undoing a mistake. The guard lives in the service
  // (not the callers) precisely so REST DELETE /api/bottles/:id/open inherits
  // it — that route was the hole #866's per-tool guards left open.
  test('closeBottle refuses a CONSUMED bottle and mutates NOTHING (the drinking history is the record)', async () => {
    const openedAt = new Date('2026-07-28T19:00:00Z');
    for (const status of ['drank', 'gifted', 'sold', 'other']) {
      const bottle = openDoc({ status, openedAt, pours: [{ at: openedAt, ml: 125 }] });
      const res = await closeBottle(bottle, REQ);
      expect(res.error.status).toBe(409);
      expect(res.error.code).toBe('consumed');
      expect(res.error.message).toMatch(/already consumed/);
      // The whole point: the history survives the refused call untouched.
      expect(bottle.openedAt).toEqual(openedAt);
      expect(bottle.preservationMethod).toBe('vacuum');
      expect(bottle.pours).toEqual([{ at: openedAt, ml: 125 }]);
      expect(bottle.save).not.toHaveBeenCalled();
      expect(logAudit).not.toHaveBeenCalledWith(REQ, 'bottle.open_undo', expect.anything());
    }
  });

  test('closeBottle checks consumed BEFORE not_open — a consumed, never-opened bottle still says consumed', async () => {
    // Order matters for the message the user sees: "not open" would send them
    // looking for an open state that was never the problem.
    const res = await closeBottle(freshBottle({ status: 'drank', openedAt: null }), REQ);
    expect(res.error.code).toBe('consumed');
  });

  test('closeBottle clears the open state and returns the prev snapshot the MCP undo restores', async () => {
    const openedAt = new Date('2026-07-28T19:00:00Z');
    const notified = new Date('2026-07-29T08:00:00Z');
    const bottle = openDoc({ openedAt, pours: [{ at: openedAt, ml: 125 }], openBottleNotifiedAt: notified });
    const res = await closeBottle(bottle, REQ);
    expect(res.error).toBeUndefined();
    expect(res.prevOpenState).toEqual({
      openedAt, preservationMethod: 'vacuum',
      pours: [{ at: openedAt, ml: 125 }], openBottleNotifiedAt: notified,
      openedFromSlot: null,
    });
    expect(res.putBack).toBeNull(); // it stayed in its slot when opened: nothing to put back
    expect(bottle.openedAt).toBeNull();
    expect(bottle.preservationMethod).toBeUndefined();
    expect(bottle.pours).toEqual([]);
    expect(bottle.openBottleNotifiedAt).toBeNull();
    expect(bottle.save).toHaveBeenCalled();
    expect(logAudit).toHaveBeenCalledWith(REQ, 'bottle.open_undo', { type: 'bottle', id: 'b1', cellarId: 'c1' });
  });
});

// "Take it out of the rack" when opening: a
// recorked bottle on the kitchen counter is no longer in its slot. The slot is
// freed and remembered, so undoing the open puts the bottle back while that
// slot is still free. A Coravin bottle keeps its slot: the caller decides.
describe('open-bottle ops: taking the bottle out of its rack', () => {
  const { openBottle, closeBottle } = require('./bottleOps');
  const leanRack = (rack) => ({ select: () => ({ lean: async () => rack }) });
  const RACK = { _id: 'r1', name: 'Left wall', slots: [{ position: 7, bottle: 'b1' }, { position: 8, bottle: 'b2' }] };
  const rackDoc = (slots) => ({
    _id: 'r1', name: 'Left wall', type: 'grid', rows: 4, cols: 8, disabledPositions: [], slots: [...slots],
    save: jest.fn().mockResolvedValue(undefined),
  });
  const openedFrom = (over = {}) => freshBottle({
    openedAt: new Date('2026-10-30T19:00:00Z'), preservationMethod: 'recorked', pours: [],
    openedFromSlot: { rack: 'r1', position: 7 }, ...over,
  });

  test('takeOutOfRack: the slot is remembered, freed AFTER the save, and named in the answer', async () => {
    Rack.findOne.mockReturnValueOnce(leanRack(RACK));
    const bottle = freshBottle();
    const order = [];
    bottle.save.mockImplementation(async () => order.push('save'));
    Rack.updateMany.mockImplementation(async () => order.push('rack'));

    const res = await openBottle(bottle, { preservationMethod: 'recorked', takeOutOfRack: true }, REQ);

    expect(res.error).toBeUndefined();
    expect(bottle.openedFromSlot).toEqual({ rack: 'r1', position: 7 });
    expect(res.takenOutOf).toEqual({ rackId: 'r1', rackName: 'Left wall', position: 7 });
    expect(order).toEqual(['save', 'rack']);
    expect(Rack.updateMany).toHaveBeenCalledWith(
      { 'slots.bottle': 'b1' }, { $pull: { slots: { bottle: 'b1' } }, $inc: { __v: 1 } }
    );
    expect(logAudit).toHaveBeenCalledWith(REQ, 'bottle.open',
      { type: 'bottle', id: 'b1', cellarId: 'c1' }, { preservationMethod: 'recorked', takenOutOfRack: true });
  });

  test('without it (or for an unplaced bottle) the rack is left alone', async () => {
    const kept = freshBottle();
    const res = await openBottle(kept, { preservationMethod: 'coravin' }, REQ);
    expect(res.takenOutOf).toBeNull();
    expect(kept.openedFromSlot).toBeNull();
    expect(Rack.findOne).not.toHaveBeenCalled();
    expect(Rack.updateMany).not.toHaveBeenCalled();

    Rack.findOne.mockReturnValueOnce(leanRack(null));
    const unplaced = freshBottle();
    const res2 = await openBottle(unplaced, { preservationMethod: 'vacuum', takeOutOfRack: true }, REQ);
    expect(res2.takenOutOf).toBeNull();
    expect(unplaced.openedFromSlot).toBeNull();
    expect(Rack.updateMany).not.toHaveBeenCalled();
  });

  test('takeOutOfRack must be a boolean; nothing is changed otherwise', async () => {
    const bottle = freshBottle();
    const res = await openBottle(bottle, { preservationMethod: 'vacuum', takeOutOfRack: 'yes' }, REQ);
    expect(res.error.status).toBe(400);
    expect(bottle.save).not.toHaveBeenCalled();
    expect(bottle.openedAt).toBeUndefined();
  });

  test('undoing the open puts it back into the free slot it left', async () => {
    Rack.exists.mockResolvedValueOnce(null); // not placed anew
    const rack = rackDoc([{ position: 8, bottle: 'b2' }]);
    Rack.findOne.mockResolvedValueOnce(rack);
    const bottle = openedFrom();

    const res = await closeBottle(bottle, REQ);

    expect(res.putBack).toEqual({ rackId: 'r1', rackName: 'Left wall', position: 7 });
    expect(res.prevOpenState.openedFromSlot).toEqual({ rack: 'r1', position: 7 });
    expect(bottle.openedFromSlot).toBeNull();
    expect(Rack.findOne).toHaveBeenCalledWith({ _id: 'r1', cellar: 'c1', deletedAt: null });
    expect(rack.slots).toContainEqual({ position: 7, bottle: 'b1' });
    expect(rack.save).toHaveBeenCalled();
    expect(logAudit).toHaveBeenCalledWith(REQ, 'bottle.open_undo',
      { type: 'bottle', id: 'b1', cellarId: 'c1' }, { putBackInRack: true });
  });

  test('it stays unplaced when the slot is taken, the rack is gone, or it was placed anew', async () => {
    // Another bottle took the slot meanwhile: never displaced.
    Rack.exists.mockResolvedValueOnce(null);
    const taken = rackDoc([{ position: 7, bottle: 'b9' }]);
    Rack.findOne.mockResolvedValueOnce(taken);
    expect((await closeBottle(openedFrom(), REQ)).putBack).toBeNull();
    expect(taken.save).not.toHaveBeenCalled();

    // The rack was deleted (or belongs to another cellar now).
    Rack.exists.mockResolvedValueOnce(null);
    Rack.findOne.mockResolvedValueOnce(null);
    expect((await closeBottle(openedFrom(), REQ)).putBack).toBeNull();

    // Placed in a rack again since: that is where it lives now.
    Rack.findOne.mockClear();
    Rack.exists.mockResolvedValueOnce({ _id: 'r2' });
    expect((await closeBottle(openedFrom(), REQ)).putBack).toBeNull();
    expect(Rack.findOne).not.toHaveBeenCalled();

    // The rack shrank, or the slot was disabled.
    Rack.exists.mockResolvedValueOnce(null);
    Rack.findOne.mockResolvedValueOnce({ ...rackDoc([]), rows: 1, cols: 4 });
    expect((await closeBottle(openedFrom(), REQ)).putBack).toBeNull();
    Rack.exists.mockResolvedValueOnce(null);
    Rack.findOne.mockResolvedValueOnce({ ...rackDoc([]), disabledPositions: [7] });
    expect((await closeBottle(openedFrom(), REQ)).putBack).toBeNull();
  });

  test('a lost race on the rack leaves it unplaced instead of failing the undo', async () => {
    Rack.exists.mockResolvedValueOnce(null);
    const rack = rackDoc([]);
    rack.save.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000 }));
    Rack.findOne.mockResolvedValueOnce(rack);
    const bottle = openedFrom();
    const res = await closeBottle(bottle, REQ);
    expect(res.error).toBeUndefined();
    expect(res.putBack).toBeNull();
    expect(bottle.openedAt).toBeNull(); // the undo itself stands
  });

  test('drinking it forgets the slot it left', async () => {
    const bottle = openedFrom();
    await consumeBottle(bottle, { reason: 'drank' }, REQ);
    expect(bottle.openedFromSlot).toBeNull();
  });
});

describe('consumeBottle consumedAt (bulk "mark as drunk" puts one date on a selection)', () => {
  test('an explicit past date is stored; a missing one means now', async () => {
    const dated = freshBottle();
    const res = await consumeBottle(dated, { reason: 'drank', consumedAt: '2026-08-30' }, REQ);
    expect(res.error).toBeUndefined();
    expect(dated.consumedAt.toISOString().slice(0, 10)).toBe('2026-08-30');

    const undated = freshBottle();
    await consumeBottle(undated, { reason: 'drank' }, REQ);
    expect(Date.now() - undated.consumedAt.getTime()).toBeLessThan(5000);
  });

  test('a bare calendar day is stored as NOON UTC (same day in every zone); a full timestamp passes through (audit 2026-09-14 H1)', async () => {
    const day = freshBottle();
    await consumeBottle(day, { reason: 'drank', consumedAt: '2026-09-13' }, REQ);
    expect(day.consumedAt.toISOString()).toBe('2026-09-13T12:00:00.000Z');
    // Honolulu (UTC-10), New York (UTC-4) and Tokyo (UTC+9) all read the 13th — noon UTC covers UTC-12…UTC+11.
    expect(day.consumedAt.toLocaleDateString('en-CA', { timeZone: 'Pacific/Honolulu' })).toBe('2026-09-13');
    expect(day.consumedAt.toLocaleDateString('en-CA', { timeZone: 'America/New_York' })).toBe('2026-09-13');
    expect(day.consumedAt.toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' })).toBe('2026-09-13');

    const stamp = freshBottle();
    await consumeBottle(stamp, { reason: 'drank', consumedAt: '2026-09-13T20:15:00.000Z' }, REQ);
    expect(stamp.consumedAt.toISOString()).toBe('2026-09-13T20:15:00.000Z');

    // "Today" for a UTC+14 user just after their midnight is ~26 h before its noon UTC — still accepted.
    const ahead = freshBottle();
    const tomorrowUtc = new Date(Date.now() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);
    expect((await consumeBottle(ahead, { reason: 'drank', consumedAt: tomorrowUtc }, REQ)).error).toBeUndefined();
  });

  test('a future date, an unparseable date and a pre-1900 date are refused', async () => {
    const future = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    expect((await consumeBottle(freshBottle(), { consumedAt: future }, REQ)).error.status).toBe(400);
    expect((await consumeBottle(freshBottle(), { consumedAt: 'last saturday' }, REQ)).error.status).toBe(400);
    expect((await consumeBottle(freshBottle(), { consumedAt: '1850-01-01' }, REQ)).error.status).toBe(400);
  });
});

describe('consumedLoggedAt and the restore window (post-ship audit 2026-09-03)', () => {
  test('consume stamps consumedLoggedAt = now even when consumedAt is backdated', async () => {
    const b = freshBottle();
    await consumeBottle(b, { reason: 'drank', consumedAt: '2026-08-20' }, REQ);
    expect(b.consumedAt.toISOString().slice(0, 10)).toBe('2026-08-20');
    expect(Date.now() - b.consumedLoggedAt.getTime()).toBeLessThan(5000);
  });

  test('restore measures the 2-day window from consumedLoggedAt, falling back to consumedAt for older rows', async () => {
    const day = 24 * 60 * 60 * 1000;
    const backdated = freshBottle({ status: 'drank', consumedAt: new Date(Date.now() - 10 * day), consumedLoggedAt: new Date() });
    expect((await restoreBottle(backdated, REQ)).error).toBeUndefined();
    expect(backdated.status).toBe('active');
    expect(backdated.consumedLoggedAt).toBeUndefined();

    const staleLog = freshBottle({ status: 'drank', consumedAt: new Date(), consumedLoggedAt: new Date(Date.now() - 3 * day) });
    expect((await restoreBottle(staleLog, REQ)).error.code).toBe('restore_window_expired');

    const legacy = freshBottle({ status: 'drank', consumedAt: new Date(Date.now() - 3 * day) });
    expect((await restoreBottle(legacy, REQ)).error.code).toBe('restore_window_expired');
  });

  test('skipRestockCheck suppresses the per-bottle restock-gap check', async () => {
    await consumeBottle(freshBottle(), { reason: 'drank', skipRestockCheck: true }, REQ);
    expect(checkRestockGap).not.toHaveBeenCalled();
    await consumeBottle(freshBottle(), { reason: 'drank' }, REQ);
    expect(checkRestockGap).toHaveBeenCalledTimes(1);
  });
});

// ── On order (bought, not delivered yet) ────────────────────────────────────
describe('bottles on order', () => {
  const { markArrived, openBottle, pourFromBottle } = require('./bottleOps');
  const ordered = (over = {}) => freshBottle({ status: 'ordered', addedToCellarAt: new Date('2026-01-01T12:00:00Z'), ...over });

  test('addBottle onOrder creates the bottle ordered, with the expected MONTH, audited as on order', async () => {
    const res = await addBottle(CELLAR, WINE, { vintage: '2023', onOrder: true, expectedArrival: '2027-03' }, REQ);
    expect(res.error).toBeUndefined();
    expect(res.bottle.status).toBe('ordered');
    expect(res.bottle.expectedArrival.toISOString()).toBe('2027-03-01T12:00:00.000Z');
    expect(logAudit).toHaveBeenCalledWith(REQ, 'bottle.add', expect.anything(),
      { wineName: 'Barolo', vintage: '2023', onOrder: true });
  });

  test('a bottle on order is NOT queued for a sommelier drink window (an en primeur vintage may be unreleased); an ordinary add is', async () => {
    const { ensurePendingVintageProfile } = require('../utils/vintageProfile');
    ensurePendingVintageProfile.mockClear();
    await addBottle(CELLAR, WINE, { vintage: '2024', onOrder: true }, REQ);
    expect(ensurePendingVintageProfile).not.toHaveBeenCalled();
    await addBottle(CELLAR, WINE, { vintage: '2024' }, REQ);
    expect(ensurePendingVintageProfile).toHaveBeenCalledWith('w1', '2024');
  });

  test('addBottle onOrder without a date is fine; a bad month or a history add is a 400', async () => {
    const noDate = await addBottle(CELLAR, WINE, { vintage: '2023', onOrder: true }, REQ);
    expect(noDate.bottle.status).toBe('ordered');
    expect(noDate.bottle.expectedArrival).toBeUndefined();
    expect((await addBottle(CELLAR, WINE, { vintage: '2023', onOrder: true, expectedArrival: '2027-13' }, REQ)).error.status).toBe(400);
    expect((await addBottle(CELLAR, WINE, { vintage: '2023', onOrder: true, expectedArrival: '2207-01' }, REQ)).error.status).toBe(400);
    expect((await addBottle(CELLAR, WINE, { vintage: '2023', onOrder: true, addToHistory: true }, REQ)).error.status).toBe(400);
  });

  test('nothing on order can be drunk, opened or poured (409 not_arrived, nothing saved)', async () => {
    for (const res of [
      await consumeBottle(ordered(), { reason: 'drank' }, REQ),
      await openBottle(ordered(), { preservationMethod: 'vacuum' }, REQ),
      await pourFromBottle(ordered({ openedAt: new Date() }), {}, REQ),
    ]) {
      expect(res.error).toMatchObject({ status: 409, code: 'not_arrived' });
    }
    expect(Rack.updateMany).not.toHaveBeenCalled();
  });

  test('markArrived: ordered → active, arrival day becomes addedToCellarAt, marker cleared, audited', async () => {
    const b = ordered({ expectedArrival: new Date('2026-09-01T12:00:00Z'), arrivalNotifiedAt: new Date() });
    const res = await markArrived(b, {}, REQ);
    expect(res.error).toBeUndefined();
    expect(b.status).toBe('active');
    expect(b.arrivedAt).toBeInstanceOf(Date);
    expect(b.addedToCellarAt).toBe(b.arrivedAt);
    expect(b.arrivalNotifiedAt).toBeUndefined();
    expect(b.save).toHaveBeenCalled();
    expect(logAudit).toHaveBeenCalledWith(REQ, 'bottle.arrive', { type: 'bottle', id: 'b1', cellarId: 'c1' },
      { expectedArrival: new Date('2026-09-01T12:00:00Z') });
  });

  test('markArrived takes a day (noon UTC), refuses the future and a bottle not on order', async () => {
    const b = ordered();
    await markArrived(b, { arrivedAt: '2026-09-18' }, REQ);
    expect(b.arrivedAt.toISOString()).toBe('2026-09-18T12:00:00.000Z');
    expect((await markArrived(ordered(), { arrivedAt: new Date(Date.now() + 5 * 86400000).toISOString() }, REQ)).error.status).toBe(400);
    expect((await markArrived(freshBottle(), {}, REQ)).error).toMatchObject({ status: 409, code: 'not_on_order' });
  });

  test('markArrived refuses a day before the order; the order day itself is fine', async () => {
    const placed = () => ordered({ createdAt: new Date('2026-09-10T15:00:00Z') });
    expect((await markArrived(placed(), { arrivedAt: '2026-09-09' }, REQ)).error).toMatchObject({ status: 400 });
    expect((await markArrived(placed(), { arrivedAt: '2026-09-10' }, REQ)).error).toBeUndefined();
  });

  test('markArrived queues the vintage for a drink window and embeds it (not for demo accounts)', async () => {
    const { ensurePendingVintageProfile } = require('../utils/vintageProfile');
    await markArrived(ordered({ wineDefinition: 'w9', vintage: '2022' }), {}, REQ);
    expect(ensurePendingVintageProfile).toHaveBeenCalledWith('w9', '2022');
    expect(embedSinglePair).toHaveBeenCalledWith('w9', '2022');

    embedSinglePair.mockClear();
    await markArrived(ordered({ wineDefinition: 'w9', vintage: '2022' }), {}, { user: { id: 'd1', isDemo: true }, headers: {} });
    expect(embedSinglePair).not.toHaveBeenCalled();
  });

  test('updateBottleFields: expectedArrival changes (and re-arms the reminder) only on a bottle on order', async () => {
    const b = new BottleModel({ cellar: 'c1', status: 'ordered', vintage: '2023', ratingScale: '5', arrivalNotifiedAt: new Date() });
    const res = await updateBottleFields(b, { expectedArrival: '2027-05' }, REQ);
    expect(res.changes.expectedArrival.toISOString()).toBe('2027-05-01T12:00:00.000Z');
    expect(b.arrivalNotifiedAt).toBeUndefined();

    const active = new BottleModel({ cellar: 'c1', status: 'active', vintage: '2023', ratingScale: '5' });
    const res2 = await updateBottleFields(active, { expectedArrival: '2027-05' }, REQ);
    expect(res2.changes).toEqual({});
    expect(active.expectedArrival).toBeUndefined();

    expect((await updateBottleFields(new BottleModel({ cellar: 'c1', status: 'ordered', vintage: '2023' }), { expectedArrival: 'soon' }, REQ)).error.status).toBe(400);
  });

  test('a cancelled order is removed with the same cascade as a mistake', async () => {
    const b = new BottleModel({ cellar: 'c1', status: 'ordered', pendingWineRequest: null });
    const res = await removeBottleCascade(b, REQ, 'bottle.undo');
    expect(res.removed).toBe(true);
    expect(b.deleteOne).toHaveBeenCalled();
  });
});

// ── Change wine (a bottle saved under the wrong registry wine) ──────────────
describe('changeBottleWine', () => {
  const { changeBottleWine } = require('./bottleOps');
  const NEW_WINE = { _id: 'w-red', producer: 'Domaine du Vieux Lazaret', name: 'Châteauneuf-du-Pape' };
  const saved = (over = {}) => freshBottle({ wineDefinition: 'w-white', vintage: '2021', status: 'active', ...over });

  test('moves the bottle, keeps its own data, moves its own photos (not an official picture), audits from → to', async () => {
    const b = saved({ price: 30, notes: 'birthday', rating: 4 });
    const res = await changeBottleWine(b, NEW_WINE, REQ);
    expect(res.error).toBeUndefined();
    expect(b.wineDefinition).toBe('w-red');
    expect(b).toMatchObject({ price: 30, notes: 'birthday', rating: 4, vintage: '2021', status: 'active' });
    expect(b.save).toHaveBeenCalled();
    expect(BottleImage.updateMany).toHaveBeenCalledWith(
      { bottle: 'b1', assignedToWine: { $ne: true } }, { $set: { wineDefinition: 'w-red' } });
    expect(logAudit).toHaveBeenCalledWith(REQ, 'bottle.change_wine', { type: 'bottle', id: 'b1', cellarId: 'c1' },
      expect.objectContaining({ fromWineId: 'w-white', fromWine: 'Old Estate — Old Wine', toWineId: 'w-red', toWine: 'Domaine du Vieux Lazaret — Châteauneuf-du-Pape', vintage: '2021' }));
    expect(Rack.updateMany).not.toHaveBeenCalled(); // the rack slot stays
  });

  test('queues the new vintage for a drink window and embeds it — but not the queue for a bottle on order', async () => {
    const { ensurePendingVintageProfile } = require('../utils/vintageProfile');
    ensurePendingVintageProfile.mockClear(); embedSinglePair.mockClear();
    await changeBottleWine(saved(), NEW_WINE, REQ);
    expect(ensurePendingVintageProfile).toHaveBeenCalledWith('w-red', '2021');
    expect(embedSinglePair).toHaveBeenCalledWith('w-red', '2021');

    ensurePendingVintageProfile.mockClear();
    await changeBottleWine(saved({ status: 'ordered' }), NEW_WINE, REQ);
    expect(ensurePendingVintageProfile).not.toHaveBeenCalled();
  });

  test('refuses the wine it already is', async () => {
    const b = saved({ wineDefinition: 'w-red' });
    expect((await changeBottleWine(b, NEW_WINE, REQ)).error).toMatchObject({ status: 400, code: 'same_wine' });
    expect(b.save).not.toHaveBeenCalled();
    expect(require('./ownerInquiryOps').noteBottleMoved).not.toHaveBeenCalled();
  });

  // A curator's question may have suggested this very move: the inquiry is
  // told, for the bottle's OWNER, whoever made the move (an editor of a
  // shared cellar, the owner's assistant, an undo).
  describe('telling the owner inquiries', () => {
    const { noteBottleMoved } = require('./ownerInquiryOps');
    const { logger } = require('./audit');

    test('names the owner of the bottle, the wine it left and the wine it went to', async () => {
      await changeBottleWine(saved({ user: 'owner-1' }), NEW_WINE, { user: { id: 'editor-9', roles: ['user'] }, headers: {} });
      expect(noteBottleMoved).toHaveBeenCalledWith({ ownerId: 'owner-1', fromWineId: 'w-white', toWineId: 'w-red' });
    });

    test('a bottle that had no wine yet (waiting on its request) left no wine an inquiry could be about', async () => {
      await changeBottleWine(saved({ user: 'owner-1', wineDefinition: undefined, pendingWineRequest: 'req1' }), NEW_WINE, REQ);
      expect(noteBottleMoved).not.toHaveBeenCalled();
    });

    test('a failure there never fails the move; it is logged with the bottle', async () => {
      noteBottleMoved.mockRejectedValueOnce(new Error('db down'));
      const b = saved({ user: 'owner-1' });
      const res = await changeBottleWine(b, NEW_WINE, REQ);
      await new Promise((r) => setImmediate(r));
      expect(res.error).toBeUndefined();
      expect(b.wineDefinition).toBe('w-red');
      expect(logger.warn).toHaveBeenCalledWith({ err: 'db down', bottleId: 'b1' }, expect.stringContaining('owner inquiry'));
    });
  });

  test('a bottle waiting on an import request leaves it; the request goes only when nobody else waits on it', async () => {
    BottleModel.countDocuments.mockResolvedValueOnce(2);
    const b1 = saved({ wineDefinition: null, pendingWineRequest: 'req1' });
    await changeBottleWine(b1, NEW_WINE, REQ);
    expect(b1.pendingWineRequest).toBeUndefined();
    expect(WineRequest.deleteOne).not.toHaveBeenCalled();

    BottleModel.countDocuments.mockResolvedValueOnce(0);
    await changeBottleWine(saved({ wineDefinition: null, pendingWineRequest: 'req1' }), NEW_WINE, REQ);
    expect(WineRequest.deleteOne).toHaveBeenCalledWith({ _id: 'req1', status: 'pending' });
  });
});
