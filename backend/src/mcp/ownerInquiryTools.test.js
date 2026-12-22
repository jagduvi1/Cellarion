/**
 * Owner-inquiry MCP tools (ask_bottle_owner / list_owner_inquiries) — role
 * gating + the anonymisation line.
 *
 * Pins: structural invisibility without the somm/admin role AND the
 * in-handler re-check; ask delegating to the SHARED ownerInquiryOps create
 * (via 'mcp', so REST and MCP cannot drift) with the service→MCP error-code
 * mapping (no_owners → conflict); the list running the expiry sweep, reading
 * the shared page query, and exposing answers under "owner N" labels with NO
 * recipient identities — user ids and emails must never cross this surface;
 * and "move to": the wine named with the question or the reply goes to the
 * shared service, and the list says which wine was suggested and who moved.
 */

const chain = (result) => {
  const c = {};
  for (const m of ['populate', 'sort', 'skip', 'limit', 'select']) c[m] = jest.fn(() => c);
  c.lean = jest.fn(() => Promise.resolve(result));
  c.then = (res, rej) => Promise.resolve(result).then(res, rej);
  return c;
};

jest.mock('../models/Cellar', () => ({ find: jest.fn(), findById: jest.fn() }));
jest.mock('../models/Bottle', () => ({ find: jest.fn(), findById: jest.fn(), aggregate: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../models/Rack', () => ({ find: jest.fn(), findOne: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../models/WishlistItem', () => ({ find: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../models/JournalEntry', () => ({ find: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({ find: jest.fn(), findById: jest.fn() }));
jest.mock('../models/Grape', () => ({ findOne: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/WineEmbedding', () => ({ findOne: jest.fn() }));
jest.mock('../models/McpActionLog', () => ({ create: jest.fn(), findOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../models/WineVintageProfile', () => ({ find: jest.fn(), findById: jest.fn(), findOne: jest.fn(), countDocuments: jest.fn(), deleteOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../models/WineVintagePrice', () => {
  const M = jest.fn(function (doc) { Object.assign(this, doc); this._id = 'price-1'; this.save = jest.fn().mockResolvedValue(undefined); });
  M.aggregate = jest.fn().mockResolvedValue([]);
  M.deleteOne = jest.fn();
  return M;
});
jest.mock('../models/PriceTrackingRequest', () => ({ find: jest.fn(), findOne: jest.fn(), findById: jest.fn(), deleteOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../models/PriceTrackingSkip', () => ({ find: jest.fn(), findOne: jest.fn(), findOneAndUpdate: jest.fn(), deleteOne: jest.fn() }));
jest.mock('../models/WineCorrectionProposal', () => ({ create: jest.fn(), findById: jest.fn(), deleteOne: jest.fn() }));
jest.mock('../models/WineOwnerInquiry', () => ({ populate: jest.fn(), aggregate: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../utils/rackGeometry', () => ({ getMaxPosition: jest.fn(() => 12) }));
jest.mock('../services/search', () => ({ getIsAvailable: jest.fn(() => false), search: jest.fn(), indexWine: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/statsService', () => ({ computeOverview: jest.fn(), buildEmptyStats: jest.fn() }));
jest.mock('../services/vectorStore', () => ({ getPoints: jest.fn(), searchSimilar: jest.fn() }));
jest.mock('../config/aiConfig', () => ({ get: jest.fn(() => ({ vectorIndex: 'v1' })) }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/embeddingJob', () => ({ reembedActiveVintages: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/notifications', () => ({ createNotification: jest.fn().mockResolvedValue(undefined), createNotifications: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../utils/exchangeRates', () => ({ getOrCreateDailySnapshot: jest.fn().mockResolvedValue({}) }));
jest.mock('../services/findOrCreateWine', () => ({ findOrCreateWine: jest.fn() }));
jest.mock('../services/bottleOps', () => ({
  consumeBottle: jest.fn(), restoreBottle: jest.fn(), removeFromRacks: jest.fn(),
  RESTORE_WINDOW_MS: 2 * 24 * 60 * 60 * 1000,
  addBottle: jest.fn(), updateBottleFields: jest.fn(), removeBottleCascade: jest.fn(),
  UPDATABLE_FIELDS: ['price', 'currency', 'notes', 'occasion', 'rating', 'ratingScale', 'drinkFrom', 'drinkTo'],
}));
jest.mock('./mutationBudget', () => ({ takeMutationSlot: jest.fn(() => true), WRITE_WINDOW_MS: 15 * 60 * 1000 }));
jest.mock('../services/ownerInquiryOps', () => ({
  QUESTION_MIN: 10,
  QUESTION_MAX: 500,
  NOTE_MIN: 5,
  NOTE_MAX: 500,
  OWNER_REPLY_MAX: 1000,
  createOwnerInquiry: jest.fn(),
  resolveOwnerInquiry: jest.fn(),
  sweepExpiredInquiries: jest.fn().mockResolvedValue(0),
  queryInquiryPage: jest.fn(),
}));

const mongoose = require('mongoose');
const WineOwnerInquiry = require('../models/WineOwnerInquiry');
const {
  createOwnerInquiry,
  resolveOwnerInquiry,
  sweepExpiredInquiries,
  queryInquiryPage,
} = require('../services/ownerInquiryOps');
const { ANSWER_WINDOW_DAYS } = require('../config/ownerInquiries');
const { allTools, toolsForScopes } = require('./registry');
require('./tools');

const oid = (c) => c.repeat(24);
const ME = oid('a');
const SOMM_CTX = { user: { id: ME, roles: ['somm'] }, scopes: ['read', 'write'], req: { user: { id: ME, roles: ['somm'] }, headers: {} } };
const USER_CTX = { user: { id: ME, roles: ['user'] }, scopes: ['read', 'write'], req: { user: { id: ME, roles: ['user'] }, headers: {} } };

const tool = (name) => allTools().find((t) => t.name === name);
const parse = (res) => JSON.parse(res.content[0].text);
const QUESTION = 'What does the label say the producer is?';

beforeEach(() => {
  jest.clearAllMocks();
  sweepExpiredInquiries.mockResolvedValue(0);
  WineOwnerInquiry.populate.mockResolvedValue(undefined);
});

describe('role + scope gating', () => {
  test('all three tools are INVISIBLE without the somm/admin role; the two writes need write, list needs only read', () => {
    const plain = toolsForScopes(['read', 'write'], ['user']).map((t) => t.name);
    expect(plain).not.toContain('ask_bottle_owner');
    expect(plain).not.toContain('list_owner_inquiries');
    expect(plain).not.toContain('resolve_owner_inquiry');

    for (const role of ['somm', 'admin']) {
      const names = toolsForScopes(['read', 'write'], [role]).map((t) => t.name);
      expect(names).toContain('ask_bottle_owner');
      expect(names).toContain('list_owner_inquiries');
      expect(names).toContain('resolve_owner_inquiry');
    }

    // A read-only somm token can read answers but never notify owners —
    // which now covers the reply as well as the ask.
    const readSomm = toolsForScopes(['read'], ['somm']).map((t) => t.name);
    expect(readSomm).toContain('list_owner_inquiries');
    expect(readSomm).not.toContain('ask_bottle_owner');
    expect(readSomm).not.toContain('resolve_owner_inquiry');
  });

  test('defense-in-depth: handlers refuse a role-less ctx even if reached', async () => {
    for (const n of ['ask_bottle_owner', 'list_owner_inquiries', 'resolve_owner_inquiry']) {
      const res = await tool(n).handler({ wine_id: oid('f'), question: QUESTION }, USER_CTX);
      expect(parse(res).error.code).toBe('forbidden_scope');
    }
  });
});

describe('ask_bottle_owner', () => {
  test('delegates to the SHARED create with via mcp and the caller as asker; envelope carries the recipient count', async () => {
    createOwnerInquiry.mockResolvedValue({
      ok: true,
      inquiry: { _id: oid('e'), status: 'open', expiresAt: new Date('2026-10-10') },
      wine: { _id: oid('f'), name: 'Barolo', producer: 'Pira' },
      recipientCount: 4,
      fallbackUsed: false,
    });

    const res = await tool('ask_bottle_owner').handler({ wine_id: oid('f'), question: QUESTION }, SOMM_CTX);
    const body = parse(res);

    expect(createOwnerInquiry).toHaveBeenCalledWith(expect.objectContaining({
      wineId: oid('f'), userId: ME, via: 'mcp', question: QUESTION,
    }));
    expect(body.summary).toMatch(/4 bottle owner/);
    expect(body.summary).toMatch(/Pira — Barolo/);
    expect(body.data.recipients_notified).toBe(4);
    expect(body.data.status).toBe('open');
    expect(body.data.note).toMatch(/Not undoable/);
    expect(body.data.note).toContain(`expires after ${ANSWER_WINDOW_DAYS} days`);
  });

  test('move_to_wine_id goes to the shared create, and the envelope names the suggested wine', async () => {
    createOwnerInquiry.mockResolvedValue({
      ok: true,
      inquiry: { _id: oid('e'), status: 'open', expiresAt: null },
      wine: { _id: oid('f'), name: 'Barolo', producer: 'Pira' },
      moveTo: { _id: oid('9'), name: 'Barolo Riserva', producer: 'Pira', type: 'red' },
      recipientCount: 1,
      fallbackUsed: false,
    });

    const body = parse(await tool('ask_bottle_owner').handler({ wine_id: oid('f'), question: QUESTION, move_to_wine_id: oid('9') }, SOMM_CTX));

    expect(createOwnerInquiry.mock.calls[0][0]).toMatchObject({ wineId: oid('f'), moveToWineId: oid('9') });
    expect(body.data.move_to).toEqual({ wine_id: oid('9'), name: 'Barolo Riserva', producer: 'Pira', type: 'red' });
    // Without one the envelope says so plainly.
    createOwnerInquiry.mockResolvedValue({ ok: true, inquiry: { _id: oid('e') }, wine: { _id: oid('f'), name: 'Barolo' }, moveTo: null, recipientCount: 1, fallbackUsed: false });
    const plain = parse(await tool('ask_bottle_owner').handler({ wine_id: oid('f'), question: QUESTION }, SOMM_CTX));
    expect(createOwnerInquiry.mock.calls[1][0].moveToWineId).toBeUndefined();
    expect(plain.data.move_to).toBeNull();
  });

  test('the tool says what the parameter does and who makes the move', () => {
    const ask = tool('ask_bottle_owner');
    expect(ask.inputSchema.move_to_wine_id.isOptional()).toBe(true);
    expect(ask.description).toMatch(/move_to_wine_id/);
    expect(ask.description).toMatch(/The owner makes the move, never you/);
  });

  test('the consumed-owner fallback is SAID, not silent', async () => {
    createOwnerInquiry.mockResolvedValue({
      ok: true,
      inquiry: { _id: oid('e'), status: 'open', expiresAt: null },
      wine: { _id: oid('f'), name: 'Barolo', producer: 'Pira' },
      recipientCount: 2,
      fallbackUsed: true,
    });
    const body = parse(await tool('ask_bottle_owner').handler({ wine_id: oid('f'), question: QUESTION }, SOMM_CTX));
    expect(body.summary).toMatch(/consumed bottles/);
    expect(body.data.asked_consumed_owners).toBe(true);
  });

  test('service codes map to the MCP taxonomy — no_owners and duplicate-open are conflicts, missing wine not_found', async () => {
    const cases = [
      ['not_found', 'not_found'],
      ['conflict', 'conflict'],
      ['no_owners', 'conflict'],
      ['invalid_input', 'invalid_input'],
    ];
    for (const [serviceCode, mcpCode] of cases) {
      createOwnerInquiry.mockResolvedValueOnce({ ok: false, code: serviceCode, message: 'nope.' });
      const body = parse(await tool('ask_bottle_owner').handler({ wine_id: oid('f'), question: QUESTION }, SOMM_CTX));
      expect(body.error.code).toBe(mcpCode);
    }
  });
});

describe('list_owner_inquiries', () => {
  const ROW = {
    _id: oid('e'), status: 'answered', question: QUESTION, askedVia: 'mcp',
    wineDefinition: { _id: oid('f'), name: 'Barolo', producer: 'Pira', grapes: [] },
    recipients: [
      { user: oid('1'), bottle: oid('2'), notifiedAt: 'n1', response: 'Label says E. Pira e Figli', respondedAt: 'r1' },
      { user: oid('3'), bottle: oid('4'), notifiedAt: 'n1', response: null, respondedAt: null },
    ],
    resolutionNote: null, resolvedAt: null, expiresAt: 'x1', createdAt: 'c1',
  };

  test('sweeps expiry, defaults to the active filter, anonymises recipients as "owner N" with NO identities', async () => {
    queryInquiryPage.mockResolvedValue({ rows: [ROW], total: 1, pendingCount: 3, answeredCount: 1 });

    const res = await tool('list_owner_inquiries').handler({}, SOMM_CTX);
    const body = parse(res);

    expect(sweepExpiredInquiries).toHaveBeenCalledTimes(1);
    expect(queryInquiryPage.mock.calls[0][0]).toEqual({ status: { $in: ['open', 'answered'] } });

    expect(body.summary).toMatch(/1 inquiry\(ies\) with answers waiting/);
    const row = body.data[0];
    expect(row.recipients).toEqual([
      { label: 'owner 1', notified_at: 'n1', responded: true, response: 'Label says E. Pira e Figli', responded_at: 'r1', moved_at: null, moved_to_wine_id: null },
      { label: 'owner 2', notified_at: 'n1', responded: false, response: null, responded_at: null, moved_at: null, moved_to_wine_id: null },
    ]);
    expect(row.response_count).toBe(1);
    expect(row.recipient_count).toBe(2);
    expect(row).toMatchObject({ moved_count: 0, move_to: null, reply_move_to: null });
    // An owner's answer is a member's own words, the question and the closing
    // note another curator's, a suggested wine's name registry text: the
    // result says where they are.
    expect(body.written_by_others).toEqual(['wine', 'question', 'recipients.response', 'resolution_note', 'move_to', 'reply_move_to']);
    expect(row.question).toBe(QUESTION);
    expect(row.wine).toMatchObject({ name: 'Barolo', producer: 'Pira' });

    // The anonymisation line: recipient user ids (and any email shape) must
    // never appear anywhere in the payload.
    const raw = res.content[0].text;
    expect(raw).not.toContain(oid('1'));
    expect(raw).not.toContain(oid('3'));
    expect(raw).not.toMatch(/@/);
  });

  test('the suggested wines and who moved a bottle there: an owner who moved and never answered is settled all the same', async () => {
    const riserva = { _id: oid('9'), name: 'Barolo Riserva', producer: 'Pira', type: 'red' };
    queryInquiryPage.mockResolvedValue({
      rows: [{
        ...ROW,
        status: 'open',
        moveTo: riserva,
        replyMoveTo: null,
        recipients: [
          { user: oid('1'), notifiedAt: 'n1', response: null, movedAt: 'm1', movedTo: oid('9') },
          { user: oid('3'), notifiedAt: 'n1', response: null },
        ],
      }],
      total: 1, pendingCount: 1, answeredCount: 0,
    });

    const body = parse(await tool('list_owner_inquiries').handler({}, SOMM_CTX));

    const row = body.data[0];
    expect(row.move_to).toEqual({ wine_id: oid('9'), name: 'Barolo Riserva', producer: 'Pira', type: 'red' });
    expect(row.reply_move_to).toBeNull();
    // Which wine the bottle went to: the question's here (the reply names none).
    expect(row.recipients.map((r) => [r.label, r.responded, r.moved_at, r.moved_to_wine_id])).toEqual([['owner 1', false, 'm1', oid('9')], ['owner 2', false, null, null]]);
    expect(row.moved_count).toBe(1);
    // Both suggested wines are loaded with the page.
    expect(WineOwnerInquiry.populate.mock.calls[0][1].map((p) => p.path)).toEqual(['wineDefinition', 'moveTo', 'replyMoveTo']);
    expect(tool('list_owner_inquiries').description).toMatch(/moved_at/);
  });

  test('status and wine_id narrow the filter from static literals', async () => {
    queryInquiryPage.mockResolvedValue({ rows: [], total: 0, pendingCount: 0, answeredCount: 0 });

    await tool('list_owner_inquiries').handler({ status: 'decided', wine_id: oid('f') }, SOMM_CTX);
    const filter = queryInquiryPage.mock.calls[0][0];
    expect(filter.status).toEqual({ $in: ['resolved', 'closed'] });
    // MUST be a cast ObjectId, not the client hex string: queryInquiryPage
    // aggregates, and Mongoose does not cast $match values in pipelines — a
    // string filter matches nothing.
    expect(filter.wineDefinition).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(String(filter.wineDefinition)).toBe(oid('f'));

    await tool('list_owner_inquiries').handler({ status: 'answered' }, SOMM_CTX);
    expect(queryInquiryPage.mock.calls[1][0]).toEqual({ status: 'answered' });
  });
});

describe('resolve_owner_inquiry', () => {
  const INQUIRY = oid('e');
  const NOTE = 'Two owners read the back label; the producer line is now correct.';
  const REPLY = 'Thank you — your reading of the back label is what settled this record.';

  test('delegates to the SHARED resolve with via mcp; the envelope says how many owners were replied to', async () => {
    resolveOwnerInquiry.mockResolvedValue({
      ok: true,
      inquiry: { _id: INQUIRY, status: 'resolved', wineDefinition: { name: 'Barolo', producer: 'Pira' } },
      notified: 2,
      replySent: REPLY,
    });

    const res = await tool('resolve_owner_inquiry').handler(
      { inquiry_id: INQUIRY, note: NOTE, owner_reply: REPLY }, SOMM_CTX
    );

    const [args] = resolveOwnerInquiry.mock.calls[0];
    expect(args).toMatchObject({ inquiryId: INQUIRY, userId: ME, note: NOTE, ownerReply: REPLY, via: 'mcp' });

    const { data, summary } = parse(res);
    expect(summary).toMatch(/Pira — Barolo/);
    expect(data.owners_notified).toBe(2);
    expect(data.reply_sent).toBe(REPLY);
    expect(data.acknowledgement_only).toBe(false);
    // Notifications cannot be unsent — the envelope must say so.
    expect(data.note).toMatch(/Not undoable/);
  });

  test('move_to_wine_id goes to the shared resolve; the envelope and the ledger row name the wine', async () => {
    resolveOwnerInquiry.mockResolvedValue({
      ok: true,
      inquiry: { _id: INQUIRY, status: 'resolved', wineDefinition: { name: 'Barolo', producer: 'Pira' } },
      notified: 1,
      replySent: REPLY,
      moveTo: { _id: oid('9'), name: 'Barolo Riserva', producer: 'Pira', type: 'red' },
    });

    const { data } = parse(await tool('resolve_owner_inquiry').handler(
      { inquiry_id: INQUIRY, note: NOTE, owner_reply: REPLY, move_to_wine_id: oid('9') }, SOMM_CTX
    ));

    expect(resolveOwnerInquiry.mock.calls[0][0]).toMatchObject({ inquiryId: INQUIRY, ownerReply: REPLY, moveToWineId: oid('9') });
    expect(data.move_to).toEqual({ wine_id: oid('9'), name: 'Barolo Riserva', producer: 'Pira', type: 'red' });
    const resolve = tool('resolve_owner_inquiry');
    expect(resolve.inputSchema.move_to_wine_id.isOptional()).toBe(true);
    // The question's wine is not carried over: the description says to name it again.
    expect(resolve.description).toMatch(/not carried over/);
  });

  test('an omitted reply is reported as an acknowledgement, not as a reply that was written', async () => {
    resolveOwnerInquiry.mockResolvedValue({
      ok: true,
      inquiry: { _id: INQUIRY, status: 'resolved', wineDefinition: { name: 'Barolo', producer: 'Pira' } },
      notified: 1,
      replySent: null,
    });

    const { data } = parse(await tool('resolve_owner_inquiry').handler({ inquiry_id: INQUIRY, note: NOTE }, SOMM_CTX));
    expect(data.reply_sent).toBeNull();
    expect(data.acknowledgement_only).toBe(true);
  });

  test('nobody answered → the summary says so instead of implying owners were reached', async () => {
    resolveOwnerInquiry.mockResolvedValue({
      ok: true,
      inquiry: { _id: INQUIRY, status: 'resolved', wineDefinition: { name: 'Barolo', producer: 'Pira' } },
      notified: 0,
      replySent: REPLY,
    });

    const { data, summary } = parse(await tool('resolve_owner_inquiry').handler(
      { inquiry_id: INQUIRY, note: NOTE, owner_reply: REPLY }, SOMM_CTX
    ));
    expect(summary).toMatch(/nobody had answered/);
    expect(data.owners_notified).toBe(0);
    expect(data.acknowledgement_only).toBe(false); // no reply was sent at all
  });

  test('service codes map to the MCP taxonomy — taken claim is a conflict, unknown id not_found', async () => {
    resolveOwnerInquiry.mockResolvedValueOnce({ ok: false, code: 'conflict', message: 'Already resolved.' });
    expect(parse(await tool('resolve_owner_inquiry').handler({ inquiry_id: INQUIRY, note: NOTE }, SOMM_CTX)).error.code)
      .toBe('conflict');

    resolveOwnerInquiry.mockResolvedValueOnce({ ok: false, code: 'not_found', message: 'No inquiry.' });
    expect(parse(await tool('resolve_owner_inquiry').handler({ inquiry_id: INQUIRY, note: NOTE }, SOMM_CTX)).error.code)
      .toBe('not_found');

    resolveOwnerInquiry.mockResolvedValueOnce({ ok: false, code: 'invalid_input', message: 'Note too short.' });
    expect(parse(await tool('resolve_owner_inquiry').handler({ inquiry_id: INQUIRY, note: 'x' }, SOMM_CTX)).error.code)
      .toBe('invalid_input');
  });
});
