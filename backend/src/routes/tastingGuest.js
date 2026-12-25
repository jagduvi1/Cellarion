const express = require('express');
const { requireFeatureOpen, toNobody } = require('../middleware/featureOpen');
const { addressLimiter, joinLimiter, personLimiters } = require('../middleware/tastingLimits');
const asyncHandler = require('../utils/asyncHandler');
const { asGuest, isGuestOf, REFUSE } = require('../services/tastingShared');
const { getView, viewOf } = require('../services/tastingView');
const { peekJoinLink, joinAsGuest, leaveTasting } = require('../services/tastingPeopleOps');
const { saveEntry } = require('../services/tastingEntryOps');
const { saveRanking } = require('../services/tastingRanking');
const { bringWines, takeWineBack, setMyWineAnswer } = require('../services/tastingBringOps');
const { vocabulary, flavourWords } = require('../services/tastingVocabulary');

// Tastings, for guests: /api/tasting-guest. A guest is a person without an
// account who joined a tasting by its link. They can read that one tasting,
// score or rank its wines, bring a bottle where each taster does, and leave
// it, which deletes their name, scores and notes at once — the same services
// as the member router (routes/tastings.js), nothing more. What a guest did
// is in the activity log without the address and the browser it came from
// (services/tastingShared.auditRequestOf).
//
// A guest proves who they are with the key their browser got when they
// joined, sent as `Authorization: Bearer ctg_…`. No route here takes a
// member's session.
//
// Closed while the `tastings` flag is off, and to everybody while only the super
// admin has tastings: a guest has no account to tell them by. Mounted ahead of
// the app's per-address limiters, with its own (middleware/tastingLimits).

const router = express.Router();
router.use(requireFeatureOpen('tastings', toNobody));
router.use(addressLimiter);

const sendError = (res, error) => res.status(error.status).json(error.body || { error: error.message });

// GET /api/tasting-guest/invite/:code — what a join link leads to: the
// tasting's name, host, date and place, whether it has started, whether each
// taster brings a bottle, and whether there is a seat or a waiting list to join.
router.get('/invite/:code', joinLimiter, asyncHandler(async (req, res) => {
  const result = await peekJoinLink(req.params.code);
  if (result.error) return sendError(res, result.error);
  res.setHeader('Cache-Control', 'no-store');
  return res.json(result);
}));

// POST /api/tasting-guest/join { code, name } → 201 { tastingId, guestKey, tasting }
// The key is in this answer and nowhere else. Whether there was a seat, or a
// place on the waiting list, the tasting says (me.state, me.place).
router.post('/join', joinLimiter, asyncHandler(async (req, res) => {
  const result = await joinAsGuest({ req }, req.body?.code, req.body?.name);
  if (result.error) return sendError(res, result.error);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(201).json({
    tastingId: result.tasting._id,
    guestKey: result.guestKey,
    tasting: await viewOf(result.tasting, asGuest(result.guestKey)),
  });
}));

// Everything below is one guest's own tasting.
const guestOnly = (req, res, next) => {
  const header = req.headers.authorization || '';
  const guest = header.startsWith('Bearer ') ? asGuest(header.slice(7)) : null;
  if (!guest) return res.status(401).json({ error: 'A guest key is required' });
  req.guest = guest;
  return next();
};
// A key is only somebody once it is a guest's of the tasting it asks for.
// Until then it is counted by the address alone and answered at once with
// the ordinary not-found: a key nobody holds opens no budget of its own and
// never has the tasting loaded for it.
const ofThisTasting = asyncHandler(async (req, res, next) => {
  if (await isGuestOf(req.guest, req.params.id)) return next();
  return sendError(res, REFUSE.notFound().error);
});
const asThisGuest = [guestOnly, ofThisTasting, ...personLimiters((req) => `g:${req.guest.guestKeyHash}`)];
const sinceOf = (req) => (typeof req.query.v === 'string' && /^\d{1,9}$/.test(req.query.v) ? Number(req.query.v) : undefined);

// GET /api/tasting-guest/:id[?v=<version>] — the tasting as this guest may see it.
router.get('/:id', asThisGuest, asyncHandler(async (req, res) => {
  const result = await getView(req.guest, req.params.id, { since: sinceOf(req) });
  if (result.error) return sendError(res, result.error);
  res.setHeader('Cache-Control', 'no-store');
  return res.json(result.unchanged ? result : { tasting: result.view });
}));

// GET /api/tasting-guest/:id/vocabulary — the countries, regions and grapes a
// guess is picked from, for a guest of this tasting.
router.get('/:id/vocabulary', asThisGuest, asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'private, max-age=3600');
  return res.json((await vocabulary()).body);
}));

// GET /api/tasting-guest/:id/flavour-words — the flavours offered to a guest of
// this tasting who types one: the list every member gets.
router.get('/:id/flavour-words', asThisGuest, asyncHandler(async (req, res) => {
  const body = await flavourWords();
  res.setHeader('Cache-Control', 'private, max-age=3600');
  return res.json(body);
}));

// PUT /api/tasting-guest/:id/entries/:letter { score?, scale?, note?, guess?, grid?, flavours?, flavoursShown? } → { entry, version, saved, cleared }
router.put('/:id/entries/:letter', asThisGuest, asyncHandler(async (req, res) => {
  const result = await saveEntry({ req, via: 'guest' }, req.guest, req.params.id, req.params.letter, req.body || {});
  if (result.error) return sendError(res, result.error);
  return res.json(result);
}));

// PUT /api/tasting-guest/:id/ranking { flight, order: [letters, best first] } → { ranking, version }
router.put('/:id/ranking', asThisGuest, asyncHandler(async (req, res) => {
  const result = await saveRanking({ req, via: 'guest' }, req.guest, req.params.id, req.body || {});
  if (result.error) return sendError(res, result.error);
  return res.json(result);
}));

// Where each taster brings a bottle, the guest's own; a guest types it in. The
// answer is the tasting as this guest may see it.
const asGuestOp = (fn) => asyncHandler(async (req, res) => {
  const result = await fn({ req, via: 'guest' }, req);
  if (result.error) return sendError(res, result.error);
  const { tasting, ...rest } = result;
  return res.json({ tasting: await viewOf(tasting, req.guest), ...rest });
});

// POST /api/tasting-guest/:id/my-wines { wines: [{ name, producer?, vintage? }], shown? } → { tasting, added, skipped }
router.post('/:id/my-wines', asThisGuest, asGuestOp((ctx, req) => bringWines(ctx, req.guest, req.params.id, req.body?.wines, { shown: req.body?.shown })));

// PATCH /api/tasting-guest/:id/my-wines/:wineId { answer }
router.patch('/:id/my-wines/:wineId', asThisGuest, asGuestOp((ctx, req) => setMyWineAnswer(ctx, req.guest, req.params.id, req.params.wineId, req.body?.answer)));

// DELETE /api/tasting-guest/:id/my-wines/:wineId
router.delete('/:id/my-wines/:wineId', asThisGuest, asGuestOp((ctx, req) => takeWineBack(ctx, req.guest, req.params.id, req.params.wineId)));

// DELETE /api/tasting-guest/:id/me — leave: the guest's name, scores and notes are deleted.
router.delete('/:id/me', asThisGuest, asyncHandler(async (req, res) => {
  const result = await leaveTasting({ req, via: 'guest' }, req.guest, req.params.id);
  if (result.error) return sendError(res, result.error);
  return res.json(result);
}));

module.exports = router;
