/**
 * extendAnswerWindows against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * The update compares two fields of one row ($expr) and stores a value worked
 * out from that row (an update pipeline). A mocked model shows the arguments,
 * never which rows match or what ends up stored.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_answer_window`, dropped before and after. Skipped
 * without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'answer-window-'.repeat(4);

jest.mock('./audit', () => ({ ...jest.requireActual('./audit'), logAudit: jest.fn() }));

const mongoose = require('mongoose');
const { ANSWER_WINDOW_MS } = require('../config/ownerInquiries');

jest.setTimeout(60000);

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_answer_window'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/ownerInquiryOps.answerWindow.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('extendAnswerWindows (real MongoDB)', () => {
  let WineOwnerInquiry; let ops;
  const DAY = 24 * 60 * 60 * 1000;
  const oid = () => new mongoose.Types.ObjectId();
  const daysAgo = (n) => new Date(Date.now() - n * DAY);
  const QUESTION = 'What does the label say the producer is?';

  // Raw inserts: the rows carry the dates a shorter answer window left behind.
  const insert = async (row) => {
    const _id = oid();
    await WineOwnerInquiry.collection.insertOne({
      _id, wineDefinition: oid(), askedBy: null, askedVia: 'mcp', question: QUESTION,
      recipients: [{ user: oid(), bottle: oid(), response: null }],
      resolvedBy: null, resolvedAt: null, ownerReply: null,
      updatedAt: row.createdAt, ...row,
    });
    return _id;
  };
  const stored = async (id) => WineOwnerInquiry.collection.findOne({ _id: id });
  const endOf = (createdAt) => new Date(createdAt.getTime() + ANSWER_WINDOW_MS);

  beforeAll(async () => {
    expect(new URL(URI).pathname).toBe('/cellarion_contract_answer_window');
    await mongoose.connect(URI);
    await mongoose.connection.dropDatabase();
    WineOwnerInquiry = require('../models/WineOwnerInquiry');
    await WineOwnerInquiry.syncIndexes();
    ops = require('./ownerInquiryOps');
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  test('waiting inquiries get the whole window from the day they were asked; the rest stay as stored', async () => {
    const asked = { recent: daysAgo(10), older: daysAgo(50), lapsed: daysAgo(70), long: daysAgo(20), done: daysAgo(90) };
    const sixty = (createdAt) => new Date(createdAt.getTime() + 60 * DAY);

    const openShort = await insert({ status: 'open', createdAt: asked.recent, expiresAt: sixty(asked.recent) });
    const answeredShort = await insert({ status: 'answered', createdAt: asked.older, expiresAt: sixty(asked.older) });
    // Its stored end has passed, but no queue read has closed it yet.
    const openLapsed = await insert({ status: 'open', createdAt: asked.lapsed, expiresAt: sixty(asked.lapsed) });
    const openWhole = await insert({ status: 'open', createdAt: asked.recent, expiresAt: endOf(asked.recent) });
    const longer = new Date(asked.long.getTime() + ANSWER_WINDOW_MS + 30 * DAY);
    const openLonger = await insert({ status: 'open', createdAt: asked.long, expiresAt: longer });
    const closedExpired = await insert({
      status: 'closed', createdAt: asked.done, expiresAt: sixty(asked.done),
      resolvedAt: daysAgo(30), resolutionNote: 'Closed automatically.',
    });
    const resolved = await insert({
      status: 'resolved', createdAt: asked.done, expiresAt: sixty(asked.done),
      resolvedAt: daysAgo(40), resolvedBy: oid(), resolutionNote: 'Producer corrected.',
    });

    expect(await ops.extendAnswerWindows()).toBe(3);

    expect((await stored(openShort)).expiresAt).toEqual(endOf(asked.recent));
    expect((await stored(answeredShort)).expiresAt).toEqual(endOf(asked.older));
    expect((await stored(openLapsed)).expiresAt).toEqual(endOf(asked.lapsed));
    expect((await stored(openWhole)).expiresAt).toEqual(endOf(asked.recent));
    expect((await stored(openLonger)).expiresAt).toEqual(longer);

    const closedRow = await stored(closedExpired);
    expect(closedRow.status).toBe('closed');
    expect(closedRow.expiresAt).toEqual(sixty(asked.done));
    expect(closedRow.resolvedAt).toBeInstanceOf(Date);
    expect((await stored(resolved)).expiresAt).toEqual(sixty(asked.done));

    // The asked day is what the window is counted from: it must not move.
    expect((await stored(openShort)).createdAt).toEqual(asked.recent);

    // The sweep that follows closes none of them.
    expect(await ops.sweepExpiredInquiries()).toBe(0);
    for (const id of [openShort, openLapsed, openWhole, openLonger]) {
      expect((await stored(id)).status).toBe('open');
    }

    expect(await ops.extendAnswerWindows()).toBe(0);
  });

  test('a question asked under the current window is left alone on every later boot', async () => {
    // Built by the model, as ask_bottle_owner does: its end is set before
    // Mongoose stamps createdAt, so it is a few milliseconds short of asked + window.
    const fresh = [];
    for (let i = 0; i < 25; i += 1) {
      fresh.push(await WineOwnerInquiry.create({
        wineDefinition: oid(), askedBy: null, askedVia: 'mcp', question: QUESTION,
        recipients: [{ user: oid(), bottle: oid() }],
      }));
    }
    // Raw too: the same few milliseconds, stated outright.
    const asked = daysAgo(1);
    const bornShort = await insert({ status: 'open', createdAt: asked, expiresAt: new Date(endOf(asked).getTime() - 4) });

    expect(await ops.extendAnswerWindows()).toBe(0);
    expect((await stored(bornShort)).expiresAt).toEqual(new Date(endOf(asked).getTime() - 4));
    for (const doc of fresh) expect((await stored(doc._id)).expiresAt).toEqual(doc.expiresAt);
  });
});
