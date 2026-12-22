/**
 * "Move to": which wine a curator may name as where a member's bottle
 * belongs, what a member is shown of it, and what a wine merge or delete does
 * with the references on inquiries and corrections.
 */
jest.mock('../models/WineOwnerInquiry', () => ({ updateMany: jest.fn() }));
jest.mock('../models/WineCorrectionProposal', () => ({ updateMany: jest.fn() }));
jest.mock('./wineVisibility', () => ({ findVisibleWine: jest.fn() }));

const WineOwnerInquiry = require('../models/WineOwnerInquiry');
const WineCorrectionProposal = require('../models/WineCorrectionProposal');
const { findVisibleWine } = require('./wineVisibility');
const {
  MOVE_TARGET_SELECT, findMoveTarget, moveTargetView, moveTargetLabel, moveTargetsFollowMerge, moveTargetsForgetWine,
} = require('./moveTarget');

const oid = (c) => c.repeat(24);
const FROM = oid('a');
const TO = oid('b');
const wine = { _id: TO, name: 'Barolo Riserva', producer: 'Pira', type: 'red' };

beforeEach(() => {
  jest.clearAllMocks();
  WineOwnerInquiry.updateMany.mockResolvedValue({ modifiedCount: 0 });
  WineCorrectionProposal.updateMany.mockResolvedValue({ modifiedCount: 0 });
});

describe('findMoveTarget', () => {
  test('nothing named is fine and looks nothing up', async () => {
    for (const none of [undefined, null, '']) {
      expect(await findMoveTarget(FROM, none)).toEqual({ ok: true, wine: null });
    }
    expect(findVisibleWine).not.toHaveBeenCalled();
  });

  test('anything but a 24-hex string is refused without a query: an object never reaches the filter', async () => {
    for (const bad of ['nope', 12, { $ne: null }, ['x'], TO.slice(1)]) {
      expect(await findMoveTarget(FROM, bad)).toMatchObject({ ok: false, code: 'invalid_input' });
    }
    expect(findVisibleWine).not.toHaveBeenCalled();
  });

  test('the wine itself is refused', async () => {
    const res = await findMoveTarget(FROM, FROM);
    expect(res).toMatchObject({ ok: false, code: 'invalid_input' });
    expect(res.message).toMatch(/this wine itself/);
    expect(findVisibleWine).not.toHaveBeenCalled();
  });

  test('only a wine every member can see: looked up with no viewer and no drafts', async () => {
    findVisibleWine.mockResolvedValue(wine);
    expect(await findMoveTarget(FROM, TO)).toEqual({ ok: true, wine });
    // No userId and no roles: a pending-identity wine is visible to its
    // creator and to curators only, and the curator asking must not count.
    expect(findVisibleWine).toHaveBeenCalledWith(TO, { noDrafts: true, select: 'name producer type', lean: true });
  });

  test('a wine that is missing, waiting for its identity or a draft is not found', async () => {
    findVisibleWine.mockResolvedValue(null);
    const res = await findMoveTarget(FROM, TO);
    expect(res).toMatchObject({ ok: false, code: 'not_found' });
    expect(res.message).toMatch(/waiting for its identity, or a private draft/);
  });
});

describe('moveTargetView', () => {
  test('the fields the wine picker shows for a chosen wine, and nothing else of the record', () => {
    expect(moveTargetView({ ...wine, pendingIdentity: false, draft: false, createdBy: oid('9'), labelScan: { x: 1 } }))
      .toEqual({ _id: TO, name: 'Barolo Riserva', producer: 'Pira', type: 'red' });
    expect(moveTargetView({ _id: TO, name: 'NV Cuvée' })).toEqual({ _id: TO, name: 'NV Cuvée', producer: null, type: null });
  });

  test('none named, a wine that is gone, one waiting for its identity and a draft all show nothing', () => {
    // An id left unpopulated is not a wine to show either.
    for (const hidden of [null, undefined, TO, { ...wine, pendingIdentity: true }, { ...wine, draft: true }]) {
      expect(moveTargetView(hidden)).toBeNull();
    }
  });

  test('the populate loads the two flags the view decides on', () => {
    expect(MOVE_TARGET_SELECT.split(' ')).toEqual(expect.arrayContaining(['name', 'producer', 'type', 'pendingIdentity', 'draft']));
  });

  test('the label is producer and name', () => {
    expect(moveTargetLabel(wine)).toBe('Pira — Barolo Riserva');
    expect(moveTargetLabel({ name: 'NV Cuvée' })).toBe('NV Cuvée');
    expect(moveTargetLabel(null)).toBe('');
  });
});

describe('a wine merge', () => {
  const SOURCE = oid('c');
  const KEEPER = oid('d');

  test('a suggestion that named the merged-away wine names the kept one, on the question, the reply and a rejected correction', async () => {
    await moveTargetsFollowMerge(SOURCE, KEEPER);

    expect(WineOwnerInquiry.updateMany).toHaveBeenCalledWith({ moveTo: SOURCE }, { $set: { moveTo: KEEPER } });
    expect(WineOwnerInquiry.updateMany).toHaveBeenCalledWith({ replyMoveTo: SOURCE }, { $set: { replyMoveTo: KEEPER } });
    expect(WineCorrectionProposal.updateMany).toHaveBeenCalledWith({ moveBottleTo: SOURCE }, { $set: { moveBottleTo: KEEPER } });
  });

  test('a row about the kept wine that now suggests the kept wine loses the suggestion, after the re-point', async () => {
    const order = [];
    WineOwnerInquiry.updateMany.mockImplementation(async (filter) => { order.push(Object.keys(filter).join('+')); return {}; });

    await moveTargetsFollowMerge(SOURCE, KEEPER);

    expect(WineOwnerInquiry.updateMany).toHaveBeenCalledWith({ wineDefinition: KEEPER, moveTo: KEEPER }, { $set: { moveTo: null } });
    expect(WineOwnerInquiry.updateMany).toHaveBeenCalledWith({ wineDefinition: KEEPER, replyMoveTo: KEEPER }, { $set: { replyMoveTo: null } });
    expect(WineCorrectionProposal.updateMany).toHaveBeenCalledWith({ wineDefinition: KEEPER, moveBottleTo: KEEPER }, { $set: { moveBottleTo: null } });
    // The clearing reads what the re-point wrote: a suggestion of the source
    // on a row about the keeper is one of those it must find.
    expect(order).toEqual(['moveTo', 'replyMoveTo', 'wineDefinition+moveTo', 'wineDefinition+replyMoveTo']);
  });
});

describe('a wine delete', () => {
  test('nothing goes on suggesting the deleted wine', async () => {
    await moveTargetsForgetWine(TO);
    expect(WineOwnerInquiry.updateMany).toHaveBeenCalledWith({ moveTo: TO }, { $set: { moveTo: null } });
    expect(WineOwnerInquiry.updateMany).toHaveBeenCalledWith({ replyMoveTo: TO }, { $set: { replyMoveTo: null } });
    expect(WineCorrectionProposal.updateMany).toHaveBeenCalledWith({ moveBottleTo: TO }, { $set: { moveBottleTo: null } });
  });
});
