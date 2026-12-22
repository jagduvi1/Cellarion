/**
 * Owner-inquiry admin surface — create gating + queue + resolve contract.
 *
 * Pins: the create route accepts BOTH somm and admin (it deliberately lives
 * under /api/admin/wines with per-route requireSommOrAdmin, mounted before
 * the admin-gated wines router) and maps the shared service's codes to
 * 201/400/404/409; the admin list runs the expiry sweep, filters only by
 * static-array literals, exposes recipient emails (the ONE surface allowed
 * to) and the pendingCount/answeredCount badge envelope; resolve forwards the
 * curator note and the owner-facing reply as separate fields and maps the
 * service's codes to 400/404/409. Both notification fan-outs (ask and the
 * reply back to owners who answered), the atomic claim and the two-text
 * validation are asserted in ownerInquiryOps.test.js — the exact service this
 * route calls. Mock style follows wineProposals.test.js.
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../../services/ownerInquiryOps', () => ({
  createOwnerInquiry: jest.fn(),
  resolveOwnerInquiry: jest.fn(),
  sweepExpiredInquiries: jest.fn().mockResolvedValue(0),
  queryInquiryPage: jest.fn(),
}));
jest.mock('../../models/WineOwnerInquiry', () => ({
  populate: jest.fn(),
  findOneAndUpdate: jest.fn(),
  exists: jest.fn(),
}));
// Auditing moved into the service with the resolve logic; the mock stays so
// the router's module graph never reaches the real logger.
jest.mock('../../services/audit', () => ({ logAudit: jest.fn() }));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const WineOwnerInquiry = require('../../models/WineOwnerInquiry');
const {
  createOwnerInquiry,
  resolveOwnerInquiry,
  sweepExpiredInquiries,
  queryInquiryPage,
} = require('../../services/ownerInquiryOps');
const adminOwnerInquiriesRouter = require('./ownerInquiries');

const oid = (c) => c.repeat(24);
const ADMIN_ID = oid('1');
const SOMM_ID = oid('2');
const USER_ID = oid('3');
const W1 = oid('a');
const I1 = oid('b');

const tokenFor = (id, roles) => jwt.sign({ id, roles }, 'test-secret');
const TOKENS = {
  admin: tokenFor(ADMIN_ID, ['admin']),
  somm: tokenFor(SOMM_ID, ['somm']),
  user: tokenFor(USER_ID, ['user']),
};

let server, baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  // Same mount order as app.js: the somm-or-admin create router rides the
  // /api/admin/wines prefix; the admin-only queue router its own.
  app.use('/api/admin/wines', adminOwnerInquiriesRouter.wineInquiryRouter);
  app.use('/api/admin/owner-inquiries', adminOwnerInquiriesRouter);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });

beforeEach(() => {
  jest.clearAllMocks();
  sweepExpiredInquiries.mockResolvedValue(0);
  WineOwnerInquiry.populate.mockResolvedValue(undefined); // rows arrive pre-shaped
});

const ask = (wineId, body, who = 'somm') => fetch(`${baseUrl}/api/admin/wines/${wineId}/owner-inquiry`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${TOKENS[who]}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
const list = (qs = '', who = 'admin') => fetch(`${baseUrl}/api/admin/owner-inquiries${qs}`, {
  headers: { Authorization: `Bearer ${TOKENS[who]}` },
});
const resolve = (id, body, who = 'admin') => fetch(`${baseUrl}/api/admin/owner-inquiries/${id}/resolve`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${TOKENS[who]}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const QUESTION = 'What does the label say the producer is?';

describe('POST /api/admin/wines/:id/owner-inquiry (create)', () => {
  const created = () => createOwnerInquiry.mockResolvedValue({
    ok: true,
    inquiry: { _id: I1, status: 'open', question: QUESTION, expiresAt: new Date('2026-10-10') },
    wine: { _id: W1, name: 'Barolo', producer: 'Pira' },
    recipientCount: 4,
    fallbackUsed: false,
  });

  test('somm AND admin can ask (201 with recipient count); the shared service gets via rest + the asker', async () => {
    created();
    let res = await ask(W1, { question: QUESTION }, 'somm');
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.recipientCount).toBe(4);
    expect(data.inquiry.status).toBe('open');
    expect(createOwnerInquiry).toHaveBeenCalledWith(expect.objectContaining({
      wineId: W1, userId: SOMM_ID, via: 'rest', question: QUESTION,
    }));

    created();
    res = await ask(W1, { question: QUESTION }, 'admin');
    expect(res.status).toBe(201);
  });

  test('a wine to move the bottle to goes to the shared service as sent, and the answer names it', async () => {
    createOwnerInquiry.mockResolvedValue({
      ok: true,
      inquiry: { _id: I1, status: 'open', question: QUESTION, expiresAt: new Date('2026-10-10') },
      wine: { _id: W1, name: 'Barolo', producer: 'Pira' },
      moveTo: { _id: oid('9'), name: 'Barolo Riserva', producer: 'Pira', type: 'red' },
      recipientCount: 1,
      fallbackUsed: false,
    });

    const res = await ask(W1, { question: QUESTION, moveToWineId: oid('9') }, 'somm');

    expect(res.status).toBe(201);
    expect((await res.json()).inquiry.moveTo).toEqual({ _id: oid('9'), name: 'Barolo Riserva', producer: 'Pira', type: 'red' });
    expect(createOwnerInquiry.mock.calls[0][0]).toMatchObject({ wineId: W1, moveToWineId: oid('9') });

    // None sent: none invented, and the answer says null.
    created();
    const plain = await ask(W1, { question: QUESTION }, 'somm');
    expect(createOwnerInquiry.mock.calls[1][0].moveToWineId).toBeUndefined();
    expect((await plain.json()).inquiry.moveTo).toBeNull();
  });

  test('plain users are 403ed before the service runs; no token is 401', async () => {
    const res = await ask(W1, { question: QUESTION }, 'user');
    expect(res.status).toBe(403);
    expect(createOwnerInquiry).not.toHaveBeenCalled();

    const bare = await fetch(`${baseUrl}/api/admin/wines/${W1}/owner-inquiry`, { method: 'POST' });
    expect(bare.status).toBe(401);
  });

  test('service codes map to the HTTP contract: 404 no wine, 400 no owners, 409 open exists, 400 bad question', async () => {
    const cases = [
      [{ ok: false, code: 'not_found', message: 'No registry wine with that id.' }, 404],
      [{ ok: false, code: 'no_owners', message: 'No bottle owners found for this wine' }, 400],
      [{ ok: false, code: 'conflict', message: 'An open owner inquiry already exists' }, 409],
      [{ ok: false, code: 'invalid_input', message: 'A question of at least 10 characters' }, 400],
    ];
    for (const [result, status] of cases) {
      createOwnerInquiry.mockResolvedValueOnce(result);
      const res = await ask(W1, { question: QUESTION });
      expect(res.status).toBe(status);
      expect((await res.json()).error).toBe(result.message);
    }
  });

  test('a malformed wine id never reaches the service', async () => {
    const res = await ask('not-an-id', { question: QUESTION });
    expect(res.status).toBe(400);
    expect(createOwnerInquiry).not.toHaveBeenCalled();
  });
});

describe('GET /api/admin/owner-inquiries (list)', () => {
  const ROW = {
    _id: I1, status: 'answered', question: QUESTION, askedVia: 'mcp',
    askedBy: { _id: SOMM_ID, username: 'somm1' },
    wineDefinition: { _id: W1, name: 'Barolo', producer: 'Pira', appellation: 'Barolo', type: 'red' },
    recipients: [
      { user: { _id: oid('4'), username: 'owner1', email: 'owner1@example.com' }, bottle: oid('5'), notifiedAt: '2026-08-01T00:00:00.000Z', response: 'Label says E. Pira e Figli', respondedAt: '2026-08-02T00:00:00.000Z' },
      { user: { _id: oid('6'), username: 'owner2', email: 'owner2@example.com' }, bottle: oid('7'), notifiedAt: '2026-08-01T00:00:00.000Z', response: null, respondedAt: null },
    ],
    resolvedBy: null, resolvedAt: null, resolutionNote: null,
    expiresAt: '2026-10-01T00:00:00.000Z', createdAt: '2026-08-01T00:00:00.000Z',
  };

  test('admin-only: a somm gets 403 here (answers-with-identities are the admin surface)', async () => {
    const res = await list('', 'somm');
    expect(res.status).toBe(403);
    expect(queryInquiryPage).not.toHaveBeenCalled();
  });

  test('runs the expiry sweep, returns the badge envelope, exposes recipient emails and response counts', async () => {
    queryInquiryPage.mockResolvedValue({ rows: [ROW], total: 1, pendingCount: 3, answeredCount: 2 });

    const res = await list('?status=active');
    expect(res.status).toBe(200);
    const data = await res.json();

    expect(sweepExpiredInquiries).toHaveBeenCalledTimes(1);
    expect(data).toMatchObject({ total: 1, page: 1, pages: 1, pendingCount: 3, answeredCount: 2 });
    const row = data.inquiries[0];
    expect(row.recipientCount).toBe(2);
    expect(row.responseCount).toBe(1);
    expect(row.recipients[0].user.email).toBe('owner1@example.com');
    expect(row.recipients[0].response).toBe('Label says E. Pira e Figli');
    expect(row.askedBy.username).toBe('somm1');
    expect(row.askedVia).toBe('mcp');

    // 'active' resolves to the static-array literal $in — never raw input.
    expect(queryInquiryPage.mock.calls[0][0]).toEqual({ status: { $in: ['open', 'answered'] } });
  });

  test('each row names the wines suggested with the question and with the reply, and which owners moved a bottle', async () => {
    const riserva = { _id: oid('9'), name: 'Barolo Riserva', producer: 'Pira', type: 'red' };
    queryInquiryPage.mockResolvedValue({
      rows: [{
        ...ROW,
        moveTo: riserva,
        replyMoveTo: null,
        recipients: [{ ...ROW.recipients[0], movedAt: '2026-08-03T00:00:00.000Z', movedTo: riserva }, ROW.recipients[1]],
      }],
      total: 1, pendingCount: 1, answeredCount: 1,
    });

    const row = (await (await list('?status=active')).json()).inquiries[0];

    expect(row.moveTo).toEqual({ _id: oid('9'), name: 'Barolo Riserva', producer: 'Pira', type: 'red' });
    expect(row.replyMoveTo).toBeNull();
    expect(row.recipients.map((r) => r.movedAt)).toEqual(['2026-08-03T00:00:00.000Z', null]);
    // And to which wine each bottle went.
    expect(row.recipients.map((r) => r.movedTo && r.movedTo.name)).toEqual(['Barolo Riserva', null]);
    expect(row.movedCount).toBe(1);
    const paths = WineOwnerInquiry.populate.mock.calls[0][1].map((p) => p.path);
    expect(paths).toEqual(expect.arrayContaining(['moveTo', 'replyMoveTo', 'recipients.movedTo']));
  });

  test('status filters come from the static arrays; junk input means no filter', async () => {
    queryInquiryPage.mockResolvedValue({ rows: [], total: 0, pendingCount: 0, answeredCount: 0 });

    await list('?status=answered');
    expect(queryInquiryPage.mock.calls[0][0]).toEqual({ status: 'answered' });

    await list('?status=decided');
    expect(queryInquiryPage.mock.calls[1][0]).toEqual({ status: { $in: ['resolved', 'closed'] } });

    await list('?status[$ne]=x');
    expect(queryInquiryPage.mock.calls[2][0]).toEqual({});
  });
});

// The claim, the validation and the owner notification all live in the shared
// service now (so this queue and the MCP tool cannot drift) — what is tested
// HERE is the route's own contract: both texts forwarded unmixed, service
// codes mapped to statuses, admin-only.
describe('POST /api/admin/owner-inquiries/:id/resolve', () => {
  test('forwards the curator note and the owner reply as SEPARATE fields', async () => {
    resolveOwnerInquiry.mockResolvedValue({
      ok: true,
      inquiry: { _id: I1, status: 'resolved' },
      notified: 2,
      replySent: 'Thank you — the back label settled it.',
    });

    const res = await resolve(I1, {
      note: 'Producer corrected to E. Pira e Figli per two owner answers.',
      ownerReply: 'Thank you — the back label settled it.',
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('resolved');
    expect(body.notified).toBe(2);

    const [args] = resolveOwnerInquiry.mock.calls[0];
    expect(args.note).toMatch(/Producer corrected/);
    expect(args.ownerReply).toBe('Thank you — the back label settled it.');
    expect(args.userId).toBe(ADMIN_ID);
    expect(args.via).toBe('rest');
  });

  test('a wine named with the reply goes to the shared service, and the answer names it', async () => {
    resolveOwnerInquiry.mockResolvedValue({
      ok: true, inquiry: { _id: I1, status: 'resolved' }, notified: 1, replySent: 'It is the Riserva.',
      moveTo: { _id: oid('9'), name: 'Barolo Riserva', producer: 'Pira', type: 'red' },
    });

    const res = await resolve(I1, { note: 'Owner read the label: Riserva.', ownerReply: 'It is the Riserva.', moveToWineId: oid('9') });

    expect(res.status).toBe(200);
    expect(resolveOwnerInquiry.mock.calls[0][0]).toMatchObject({ ownerReply: 'It is the Riserva.', moveToWineId: oid('9') });
    expect((await res.json()).moveTo).toEqual({ _id: oid('9'), name: 'Barolo Riserva', producer: 'Pira', type: 'red' });
  });

  test('an omitted owner reply is not invented by the route', async () => {
    resolveOwnerInquiry.mockResolvedValue({
      ok: true, inquiry: { _id: I1, status: 'resolved' }, notified: 0, replySent: null,
    });

    const res = await resolve(I1, { note: 'Nobody answered; closing the loop.' });
    expect(res.status).toBe(200);
    expect(resolveOwnerInquiry.mock.calls[0][0].ownerReply).toBeUndefined();
    expect((await res.json()).notified).toBe(0);
  });

  test('service codes map to statuses: bad note 400, taken claim 409, unknown 404', async () => {
    resolveOwnerInquiry.mockResolvedValueOnce({ ok: false, code: 'invalid_input', message: 'too short' });
    expect((await resolve(I1, { note: 'ok' })).status).toBe(400);

    resolveOwnerInquiry.mockResolvedValueOnce({ ok: false, code: 'conflict', message: 'already resolved' });
    expect((await resolve(I1, { note: 'Second admin, seconds later.' })).status).toBe(409);

    resolveOwnerInquiry.mockResolvedValueOnce({ ok: false, code: 'not_found', message: 'no such inquiry' });
    expect((await resolve(I1, { note: 'Never existed.' })).status).toBe(404);
  });

  test('admin-only: a somm cannot resolve', async () => {
    const res = await resolve(I1, { note: 'A valid note.' }, 'somm');
    expect(res.status).toBe(403);
    expect(resolveOwnerInquiry).not.toHaveBeenCalled();
  });
});
