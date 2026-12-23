/**
 * ownerInquiryOps — the shared owner-inquiry engine (REST + MCP both call it).
 *
 * Pins: recipient building (ACTIVE owners first, consumed-owner fallback,
 * per-user dedupe via $group, cap 20); create validation + notification
 * fan-out + the E11000 → conflict mapping; resolve (the atomic claim, the two
 * texts staying in their own fields, and the reply fan-out reaching ONLY the
 * owners who answered); the lazy expiry sweep; the
 * needs-attention-first page query; and the merge/delete lifecycle (answered
 * rows follow the bottles, an open row closes only when the keeper already
 * has one — including the 11000 race fallback); and "move to": the wine named
 * with the question and with the reply, what a recipient is shown of it, and
 * the stamp a bottle's move leaves on the inquiry.
 */

jest.mock('../models/WineOwnerInquiry', () => ({
  create: jest.fn(),
  updateMany: jest.fn(),
  findOneAndUpdate: jest.fn(),
  exists: jest.fn(),
  aggregate: jest.fn(),
  countDocuments: jest.fn(),
  find: jest.fn(),
  findById: jest.fn(),
  findOne: jest.fn(),
}));
jest.mock('../models/WineDefinition', () => ({ findById: jest.fn() }));
jest.mock('../models/Bottle', () => ({ aggregate: jest.fn(), find: jest.fn(), findOne: jest.fn() }));
jest.mock('../models/Cellar', () => ({ find: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('./notifications', () => ({
  createNotifications: jest.fn().mockResolvedValue(undefined),
  createNotification: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./audit', () => ({ logAudit: jest.fn() }));
jest.mock('./maturityOps', () => ({ releaseDeferred: jest.fn(async () => 0) }));
jest.mock('./ownerInquiryEmail', () => ({
  emailInquiryRecipients: jest.fn().mockResolvedValue({ emailed: 0 }),
}));
// The rule for which wine may be named has its own suite (moveTarget.test.js);
// here it answers what each test says.
jest.mock('./moveTarget', () => ({ ...jest.requireActual('./moveTarget'), findMoveTarget: jest.fn() }));

const WineOwnerInquiry = require('../models/WineOwnerInquiry');
const { emailInquiryRecipients } = require('./ownerInquiryEmail');
const WineDefinition = require('../models/WineDefinition');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const User = require('../models/User');
const { createNotifications, createNotification } = require('./notifications');
const { logAudit } = require('./audit');
const { CONSUMED_STATUSES, NOT_IN_CELLAR_STATUSES } = require('../config/constants');
const { ANSWER_WINDOW_DAYS, ANSWER_WINDOW_MS } = require('../config/ownerInquiries');
const { findMoveTarget } = require('./moveTarget');
const {
  RECIPIENT_CAP,
  EXPIRY_NOTE,
  buildRecipients,
  createOwnerInquiry,
  resolveOwnerInquiry,
  sweepExpiredInquiries,
  extendAnswerWindows,
  queryInquiryPage,
  repointInquiriesForWineMerge,
  closeInquiriesForWineDelete,
  listInquiriesForRecipient,
  inquiryForRecipient,
  liveBottleLink,
  openQuestionForRecipient,
  noteBottleMoved,
  respondToOwnerInquiry,
} = require('./ownerInquiryOps');

const oid = (c) => c.repeat(24);
const WINE = oid('a');
const ASKER = oid('b');
const QUESTION = 'What does the label say the producer is?';

const wineDoc = { _id: WINE, name: 'Barolo', producer: 'Pira' };
const mockWineFound = () => WineDefinition.findById.mockReturnValue({ select: jest.fn().mockResolvedValue(wineDoc) });
// The wine a curator names as where the bottle belongs.
const OTHER_WINE = oid('d');
const otherWine = { _id: OTHER_WINE, name: 'Barolo Riserva', producer: 'Pira', type: 'red' };

beforeEach(() => {
  jest.clearAllMocks();
  WineOwnerInquiry.updateMany.mockResolvedValue({ modifiedCount: 0 });
  findMoveTarget.mockResolvedValue({ ok: true, wine: null });
});

describe('buildRecipients', () => {
  test('active owners first: matches status $nin CONSUMED, newest bottle per user, capped at 20 in the pipeline', async () => {
    Bottle.aggregate.mockResolvedValue([
      { _id: oid('1'), bottle: oid('2'), cellar: oid('3') },
      { _id: oid('4'), bottle: oid('5'), cellar: oid('6') },
    ]);

    const { recipients, fallbackUsed } = await buildRecipients(WINE);

    expect(fallbackUsed).toBe(false);
    expect(recipients).toHaveLength(2);
    expect(String(recipients[0].user)).toBe(oid('1'));
    expect(String(recipients[0].bottle)).toBe(oid('2'));
    expect(Bottle.aggregate).toHaveBeenCalledTimes(1);

    const pipeline = Bottle.aggregate.mock.calls[0][0];
    expect(pipeline[0].$match.status).toEqual({ $nin: NOT_IN_CELLAR_STATUSES });
    // Only bottles in a cellar that still exists (a question linked to a
    // bottle in a deleted cellar would lead to "not found").
    expect(pipeline[1].$lookup).toMatchObject({ from: 'cellars', localField: 'cellar', foreignField: '_id' });
    expect(pipeline[1].$lookup.pipeline[0]).toEqual({ $match: { deletedAt: null } });
    expect(pipeline[2]).toEqual({ $match: { 'liveCellar.0': { $exists: true } } });
    // Newest-first sort feeds $first, so each user's entry is their latest bottle.
    expect(pipeline[3]).toEqual({ $sort: { createdAt: -1 } });
    expect(pipeline[4].$group._id).toBe('$user');
    // Demo accounts can never respond (requireNonDemo) and
    // must not crowd real owners out of the cap — excluded BEFORE $limit; and
    // the cap must be deterministic (newest owners), so the group re-sorts on
    // the captured latest before limiting ($group emits undefined order).
    expect(pipeline[4].$group.latest).toEqual({ $first: '$createdAt' });
    expect(pipeline[5].$lookup).toMatchObject({ from: 'users', localField: '_id' });
    expect(pipeline[6]).toEqual({ $match: { 'owner.isDemo': { $ne: true } } });
    expect(pipeline[7]).toEqual({ $sort: { latest: -1 } });
    expect(pipeline[8]).toEqual({ $limit: RECIPIENT_CAP });
  });

  test('falls back to consumed-bottle owners when no active bottles exist', async () => {
    Bottle.aggregate
      .mockResolvedValueOnce([]) // active pass: nothing
      .mockResolvedValueOnce([{ _id: oid('7'), bottle: oid('8'), cellar: oid('9') }]);

    const { recipients, fallbackUsed } = await buildRecipients(WINE);

    expect(fallbackUsed).toBe(true);
    expect(recipients).toHaveLength(1);
    expect(Bottle.aggregate.mock.calls[1][0][0].$match.status).toEqual({ $in: CONSUMED_STATUSES });
    // The fallback pass skips deleted cellars too.
    expect(Bottle.aggregate.mock.calls[1][0][1].$lookup.from).toBe('cellars');
  });

  test('legacy bottles without an owner are dropped, never notified', async () => {
    Bottle.aggregate.mockResolvedValue([
      { _id: null, bottle: oid('2'), cellar: oid('3') },
      { _id: oid('4'), bottle: oid('5'), cellar: oid('6') },
    ]);
    const { recipients } = await buildRecipients(WINE);
    expect(recipients).toHaveLength(1);
    expect(String(recipients[0].user)).toBe(oid('4'));
  });
});

describe('createOwnerInquiry', () => {
  const happyRecipients = () => Bottle.aggregate.mockResolvedValue([
    { _id: oid('1'), bottle: oid('2'), cellar: oid('3') },
    { _id: oid('4'), bottle: oid('5'), cellar: oid('6') },
  ]);

  test('refuses a short / HTML-only / overlong question before touching the DB', async () => {
    for (const q of ['short', '<b><i></i></b>', 'x'.repeat(501), 42, undefined]) {
      const res = await createOwnerInquiry({ wineId: WINE, userId: ASKER, question: q });
      expect(res.ok).toBe(false);
      expect(res.code).toBe('invalid_input');
    }
    expect(WineDefinition.findById).not.toHaveBeenCalled();
    expect(WineOwnerInquiry.create).not.toHaveBeenCalled();
  });

  // Regression: this was REFUSED with a conflict on the reasoning that a
  // pending row's only owner is its creator, so asking adds nothing over
  // reading the scan. Wrong — when the scan cannot answer (washed-out producer
  // line, a label that prints no producer at all), the owner holds the bottle
  // and can read the back label. Refusing left those rows stuck with no
  // escalation at all (found in use 2026-08-12).
  test('ASKS a pending-identity wine — the owner can read the back label the scan cannot show', async () => {
    WineDefinition.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({ ...wineDoc, pendingIdentity: true }),
    });
    happyRecipients();
    WineOwnerInquiry.create.mockResolvedValue({ _id: oid('e'), status: 'open', question: QUESTION });

    const res = await createOwnerInquiry({ wineId: WINE, userId: ASKER, question: QUESTION });

    expect(res.ok).toBe(true);
    expect(WineOwnerInquiry.create).toHaveBeenCalled();
  });

  test('strips HTML from the question — owners read plain text', async () => {
    mockWineFound();
    happyRecipients();
    WineOwnerInquiry.create.mockResolvedValue({ _id: oid('e'), status: 'open', question: QUESTION });

    await createOwnerInquiry({ wineId: WINE, userId: ASKER, question: `<script>x</script>${QUESTION}` });

    expect(WineOwnerInquiry.create.mock.calls[0][0].question).toBe(`x${QUESTION}`);
  });

  test('404s an unknown wine, refuses when nobody owns (or ever owned) a bottle', async () => {
    WineDefinition.findById.mockReturnValue({ select: jest.fn().mockResolvedValue(null) });
    let res = await createOwnerInquiry({ wineId: WINE, userId: ASKER, question: QUESTION });
    expect(res).toMatchObject({ ok: false, code: 'not_found' });

    mockWineFound();
    Bottle.aggregate.mockResolvedValue([]); // both passes empty
    res = await createOwnerInquiry({ wineId: WINE, userId: ASKER, question: QUESTION });
    expect(res).toMatchObject({ ok: false, code: 'no_owners' });
    expect(WineOwnerInquiry.create).not.toHaveBeenCalled();
  });

  test('creates with per-recipient notifiedAt, fans out owner_inquiry notifications with bottle deep links, audits', async () => {
    mockWineFound();
    happyRecipients();
    WineOwnerInquiry.create.mockResolvedValue({ _id: oid('e'), status: 'open', question: QUESTION, expiresAt: new Date() });

    const res = await createOwnerInquiry({ wineId: WINE, userId: ASKER, via: 'rest', question: QUESTION });

    expect(res.ok).toBe(true);
    expect(res.recipientCount).toBe(2);

    const created = WineOwnerInquiry.create.mock.calls[0][0];
    expect(String(created.askedBy)).toBe(ASKER);
    expect(created.askedVia).toBe('rest');
    expect(created.recipients).toHaveLength(2);
    expect(created.recipients[0].notifiedAt).toBeInstanceOf(Date);
    // The recipient's cellar is never stored on the inquiry.
    expect(created.recipients[0].cellar).toBeUndefined();

    // One batch call, one item per recipient, linked to the QUESTION, which
    // finds a bottle they can open when they click.
    expect(createNotifications).toHaveBeenCalledTimes(1);
    const items = createNotifications.mock.calls[0][0];
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      userId: oid('1'),
      type: 'owner_inquiry',
      link: `/questions/${oid('e')}`,
    });
    expect(items[1].link).toBe(`/questions/${oid('e')}`);

    // Same audit action string as the MCP path (via distinguishes them).
    const audit = logAudit.mock.calls.find((c) => c[1] === 'admin.wine.ownerInquiry.create');
    expect(audit).toBeTruthy();
    expect(audit[3].recipients).toBe(2);
    expect(audit[3].via).toBeUndefined(); // rest carries no via marker
  });

  test('a wine to move the bottle to is checked against the asked wine, stored with the question and audited', async () => {
    mockWineFound();
    happyRecipients();
    findMoveTarget.mockResolvedValue({ ok: true, wine: otherWine });
    WineOwnerInquiry.create.mockResolvedValue({ _id: oid('e'), status: 'open', question: QUESTION, expiresAt: new Date() });

    const res = await createOwnerInquiry({ wineId: WINE, userId: ASKER, question: QUESTION, moveToWineId: OTHER_WINE });

    expect(findMoveTarget).toHaveBeenCalledWith(WINE, OTHER_WINE);
    expect(res).toMatchObject({ ok: true, moveTo: otherWine });
    expect(WineOwnerInquiry.create.mock.calls[0][0].moveTo).toBe(OTHER_WINE);
    const audit = logAudit.mock.calls.find((c) => c[1] === 'admin.wine.ownerInquiry.create');
    expect(audit[3].moveToWineId).toBe(OTHER_WINE);
  });

  test('none named: the question is stored without one, and the audit row says nothing of it', async () => {
    mockWineFound();
    happyRecipients();
    WineOwnerInquiry.create.mockResolvedValue({ _id: oid('e'), status: 'open', question: QUESTION, expiresAt: new Date() });

    const res = await createOwnerInquiry({ wineId: WINE, userId: ASKER, question: QUESTION });

    expect(res.moveTo).toBeNull();
    expect(WineOwnerInquiry.create.mock.calls[0][0].moveTo).toBeNull();
    expect(logAudit.mock.calls.find((c) => c[1] === 'admin.wine.ownerInquiry.create')[3]).not.toHaveProperty('moveToWineId');
  });

  test('a wine that may not be named refuses the ask before anybody is asked', async () => {
    mockWineFound();
    happyRecipients();
    const refusal = { ok: false, code: 'not_found', message: 'No registry wine with that id to move the bottle to.' };
    findMoveTarget.mockResolvedValue(refusal);

    const res = await createOwnerInquiry({ wineId: WINE, userId: ASKER, question: QUESTION, moveToWineId: OTHER_WINE });

    expect(res).toEqual(refusal);
    expect(Bottle.aggregate).not.toHaveBeenCalled();
    expect(WineOwnerInquiry.create).not.toHaveBeenCalled();
    expect(createNotifications).not.toHaveBeenCalled();
  });

  test('via mcp is stamped on the audit detail (REST/MCP parity on the action string)', async () => {
    mockWineFound();
    happyRecipients();
    WineOwnerInquiry.create.mockResolvedValue({ _id: oid('e'), status: 'open' });

    await createOwnerInquiry({ wineId: WINE, userId: ASKER, via: 'mcp', question: QUESTION });

    const audit = logAudit.mock.calls.find((c) => c[1] === 'admin.wine.ownerInquiry.create');
    expect(audit[3].via).toBe('mcp');
  });

  test('the one-open-per-wine E11000 becomes a clean conflict', async () => {
    mockWineFound();
    happyRecipients();
    WineOwnerInquiry.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 11000 }));

    const res = await createOwnerInquiry({ wineId: WINE, userId: ASKER, question: QUESTION });

    expect(res).toMatchObject({ ok: false, code: 'conflict' });
    expect(createNotifications).not.toHaveBeenCalled();
  });
});

describe('resolveOwnerInquiry', () => {
  const INQUIRY = oid('e');
  const ADMIN = oid('f');
  const NOTE = 'Producer corrected to E. Pira e Figli per two owner answers.';
  const REPLY = 'Thank you — your back label settled it; the producer is now recorded correctly.';

  // findOneAndUpdate(...).populate(...) resolves to the claimed doc.
  const mockClaim = (doc) => WineOwnerInquiry.findOneAndUpdate.mockReturnValue({
    populate: jest.fn().mockResolvedValue(doc),
  });
  const claimedDoc = (recipients) => ({
    _id: INQUIRY, status: 'resolved', wineDefinition: wineDoc, recipients,
  });
  const answered = [
    { user: oid('1'), bottle: oid('2'), response: 'Label says E. Pira e Figli' },
    { user: oid('4'), bottle: oid('5'), response: 'Same on mine' },
    { user: oid('7'), bottle: oid('8'), response: null }, // never answered
  ];
  const mockBottleCellars = () => Bottle.find.mockReturnValue({
    select: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue([
        { _id: oid('2'), cellar: oid('3') },
        { _id: oid('5'), cellar: oid('6') },
      ]),
    }),
  });

  test('refuses a short / overlong / HTML-only note before touching the DB', async () => {
    for (const note of ['', 'four', 'x'.repeat(501), '<b></b>', 42, undefined]) {
      const res = await resolveOwnerInquiry({ inquiryId: INQUIRY, userId: ADMIN, note });
      expect(res).toMatchObject({ ok: false, code: 'invalid_input' });
    }
    expect(WineOwnerInquiry.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('refuses a non-string or overlong owner reply — it is user-facing, so it is bounded too', async () => {
    for (const ownerReply of [42, { text: 'x' }, 'x'.repeat(1001)]) {
      const res = await resolveOwnerInquiry({ inquiryId: INQUIRY, userId: ADMIN, note: NOTE, ownerReply });
      expect(res).toMatchObject({ ok: false, code: 'invalid_input' });
    }
    expect(WineOwnerInquiry.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('claims an ACTIVE row only, stores both texts in their own fields, strips HTML from the reply', async () => {
    mockClaim(claimedDoc(answered));
    mockBottleCellars();

    const res = await resolveOwnerInquiry({
      inquiryId: INQUIRY, userId: ADMIN, note: NOTE, ownerReply: `<script>x</script>${REPLY}`,
    });

    expect(res.ok).toBe(true);
    // A maturity row that waited for the answer goes back to the front of the queue.
    expect(require('./maturityOps').releaseDeferred).toHaveBeenCalledTimes(1);
    const [filter, update] = WineOwnerInquiry.findOneAndUpdate.mock.calls[0];
    expect(filter.status).toEqual({ $in: ['open', 'answered'] });
    expect(update.$set.status).toBe('resolved');
    expect(update.$set.resolvedBy).toBe(ADMIN);
    // The two texts never merge: the note stays curator-only, the reply is
    // the only field an owner ever reads.
    expect(update.$set.resolutionNote).toBe(NOTE);
    expect(update.$set.ownerReply).toBe(`x${REPLY}`);
  });

  // The wine named with the reply: its own field, checked against the wine
  // the inquiry is about, and only together with words that say why.
  describe('a wine to move the bottle to', () => {
    const askedAbout = (doc) => WineOwnerInquiry.findById.mockReturnValue({ select: () => ({ lean: async () => doc }) });

    test('is stored as replyMoveTo, checked against the inquiry\'s wine, audited and returned', async () => {
      askedAbout({ _id: INQUIRY, wineDefinition: WINE });
      findMoveTarget.mockResolvedValue({ ok: true, wine: otherWine });
      mockClaim(claimedDoc(answered));

      const res = await resolveOwnerInquiry({ inquiryId: INQUIRY, userId: ADMIN, note: NOTE, ownerReply: REPLY, moveToWineId: OTHER_WINE });

      expect(findMoveTarget).toHaveBeenCalledWith(WINE, OTHER_WINE);
      expect(WineOwnerInquiry.findOneAndUpdate.mock.calls[0][1].$set.replyMoveTo).toBe(OTHER_WINE);
      expect(res).toMatchObject({ ok: true, moveTo: otherWine });
      expect(logAudit.mock.calls.find((c) => c[1] === 'admin.wine.ownerInquiry.resolve')[3].moveToWineId).toBe(OTHER_WINE);
    });

    test('none named with the reply: replyMoveTo is null, whatever the question carried', async () => {
      mockClaim(claimedDoc(answered));
      const res = await resolveOwnerInquiry({ inquiryId: INQUIRY, userId: ADMIN, note: NOTE, ownerReply: REPLY });
      expect(WineOwnerInquiry.findOneAndUpdate.mock.calls[0][1].$set.replyMoveTo).toBeNull();
      expect(res.moveTo).toBeNull();
      // No look-up of the inquiry's wine when there is nothing to check.
      expect(WineOwnerInquiry.findById).not.toHaveBeenCalled();
    });

    test('without an owner reply it is refused: the reply is where the owner reads why', async () => {
      for (const ownerReply of [undefined, '', '<b></b>']) {
        const res = await resolveOwnerInquiry({ inquiryId: INQUIRY, userId: ADMIN, note: NOTE, ownerReply, moveToWineId: OTHER_WINE });
        expect(res).toMatchObject({ ok: false, code: 'invalid_input' });
        expect(res.message).toMatch(/needs an owner reply/);
      }
      expect(WineOwnerInquiry.findOneAndUpdate).not.toHaveBeenCalled();
    });

    test('a wine that may not be named, or an unknown inquiry, resolves nothing', async () => {
      askedAbout({ _id: INQUIRY, wineDefinition: WINE });
      const refusal = { ok: false, code: 'invalid_input', message: 'The wine to move the bottle to is this wine itself: name the other wine.' };
      findMoveTarget.mockResolvedValue(refusal);
      expect(await resolveOwnerInquiry({ inquiryId: INQUIRY, userId: ADMIN, note: NOTE, ownerReply: REPLY, moveToWineId: WINE })).toEqual(refusal);

      askedAbout(null);
      expect(await resolveOwnerInquiry({ inquiryId: INQUIRY, userId: ADMIN, note: NOTE, ownerReply: REPLY, moveToWineId: OTHER_WINE }))
        .toMatchObject({ ok: false, code: 'not_found' });
      expect(WineOwnerInquiry.findOneAndUpdate).not.toHaveBeenCalled();
      expect(createNotifications).not.toHaveBeenCalled();
    });
  });

  test('notifies ONLY the owners who answered, linked to the question', async () => {
    mockClaim(claimedDoc(answered));
    mockBottleCellars();

    const res = await resolveOwnerInquiry({ inquiryId: INQUIRY, userId: ADMIN, note: NOTE, ownerReply: REPLY });

    expect(res.notified).toBe(2);
    expect(createNotifications).toHaveBeenCalledTimes(1);
    const items = createNotifications.mock.calls[0][0];
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      userId: oid('1'),
      type: 'owner_inquiry_resolved',
      message: REPLY,
      link: `/questions/${INQUIRY}`,
    });
    // The link does not need the bottles' cellars.
    expect(Bottle.find).not.toHaveBeenCalled();
    // The recipient who ignored the question is owed nothing.
    expect(items.map((i) => i.userId)).not.toContain(oid('7'));
  });

  test('an omitted reply still sends a thank-you rather than silence', async () => {
    mockClaim(claimedDoc([answered[0]]));
    mockBottleCellars();

    const res = await resolveOwnerInquiry({ inquiryId: INQUIRY, userId: ADMIN, note: NOTE });

    expect(res.replySent).toBeNull();
    expect(createNotifications.mock.calls[0][0][0].message).toMatch(/Thank you/);
  });

  test('nobody answered → nobody is notified (no "thanks for your answer" to non-answerers)', async () => {
    mockClaim(claimedDoc([{ user: oid('7'), bottle: oid('8'), response: null }]));

    const res = await resolveOwnerInquiry({ inquiryId: INQUIRY, userId: ADMIN, note: NOTE, ownerReply: REPLY });

    expect(res.ok).toBe(true);
    expect(res.notified).toBe(0);
    expect(createNotifications).not.toHaveBeenCalled();
    expect(Bottle.find).not.toHaveBeenCalled();
  });

  // A bottle deleted since the answer has no cellar to link to. The question
  // link needs no bottle, and finds one the owner can open when they click.
  test('a bottle deleted since the answer does not cost the link', async () => {
    mockClaim(claimedDoc([answered[0]]));

    await resolveOwnerInquiry({ inquiryId: INQUIRY, userId: ADMIN, note: NOTE, ownerReply: REPLY });

    expect(createNotifications.mock.calls[0][0][0].link).toBe(`/questions/${INQUIRY}`);
    expect(Bottle.find).not.toHaveBeenCalled();
  });

  test('the lost half of a concurrent resolve is a conflict, an unknown id is not_found — neither notifies', async () => {
    mockClaim(null);
    WineOwnerInquiry.exists.mockResolvedValueOnce({ _id: INQUIRY }).mockResolvedValueOnce(null);

    expect(await resolveOwnerInquiry({ inquiryId: INQUIRY, userId: ADMIN, note: NOTE }))
      .toMatchObject({ ok: false, code: 'conflict' });
    expect(await resolveOwnerInquiry({ inquiryId: INQUIRY, userId: ADMIN, note: NOTE }))
      .toMatchObject({ ok: false, code: 'not_found' });
    expect(createNotifications).not.toHaveBeenCalled();
  });

  test('audits with the reply LENGTH, never its text — correspondence is not audit detail', async () => {
    mockClaim(claimedDoc(answered));
    mockBottleCellars();

    await resolveOwnerInquiry({ inquiryId: INQUIRY, userId: ADMIN, note: NOTE, ownerReply: REPLY, via: 'mcp' });

    const audit = logAudit.mock.calls.find((c) => c[1] === 'admin.wine.ownerInquiry.resolve');
    expect(audit[3]).toMatchObject({ responses: 2, notified: 2, ownerReplyLength: REPLY.length, via: 'mcp' });
    expect(JSON.stringify(audit[3])).not.toContain(REPLY);
  });
});

describe('sweepExpiredInquiries', () => {
  test('closes only expired OPEN rows, stamps resolvedAt (arming the TTL), audits the batch', async () => {
    WineOwnerInquiry.updateMany.mockResolvedValue({ modifiedCount: 3 });
    const closed = await sweepExpiredInquiries();
    expect(closed).toBe(3);

    const [filter, update] = WineOwnerInquiry.updateMany.mock.calls[0];
    expect(filter.status).toBe('open');
    expect(filter.expiresAt.$lt).toBeInstanceOf(Date);
    expect(update.$set.status).toBe('closed');
    expect(update.$set.resolvedAt).toBeInstanceOf(Date);
    expect(update.$set.resolutionNote).toBe(EXPIRY_NOTE);
    expect(logAudit).toHaveBeenCalledWith(null, 'admin.wine.ownerInquiry.close', {}, { reason: 'expired', count: 3 });
  });

  test('a no-op sweep does not audit', async () => {
    WineOwnerInquiry.updateMany.mockResolvedValue({ modifiedCount: 0 });
    expect(await sweepExpiredInquiries()).toBe(0);
    expect(logAudit).not.toHaveBeenCalled();
  });

  test('the closing note names the answer window', () => {
    expect(EXPIRY_NOTE).toContain(`expired after ${ANSWER_WINDOW_DAYS} days`);
  });
});

describe('extendAnswerWindows', () => {
  test('moves a waiting inquiry out to its asked day plus the window, and only one that ends sooner', async () => {
    WineOwnerInquiry.updateMany.mockResolvedValue({ modifiedCount: 4 });
    expect(await extendAnswerWindows()).toBe(4);

    const [filter, update] = WineOwnerInquiry.updateMany.mock.calls[0];
    const wholeWindow = { $add: ['$createdAt', ANSWER_WINDOW_MS] };
    // Closed and resolved inquiries are never reopened or moved.
    expect(filter.status).toEqual({ $in: ['open', 'answered'] });
    // A minute of slack: a question asked under this window is milliseconds short of it by birth.
    expect(filter.$expr).toEqual({ $lt: ['$expiresAt', { $subtract: [wholeWindow, 60 * 1000] }] });
    expect(update).toEqual([{ $set: { expiresAt: wholeWindow } }]);
    expect(logAudit).toHaveBeenCalledWith(null, 'admin.wine.ownerInquiry.extend', {},
      { reason: 'answer_window', days: ANSWER_WINDOW_DAYS, count: 4 });
  });

  test('a run that extends nothing does not audit', async () => {
    WineOwnerInquiry.updateMany.mockResolvedValue({ modifiedCount: 0 });
    expect(await extendAnswerWindows()).toBe(0);
    expect(logAudit).not.toHaveBeenCalled();
  });
});

describe('queryInquiryPage', () => {
  test('ranks answered > open > decided, newest first within rank, and returns the badge counts', async () => {
    WineOwnerInquiry.aggregate.mockResolvedValue([{ _id: oid('e') }]);
    WineOwnerInquiry.countDocuments
      .mockResolvedValueOnce(5)  // total for filter
      .mockResolvedValueOnce(4)  // pendingCount (open+answered)
      .mockResolvedValueOnce(2); // answeredCount

    const out = await queryInquiryPage({ status: 'open' }, { limit: 20, offset: 40 });

    expect(out).toMatchObject({ total: 5, pendingCount: 4, answeredCount: 2 });
    const pipeline = WineOwnerInquiry.aggregate.mock.calls[0][0];
    expect(pipeline[0]).toEqual({ $match: { status: 'open' } });
    const rank = pipeline[1].$addFields._rank.$switch;
    expect(rank.branches[0]).toEqual({ case: { $eq: ['$status', 'answered'] }, then: 0 });
    expect(rank.branches[1]).toEqual({ case: { $eq: ['$status', 'open'] }, then: 1 });
    expect(rank.default).toBe(2);
    expect(pipeline[2]).toEqual({ $sort: { _rank: 1, createdAt: -1 } });
    expect(pipeline[3]).toEqual({ $skip: 40 });
    expect(pipeline[4]).toEqual({ $limit: 20 });
    expect(WineOwnerInquiry.countDocuments.mock.calls[1][0]).toEqual({ status: { $in: ['open', 'answered'] } });
    expect(WineOwnerInquiry.countDocuments.mock.calls[2][0]).toEqual({ status: 'answered' });
  });
});

describe('repointInquiriesForWineMerge', () => {
  const SRC = oid('c');
  const TGT = oid('d');

  test('answered rows ALWAYS follow the bottles; the open row re-points when the keeper has none', async () => {
    WineOwnerInquiry.updateMany
      .mockResolvedValueOnce({ modifiedCount: 2 })  // answered re-point
      .mockResolvedValueOnce({ modifiedCount: 1 }); // open re-point
    WineOwnerInquiry.exists.mockResolvedValue(null);

    const out = await repointInquiriesForWineMerge(SRC, TGT, 'Pira — Barolo');

    expect(out).toEqual({ repointed: 3, closed: 0 });
    expect(WineOwnerInquiry.updateMany.mock.calls[0]).toEqual([
      { wineDefinition: SRC, status: 'answered' },
      { $set: { wineDefinition: TGT } },
    ]);
    expect(WineOwnerInquiry.updateMany.mock.calls[1]).toEqual([
      { wineDefinition: SRC, status: 'open' },
      { $set: { wineDefinition: TGT } },
    ]);
    expect(logAudit).not.toHaveBeenCalled(); // nothing closed
  });

  test('keeper already has an open inquiry → the source open row closes with the merge reason (proposal wording), audited', async () => {
    WineOwnerInquiry.updateMany
      .mockResolvedValueOnce({ modifiedCount: 0 })  // no answered rows
      .mockResolvedValueOnce({ modifiedCount: 1 }); // close
    WineOwnerInquiry.exists.mockResolvedValue({ _id: oid('9') });

    const out = await repointInquiriesForWineMerge(SRC, TGT, 'Pira — Barolo');

    expect(out).toEqual({ repointed: 0, closed: 1 });
    const [filter, update] = WineOwnerInquiry.updateMany.mock.calls[1];
    expect(filter).toEqual({ wineDefinition: SRC, status: 'open' });
    expect(update.$set.status).toBe('closed');
    expect(update.$set.resolvedAt).toBeInstanceOf(Date);
    expect(update.$set.resolutionNote).toMatch(/merged into "Pira — Barolo"/);
    expect(update.$set.resolutionNote).toMatch(/Ask again on that wine/);
    expect(logAudit).toHaveBeenCalledWith(null, 'admin.wine.ownerInquiry.close',
      { type: 'wine', id: SRC }, { reason: 'merge', count: 1, targetId: TGT });
  });

  test('a raced ask on the keeper (E11000 on the re-point) falls back to the close path', async () => {
    WineOwnerInquiry.exists.mockResolvedValue(null);
    WineOwnerInquiry.updateMany
      .mockResolvedValueOnce({ modifiedCount: 0 }) // answered
      .mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000 })) // open re-point collides
      .mockResolvedValueOnce({ modifiedCount: 1 }); // fallback close

    const out = await repointInquiriesForWineMerge(SRC, TGT, 'Pira — Barolo');

    expect(out).toEqual({ repointed: 0, closed: 1 });
    expect(WineOwnerInquiry.updateMany.mock.calls[2][1].$set.status).toBe('closed');
  });
});

describe('closeInquiriesForWineDelete', () => {
  test('closes ALL active inquiries (open + answered) with the deletion reason, audited', async () => {
    WineOwnerInquiry.updateMany.mockResolvedValue({ modifiedCount: 2 });

    const closed = await closeInquiriesForWineDelete(WINE);

    expect(closed).toBe(2);
    const [filter, update] = WineOwnerInquiry.updateMany.mock.calls[0];
    expect(filter).toEqual({ wineDefinition: WINE, status: { $in: ['open', 'answered'] } });
    expect(update.$set.status).toBe('closed');
    expect(update.$set.resolutionNote).toMatch(/wine was deleted/);
    expect(logAudit).toHaveBeenCalledWith(null, 'admin.wine.ownerInquiry.close',
      { type: 'wine', id: WINE }, { reason: 'wine-deleted', count: 2 });
  });
});

// ── The OWNER side: shared by routes/ownerInquiries.js and the
// MCP tools list_curator_questions / answer_curator_question. The route test
// pins the HTTP contract; these pin the service the MCP path calls directly.
describe('owner side', () => {
  const ME = oid('1');
  const OTHER = oid('2');
  const I1 = oid('c');
  const findChain = (rows) => {
    const c = {};
    for (const m of ['sort', 'limit', 'populate']) c[m] = jest.fn(() => c);
    c.lean = jest.fn(() => Promise.resolve(rows));
    return c;
  };
  const row = (over = {}) => ({
    _id: I1,
    status: 'open',
    question: QUESTION,
    wineDefinition: wineDoc,
    recipients: [
      { user: ME, bottle: oid('5'), response: null, respondedAt: null },
      { user: OTHER, bottle: oid('6'), response: 'Secret answer from another owner', respondedAt: new Date('2026-08-02') },
    ],
    createdAt: new Date('2026-08-01'),
    expiresAt: new Date('2026-10-01'),
    ...over,
  });

  describe('listInquiriesForRecipient', () => {
    const C1 = oid('3');
    const C2 = oid('4');
    // Where a bottle of the wine is: Cellar.find → select → lean; the recorded
    // bottles by id (Bottle.find → select → lean); the newest bottle on a shelf
    // per wine (Bottle.aggregate, one group per wine).
    const places = ({ cellars = [], recorded = [], newest = [] } = {}) => {
      Cellar.find.mockReturnValue({ select: jest.fn(() => ({ lean: async () => cellars })) });
      Bottle.find.mockReturnValue({ select: jest.fn(() => ({ lean: async () => recorded })) });
      Bottle.aggregate.mockResolvedValue(newest);
    };
    beforeEach(() => places());
    const withPlaces = { withPlaces: true };

    test('projects ONLY the caller recipient entry — never the other recipients, their ids or answers', async () => {
      WineOwnerInquiry.find.mockReturnValue(findChain([row()]));

      const out = await listInquiriesForRecipient(ME);

      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ _id: I1, status: 'open', question: QUESTION, responded: false, myResponse: null, curatorReply: null });
      expect(String(out[0].bottle)).toBe(oid('5'));
      expect(out[0].wine).toEqual({ _id: WINE, name: 'Barolo', producer: 'Pira' });
      const raw = JSON.stringify(out);
      expect(raw).not.toContain('recipients');
      expect(raw).not.toContain(OTHER);
      expect(raw).not.toContain('Secret answer from another owner');
      // Addressed to me; answered, or open-and-not-expired, or recently resolved.
      const filter = WineOwnerInquiry.find.mock.calls[0][0];
      expect(filter['recipients.user']).toBe(ME);
      // An answered inquiry expires like an open one.
      expect(filter.$or[0]).toMatchObject({ status: 'answered' });
      expect(filter.$or[0].expiresAt.$gt).toBeInstanceOf(Date);
      expect(filter.$or[1].status).toBe('open');
      expect(filter.$or[1].expiresAt.$gt).toBeInstanceOf(Date);
      expect(filter.$or[2].status).toBe('resolved');
    });

    test('a resolved row comes back with the curator reply only for someone who answered; the private note never', async () => {
      const resolved = row({
        status: 'resolved',
        recipients: [
          { user: ME, bottle: oid('5'), response: 'Label says E. Pira e Figli', respondedAt: new Date('2026-08-02') },
          { user: OTHER, bottle: oid('6'), response: 'Secret answer from another owner' },
        ],
        ownerReply: 'Thank you — recorded as E. Pira e Figli.',
        resolutionNote: 'Curator-only: applied.',
        resolvedAt: new Date('2026-08-10'),
      });
      WineOwnerInquiry.find.mockReturnValue(findChain([resolved]));
      let out = await listInquiriesForRecipient(ME);
      expect(out[0]).toMatchObject({ responded: true, myResponse: 'Label says E. Pira e Figli', curatorReply: 'Thank you — recorded as E. Pira e Figli.' });
      expect(JSON.stringify(out)).not.toContain('Curator-only');

      // The recipient who ignored the question was never replied to.
      WineOwnerInquiry.find.mockReturnValue(findChain([{ ...resolved, recipients: [{ user: ME, bottle: oid('5'), response: null }, resolved.recipients[1]] }]));
      out = await listInquiriesForRecipient(ME);
      expect(out).toEqual([]);
    });

    // What a populate leaves of the two suggested wines.
    const riserva = { _id: OTHER_WINE, name: 'Barolo Riserva', producer: 'Pira', type: 'red', pendingIdentity: false, draft: false };
    const cannubi = { _id: oid('8'), name: 'Barolo Cannubi', producer: 'Pira', type: 'red' };

    test('moveTo is the wine named with the message the recipient reads: the question\'s while it is open', async () => {
      const chain = findChain([row({ moveTo: riserva, replyMoveTo: null, recipients: [{ user: ME, bottle: oid('5'), response: null, movedAt: new Date('2026-08-03'), movedTo: OTHER_WINE }] })]);
      WineOwnerInquiry.find.mockReturnValue(chain);

      const out = await listInquiriesForRecipient(ME);

      expect(out[0].moveTo).toEqual({ _id: OTHER_WINE, name: 'Barolo Riserva', producer: 'Pira', type: 'red' });
      expect(out[0].movedAt).toEqual(new Date('2026-08-03'));
      // Both suggested wines are loaded with the row, in one populate.
      expect(chain.populate.mock.calls[0][0].map((p) => p.path)).toEqual(['wineDefinition', 'moveTo', 'replyMoveTo']);
    });

    test('once resolved it is the reply\'s, and a reply that names none shows none: the question\'s is not carried over', async () => {
      const answeredByMe = [{ user: ME, bottle: oid('5'), response: 'It says Riserva.' }];
      const resolved = (over) => row({ status: 'resolved', ownerReply: 'Thank you.', resolvedAt: new Date('2026-08-10'), recipients: answeredByMe, ...over });

      WineOwnerInquiry.find.mockReturnValue(findChain([resolved({ moveTo: riserva, replyMoveTo: cannubi })]));
      expect((await listInquiriesForRecipient(ME))[0].moveTo).toMatchObject({ _id: oid('8'), name: 'Barolo Cannubi' });

      WineOwnerInquiry.find.mockReturnValue(findChain([resolved({ moveTo: riserva, replyMoveTo: null })]));
      expect((await listInquiriesForRecipient(ME))[0].moveTo).toBeNull();
    });

    // The stamp says which wine the bottle went to. A move to the question's
    // wine must not read as a move to another wine the reply named.
    test('movedAt shows only beside the wine the bottle went to', async () => {
      const moved = { user: ME, bottle: oid('5'), response: 'It says Cannubi.', movedAt: new Date('2026-08-03'), movedTo: OTHER_WINE };
      const answered = (over) => row({ status: 'answered', recipients: [moved], moveTo: riserva, ...over });

      WineOwnerInquiry.find.mockReturnValue(findChain([answered()]));
      expect((await listInquiriesForRecipient(ME))[0]).toMatchObject({ moveTo: { name: 'Barolo Riserva' }, movedAt: new Date('2026-08-03') });

      // The curator replies naming the Cannubi: the bottle is on the Riserva.
      const replied = answered({ status: 'resolved', ownerReply: 'Then it is the Cannubi.', resolvedAt: new Date('2026-08-10'), replyMoveTo: cannubi });
      WineOwnerInquiry.find.mockReturnValue(findChain([replied]));
      expect((await listInquiriesForRecipient(ME))[0]).toMatchObject({ moveTo: { name: 'Barolo Cannubi' }, movedAt: null });

      // A stamp whose wine is gone (a deleted wine) is shown beside none.
      WineOwnerInquiry.find.mockReturnValue(findChain([answered({ recipients: [{ ...moved, movedTo: null }] })]));
      expect((await listInquiriesForRecipient(ME))[0].movedAt).toBeNull();
    });

    test('a suggested wine that is gone, or no longer one every member can see, is not shown', async () => {
      for (const moveTo of [null, undefined, { ...riserva, pendingIdentity: true }, { ...riserva, draft: true }]) {
        WineOwnerInquiry.find.mockReturnValue(findChain([row({ moveTo })]));
        const out = await listInquiriesForRecipient(ME);
        expect(out[0].moveTo).toBeNull();
        expect(out[0].movedAt).toBeNull();
      }
    });

    test('wineId scopes the query; an invalid one yields [] without querying', async () => {
      WineOwnerInquiry.find.mockReturnValue(findChain([]));
      await listInquiriesForRecipient(ME, { wineId: WINE });
      expect(WineOwnerInquiry.find.mock.calls[0][0].wineDefinition).toBe(WINE);

      expect(await listInquiriesForRecipient(ME, { wineId: 'not-an-id' })).toEqual([]);
      expect(WineOwnerInquiry.find).toHaveBeenCalledTimes(1);
    });

    test('each row names the cellar and vintage of the recorded bottle while it is on a shelf, in three queries for the whole list', async () => {
      const I2 = oid('d');
      WineOwnerInquiry.find.mockReturnValue(findChain([
        row(),
        row({ _id: I2, recipients: [{ user: ME, bottle: oid('7'), response: null }, { user: OTHER, bottle: oid('6'), response: null }] }),
      ]));
      places({
        cellars: [{ _id: C1, name: 'Summer house' }, { _id: C2, name: 'Flat' }],
        recorded: [
          { _id: oid('5'), wineDefinition: WINE, cellar: C1, vintage: '2016' },
          { _id: oid('7'), wineDefinition: WINE, cellar: C1, vintage: 'NV' },
        ],
        // A newer bottle of the wine elsewhere does not displace the recorded one.
        newest: [{ _id: WINE, cellar: C2, vintage: '2020' }],
      });

      const out = await listInquiriesForRecipient(ME, withPlaces);

      expect(out.map((r) => [r._id, r.cellar, r.vintage])).toEqual([
        [I1, { _id: C1, name: 'Summer house' }, '2016'],
        [I2, { _id: C1, name: 'Summer house' }, 'NV'],
      ]);
      expect(Cellar.find).toHaveBeenCalledTimes(1);
      expect(Cellar.find).toHaveBeenCalledWith({ $or: [{ user: ME }, { 'members.user': ME }], deletedAt: null });
      expect(Bottle.find).toHaveBeenCalledTimes(1);
      expect(Bottle.aggregate).toHaveBeenCalledTimes(1);
      // Only the caller's recorded bottles, only of the list's wines, only on a
      // shelf in cellars they can open — the other recipient's bottle is never
      // even read.
      const byId = Bottle.find.mock.calls[0][0];
      expect(byId._id).toEqual({ $in: [oid('5'), oid('7')] });
      expect(byId.wineDefinition.$in.map(String)).toEqual([WINE]);
      expect(byId.cellar).toEqual({ $in: [C1, C2] });
      expect(byId.status).toEqual({ $nin: NOT_IN_CELLAR_STATUSES });
      // The fallback is one bottle per wine (the newest on a shelf), however
      // many the member holds.
      const pipeline = Bottle.aggregate.mock.calls[0][0];
      expect(pipeline[0].$match).toEqual({ wineDefinition: byId.wineDefinition, cellar: byId.cellar, status: byId.status });
      expect(pipeline[1]).toEqual({ $sort: { createdAt: -1, _id: -1 } });
      expect(pipeline[2].$group._id).toBe('$wineDefinition');
      expect(pipeline).toHaveLength(3);
      const raw = JSON.stringify(out);
      expect(raw).not.toContain(oid('6'));
      expect(raw).not.toContain(OTHER);
    });

    test('the recorded bottle drunk, deleted or out of reach: the newest bottle of the wine on a shelf names the place', async () => {
      WineOwnerInquiry.find.mockReturnValue(findChain([row()]));
      // The recorded bottle no longer matches (drunk, deleted, or in a cellar
      // the caller cannot open): the query by id finds nothing.
      places({
        cellars: [{ _id: C1, name: 'Summer house' }, { _id: C2, name: 'Flat' }],
        recorded: [],
        newest: [{ _id: WINE, cellar: C2, vintage: '2019' }],
      });

      const [view] = await listInquiriesForRecipient(ME, withPlaces);

      expect(view).toMatchObject({ cellar: { _id: C2, name: 'Flat' }, vintage: '2019' });
      expect(String(view.bottle)).toBe(oid('5')); // the recorded bottle itself is not rewritten
    });

    test('a recorded bottle re-linked to another wine does not place the question: a bottle of the inquiry\'s wine does, or nothing', async () => {
      const OTHER_WINE = oid('e');
      WineOwnerInquiry.find.mockReturnValue(findChain([row()]));
      const relinked = { _id: oid('5'), wineDefinition: OTHER_WINE, cellar: C1, vintage: '2016' };

      places({
        cellars: [{ _id: C1, name: 'Summer house' }, { _id: C2, name: 'Flat' }],
        recorded: [relinked],
        newest: [{ _id: WINE, cellar: C2, vintage: '2018' }],
      });
      let [view] = await listInquiriesForRecipient(ME, withPlaces);
      expect(view).toMatchObject({ cellar: { _id: C2, name: 'Flat' }, vintage: '2018' });

      // No other bottle of the inquiry's wine on a shelf: no place, and not the
      // re-linked bottle's cellar or vintage.
      places({ cellars: [{ _id: C1, name: 'Summer house' }], recorded: [relinked], newest: [{ _id: OTHER_WINE, cellar: C1, vintage: '2016' }] });
      [view] = await listInquiriesForRecipient(ME, withPlaces);
      expect(view).toMatchObject({ cellar: null, vintage: null });
    });

    test('no bottle of the wine on a shelf the caller can open gives cellar and vintage null', async () => {
      WineOwnerInquiry.find.mockReturnValue(findChain([row()]));

      places({ cellars: [{ _id: C1, name: 'Summer house' }], recorded: [], newest: [] });
      let [view] = await listInquiriesForRecipient(ME, withPlaces);
      expect(view).toMatchObject({ cellar: null, vintage: null });

      // No cellar they can open at all: no bottle is looked up.
      places({ cellars: [] });
      Bottle.find.mockClear();
      Bottle.aggregate.mockClear();
      [view] = await listInquiriesForRecipient(ME, withPlaces);
      expect(view).toMatchObject({ cellar: null, vintage: null });
      expect(Bottle.find).not.toHaveBeenCalled();
      expect(Bottle.aggregate).not.toHaveBeenCalled();
    });

    test('a row with no recorded bottle is placed by the wine; a row with no wine costs no query', async () => {
      WineOwnerInquiry.find.mockReturnValue(findChain([row({ recipients: [{ user: ME, bottle: null, response: null }] })]));
      places({ cellars: [{ _id: C1, name: 'Summer house' }], newest: [{ _id: WINE, cellar: C1, vintage: '2016' }] });
      let [view] = await listInquiriesForRecipient(ME, withPlaces);
      expect(view).toMatchObject({ bottle: null, cellar: { _id: C1, name: 'Summer house' }, vintage: '2016' });
      expect(Bottle.find).not.toHaveBeenCalled(); // no recorded bottle to look up by id

      Cellar.find.mockClear();
      Bottle.aggregate.mockClear();
      WineOwnerInquiry.find.mockReturnValue(findChain([row({ wineDefinition: null })]));
      [view] = await listInquiriesForRecipient(ME, withPlaces);
      expect(view).toMatchObject({ wine: null, cellar: null, vintage: null });
      expect(Cellar.find).not.toHaveBeenCalled();
      expect(Bottle.aggregate).not.toHaveBeenCalled();
    });

    test('places are opt-in: the one-wine card and the MCP list run no place query and carry no place', async () => {
      WineOwnerInquiry.find.mockReturnValue(findChain([row()]));
      for (const opts of [undefined, { wineId: WINE }]) {
        const [view] = await listInquiriesForRecipient(ME, opts);
        expect(view).not.toHaveProperty('cellar');
        expect(view).not.toHaveProperty('vintage');
      }
      expect(Cellar.find).not.toHaveBeenCalled();
      expect(Bottle.find).not.toHaveBeenCalled();
      expect(Bottle.aggregate).not.toHaveBeenCalled();
    });

    test('an inquiry another owner answered still reads open to a recipient who has not; their own answer reads answered', async () => {
      // Stored 'answered' because OTHER replied (row() carries OTHER's answer).
      WineOwnerInquiry.find.mockReturnValue(findChain([row({ status: 'answered' })]));
      let [view] = await listInquiriesForRecipient(ME);
      expect(view).toMatchObject({ status: 'open', responded: false });
      expect(JSON.stringify(view)).not.toContain('answered');

      WineOwnerInquiry.find.mockReturnValue(findChain([row({
        status: 'answered',
        recipients: [{ user: ME, bottle: oid('5'), response: 'Says E. Pira', respondedAt: new Date('2026-08-03') }],
      })]));
      [view] = await listInquiriesForRecipient(ME);
      expect(view).toMatchObject({ status: 'answered', responded: true });

      // Resolved passes through (only an answerer sees it at all).
      WineOwnerInquiry.find.mockReturnValue(findChain([row({
        status: 'resolved',
        resolvedAt: new Date('2026-08-10'),
        recipients: [{ user: ME, bottle: oid('5'), response: 'Says E. Pira' }],
      })]));
      [view] = await listInquiriesForRecipient(ME);
      expect(view.status).toBe('resolved');
    });
  });

  // A notification's bottle link would go dead once the bottle's cellar is
  // deleted. The question is opened by id and finds a bottle page of the
  // wine the recipient can open at click time.
  describe('inquiryForRecipient + liveBottleLink', () => {
    const C1 = oid('3');
    const C2 = oid('9');
    const findOneChain = (doc) => ({ populate: () => ({ lean: async () => doc }) });
    const cellars = (ids) => Cellar.find.mockReturnValue({ distinct: jest.fn().mockResolvedValue(ids) });
    const bottles = (rows) => Bottle.find.mockReturnValue({
      select: () => ({ sort: () => ({ limit: () => ({ lean: async () => rows }) }) }),
    });
    // The original bottle, looked up by id (null = gone or out of reach).
    const original = (doc) => Bottle.findOne.mockReturnValue({ select: () => ({ lean: async () => doc }) });
    beforeEach(() => original(null));

    test('the recipient bottle while it is reachable, by id; looks only in live cellars they own or share', async () => {
      cellars([C1, C2]);
      original({ _id: oid('5'), cellar: C1 });
      expect(await liveBottleLink(ME, WINE, oid('5'))).toBe(`/cellars/${C1}/bottles/${oid('5')}`);
      expect(Cellar.find).toHaveBeenCalledWith({ $or: [{ user: ME }, { 'members.user': ME }], deletedAt: null });
      // By id, so it is found however many bottles of the wine there are.
      expect(Bottle.findOne).toHaveBeenCalledWith({ _id: oid('5'), wineDefinition: WINE, cellar: { $in: [C1, C2] } });
      expect(Bottle.find).not.toHaveBeenCalled();
    });

    test('the original bottle gone: a bottle still in a cellar first, else any (a drunk bottle shows the card too)', async () => {
      cellars([C1]);
      original(null);
      bottles([
        { _id: oid('7'), cellar: C1, status: 'drank' },
        { _id: oid('8'), cellar: C1, status: 'active' },
      ]);
      expect(await liveBottleLink(ME, WINE, oid('5'))).toBe(`/cellars/${C1}/bottles/${oid('8')}`);

      bottles([{ _id: oid('7'), cellar: C1, status: 'other' }]);
      expect(await liveBottleLink(ME, WINE, oid('5'))).toBe(`/cellars/${C1}/bottles/${oid('7')}`);
    });

    // A message that sends the member to "Change wine" needs a bottle the
    // page offers it for: a drunk one is not looked for at all.
    test('notConsumed: drunk, gifted and sold bottles are left out of both look-ups; one on order counts', async () => {
      cellars([C1]);
      original(null);
      bottles([{ _id: oid('6'), cellar: C1, status: 'ordered' }]);
      expect(await liveBottleLink(ME, WINE, oid('5'), { notConsumed: true })).toBe(`/cellars/${C1}/bottles/${oid('6')}`);
      const stillTheirs = { wineDefinition: WINE, cellar: { $in: [C1] }, status: { $nin: ['drank', 'gifted', 'sold', 'other'] } };
      expect(Bottle.findOne).toHaveBeenCalledWith({ _id: oid('5'), ...stillTheirs });
      expect(Bottle.find).toHaveBeenCalledWith(stillTheirs);

      bottles([{ _id: oid('6'), cellar: C1, status: 'ordered' }, { _id: oid('8'), cellar: C1, status: 'active' }]);
      expect(await liveBottleLink(ME, WINE, null, { notConsumed: true })).toBe(`/cellars/${C1}/bottles/${oid('8')}`);
      bottles([]);
      expect(await liveBottleLink(ME, WINE, null, { notConsumed: true })).toBeNull();
    });

    test('no live cellar, or no bottle of the wine left → null, without a bottle query when there is no cellar', async () => {
      cellars([]);
      expect(await liveBottleLink(ME, WINE, oid('5'))).toBeNull();
      expect(Bottle.find).not.toHaveBeenCalled();
      cellars([C1]);
      bottles([]);
      expect(await liveBottleLink(ME, WINE, oid('5'))).toBeNull();
    });

    test('returns the caller row only, with the link; the filter is addressed-to-me and visible', async () => {
      WineOwnerInquiry.findOne.mockReturnValue(findOneChain(row()));
      cellars([C1]);
      bottles([{ _id: oid('5'), cellar: C1, status: 'active' }]);

      const res = await inquiryForRecipient(ME, I1);

      expect(res.ok).toBe(true);
      expect(res.inquiry).toMatchObject({ _id: I1, status: 'open', question: QUESTION, responded: false, link: `/cellars/${C1}/bottles/${oid('5')}` });
      expect(JSON.stringify(res)).not.toContain('Secret answer from another owner');
      const filter = WineOwnerInquiry.findOne.mock.calls[0][0];
      expect(filter).toMatchObject({ _id: I1, 'recipients.user': ME });
      expect(filter.$or.map((o) => o.status)).toEqual(['answered', 'open', 'resolved']);
    });

    test('an inquiry another owner answered reads open to a recipient who has not answered', async () => {
      WineOwnerInquiry.findOne.mockReturnValue(findOneChain(row({ status: 'answered' })));
      cellars([]);
      const res = await inquiryForRecipient(ME, I1);
      expect(res.inquiry).toMatchObject({ status: 'open', responded: false });
    });

    test('no bottle left → link null, the question still answerable on its own page', async () => {
      WineOwnerInquiry.findOne.mockReturnValue(findOneChain(row()));
      cellars([]);
      const res = await inquiryForRecipient(ME, I1);
      expect(res.ok).toBe(true);
      expect(res.inquiry.link).toBeNull();
    });

    test('someone else\'s, missing, resolved-but-unanswered and bad ids all answer not_found', async () => {
      WineOwnerInquiry.findOne.mockReturnValue(findOneChain(null));
      expect(await inquiryForRecipient(ME, I1)).toMatchObject({ ok: false, code: 'not_found' });

      WineOwnerInquiry.findOne.mockReturnValue(findOneChain(row({ status: 'resolved' })));
      expect(await inquiryForRecipient(ME, I1)).toMatchObject({ ok: false, code: 'not_found' });

      WineOwnerInquiry.findOne.mockClear();
      expect(await inquiryForRecipient(ME, 'mine')).toMatchObject({ ok: false, code: 'not_found' });
      expect(WineOwnerInquiry.findOne).not.toHaveBeenCalled();
    });
  });

  describe('openQuestionForRecipient', () => {
    const selectChain = (doc) => ({ select: () => ({ populate: () => ({ lean: async () => doc }) }) });

    test('finds the one unanswered active question addressed to the caller about the wine', async () => {
      WineOwnerInquiry.findOne.mockReturnValue(selectChain({ _id: I1, question: QUESTION, createdAt: new Date('2026-08-01'), expiresAt: new Date('2026-10-01') }));
      const q = await openQuestionForRecipient(ME, WINE);
      expect(q).toMatchObject({ inquiryId: I1, question: QUESTION, moveTo: null });
      const filter = WineOwnerInquiry.findOne.mock.calls[0][0];
      expect(filter.wineDefinition).toBe(WINE);
      expect(filter.recipients.$elemMatch).toEqual({ user: ME, response: null });
      // An answered inquiry expires like an open one.
      expect(filter.$or[0]).toMatchObject({ status: 'answered' });
      expect(filter.$or[0].expiresAt.$gt).toBeInstanceOf(Date);
      expect(filter.$or[1].expiresAt.$gt).toBeInstanceOf(Date);
    });

    test('carries the wine the question suggests the bottle belongs to', async () => {
      WineOwnerInquiry.findOne.mockReturnValue(selectChain({ _id: I1, question: QUESTION, createdAt: new Date('2026-08-01'), moveTo: otherWine }));
      expect((await openQuestionForRecipient(ME, WINE)).moveTo).toEqual({ _id: OTHER_WINE, name: 'Barolo Riserva', producer: 'Pira', type: 'red' });
    });

    test('null when there is none, and null without a query for a non-id', async () => {
      WineOwnerInquiry.findOne.mockReturnValue(selectChain(null));
      expect(await openQuestionForRecipient(ME, WINE)).toBeNull();
      expect(await openQuestionForRecipient(ME, 'nope')).toBeNull();
      expect(WineOwnerInquiry.findOne).toHaveBeenCalledTimes(1);
    });
  });

  // What tells the curator a question is settled for an owner who moved the
  // bottle and never answered.
  describe('noteBottleMoved', () => {
    const NOW = new Date('2026-08-05T10:00:00Z');

    test('stamps the owner, with the wine, on inquiries about the old wine that suggest the new one, with the question or with the reply', async () => {
      await noteBottleMoved({ ownerId: ME, fromWineId: WINE, toWineId: OTHER_WINE, now: NOW });

      const [stampFilter, stamp] = WineOwnerInquiry.updateMany.mock.calls[0];
      expect(stampFilter).toEqual({
        wineDefinition: WINE,
        $or: [{ moveTo: OTHER_WINE }, { replyMoveTo: OTHER_WINE }],
        recipients: { $elemMatch: { user: ME } },
      });
      // Positional: only this owner's entry. The day and the wine together.
      expect(stamp).toEqual({ $set: { 'recipients.$.movedAt': NOW, 'recipients.$.movedTo': OTHER_WINE } });
    });

    // The question named one wine and the reply another: a bottle that went
    // to the first and now goes on to the second is at the suggested wine.
    test('a bottle going on from the wine an entry names to another wine the inquiry suggests moves the stamp along', async () => {
      const THIRD = oid('7');
      await noteBottleMoved({ ownerId: ME, fromWineId: OTHER_WINE, toWineId: THIRD, now: NOW });

      const [onwardFilter, onward] = WineOwnerInquiry.updateMany.mock.calls[1];
      expect(onwardFilter).toEqual({
        $or: [{ moveTo: THIRD }, { replyMoveTo: THIRD }],
        recipients: { $elemMatch: { user: ME, movedTo: OTHER_WINE } },
      });
      expect(onward).toEqual({ $set: { 'recipients.$.movedAt': NOW, 'recipients.$.movedTo': THIRD } });
    });

    test('a bottle that comes back from the wine an entry says it went to clears that entry', async () => {
      await noteBottleMoved({ ownerId: ME, fromWineId: OTHER_WINE, toWineId: WINE, now: NOW });

      const [clearFilter, clear] = WineOwnerInquiry.updateMany.mock.calls[2];
      // By the wine the entry names: whatever the inquiry suggests by now.
      expect(clearFilter).toEqual({
        wineDefinition: WINE,
        recipients: { $elemMatch: { user: ME, movedTo: OTHER_WINE } },
      });
      expect(clear).toEqual({ $set: { 'recipients.$.movedAt': null, 'recipients.$.movedTo': null } });
    });

    test('nothing to go by (a bottle that had no wine, no owner): no write', async () => {
      await noteBottleMoved({ ownerId: ME, fromWineId: null, toWineId: OTHER_WINE });
      await noteBottleMoved({ ownerId: null, fromWineId: WINE, toWineId: OTHER_WINE });
      expect(WineOwnerInquiry.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('respondToOwnerInquiry', () => {
    const claimed = () => {
      const doc = { _id: I1, status: 'answered', askedBy: ASKER, wineDefinition: wineDoc };
      WineOwnerInquiry.findOneAndUpdate.mockReturnValue({ populate: jest.fn().mockResolvedValue(doc) });
      return doc;
    };
    const askerIs = (roles) => User.findById.mockReturnValue({ select: () => ({ lean: async () => ({ _id: ASKER, roles }) }) });
    const failClaim = () => WineOwnerInquiry.findOneAndUpdate.mockReturnValue({ populate: jest.fn().mockResolvedValue(null) });
    const diagnose = (doc) => WineOwnerInquiry.findById.mockReturnValue({ select: () => ({ lean: async () => doc }) });

    test('atomic recipient claim, positional write, flips to answered, notifies the asker, audits via', async () => {
      claimed();
      askerIs(['admin']);

      const res = await respondToOwnerInquiry({ inquiryId: I1, userId: ME, response: 'The label says E. Pira e Figli.', via: 'mcp', req: { user: { id: ME } } });

      expect(res.ok).toBe(true);
      expect(res.status).toBe('answered');
      const [filter, update] = WineOwnerInquiry.findOneAndUpdate.mock.calls[0];
      expect(filter._id).toBe(I1);
      expect(filter.recipients.$elemMatch).toEqual({ user: ME, response: null });
      // An answered inquiry expires like an open one.
      expect(filter.$or[0]).toMatchObject({ status: 'answered' });
      expect(filter.$or[0].expiresAt.$gt).toBeInstanceOf(Date);
      expect(update.$set['recipients.$.response']).toBe('The label says E. Pira e Figli.');
      expect(update.$set['recipients.$.respondedAt']).toBeInstanceOf(Date);
      expect(update.$set.status).toBe('answered');

      await new Promise((r) => setTimeout(r, 0)); // asker notify is fire-and-forget
      expect(createNotification).toHaveBeenCalledWith(ASKER, 'owner_inquiry_response',
        expect.any(String), expect.stringContaining('Pira — Barolo'), '/admin/wines', 'community');
      const audit = logAudit.mock.calls.find((c) => c[1] === 'user.ownerInquiry.respond');
      expect(audit[3]).toMatchObject({ responseLength: 31, via: 'mcp' });
      expect(JSON.stringify(audit[3])).not.toContain('E. Pira e Figli');
    });

    test('a somm asker is notified without the admin-queue link; the rest audit detail carries no via', async () => {
      claimed();
      askerIs(['somm']);
      await respondToOwnerInquiry({ inquiryId: I1, userId: ME, response: 'answer' });
      await new Promise((r) => setTimeout(r, 0));
      expect(createNotification.mock.calls[0][4]).toBeNull();
      const audit = logAudit.mock.calls.find((c) => c[1] === 'user.ownerInquiry.respond');
      expect(audit[3].via).toBeUndefined();
    });

    test('HTML strips to plain text; empty, overlong or a non-id refuse before any write', async () => {
      expect((await respondToOwnerInquiry({ inquiryId: I1, userId: ME, response: '<b></b>' })).code).toBe('invalid_input');
      expect((await respondToOwnerInquiry({ inquiryId: I1, userId: ME, response: 'x'.repeat(1001) })).code).toBe('invalid_input');
      expect((await respondToOwnerInquiry({ inquiryId: 'nope', userId: ME, response: 'fine' })).code).toBe('invalid_input');
      expect(WineOwnerInquiry.findOneAndUpdate).not.toHaveBeenCalled();
    });

    test('a failed claim is diagnosed: not_found, forbidden (not a recipient), conflict (answered / no longer open)', async () => {
      failClaim();

      diagnose(null);
      expect((await respondToOwnerInquiry({ inquiryId: I1, userId: ME, response: 'a' })).code).toBe('not_found');

      diagnose({ status: 'open', expiresAt: new Date(Date.now() + 1000), recipients: [{ user: OTHER, response: null }] });
      expect((await respondToOwnerInquiry({ inquiryId: I1, userId: ME, response: 'a' })).code).toBe('forbidden');

      diagnose({ status: 'answered', recipients: [{ user: ME, response: 'already said so' }] });
      let r = await respondToOwnerInquiry({ inquiryId: I1, userId: ME, response: 'a' });
      expect(r.code).toBe('conflict');
      expect(r.message).toMatch(/already answered/);

      diagnose({ status: 'resolved', recipients: [{ user: ME, response: null }] });
      r = await respondToOwnerInquiry({ inquiryId: I1, userId: ME, response: 'a' });
      expect(r.code).toBe('conflict');
      expect(r.message).toMatch(/no longer open/);
      expect(createNotification).not.toHaveBeenCalled();
      expect(logAudit).not.toHaveBeenCalled();
    });
  });
});

// 2026-10-20: the question is also emailed (services/ownerInquiryEmail decides
// who). It runs in the background: the create never waits on mail, and a mail
// failure never fails the create. A send that reached anyone is audited.
describe('createOwnerInquiry — the email copy', () => {
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const created = { _id: oid('e'), status: 'open', question: QUESTION, recipients: [{ user: oid('1') }, { user: oid('4') }] };
  const ask = () => {
    mockWineFound();
    Bottle.aggregate.mockResolvedValue([
      { _id: oid('1'), bottle: oid('2'), cellar: oid('3') },
      { _id: oid('4'), bottle: oid('5'), cellar: oid('6') },
    ]);
    WineOwnerInquiry.create.mockResolvedValue(created);
    return createOwnerInquiry({ wineId: WINE, userId: ASKER, via: 'mcp', question: QUESTION });
  };

  test('hands the created inquiry, the wine label and the question link to the email step, and audits the sends', async () => {
    emailInquiryRecipients.mockResolvedValueOnce({ emailed: 2 });

    const res = await ask();
    await flush();

    expect(res.ok).toBe(true);
    expect(emailInquiryRecipients).toHaveBeenCalledWith(expect.objectContaining({
      inquiry: created, wineLabel: 'Pira — Barolo', questionPath: `/questions/${oid('e')}`,
    }));
    expect(logAudit).toHaveBeenCalledWith(null, 'admin.wine.ownerInquiry.emailed',
      { type: 'wine', id: WINE }, { inquiryId: oid('e'), emailed: 2, via: 'mcp' });
  });

  test('no email sent: no emailed audit row', async () => {
    await ask();
    await flush();
    expect(logAudit.mock.calls.some((c) => c[1] === 'admin.wine.ownerInquiry.emailed')).toBe(false);
  });

  test('a mail failure never fails the create', async () => {
    emailInquiryRecipients.mockRejectedValueOnce(new Error('mailgun down'));
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const res = await ask();
    await flush();

    expect(res.ok).toBe(true);
    expect(spy).toHaveBeenCalledWith('Owner question emails failed:', 'mailgun down');
    spy.mockRestore();
  });
});
