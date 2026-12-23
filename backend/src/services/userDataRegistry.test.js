/**
 * Guards the GDPR user-data registry against silent drift.
 *
 * The key test enumerates every model file and fails if any model that
 * references User is neither registered (purge/export) nor explicitly excluded
 * with a reason — so adding a new user-linked model can't slip through without
 * a conscious decision about erasure + portability.
 */
// services/search.js eagerly requires the ESM-only `meilisearch` package,
// which Jest can't parse — mock it (same pattern as cellarImport.test.js).
jest.mock('./search', () => ({
  indexDiscussion: jest.fn(),
}));

const fs = require('fs');
const path = require('path');
const { REGISTRY, EXCLUDED, registeredModelNames } = require('./userDataRegistry');
const DiscussionReply = require('../models/DiscussionReply');
const AuditLog = require('../models/AuditLog');

describe('userDataRegistry', () => {
  const modelsDir = path.join(__dirname, '..', 'models');
  const modelFiles = fs.readdirSync(modelsDir)
    .filter(f => f.endsWith('.js') && !f.endsWith('.test.js'));

  test('every model with a ref:User is registered or explicitly excluded', () => {
    const covered = new Set([...registeredModelNames(), ...Object.keys(EXCLUDED)]);
    const missing = [];
    for (const file of modelFiles) {
      const name = file.replace(/\.js$/, '');
      const src = fs.readFileSync(path.join(modelsDir, file), 'utf8');
      const hasUserRef = /ref:\s*['"]User['"]/.test(src);
      if (hasUserRef && !covered.has(name)) missing.push(name);
    }
    // If this fails: add the model to REGISTRY (with purge + export) or to
    // EXCLUDED (with a reason) in services/userDataRegistry.js.
    expect(missing).toEqual([]);
  });

  test('no model is both registered and excluded', () => {
    const excludedNames = Object.keys(EXCLUDED);
    const overlap = registeredModelNames().filter(n => excludedNames.includes(n));
    expect(overlap).toEqual([]);
  });

  test('every registry entry has a model and either a handler or a documented note', () => {
    for (const e of REGISTRY) {
      expect(e.model && e.model.modelName).toBeTruthy();
      const hasHandler = !!e.purge || !!e.exportFragment;
      expect(hasHandler || !!e.note).toBe(true);
    }
  });

  test('every EXCLUDED entry has a non-empty reason', () => {
    for (const [name, reason] of Object.entries(EXCLUDED)) {
      expect(typeof reason).toBe('string');
      expect(reason.length).toBeGreaterThan(0);
      expect(name.length).toBeGreaterThan(0);
    }
  });

  test('AuditLog is handled and anonymises the actor (incl. ipAddress field path)', () => {
    const audit = REGISTRY.find(e => e.model.modelName === 'AuditLog');
    expect(audit).toBeTruthy();
    expect(audit.userFields).toContain('actor.userId');
    expect(typeof audit.purge).toBe('function');
  });

  test('registry model names are unique', () => {
    const names = registeredModelNames();
    expect(new Set(names).size).toBe(names.length);
  });

  // L-15: cellar-sharing audit events embed the invitee's email in the
  // free-form detail — the erasure scrub must blank those too.
  test('AuditLog purge scrubs detail.sharedWith and detail.invitedEmail (L-15)', async () => {
    const audit = REGISTRY.find(e => e.model.modelName === 'AuditLog');
    const updateSpy = jest.spyOn(AuditLog, 'updateMany').mockResolvedValue({});

    try {
      await audit.purge({ userId: 'u1', deletedUserId: 'del1' });
      expect(updateSpy).toHaveBeenCalledWith(
        { 'actor.userId': 'u1' },
        expect.objectContaining({
          $set: { 'actor.userId': null, 'actor.ipAddress': null },
          $unset: expect.objectContaining({
            'detail.email': '',
            'detail.username': '',
            'detail.sharedWith': '',
            'detail.invitedEmail': '',
            // The API token the row was made with: it would link the anonymised rows.
            'actor.tokenId': '',
            // A rate-limit row repeats the member's own id in its detail.
            'detail.userId': '',
          }),
        })
      );
    } finally {
      updateSpy.mockRestore();
    }
  });

  // Sign-up, e-mail verification and sign-in rows have NO actor (nobody is
  // signed in yet): the account is the resource, and the detail carries its
  // username and e-mail. The actor-scoped scrub never reached them, so a
  // deleted account's name, address and IP stayed in the log.
  test('AuditLog purge also scrubs the rows ABOUT the account (sign-up, sign-in)', async () => {
    const audit = REGISTRY.find(e => e.model.modelName === 'AuditLog');
    const updateSpy = jest.spyOn(AuditLog, 'updateMany').mockResolvedValue({});

    try {
      await audit.purge({ userId: 'u1', deletedUserId: 'del1' });
      const about = updateSpy.mock.calls.find(([filter]) => filter['resource.id'] === 'u1');
      expect(about[0]).toEqual({ 'resource.type': 'user', 'resource.id': 'u1' });
      const [setStage, unsetStage] = about[1];
      expect(setStage.$set['resource.id']).toBeNull();
      // The IP and browser go only where nobody was signed in: an admin's or
      // another member's action on the account keeps whoever acted.
      expect(setStage.$set['actor.ipAddress'].$cond[1]).toBeNull();
      expect(setStage.$set['actor.ipAddress'].$cond[2]).toBe('$actor.ipAddress');
      expect(setStage.$set.userAgent.$cond[1]).toBe('$$REMOVE');
      expect(unsetStage).toEqual({ $unset: ['detail.email', 'detail.username'] });

      // Once more after the batch: a sign-in logged while it ran.
      updateSpy.mockClear();
      await audit.postPurge({ userId: 'u1' });
      expect(updateSpy).toHaveBeenCalledWith({ 'resource.type': 'user', 'resource.id': 'u1' }, expect.any(Array), { updatePipeline: true });
    } finally {
      updateSpy.mockRestore();
    }
  });

  test('the export carries the rows about the account written before sign-in', async () => {
    const audit = REGISTRY.find(e => e.model.modelName === 'AuditLog');
    const chain = { sort: () => chain, limit: () => chain, lean: async () => [] };
    const findSpy = jest.spyOn(AuditLog, 'find').mockReturnValue(chain);
    try {
      await audit.exportFragment({ userId: 'u1', truncated: {} });
      expect(findSpy).toHaveBeenCalledWith({ $or: [
        { 'actor.userId': 'u1' },
        { 'resource.type': 'user', 'resource.id': 'u1', 'actor.userId': null },
      ] });
    } finally {
      findSpy.mockRestore();
    }
  });

  test('the rows about an account are found by an index (erasure runs hourly)', () => {
    const indexes = AuditLog.schema.indexes();
    const about = indexes.find(([keys]) => keys['resource.id'] === 1);
    expect(about).toBeTruthy();
    expect(about[1].partialFilterExpression).toEqual({ 'resource.type': 'user' });
  });
});

// L-17: a deleted user's display name must not survive erasure inside OTHER
// users' reply quotes. The purge scrubs quote.authorName by quote.authorId,
// and resolves legacy quotes (no authorId) through quote.replyId → the user's
// own reply ids.
describe('DiscussionReply purge — quote.authorName erasure (L-17)', () => {
  const entry = REGISTRY.find(e => e.model.modelName === 'DiscussionReply');
  const ctx = { userId: 'u1', deletedUserId: 'del1' };

  let distinctSpy;
  let updateSpy;

  beforeEach(() => {
    distinctSpy = jest.spyOn(DiscussionReply, 'distinct').mockResolvedValue(['r1', 'r2']);
    updateSpy = jest.spyOn(DiscussionReply, 'updateMany').mockResolvedValue({});
  });

  afterEach(() => {
    distinctSpy.mockRestore();
    updateSpy.mockRestore();
  });

  test('registers quote.authorId as a user field', () => {
    expect(entry.userFields).toContain('quote.authorId');
  });

  test('re-points own replies AND anonymises quotes of the departing user', async () => {
    await entry.purge(ctx);

    // Own reply ids are collected BEFORE the author re-point (legacy quotes
    // are resolvable only while author still equals the departing user).
    expect(distinctSpy).toHaveBeenCalledWith('_id', { author: 'u1' });

    const calls = updateSpy.mock.calls;
    // 1) own replies re-pointed to the [deleted] sentinel
    expect(calls).toContainEqual([
      { author: 'u1' },
      { $set: { author: 'del1', deletedBody: null } },
    ]);
    // 2) quotes carrying the user's id: name scrubbed, id re-pointed
    expect(calls).toContainEqual([
      { 'quote.authorId': 'u1' },
      { $set: { 'quote.authorName': '[deleted]', 'quote.authorId': 'del1' } },
    ]);
    // 3) legacy quotes (no authorId) resolved via the user's own reply ids
    expect(calls).toContainEqual([
      { 'quote.authorId': null, 'quote.replyId': { $in: ['r1', 'r2'] } },
      { $set: { 'quote.authorName': '[deleted]' } },
    ]);
  });
});

describe('ReviewVote purge — reconciles Review.likesCount (grand-audit M11)', () => {
  const ReviewVote = require('../models/ReviewVote');
  const Review = require('../models/Review');
  const entry = REGISTRY.find(e => e.model.modelName === 'ReviewVote');
  const ctx = { userId: 'u1', deletedUserId: 'del1' };

  test('decrements likesCount per liked review BEFORE deleting the votes', async () => {
    const findSpy = jest.spyOn(ReviewVote, 'find').mockReturnValue({
      select: () => ({ lean: () => Promise.resolve([{ review: 'rev1' }, { review: 'rev1' }, { review: 'rev2' }]) }),
    });
    const bulkSpy = jest.spyOn(Review, 'bulkWrite').mockResolvedValue({});
    const clampSpy = jest.spyOn(Review, 'updateMany').mockResolvedValue({});
    const delSpy = jest.spyOn(ReviewVote, 'deleteMany').mockResolvedValue({});

    await entry.purge(ctx);

    // rev1 had two of the user's likes → -2; rev2 → -1. Guarded by likesCount>=n.
    const ops = bulkSpy.mock.calls[0][0];
    expect(ops).toContainEqual({ updateOne: { filter: { _id: 'rev1', likesCount: { $gte: 2 } }, update: { $inc: { likesCount: -2 } } } });
    expect(ops).toContainEqual({ updateOne: { filter: { _id: 'rev2', likesCount: { $gte: 1 } }, update: { $inc: { likesCount: -1 } } } });
    expect(delSpy).toHaveBeenCalledWith({ user: 'u1' });

    findSpy.mockRestore(); bulkSpy.mockRestore(); clampSpy.mockRestore(); delSpy.mockRestore();
  });

  test('registers recipientEmail on the Recommendation entry (M10)', () => {
    const rec = REGISTRY.find(e => e.model.modelName === 'Recommendation');
    expect(rec.userFields).toContain('recipientEmail');
  });
});

// Owner inquiries are multi-party: one curator question, up to 20 recipient
// owners with answers. Erasure must be surgical — pull ONLY the departing
// user's recipient entry (their answer goes with it), keep the question for
// the others, close the inquiry when nobody is left, and null the asker ref
// (the schema is nullable for exactly this). Export covers both sides.
describe('WineOwnerInquiry — recipient-entry erasure + asker nulling', () => {
  const WineOwnerInquiry = require('../models/WineOwnerInquiry');
  const entry = REGISTRY.find(e => e.model.modelName === 'WineOwnerInquiry');
  const ctx = { userId: 'u1', deletedUserId: 'del1' };

  test('is registered with all three user link fields', () => {
    expect(entry).toBeTruthy();
    expect(entry.userFields).toEqual(expect.arrayContaining(['askedBy', 'recipients.user', 'resolvedBy']));
  });

  test('purge pulls the user\'s recipient entry (answer included), NULLS askedBy, clears resolvedBy', async () => {
    const updateSpy = jest.spyOn(WineOwnerInquiry, 'updateMany').mockResolvedValue({});
    try {
      await Promise.all(entry.purge(ctx));
      const calls = updateSpy.mock.calls;
      // (a) their recipient entry — and with it their answer — leaves the doc
      expect(calls).toContainEqual([
        { 'recipients.user': 'u1' },
        { $pull: { recipients: { user: 'u1' } } },
      ]);
      // (b) inquiries they asked keep the question, anonymous
      expect(calls).toContainEqual([
        { askedBy: 'u1' },
        { $set: { askedBy: null } },
      ]);
      // (c) their admin ref off OTHER users' resolved inquiries
      expect(calls).toContainEqual([
        { resolvedBy: 'u1' },
        { $unset: { resolvedBy: '' } },
      ]);
    } finally {
      updateSpy.mockRestore();
    }
  });

  test('postPurge closes ACTIVE inquiries left with no recipients (nobody can answer any more)', async () => {
    const updateSpy = jest.spyOn(WineOwnerInquiry, 'updateMany').mockResolvedValue({});
    try {
      await entry.postPurge(ctx);
      const [filter, update] = updateSpy.mock.calls[0];
      expect(filter).toEqual({ recipients: { $size: 0 }, status: { $in: ['open', 'answered'] } });
      expect(update.$set.status).toBe('closed');
      // resolvedAt is stamped so the closed shell still rides the 180-day TTL.
      expect(update.$set.resolvedAt).toBeInstanceOf(Date);
    } finally {
      updateSpy.mockRestore();
    }
  });

  test('export returns both sides — own answers with question + wine label, own asked questions — never other recipients', async () => {
    const chain = (rows) => {
      const c = {};
      for (const m of ['select', 'populate', 'limit']) c[m] = jest.fn(() => c);
      c.lean = jest.fn(async () => rows);
      return c;
    };
    const received = [{
      question: 'What does the label say the producer is?', status: 'resolved',
      wineDefinition: { producer: 'Pira', name: 'Barolo' },
      recipients: [
        { user: 'u1', response: 'Label says E. Pira e Figli', respondedAt: 'r1', notifiedAt: 'n1' },
        { user: 'u2', response: 'another owner\'s private answer' },
      ],
      // Correspondence sent TO them — exported. The curator's own
      // resolutionNote is deliberately not even selected on this side.
      ownerReply: 'Thank you — the producer is now recorded as E. Pira e Figli.',
      createdAt: 'c1', resolvedAt: 'r0',
    }];
    const asked = [{
      question: 'Is this the DOCG bottling?', status: 'resolved', resolutionNote: 'Record corrected.',
      wineDefinition: { producer: 'G', name: 'W' }, createdAt: 'c2', resolvedAt: 'r2',
    }];
    const findSpy = jest.spyOn(WineOwnerInquiry, 'find')
      .mockReturnValueOnce(chain(received))
      .mockReturnValueOnce(chain(asked));
    try {
      const frag = await entry.exportFragment({ userId: 'u1', truncated: {} });
      expect(frag.ownerInquiries.received[0]).toEqual({
        wine: 'Pira — Barolo',
        question: 'What does the label say the producer is?',
        status: 'resolved',
        myResponse: 'Label says E. Pira e Figli',
        respondedAt: 'r1',
        notifiedAt: 'n1',
        emailedAt: null,
        curatorReply: 'Thank you — the producer is now recorded as E. Pira e Figli.',
        suggestedWine: null,
        movedAt: null,
        movedToWine: null,
        createdAt: 'c1',
        resolvedAt: 'r0',
      });
      // Portability is the USER's data only — the co-recipient's answer must not ride along.
      expect(JSON.stringify(frag)).not.toContain('another owner');
      expect(frag.ownerInquiries.asked[0]).toMatchObject({
        wine: 'G — W',
        question: 'Is this the DOCG bottling?',
        resolutionNote: 'Record corrected.',
        resolvedAt: 'r2',
      });
    } finally {
      findSpy.mockRestore();
    }
  });

  // The wine a curator said their bottle belongs to is correspondence sent to
  // them, like the reply; and when they moved the bottle is theirs.
  test('export carries the suggested wine as the member was shown it, and when they moved their bottle', async () => {
    const chain = (rows) => {
      const c = {};
      for (const m of ['select', 'populate', 'limit']) c[m] = jest.fn(() => c);
      c.lean = jest.fn(async () => rows);
      return c;
    };
    const riserva = { producer: 'Pira', name: 'Barolo Riserva' };
    const cannubi = { producer: 'Pira', name: 'Barolo Cannubi' };
    const inquiry = (over) => ({ question: 'Q', wineDefinition: { producer: 'Pira', name: 'Barolo' }, createdAt: 'c', ...over });
    const received = chain([
      // Open: the question's wine. They moved the bottle without answering.
      inquiry({ status: 'open', moveTo: riserva, recipients: [{ user: 'u1', movedAt: 'm1', movedTo: riserva }, { user: 'u2', movedAt: 'm2', movedTo: cannubi }] }),
      // Resolved and answered: the reply's wine, not the question's.
      inquiry({ status: 'resolved', moveTo: riserva, replyMoveTo: cannubi, ownerReply: 'Thanks', recipients: [{ user: 'u1', response: 'It says Cannubi' }] }),
      // Resolved, never answered: the reply was not sent to them, nor its wine.
      inquiry({ status: 'resolved', moveTo: riserva, replyMoveTo: cannubi, ownerReply: 'Thanks', recipients: [{ user: 'u1' }] }),
    ]);
    const asked = chain([inquiry({ status: 'resolved', moveTo: riserva, replyMoveTo: cannubi })]);
    const findSpy = jest.spyOn(WineOwnerInquiry, 'find').mockReturnValueOnce(received).mockReturnValueOnce(asked);
    try {
      const frag = await entry.exportFragment({ userId: 'u1', truncated: {} });
      expect(frag.ownerInquiries.received.map((r) => [r.suggestedWine, r.movedAt, r.movedToWine])).toEqual([
        ['Pira — Barolo Riserva', 'm1', 'Pira — Barolo Riserva'],
        ['Pira — Barolo Cannubi', null, null],
        [null, null, null],
      ]);
      // Another owner's move is theirs, not this member's.
      expect(JSON.stringify(frag.ownerInquiries.received[0])).not.toContain('m2');
      expect(frag.ownerInquiries.asked[0]).toMatchObject({ suggestedWine: 'Pira — Barolo Riserva', replySuggestedWine: 'Pira — Barolo Cannubi' });
      expect(received.select.mock.calls[0][0]).toEqual(expect.stringContaining('replyMoveTo'));
      expect(received.populate.mock.calls[0][0].map((p) => p.path)).toEqual(['wineDefinition', 'moveTo', 'replyMoveTo', 'recipients.movedTo']);
    } finally {
      findSpy.mockRestore();
    }
  });

  test('the export does not tell a member who has not answered that another owner did', async () => {
    const chain = (rows) => {
      const c = {};
      for (const m of ['select', 'populate', 'limit']) c[m] = jest.fn(() => c);
      c.lean = jest.fn(async () => rows);
      return c;
    };
    const inquiry = (status, recipients) => ({ question: 'Q', status, wineDefinition: { producer: 'P', name: 'W' }, recipients, createdAt: 'c' });
    const received = [
      // Someone else answered: the stored status says so, the export must not.
      inquiry('answered', [{ user: 'u1' }, { user: 'u2', response: 'theirs' }]),
      // The member answered themselves: 'answered' is their own news.
      inquiry('answered', [{ user: 'u1', response: 'mine' }, { user: 'u2' }]),
      inquiry('closed', [{ user: 'u1' }]),
    ];
    const findSpy = jest.spyOn(WineOwnerInquiry, 'find')
      .mockReturnValueOnce(chain(received))
      .mockReturnValueOnce(chain([]));
    try {
      const frag = await entry.exportFragment({ userId: 'u1', truncated: {} });
      expect(frag.ownerInquiries.received.map((r) => r.status)).toEqual(['open', 'answered', 'closed']);
      expect(JSON.stringify(frag)).not.toContain('theirs');
    } finally {
      findSpy.mockRestore();
    }
  });
});

// Portability of wine corrections. `amendments`
// was selected but never mapped into the export. It was an edge while
// corrections came from a connector; the bottle page files ONE field at a
// time, so fixing a second field IS an amendment — and the reason and the
// evidence link the user typed for it lived nowhere but there.
describe('WineCorrectionProposal export', () => {
  const WineCorrectionProposal = require('../models/WineCorrectionProposal');
  const entry = REGISTRY.find((e) => e.model === WineCorrectionProposal);

  test('carries every amendment the user typed, and the outcome', async () => {
    const chain = (rows) => {
      const c = {};
      for (const m of ['select', 'populate', 'limit']) c[m] = jest.fn(() => c);
      c.lean = jest.fn(async () => rows);
      return c;
    };
    const q = chain([{
      kind: 'field_correction',
      currentSnapshot: { producer: 'Pira', name: 'Barolo' },
      proposedFields: { type: 'red', grapes: ['Nebbiolo'] },
      reason: 'It is a red wine.', evidenceUrl: null,
      amendments: [{ at: 'a1', fields: ['grapes'], reason: 'Back label says 100% Nebbiolo.', evidenceUrl: 'https://label.example/back' }],
      status: 'rejected', rejectReason: 'The estate lists a field blend.', appliedNote: undefined,
      moveBottleTo: { producer: 'Pira', name: 'Barolo Riserva' },
      createdAt: 'c1', decidedAt: 'd1',
    }, {
      kind: 'field_correction', currentSnapshot: null, proposedFields: { producer: 'X' },
      reason: 'Never amended, approved.', status: 'approved', appliedNote: 'Applied: producer', createdAt: 'c2',
    }]);
    const findSpy = jest.spyOn(WineCorrectionProposal, 'find').mockReturnValue(q);
    try {
      const frag = await entry.exportFragment({ userId: 'u1', truncated: {} });
      expect(q.select.mock.calls[0][0]).toEqual(expect.stringContaining('amendments'));
      expect(q.select.mock.calls[0][0]).toEqual(expect.stringContaining('rejectReason'));
      expect(frag.wineCorrectionProposals[0]).toEqual({
        kind: 'field_correction',
        wine: 'Pira — Barolo',
        proposedFields: { type: 'red', grapes: ['Nebbiolo'] },
        reason: 'It is a red wine.',
        evidenceUrl: null,
        amendments: [{ at: 'a1', fields: ['grapes'], reason: 'Back label says 100% Nebbiolo.', evidenceUrl: 'https://label.example/back' }],
        status: 'rejected',
        rejectReason: 'The estate lists a field blend.',
        // The wine the curator said their bottle belongs to, by its label.
        suggestedWine: 'Pira — Barolo Riserva',
        appliedNote: null,
        createdAt: 'c1',
        decidedAt: 'd1',
      });
      expect(q.populate).toHaveBeenCalledWith('moveBottleTo', 'name producer');
      expect(frag.wineCorrectionProposals[1]).toMatchObject({ amendments: [], rejectReason: null, suggestedWine: null, appliedNote: 'Applied: producer', wine: null });
    } finally {
      findSpy.mockRestore();
    }
  });
});

// Portability of beta feedback (early access, 2026-10-10): a 'beta' ticket
// names the feature it is about. The row is selected AND mapped field by
// field, so a new field has to be added in both places — this pins the second.
describe('SupportTicket export', () => {
  const SupportTicket = require('../models/SupportTicket');
  const entry = REGISTRY.find((e) => e.model === SupportTicket);

  test('carries the feature a beta ticket is about; other tickets carry none', async () => {
    const c = {};
    for (const m of ['select', 'limit']) c[m] = jest.fn(() => c);
    c.lean = jest.fn(async () => [
      { category: 'beta', feature: 'pickLists', subject: 'Beta feedback: Pick lists', message: 'm', status: 'open', createdAt: 'c1', replies: [] },
      { category: 'bug', subject: 'Crash', message: 'n', status: 'closed', createdAt: 'c2', replies: [{ author: 'admin', by: 'admin-id', message: 'Fixed', createdAt: 'r1' }] },
    ]);
    const findSpy = jest.spyOn(SupportTicket, 'find').mockReturnValue(c);
    try {
      const frag = await entry.exportFragment({ userId: 'u1', truncated: {} });
      expect(c.select.mock.calls[0][0]).toEqual(expect.stringContaining('feature'));
      expect(frag.supportTickets[0]).toMatchObject({ category: 'beta', feature: 'pickLists', subject: 'Beta feedback: Pick lists' });
      expect(frag.supportTickets[1]).not.toHaveProperty('feature');
      // The admin's account id is not the exporting user's data.
      expect(frag.supportTickets[1].replies).toEqual([{ author: 'admin', message: 'Fixed', createdAt: 'r1' }]);
    } finally {
      findSpy.mockRestore();
    }
  });
});

describe('LightController — export and erasure', () => {
  const LightController = require('../models/LightController');
  const entry = REGISTRY.find((e) => e.model === LightController);

  test('the export carries what the row says about the device, and never its token', async () => {
    const c = {};
    c.limit = jest.fn(() => c);
    c.lean = jest.fn(async () => [{
      _id: 'lc1', user: 'u1', token: 'tok1', name: 'Cellar rack', cellar: 'cellar1', firmware: '1.0.0',
      outputs: [{ leds: 145, kind: 'rgb' }], budgetMa: 500, lastSeenAt: 's1', lastRssi: -70, createdAt: 'c1',
    }]);
    const findSpy = jest.spyOn(LightController, 'find').mockReturnValue(c);
    try {
      const frag = await entry.exportFragment({ userId: 'u1', truncated: {} });
      expect(findSpy).toHaveBeenCalledWith({ user: 'u1' });
      expect(frag).toEqual({ lightControllers: [{
        name: 'Cellar rack', cellar: 'cellar1', firmware: '1.0.0', outputs: [{ leds: 145, kind: 'rgb' }],
        budgetMa: 500, lastSeenAt: 's1', lastRssi: -70, createdAt: 'c1',
      }] });
    } finally {
      findSpy.mockRestore();
    }
  });

  test('erasing the account removes its controllers; their tokens go with the ApiToken entry before it', async () => {
    const deleteSpy = jest.spyOn(LightController, 'deleteMany').mockResolvedValue({});
    try {
      await entry.purge({ userId: 'u1' });
      expect(deleteSpy).toHaveBeenCalledWith({ user: 'u1' });
    } finally {
      deleteSpy.mockRestore();
    }
    const ApiToken = require('../models/ApiToken');
    const names = REGISTRY.map((e) => e.model.modelName);
    expect(names.indexOf('ApiToken')).toBeGreaterThan(-1);
    expect(names.indexOf('ApiToken')).toBeLessThan(names.indexOf('LightController'));
    expect(typeof REGISTRY.find((e) => e.model === ApiToken).purge).toBe('function');
  });
});

describe('RackLightMap — export and erasure', () => {
  const RackLightMap = require('../models/RackLightMap');
  const entry = REGISTRY.find((e) => e.model === RackLightMap);

  test('the export carries the maps the account made, as stored', async () => {
    const c = {};
    c.limit = jest.fn(() => c);
    c.lean = jest.fn(async () => [{
      _id: 'm1', user: 'u1', rack: 'rack1', cellar: 'cellar1', controller: 'lc1',
      shape: { type: 'grid', rows: 2, cols: 2, isModular: false, renumberedAt: null, config: '{"doubleHeightRows":[]}' },
      runs: [{ output: 0, ledFirst: 4, ledLast: 7, places: [[1], [2]] }, { output: 0, ledFirst: 13, ledLast: 10, places: [[3], [4]], shares: true }],
      ledsPerPlace: 1, nudges: [{ place: 2, by: -1 }], createdAt: 'c1', updatedAt: 'u1', __v: 0,
    }]);
    const findSpy = jest.spyOn(RackLightMap, 'find').mockReturnValue(c);
    try {
      const frag = await entry.exportFragment({ userId: 'u1', truncated: {} });
      expect(findSpy).toHaveBeenCalledWith({ user: 'u1' });
      expect(frag).toEqual({ lightMaps: [{
        rack: 'rack1', cellar: 'cellar1', controller: 'lc1',
        shape: { type: 'grid', rows: 2, cols: 2, isModular: false, renumberedAt: null, config: '{"doubleHeightRows":[]}' },
        runs: [{ output: 0, ledFirst: 4, ledLast: 7, places: [[1], [2]] }, { output: 0, ledFirst: 13, ledLast: 10, places: [[3], [4]], shares: true }],
        ledsPerPlace: 1, nudges: [{ place: 2, by: -1 }], createdAt: 'c1', updatedAt: 'u1',
      }] });
    } finally {
      findSpy.mockRestore();
    }
  });

  test('erasing the account removes the maps it made and the maps of the racks in its own cellars', async () => {
    const deleteSpy = jest.spyOn(RackLightMap, 'deleteMany').mockResolvedValue({});
    try {
      await entry.purge({ userId: 'u1', cellarIds: ['cellar1', 'cellar2'] });
      expect(deleteSpy).toHaveBeenCalledWith({ $or: [{ user: 'u1' }, { cellar: { $in: ['cellar1', 'cellar2'] } }] });
    } finally {
      deleteSpy.mockRestore();
    }
  });
});

// A curator's undo snapshot (McpActionLog.prev) can hold ANOTHER person's
// data: the stamp and note of whoever wrote a drink window, the members who
// asked for a price. Those rows belong to the curator, so the ledger purge
// never reaches them; without these passes an undo after the erasure would
// write the erased person back.
describe('undo snapshots in another curator\'s ledger rows', () => {
  const McpActionLog = require('../models/McpActionLog');
  const WineVintageProfile = require('../models/WineVintageProfile');
  const PriceTrackingRequest = require('../models/PriceTrackingRequest');
  const ctx = { userId: 'u1' };

  test('erasing a curator clears their stamp and note from drink-window snapshots; a bridge note stays', async () => {
    const profileSpy = jest.spyOn(WineVintageProfile, 'updateMany').mockResolvedValue({});
    const ledgerSpy = jest.spyOn(McpActionLog, 'updateMany').mockResolvedValue({});
    try {
      await REGISTRY.find(e => e.model.modelName === 'WineVintageProfile').purge(ctx);
      const ofUser = { action: { $in: ['somm_maturity', 'somm_maturity_remove'] }, 'prev.setBy': 'u1' };
      expect(ledgerSpy.mock.calls).toEqual([
        [{ ...ofUser, 'prev.sommNotes': { $ne: 'From the shared registry (cellarion.app)' } },
          { $set: { 'prev.setBy': null, 'prev.setAt': null, 'prev.sommNotes': null } }],
        [ofUser, { $set: { 'prev.setBy': null, 'prev.setAt': null } }],
      ]);
    } finally {
      profileSpy.mockRestore(); ledgerSpy.mockRestore();
    }
  });

  test('erasing a member takes them, and the note they wrote, out of a declined price request\'s snapshot', async () => {
    const requestSpy = jest.spyOn(PriceTrackingRequest, 'updateMany').mockResolvedValue({ modifiedCount: 1 });
    const ledgerSpy = jest.spyOn(McpActionLog, 'updateMany').mockResolvedValue({});
    try {
      const out = await REGISTRY.find(e => e.model.modelName === 'PriceTrackingRequest').purge(ctx);
      expect(ledgerSpy).toHaveBeenCalledWith(
        { action: 'somm_price_decline', 'prev.requesters.user': 'u1' },
        { $pull: { 'prev.requesters': { user: 'u1' } } });
      expect(requestSpy).toHaveBeenCalledWith({ 'requesters.user': 'u1' }, { $pull: { requesters: { user: 'u1' } } });
      expect(out).toEqual({ modifiedCount: 1 });
    } finally {
      requestSpy.mockRestore(); ledgerSpy.mockRestore();
    }
  });
});
