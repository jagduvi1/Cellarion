/**
 * "Move to" on REAL documents in a REAL MongoDB: the wine a curator names
 * with a question, with its reply and with a correction that was not applied
 * (services/moveTarget, services/ownerInquiryOps, services/wineProposalOps,
 * services/wineProposalDecisionOps).
 *
 * WHY THIS TEST EXISTS:
 * What a member is shown rests on populates, and the record that an owner
 * made the move rests on a positional update that must hit that owner's entry
 * and nobody else's, inside an array of up to twenty. A mocked model returns
 * whatever the test says: it cannot show a populate that was not asked for, a
 * positional write that lands on the first recipient, or a merge that leaves a
 * suggestion pointing at a wine that is gone.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_moveto`, dropped before and after. Skipped without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'move-target-suite-'.repeat(4);

// What asking, replying and deciding set off beyond the rows themselves: none
// of it is under test, and none of it may reach a network.
jest.mock('meilisearch', () => ({ Meilisearch: class { index() { return {}; } } }));
jest.mock('./search', () => ({ indexWine: jest.fn() }));
jest.mock('./indexNow', () => ({ submitUrls: jest.fn() }));
jest.mock('./embeddingJob', () => ({ reembedActiveVintages: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./enrichmentJob', () => ({ profileInputsSnapshot: jest.fn(() => 'same'), reenrichAfterRecordEdit: jest.fn() }));
jest.mock('./notifications', () => ({
  createNotification: jest.fn().mockResolvedValue(undefined),
  createNotifications: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./ownerInquiryEmail', () => ({ emailInquiryRecipients: jest.fn().mockResolvedValue({ emailed: 0 }) }));
jest.mock('./audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() } }));

const mongoose = require('mongoose');
const WineDefinition = require('../models/WineDefinition');
const WineOwnerInquiry = require('../models/WineOwnerInquiry');
const WineCorrectionProposal = require('../models/WineCorrectionProposal');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const User = require('../models/User');
const { createNotification } = require('./notifications');
const { findMoveTarget, moveTargetsFollowMerge, moveTargetsForgetWine } = require('./moveTarget');
const {
  createOwnerInquiry, resolveOwnerInquiry, respondToOwnerInquiry, listInquiriesForRecipient, inquiryForRecipient,
  openQuestionForRecipient, noteBottleMoved,
} = require('./ownerInquiryOps');
const { listMineForWine } = require('./wineProposalOps');
const { rejectProposal } = require('./wineProposalDecisionOps');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_moveto'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) console.warn('services/moveTarget.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

const oid = () => new mongoose.Types.ObjectId();
const QUESTION = 'Is your bottle the Riserva? Its label says so under the vintage.';
const NOTE = 'Owners read their labels.';

describeWithMongo('the wine a curator suggests a bottle belongs to (real MongoDB)', () => {
  const COUNTRY = oid();
  let curator;

  const wine = (name, fields = {}) => new WineDefinition({
    name, producer: 'Pira', type: 'red', country: COUNTRY, createdBy: oid(), normalizedKey: `raw:${oid()}`, ...fields,
  }).save();
  // An owner: an account, a cellar and one bottle of the wine on a shelf.
  const owner = async (wineId) => {
    const user = oid(); const cellar = oid(); const bottle = oid();
    await User.collection.insertOne({ _id: user, username: `owner-${user}`, email: `${user}@example.test`, roles: ['user'] });
    await Cellar.collection.insertOne({ _id: cellar, user, name: 'Home', members: [], deletedAt: null });
    await Bottle.collection.insertOne({ _id: bottle, user, cellar, wineDefinition: wineId, vintage: '2019', status: 'active', createdAt: new Date() });
    return { user, cellar, bottle };
  };
  const ask = (wineId, moveToWineId) => createOwnerInquiry({ wineId: String(wineId), userId: curator, question: QUESTION, moveToWineId });
  const asRecipient = async (userId, inquiryId) => (await listInquiriesForRecipient(String(userId))).find((i) => String(i._id) === String(inquiryId));
  const storedInquiry = (id) => WineOwnerInquiry.findById(id).lean();
  const lite = (w) => ({ _id: w._id, name: w.name, producer: 'Pira', type: 'red' });

  beforeAll(async () => {
    await mongoose.connect(URI);
    if (!mongoose.connection.db.databaseName.startsWith('cellarion_contract')) throw new Error('refusing to use a database not named cellarion_contract*');
    await mongoose.connection.db.dropDatabase();
    await WineOwnerInquiry.syncIndexes();
    await WineCorrectionProposal.syncIndexes();
    curator = String(oid());
  }, 60000);

  afterAll(async () => {
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  }, 60000);

  test('only a wine every member can see may be named: not the wine itself, one waiting for its identity, a draft or a missing one', async () => {
    const normale = await wine('Barolo');
    const riserva = await wine('Barolo Riserva');
    // Waiting for its identity: the label gave no producer (a wine whose
    // identity is complete stops waiting when it is saved).
    const waiting = await wine('Unread label', { pendingIdentity: true, producer: undefined });
    const draft = await wine('My own draft', { pendingIdentity: true, draft: true });
    expect([waiting.pendingIdentity, draft.pendingIdentity, draft.draft]).toEqual([true, true, true]);

    expect(await findMoveTarget(normale._id, String(riserva._id))).toEqual({ ok: true, wine: lite(riserva) });
    // Its own id, also in upper case: an id is valid either way and loads the same wine.
    for (const own of [String(normale._id), String(normale._id).toUpperCase()]) {
      expect(await findMoveTarget(normale._id, own)).toMatchObject({ ok: false, code: 'invalid_input' });
    }
    const notWine = await wine('Brut IPA', { nonWine: true });
    const seeded = await wine('Seeded record', { canary: true });
    for (const hidden of [waiting, draft, notWine, seeded, { _id: oid() }]) {
      expect(await findMoveTarget(normale._id, String(hidden._id))).toMatchObject({ ok: false, code: 'not_found' });
    }
    // A question that names such a wine asks nobody.
    await owner(normale._id);
    expect(await ask(normale._id, String(waiting._id))).toMatchObject({ ok: false, code: 'not_found' });
    expect(await WineOwnerInquiry.countDocuments({ wineDefinition: normale._id })).toBe(0);
  });

  test('a question that names a wine shows it to each owner, on the list, on the question and on the bottle', async () => {
    const normale = await wine('Barolo');
    const riserva = await wine('Barolo Riserva');
    const anna = await owner(normale._id);

    const res = await ask(normale._id, String(riserva._id));
    expect(res).toMatchObject({ ok: true, recipientCount: 1, moveTo: lite(riserva) });
    expect(String((await storedInquiry(res.inquiry._id)).moveTo)).toBe(String(riserva._id));

    expect((await asRecipient(anna.user, res.inquiry._id)).moveTo).toEqual(lite(riserva));
    const one = await inquiryForRecipient(String(anna.user), String(res.inquiry._id));
    expect(one.inquiry.moveTo).toEqual(lite(riserva));
    expect(one.inquiry.link).toBe(`/cellars/${anna.cellar}/bottles/${anna.bottle}`);
    expect((await openQuestionForRecipient(String(anna.user), normale._id)).moveTo).toEqual(lite(riserva));

    // A question without one shows none.
    const other = await wine('Barbera');
    await owner(other._id);
    const plain = await ask(other._id);
    expect((await storedInquiry(plain.inquiry._id)).moveTo).toBeNull();
  });

  test('a bottle moved to the suggested wine stamps its owner, and nobody else of the up to twenty; moved back, the stamp goes', async () => {
    const normale = await wine('Barolo');
    const riserva = await wine('Barolo Riserva');
    const owners = [];
    for (let i = 0; i < 4; i++) owners.push(await owner(normale._id));
    const { inquiry } = await ask(normale._id, String(riserva._id));
    // The third of four moves the bottle: not the first entry of the array.
    const mover = owners[2];
    const at = new Date('2026-12-22T10:00:00Z');

    await noteBottleMoved({ ownerId: mover.user, fromWineId: normale._id, toWineId: riserva._id, now: at });

    const stamps = (await storedInquiry(inquiry._id)).recipients.map((r) => [String(r.user), r.movedAt, r.movedTo && String(r.movedTo)]);
    expect(stamps.filter(([, movedAt]) => movedAt)).toEqual([[String(mover.user), at, String(riserva._id)]]);
    expect(stamps.filter(([, , movedTo]) => movedTo)).toHaveLength(1);
    expect((await asRecipient(mover.user, inquiry._id)).movedAt).toEqual(at);
    expect((await asRecipient(owners[0].user, inquiry._id)).movedAt).toBeNull();

    // A move to some other wine says nothing about this question.
    const elsewhere = await wine('Dolcetto');
    await noteBottleMoved({ ownerId: owners[0].user, fromWineId: normale._id, toWineId: elsewhere._id });
    expect((await asRecipient(owners[0].user, inquiry._id)).movedAt).toBeNull();

    // Another bottle of theirs going the same way: the day of the last one.
    const later = new Date('2026-12-23T10:00:00Z');
    await noteBottleMoved({ ownerId: mover.user, fromWineId: normale._id, toWineId: riserva._id, now: later });
    expect((await asRecipient(mover.user, inquiry._id)).movedAt).toEqual(later);
    // A bottle coming back clears the entry, the day and the wine.
    await noteBottleMoved({ ownerId: mover.user, fromWineId: riserva._id, toWineId: normale._id });
    expect((await storedInquiry(inquiry._id)).recipients.every((r) => !r.movedAt && !r.movedTo)).toBe(true);
  });

  test('the reply carries its own wine: an owner who answered sees the reply\'s, and none when the reply names none', async () => {
    const normale = await wine('Barolo');
    const riserva = await wine('Barolo Riserva');
    const cannubi = await wine('Barolo Cannubi');
    const anna = await owner(normale._id);
    const first = await ask(normale._id, String(riserva._id));
    // She moves the bottle to the wine the question named, then answers.
    await noteBottleMoved({ ownerId: anna.user, fromWineId: normale._id, toWineId: riserva._id });
    await respondToOwnerInquiry({ inquiryId: String(first.inquiry._id), userId: String(anna.user), response: 'It says Cannubi.' });
    expect((await asRecipient(anna.user, first.inquiry._id))).toMatchObject({ status: 'answered', moveTo: lite(riserva), movedAt: expect.any(Date) });

    const settled = await resolveOwnerInquiry({
      inquiryId: String(first.inquiry._id), userId: curator, note: NOTE, ownerReply: 'Then your bottle is the Cannubi.', moveToWineId: String(cannubi._id),
    });
    expect(settled).toMatchObject({ ok: true, notified: 1, moveTo: lite(cannubi) });
    const row = await storedInquiry(first.inquiry._id);
    expect([String(row.moveTo), String(row.replyMoveTo)]).toEqual([String(riserva._id), String(cannubi._id)]);
    // The reply names another wine: her bottle is on the Riserva, so the reply
    // is not shown as followed, and the curator sees which wine it went to.
    expect((await asRecipient(anna.user, first.inquiry._id))).toMatchObject({ status: 'resolved', curatorReply: 'Then your bottle is the Cannubi.', moveTo: lite(cannubi), movedAt: null });
    expect(String((await storedInquiry(first.inquiry._id)).recipients[0].movedTo)).toBe(String(riserva._id));
    // She moves it on, from the Riserva to the Cannubi: the stamp goes along.
    await noteBottleMoved({ ownerId: anna.user, fromWineId: riserva._id, toWineId: cannubi._id });
    expect((await asRecipient(anna.user, first.inquiry._id)).movedAt).toBeInstanceOf(Date);
    expect(String((await storedInquiry(first.inquiry._id)).recipients[0].movedTo)).toBe(String(cannubi._id));

    // A reply that says the record is right: the question's wine is not shown under it.
    const second = await wine('Barbaresco');
    const bea = await owner(second._id);
    const asked = await ask(second._id, String(riserva._id));
    await respondToOwnerInquiry({ inquiryId: String(asked.inquiry._id), userId: String(bea.user), response: 'No, it says Barbaresco.' });
    await resolveOwnerInquiry({ inquiryId: String(asked.inquiry._id), userId: curator, note: NOTE, ownerReply: 'Thank you, the record is right.' });
    expect((await asRecipient(bea.user, asked.inquiry._id))).toMatchObject({ status: 'resolved', moveTo: null });
    expect((await storedInquiry(asked.inquiry._id)).replyMoveTo).toBeNull();

    // Without an owner reply, or with the inquiry's own wine, nothing is resolved.
    const third = await wine('Nebbiolo');
    await owner(third._id);
    const open = await ask(third._id);
    expect(await resolveOwnerInquiry({ inquiryId: String(open.inquiry._id), userId: curator, note: NOTE, moveToWineId: String(riserva._id) })).toMatchObject({ ok: false, code: 'invalid_input' });
    expect(await resolveOwnerInquiry({ inquiryId: String(open.inquiry._id), userId: curator, note: NOTE, ownerReply: 'It is this one.', moveToWineId: String(third._id) })).toMatchObject({ ok: false, code: 'invalid_input' });
    expect((await storedInquiry(open.inquiry._id)).status).toBe('open');
  });

  test('a suggested wine that later stops being one every member can see is no longer shown', async () => {
    const normale = await wine('Barolo');
    const riserva = await wine('Barolo Riserva');
    const anna = await owner(normale._id);
    const { inquiry } = await ask(normale._id, String(riserva._id));
    await WineDefinition.updateOne({ _id: riserva._id }, { $set: { pendingIdentity: true } });
    expect((await asRecipient(anna.user, inquiry._id)).moveTo).toBeNull();
  });

  test('a merge: a suggestion follows the wine it names, and one that would name the row\'s own wine goes', async () => {
    const normale = await wine('Barolo');
    const twin = await wine('Barolo Riserva (twin)');
    const keeper = await wine('Barolo Riserva');
    const anna = await owner(normale._id);
    const { inquiry } = await ask(normale._id, String(twin._id));
    const proposal = await WineCorrectionProposal.create({
      kind: 'field_correction', wineDefinition: normale._id, proposer: anna.user, via: 'ui', proposedFields: { name: 'Barolo Riserva' },
      reason: 'My label says Riserva.', status: 'rejected', rejectReason: 'Your bottle is the Riserva.', moveBottleTo: twin._id,
    });

    // Another owner already moved a bottle to the twin.
    const bea = await owner(normale._id);
    await WineOwnerInquiry.updateOne({ _id: inquiry._id }, { $push: { recipients: { user: bea.user, bottle: bea.bottle } } });
    await noteBottleMoved({ ownerId: bea.user, fromWineId: normale._id, toWineId: twin._id });
    // A decided row about another wine, with a reply that names the keeper:
    // that wine is merged into the keeper further down.
    const old = await wine('Barolo Riserva (old record)');
    const decided = await WineOwnerInquiry.create({
      wineDefinition: old._id, askedBy: curator, question: QUESTION, status: 'resolved', resolvedAt: new Date(), resolutionNote: NOTE,
      ownerReply: 'It is the Riserva.', replyMoveTo: keeper._id, recipients: [{ user: anna.user, bottle: anna.bottle, response: 'Riserva.' }],
    });

    // The suggested twin is merged into the keeper.
    await moveTargetsFollowMerge(twin._id, keeper._id);
    expect(String((await storedInquiry(inquiry._id)).moveTo)).toBe(String(keeper._id));
    // Where the other owner's bottle went follows too, and only her entry has one.
    expect((await storedInquiry(inquiry._id)).recipients.map((r) => r.movedTo && String(r.movedTo))).toEqual([null, String(keeper._id)]);
    expect((await asRecipient(bea.user, inquiry._id)).movedAt).toBeInstanceOf(Date);

    // The old record is merged into the keeper. The decided row keeps the old
    // record as its wine, and must not go on telling her to move a bottle the
    // merge has put there.
    await moveTargetsFollowMerge(old._id, keeper._id);
    expect((await storedInquiry(decided._id)).replyMoveTo).toBeNull();
    expect(String((await WineCorrectionProposal.findById(proposal._id).lean()).moveBottleTo)).toBe(String(keeper._id));
    expect((await asRecipient(anna.user, inquiry._id)).moveTo).toEqual(lite(keeper));

    // Then the asked wine itself is merged into the keeper: the inquiry has
    // followed the bottles there, and has nothing left to suggest.
    await WineOwnerInquiry.updateOne({ _id: inquiry._id }, { $set: { wineDefinition: keeper._id } });
    await WineCorrectionProposal.updateOne({ _id: proposal._id }, { $set: { wineDefinition: keeper._id } });
    await moveTargetsFollowMerge(normale._id, keeper._id);
    expect((await storedInquiry(inquiry._id)).moveTo).toBeNull();
    expect((await WineCorrectionProposal.findById(proposal._id).lean()).moveBottleTo).toBeNull();
  });

  test('a delete: nothing goes on suggesting the wine that is gone', async () => {
    const normale = await wine('Barolo');
    const riserva = await wine('Barolo Riserva');
    const kept = await wine('Barolo Cannubi');
    const anna = await owner(normale._id);
    const { inquiry } = await ask(normale._id, String(riserva._id));
    const other = await wine('Barbera');
    await owner(other._id);
    const untouched = await ask(other._id, String(kept._id));

    await noteBottleMoved({ ownerId: anna.user, fromWineId: normale._id, toWineId: riserva._id });
    await moveTargetsForgetWine(riserva._id);

    expect((await storedInquiry(inquiry._id)).moveTo).toBeNull();
    // The day she moved her bottle stays; the wine that is gone is not named.
    expect((await storedInquiry(inquiry._id)).recipients[0]).toMatchObject({ movedAt: expect.any(Date), movedTo: null });
    expect((await asRecipient(anna.user, inquiry._id)).moveTo).toBeNull();
    expect(String((await storedInquiry(untouched.inquiry._id)).moveTo)).toBe(String(kept._id));
  });

  test('a correction that was not applied can name the wine, and the member\'s own list of corrections shows it', async () => {
    const white = await wine('Barolo Bianco', { type: 'white' });
    const red = await wine('Barolo Rosso');
    const anna = await owner(white._id);
    const admin = { user: { id: String(oid()), roles: ['admin'] }, headers: {} };
    const file = () => WineCorrectionProposal.create({
      kind: 'field_correction', wineDefinition: white._id, proposer: anna.user, via: 'ui', proposedFields: { type: 'red' }, reason: 'My bottle is a red wine.',
    });

    const first = await file();
    const refused = await rejectProposal(first._id, 'This record is the white; your bottle is the red.', admin, { moveToWineId: String(red._id) });
    expect(refused).toMatchObject({ status: 200, body: { status: 'rejected', moveBottleTo: { name: 'Barolo Rosso' } } });
    // The notification is sent after the answer: wait for THIS member's.
    const sent = () => createNotification.mock.calls.find((call) => String(call[0]) === String(anna.user));
    for (let i = 0; i < 100 && !sent(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    // It names the wine and opens the bottle they still have.
    const [to, , , message, link] = sent();
    expect(String(to)).toBe(String(anna.user));
    expect(message).toContain('The curators think your bottle is Pira — Barolo Rosso.');
    expect(link).toBe(`/cellars/${anna.cellar}/bottles/${anna.bottle}`);

    let mine = (await listMineForWine(String(anna.user), String(white._id))).proposals;
    expect(mine[0]).toMatchObject({ status: 'rejected', moveTo: lite(red) });
    expect(mine[0]).not.toHaveProperty('moveBottleTo');

    // The wine itself, or one not there, decides nothing.
    const second = await file();
    expect((await rejectProposal(second._id, 'Same reason again.', admin, { moveToWineId: String(white._id) })).status).toBe(400);
    expect((await rejectProposal(second._id, 'Same reason again.', admin, { moveToWineId: String(oid()) })).status).toBe(404);
    expect((await WineCorrectionProposal.findById(second._id).lean()).status).toBe('pending');
    // Rejected without one: none shown.
    expect((await rejectProposal(second._id, 'No source was given.', admin)).status).toBe(200);
    mine = (await listMineForWine(String(anna.user), String(white._id))).proposals;
    expect(mine.map((p) => [p.status, p.moveTo && p.moveTo.name])).toEqual([['rejected', null], ['rejected', 'Barolo Rosso']]);
  });
});
