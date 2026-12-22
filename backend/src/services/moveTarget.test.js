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

  test('the wine itself is refused, also when its id is sent in another letter case', async () => {
    // An id is valid in upper case too, and the database loads the same wine
    // for it: the check is made on the wine that was loaded.
    const A = 'abcdefabcdefabcdefabcdef';
    findVisibleWine.mockResolvedValue({ _id: A, name: 'Barolo', producer: 'Pira', type: 'red' });
    for (const sent of [A, A.toUpperCase()]) {
      const res = await findMoveTarget(A, sent);
      expect(res).toMatchObject({ ok: false, code: 'invalid_input' });
      expect(res.message).toMatch(/this wine itself/);
    }
  });

  test('only a wine every member can see: looked up with no viewer and no drafts', async () => {
    findVisibleWine.mockResolvedValue({ ...wine, nonWine: false, canary: false });
    // What goes on to the caller is the four fields a member is shown.
    expect(await findMoveTarget(FROM, TO)).toEqual({ ok: true, wine });
    // No userId and no roles: a pending-identity wine is visible to its
    // creator and to curators only, and the curator asking must not count.
    expect(findVisibleWine).toHaveBeenCalledWith(TO, { noDrafts: true, select: 'name producer type nonWine canary', lean: true });
  });

  test('a wine that is missing, waiting for its identity or a draft is not found', async () => {
    findVisibleWine.mockResolvedValue(null);
    const res = await findMoveTarget(FROM, TO);
    expect(res).toMatchObject({ ok: false, code: 'not_found' });
    expect(res.message).toMatch(/waiting for its identity, a private draft, or a record that is not wine/);
  });

  test('nor is a record that was moved out of the registry as not wine, or a seeded record that is no real wine', async () => {
    for (const flag of ['nonWine', 'canary']) {
      findVisibleWine.mockResolvedValue({ ...wine, [flag]: true });
      const res = await findMoveTarget(FROM, TO);
      expect(res).toMatchObject({ ok: false, code: 'not_found' });
      // The refusal reads like any other wine that is not there.
      expect(res.message).not.toMatch(/canary|seeded/i);
    }
  });
});

describe('moveTargetView', () => {
  test('the fields the wine picker shows for a chosen wine, and nothing else of the record', () => {
    expect(moveTargetView({ ...wine, pendingIdentity: false, draft: false, createdBy: oid('9'), labelScan: { x: 1 } }))
      .toEqual({ _id: TO, name: 'Barolo Riserva', producer: 'Pira', type: 'red' });
    expect(moveTargetView({ _id: TO, name: 'NV Cuvée' })).toEqual({ _id: TO, name: 'NV Cuvée', producer: null, type: null });
  });

  test('none named, a wine that is gone, one waiting for its identity, a draft and a record outside the registry all show nothing', () => {
    // An id left unpopulated is not a wine to show either.
    for (const hidden of [null, undefined, TO, { ...wine, pendingIdentity: true }, { ...wine, draft: true }, { ...wine, nonWine: true }, { ...wine, canary: true }]) {
      expect(moveTargetView(hidden)).toBeNull();
    }
  });

  test('the populate loads the flags the view decides on', () => {
    expect(MOVE_TARGET_SELECT.split(' ')).toEqual(expect.arrayContaining(['name', 'producer', 'type', 'pendingIdentity', 'draft', 'nonWine', 'canary']));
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
    // And the record of where an owner's bottle went: only the entries that
    // say the source, each on its own.
    expect(WineOwnerInquiry.updateMany).toHaveBeenCalledWith(
      { 'recipients.movedTo': SOURCE },
      { $set: { 'recipients.$[moved].movedTo': KEEPER } },
      { arrayFilters: [{ 'moved.movedTo': SOURCE }] },
    );
  });

  test('a row about either wine of the merge that now suggests the kept wine loses the suggestion, after the re-point', async () => {
    const order = [];
    WineOwnerInquiry.updateMany.mockImplementation(async (filter) => { order.push(Object.keys(filter).join('+')); return {}; });

    await moveTargetsFollowMerge(SOURCE, KEEPER);

    // Either wine: an active inquiry has followed the bottles to the keeper,
    // a decided row keeps the merged-away wine as its own.
    const either = { $in: [SOURCE, KEEPER] };
    expect(WineOwnerInquiry.updateMany).toHaveBeenCalledWith({ wineDefinition: either, moveTo: KEEPER }, { $set: { moveTo: null } });
    expect(WineOwnerInquiry.updateMany).toHaveBeenCalledWith({ wineDefinition: either, replyMoveTo: KEEPER }, { $set: { replyMoveTo: null } });
    expect(WineCorrectionProposal.updateMany).toHaveBeenCalledWith({ wineDefinition: either, moveBottleTo: KEEPER }, { $set: { moveBottleTo: null } });
    // The clearing reads what the re-point wrote: a suggestion of the source
    // on a row about the keeper is one of those it must find.
    expect(order).toEqual(['moveTo', 'replyMoveTo', 'recipients.movedTo', 'wineDefinition+moveTo', 'wineDefinition+replyMoveTo']);
  });
});

describe('a wine delete', () => {
  test('nothing goes on suggesting the deleted wine', async () => {
    await moveTargetsForgetWine(TO);
    expect(WineOwnerInquiry.updateMany).toHaveBeenCalledWith({ moveTo: TO }, { $set: { moveTo: null } });
    expect(WineOwnerInquiry.updateMany).toHaveBeenCalledWith({ replyMoveTo: TO }, { $set: { replyMoveTo: null } });
    expect(WineCorrectionProposal.updateMany).toHaveBeenCalledWith({ moveBottleTo: TO }, { $set: { moveBottleTo: null } });
    // The day an owner moved a bottle stays; the wine it names does not.
    expect(WineOwnerInquiry.updateMany).toHaveBeenCalledWith(
      { 'recipients.movedTo': TO },
      { $set: { 'recipients.$[moved].movedTo': null } },
      { arrayFilters: [{ 'moved.movedTo': TO }] },
    );
  });
});
