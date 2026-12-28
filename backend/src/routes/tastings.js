const express = require('express');
const { requireAuth, requireModeratorOrAdmin } = require('../middleware/auth');
const { requireFeatureOpen } = require('../middleware/featureOpen');
const { addressLimiter, personLimiters, searchLimiter } = require('../middleware/tastingLimits');
const asyncHandler = require('../utils/asyncHandler');
const { coerceStringQuery } = require('../utils/validation');
const { asThisMember, loadForHost, REFUSE, linkAdmits, joinUrlOf } = require('../services/tastingShared');
const { getView, viewOf, listTastings } = require('../services/tastingView');
const {
  createTasting, updateTasting, addWines, removeWine, arrangeWines, setWineAnswer,
  startTasting, revealWines, closeTasting, deleteTasting,
} = require('../services/tastingOps');
const { vocabulary, flavourWords } = require('../services/tastingVocabulary');
const {
  inviteMembers, respondToInvitation, setHelper, removeTaster, leaveTasting,
  setJoinLink, joinAsMember, claimGuestSeat,
} = require('../services/tastingPeopleOps');
const { seatTaster } = require('../services/tastingSeats');
const { setCost } = require('../services/tastingCostOps');
const { addPaperTasters } = require('../services/tastingPaperOps');
const { saveEntry, saveNotes, answerDrunk } = require('../services/tastingEntryOps');
const { saveRanking } = require('../services/tastingRanking');
const { bringWines, takeWineBack, setMyWineAnswer } = require('../services/tastingBringOps');
const { setFaulty } = require('../services/tastingFaulty');
const { setTastingGroup } = require('../services/tastingGroupOps');
const { takeGroupSeat } = require('../services/tastingGroupSeat');
const { setWriteup, takeDownWriteup } = require('../services/tastingWriteupOps');

// Tastings, for members: /api/tastings. Each route is a thin wrapper over the
// tasting services, which the MCP tools share; guests without an account use
// routes/tastingGuest.js. A personal API token does not reach these routes
// (middleware/apiTokenAuth has no entry for them).
//
// Closed while the `tastings` flag is off. Mounted ahead of the app's
// per-address limiters, with its own per-person ones (middleware/tastingLimits).

const router = express.Router();
router.use(requireFeatureOpen('tastings'));
router.use(addressLimiter);
router.use(requireAuth);
router.use(personLimiters((req) => `u:${req.user.id}`, { paper: true }));

const ctx = (req) => ({ req, via: 'rest' });
const who = (req) => asThisMember(req.user);

const sendError = (res, error) => res.status(error.status).json(error.body || { error: error.message });

// A result that carries the stored tasting is answered with the tasting as
// this member may see it; whatever else the service said goes along.
const send = async (req, res, result, okStatus = 200) => {
  if (result.error) return sendError(res, result.error);
  const { tasting, ...rest } = result;
  return res.status(okStatus).json(tasting ? { tasting: await viewOf(tasting, who(req)), ...rest } : rest);
};
const handle = (fn, okStatus) => asyncHandler(async (req, res) => send(req, res, await fn(req), okStatus));

// The version a poll holds, from ?v=; anything else means "send it all".
const sinceOf = (req) => (typeof req.query.v === 'string' && /^\d{1,9}$/.test(req.query.v) ? Number(req.query.v) : undefined);

// GET /api/tastings[?q=<text>] — the member's tastings and invitations, or
// those of them the text is found in → { tastings, truncated }.
router.get('/', searchLimiter, handle((req) => listTastings(req.user.id, { query: coerceStringQuery(req.query.q) })));

// POST /api/tastings { name, date?, place?, theme?, mode?, keyHolder?, bring?, method?, scale?, ownScale?, revealStep?, gridFields?, drill?, flavourMode?, seats?, wines? }
// With group (one the member is in) it is that group's next evening: its members are invited, and it runs like the
// group's last one; copyFrom names another tasting to take the settings from. With requestKey the same start sent
// again is answered with the first tasting. → { tasting, skipped, invited?, already? }
router.post('/', handle((req) => createTasting(ctx(req), req.body || {}), 201));

// POST /api/tastings/join { code } — a member joins by link → { tasting, waiting }: waiting where every seat was taken.
router.post('/join', handle((req) => joinAsMember(ctx(req), req.body?.code)));

// GET /api/tastings/vocabulary — the countries, regions and grapes a guess
// (or a wine's answer) is picked from.
router.get('/vocabulary', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.json((await vocabulary()).body);
}));

// GET /api/tastings/flavour-words — the flavours offered to a taster who types one.
router.get('/flavour-words', asyncHandler(async (req, res) => {
  const body = await flavourWords();
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.json(body);
}));

// GET /api/tastings/:id[?v=<version>] — the tasting as this member may see
// it; { unchanged, version } when ?v= is still its version.
router.get('/:id', asyncHandler(async (req, res) => {
  const result = await getView(who(req), req.params.id, { since: sinceOf(req) });
  if (result.error) return sendError(res, result.error);
  return res.json(result.unchanged ? result : { tasting: result.view });
}));

// PATCH /api/tastings/:id — settings. With `seats`, `shown` is { seated: [ids] }:
// whom of the waiting list the page said they give a seat.
router.patch('/:id', handle((req) => updateTasting(ctx(req), req.params.id, req.body || {}, { shown: req.body?.shown })));

// DELETE /api/tastings/:id
router.delete('/:id', handle((req) => deleteTasting(ctx(req), req.params.id)));

// POST /api/tastings/:id/wines { wines: [{ bottleId } | { wineId, vintage? } | { name, producer?, vintage? }], shown? }
// `shown` is { status, mode }, the tasting as the page had it when the wine was added.
router.post('/:id/wines', handle((req) => addWines(ctx(req), req.params.id, req.body?.wines, { shown: req.body?.shown })));

// PUT /api/tastings/:id/wines { order: [{ id, flight? }] } — the flight order and the flights.
router.put('/:id/wines', handle((req) => arrangeWines(ctx(req), req.params.id, req.body?.order)));

// PATCH /api/tastings/:id/wines/:wineId { answer } — what the wine is, for the
// guessing, what it cost, and in answer.structure the steps its grid is compared with.
router.patch('/:id/wines/:wineId', handle((req) => setWineAnswer(ctx(req), req.params.id, req.params.wineId, req.body?.answer)));

// DELETE /api/tastings/:id/wines/:wineId
router.delete('/:id/wines/:wineId', handle((req) => removeWine(ctx(req), req.params.id, req.params.wineId)));

// Where each taster brings a bottle, their own (the host's too): put in the
// flight, answered for, and before the start taken out again.
// POST /api/tastings/:id/my-wines { wines, shown? } → { tasting, added, skipped }
router.post('/:id/my-wines', handle((req) => bringWines(ctx(req), who(req), req.params.id, req.body?.wines, { shown: req.body?.shown })));

// PATCH /api/tastings/:id/my-wines/:wineId { answer }
router.patch('/:id/my-wines/:wineId', handle((req) => setMyWineAnswer(ctx(req), who(req), req.params.id, req.params.wineId, req.body?.answer)));

// DELETE /api/tastings/:id/my-wines/:wineId
router.delete('/:id/my-wines/:wineId', handle((req) => takeWineBack(ctx(req), who(req), req.params.id, req.params.wineId)));

// POST /api/tastings/:id/invitations { userIds }
router.post('/:id/invitations', handle((req) => inviteMembers(ctx(req), req.params.id, req.body?.userIds)));

// POST /api/tastings/:id/respond { accept } → { tasting, waiting } | { declined }
router.post('/:id/respond', handle((req) => respondToInvitation(ctx(req), req.params.id, req.body?.accept)));

// PUT /api/tastings/:id/helper { tasterId | null }
router.put('/:id/helper', handle((req) => setHelper(ctx(req), req.params.id, req.body?.tasterId ?? null)));

// POST /api/tastings/:id/paper-tasters { names } — the host adds people without a phone.
router.post('/:id/paper-tasters', handle((req) => addPaperTasters(ctx(req), req.params.id, req.body?.names)));

// DELETE /api/tastings/:id/tasters/:tasterId — the host takes someone out.
router.delete('/:id/tasters/:tasterId', handle((req) => removeTaster(ctx(req), req.params.id, req.params.tasterId)));

// PUT /api/tastings/:id/tasters/:tasterId/seat — the host gives a seat to somebody on the waiting list.
router.put('/:id/tasters/:tasterId/seat', handle((req) => seatTaster(ctx(req), req.params.id, req.params.tasterId)));

// PATCH /api/tastings/:id/cost { total?, currency?, people?: [{ id, inSplit?, paid? }], gone?: 0, shown? } → { tasting, changed }
// The host's note of what the evening cost. `shown` is what the page showed: { gone } with `gone`, how many shares left
// behind; { totals, currencies } with an amount or a currency, everything that stood in the two fields while it was typed.
router.patch('/:id/cost', handle((req) => setCost(ctx(req), req.params.id, req.body || {}, { shown: req.body?.shown })));

// DELETE /api/tastings/:id/me — leave.
router.delete('/:id/me', handle((req) => leaveTasting(ctx(req), who(req), req.params.id)));

// PUT /api/tastings/:id/join-link { open, reset? }
router.put('/:id/join-link', handle((req) => setJoinLink(ctx(req), req.params.id, req.body || {})));

// GET /api/tastings/:id/join-qr — the join link as a QR code (a PNG data
// URL) for the host to show at the table.
router.get('/:id/join-qr', asyncHandler(async (req, res) => {
  const loaded = await loadForHost(req.user.id, req.params.id);
  if (loaded.error) return sendError(res, loaded.error);
  const { tasting } = loaded;
  // A link that lets nobody in has no code to show: the same answer as the link itself gives.
  if (!linkAdmits(tasting)) return sendError(res, REFUSE.joinClosed().error);
  const url = joinUrlOf(tasting.joinCode);
  // Lazy: only this route draws a QR code.
  const QRCode = require('qrcode');
  const dataUrl = await QRCode.toDataURL(url, { margin: 1, width: 480 });
  return res.json({ url, dataUrl });
}));

// PUT /api/tastings/:id/group { group: id | null } — the host puts the tasting in a group they are in, or takes it out.
router.put('/:id/group', handle((req) => setTastingGroup(ctx(req), req.params.id, req.body?.group)));

// POST /api/tastings/:id/seat — a member of the tasting's group comes to it → { tasting, waiting }: waiting where every seat was taken.
router.post('/:id/seat', handle((req) => takeGroupSeat(ctx(req), req.params.id)));

// POST /api/tastings/:id/claim { guestKey } — a guest who signed in takes their seat along.
router.post('/:id/claim', handle((req) => claimGuestSeat(ctx(req), req.params.id, req.body?.guestKey)));

// POST /api/tastings/:id/start
router.post('/:id/start', handle((req) => startTasting(ctx(req), req.params.id)));

// POST /api/tastings/:id/reveal { letters: [...] } | { next: true } | { flight: n } | { all: true }
router.post('/:id/reveal', handle((req) => revealWines(ctx(req), req.params.id, req.body || {})));

// PATCH /api/tastings/:id/glasses/:letter { faulty } — the host marks a glass as poured from a faulty bottle, or takes the mark away.
router.patch('/:id/glasses/:letter', handle((req) => setFaulty(ctx(req), req.params.id, req.params.letter, req.body?.faulty)));

// POST /api/tastings/:id/close
router.post('/:id/close', handle((req) => closeTasting(ctx(req), req.params.id)));

// PUT /api/tastings/:id/writeup { text?, published?, shown? } → { tasting, changed }
// The host's text about a closed tasting and its page, which routes/tastingWriteups.js serves. `shown` is what the
// host's screen had: { published }, the page there or not, and { editedAt }, of the text that is replaced.
router.put('/:id/writeup', handle((req) => setWriteup(ctx(req), req.params.id, req.body || {})));

// POST /api/tastings/:id/writeup/takedown { shown? } → { takenDown, reports } — a moderator, who need not be in the
// tasting, takes a reported page down. `shown` is { editedAt }, of the text as the moderator read it.
router.post('/:id/writeup/takedown', requireModeratorOrAdmin, handle((req) => takeDownWriteup(ctx(req), req.params.id, req.body || {})));

// PUT /api/tastings/:id/entries/:letter[?for=<tasterId>] { score?, scale?, note?, guess?, grid?, flavours?, flavoursShown? } → { entry, version, saved, cleared }
// The member's own entry; with ?for= the host types in that of a taster on paper.
router.put('/:id/entries/:letter', handle((req) => saveEntry(
  ctx(req), who(req), req.params.id, req.params.letter, req.body || {}, { forTaster: req.query.for },
)));

// PUT /api/tastings/:id/ranking[?for=<tasterId>] { flight, order: [letters, best first] } → { ranking, version }
// The member's own order; ?for= as above.
router.put('/:id/ranking', handle((req) => saveRanking(ctx(req), who(req), req.params.id, req.body || {}, { forTaster: req.query.for })));

// POST /api/tastings/:id/notes { save } — the answer to "Save your notes to your cellar?"
router.post('/:id/notes', handle((req) => saveNotes(ctx(req), req.params.id, req.body?.save)));

// POST /api/tastings/:id/bottles/:letter { drunk } — the answer to "Mark it as drunk?"
router.post('/:id/bottles/:letter', handle((req) => answerDrunk(ctx(req), req.params.id, req.params.letter, req.body?.drunk)));

module.exports = router;
