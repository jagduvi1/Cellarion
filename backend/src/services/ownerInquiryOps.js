/**
 * Owner-inquiry operations — ONE implementation shared by the REST create
 * route (routes/admin/ownerInquiries.js) and the MCP tool ask_bottle_owner
 * (mcp/tools/somm.js), plus the lifecycle hooks wine merge/delete call and
 * the lazy expiry sweep every queue read runs (the bottleOps pattern: REST
 * and MCP must not drift on recipient building or conflict semantics).
 *
 * The OWNER side lives here too: the recipient view and the
 * single-shot answer are shared by routes/ownerInquiries.js (the bottle-page
 * card) and the MCP tools list_curator_questions / answer_curator_question
 * (mcp/tools/ownerQuestions.js), so the privacy projection and the claim
 * semantics cannot fork between the web and a user's AI assistant.
 *
 * Results are transport-neutral: { ok: true, ... } or { ok: false, code,
 * message } with codes the callers map to HTTP statuses / MCP fail codes.
 */
const mongoose = require('mongoose');
const WineOwnerInquiry = require('../models/WineOwnerInquiry');
const WineDefinition = require('../models/WineDefinition');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const User = require('../models/User');
const { CONSUMED_STATUSES, NOT_IN_CELLAR_STATUSES } = require('../config/constants');
const { createNotifications, createNotification } = require('./notifications');
const { emailInquiryRecipients } = require('./ownerInquiryEmail');
const { logAudit } = require('./audit');
const { stripHtml } = require('../utils/sanitize');
const { isValidId } = require('../utils/validation');
const { ANSWER_WINDOW_DAYS, ANSWER_WINDOW_MS } = require('../config/ownerInquiries');
const { MOVE_TARGET_SELECT, findMoveTarget, moveTargetView } = require('./moveTarget');
const { releaseDeferred } = require('./maturityOps');

// What every recipient read loads next to the row: the wine's label, and the
// two wines the curator may have suggested the bottle belongs to.
const RECIPIENT_POPULATE = [
  { path: 'wineDefinition', select: 'name producer' },
  { path: 'moveTo', select: MOVE_TARGET_SELECT },
  { path: 'replyMoveTo', select: MOVE_TARGET_SELECT },
];

const QUESTION_MIN = 10;
const QUESTION_MAX = 500;
const NOTE_MIN = 5;
const NOTE_MAX = 500;
// The recipient's answer cap. The curator's reply (OWNER_REPLY_MAX) matches
// it — a reply should be able to be as long as the answer it responds to.
const RESPONSE_MAX = 1000;
const OWNER_REPLY_MAX = 1000;
// How long a resolved inquiry keeps rendering its reply on the owner's bottle
// page. Long enough that an owner who answered and went quiet still sees it;
// short enough that the card does not become permanent furniture.
const REPLY_VISIBLE_DAYS = 30;
// Fan-out ceiling: enough owners to get an answer, small enough that one ask
// is never a notification blast.
const RECIPIENT_CAP = 20;

const EXPIRY_NOTE = `Closed automatically: the inquiry expired after ${ANSWER_WINDOW_DAYS} days without resolution.`;

const wineLabel = (wine) => [wine?.producer, wine?.name].filter(Boolean).join(' — ') || 'this wine';

// An inquiry a recipient may still see/answer: open or answered, and not
// expired. Expired rows are excluded query-time on the owner paths (they run
// no global writes); the curator queue reads run the closing sweep for the
// open ones, and keeps the answered ones until a curator resolves them. An
// answered inquiry expires here too, so other recipients cannot keep adding
// answers to a months-old question.
const activeFor = (now) => ([
  { status: 'answered', expiresAt: { $gt: now } },
  { status: 'open', expiresAt: { $gt: now } },
]);

// …plus, for READING only, recently resolved ones: an owner who answered gets
// the curator's reply back on the same card rather than watching the question
// silently disappear. Narrowed to answerers in the projection below — a
// recipient who ignored the question was never replied to.
const replyWindowFrom = (now) => new Date(now.getTime() - REPLY_VISIBLE_DAYS * 24 * 60 * 60 * 1000);
const visibleFor = (now) => ([
  ...activeFor(now),
  { status: 'resolved', resolvedAt: { $gt: replyWindowFrom(now) } },
]);

/**
 * The caller's RECIPIENT view of their inquiries: question, wine, THEIR
 * bottle and THEIR response state only (see recipientRow). Callers: GET
 * /api/owner-inquiries/mine (the questions page with places; the bottle card
 * scoped to one wine) and the MCP tool list_curator_questions. Returns rows
 * newest first, capped at 50.
 *
 * Other recipients' identities and answers never leave the server here — an
 * owner must not learn who else owns the wine (privacy). `resolutionNote` is
 * absent BY DESIGN: it is the curator's private record, and only `ownerReply`
 * was written to be read here.
 *
 * @param {string} userId
 * @param {object} [opts]
 * @param {string} [opts.wineId]  narrow to one wine; an invalid id yields []
 *   rather than a cast error (what the BottleDetail card asks)
 * @param {boolean} [opts.withPlaces]  also give each row the `cellar` and
 *   `vintage` of a bottle of the wine on the caller's shelf (withBottlePlaces).
 *   Off by default: it costs more queries, and only the questions page shows it.
 */
async function listInquiriesForRecipient(userId, { wineId, withPlaces = false } = {}) {
  const filter = {
    'recipients.user': userId,
    $or: visibleFor(new Date()),
  };
  if (wineId !== undefined && wineId !== null && wineId !== '') {
    if (!isValidId(String(wineId))) return [];
    filter.wineDefinition = wineId;
  }

  const rows = await WineOwnerInquiry.find(filter)
    .sort({ createdAt: -1 })
    .limit(50)
    .populate(RECIPIENT_POPULATE)
    .lean();

  const views = rows
    .filter((i) => recipientMaySee(i, userId))
    .map((i) => recipientRow(i, userId));
  return withPlaces ? withBottlePlaces(userId, views) : views;
}

// Cellars the caller can open: live ones they own or are a member of.
const reachableCellars = (userId) => ({ $or: [{ user: userId }, { 'members.user': userId }], deletedAt: null });

// Where the member can go and read the label: a bottle OF THE INQUIRY'S WINE
// on a shelf in a cellar they can open. The bottle that made them a recipient
// while it still is one (it may since have been drunk, deleted or re-linked to
// another wine), else their newest such bottle of the wine; with none, cellar
// and vintage are null. Three queries for the whole list, whatever its length.
// Only cellars the caller can open are searched and the inquiry's other
// recipients are never read, so a place says nothing about who else was asked.
async function withBottlePlaces(userId, views) {
  const noPlace = (v) => ({ ...v, cellar: null, vintage: null });
  const wineIds = [...new Set(views.map((v) => v.wine?._id).filter(Boolean).map(String))];
  if (!wineIds.length) return views.map(noPlace);
  const cellars = await Cellar.find(reachableCellars(userId)).select('name').lean();
  if (!cellars.length) return views.map(noPlace);

  // Object ids by hand: an aggregate $match is not cast by Mongoose.
  const onShelf = {
    wineDefinition: { $in: wineIds.map((id) => new mongoose.Types.ObjectId(id)) },
    cellar: { $in: cellars.map((c) => c._id) },
    status: { $nin: NOT_IN_CELLAR_STATUSES },
  };
  const recordedIds = [...new Set(views.map((v) => v.bottle).filter(Boolean).map(String))];
  const [recorded, newest] = await Promise.all([
    recordedIds.length
      ? Bottle.find({ _id: { $in: recordedIds }, ...onShelf }).select('wineDefinition cellar vintage').lean()
      : [],
    // One bottle per wine however many the member holds: the answer is
    // bounded by the list's wines, not by the size of their cellar.
    Bottle.aggregate([
      { $match: onShelf },
      { $sort: { createdAt: -1, _id: -1 } },
      { $group: { _id: '$wineDefinition', cellar: { $first: '$cellar' }, vintage: { $first: '$vintage' } } },
    ]),
  ]);

  const cellarById = new Map(cellars.map((c) => [String(c._id), c]));
  const recordedById = new Map(recorded.map((b) => [String(b._id), b]));
  const newestByWine = new Map(newest.map((b) => [String(b._id), b]));
  return views.map((v) => {
    if (!v.wine) return noPlace(v);
    const wineId = String(v.wine._id);
    const own = v.bottle ? recordedById.get(String(v.bottle)) : null;
    // A recorded bottle re-linked to another wine is not a bottle of this one.
    const bottle = (own && String(own.wineDefinition) === wineId ? own : null) || newestByWine.get(wineId);
    const cellar = bottle ? cellarById.get(String(bottle.cellar)) : null;
    if (!cellar) return noPlace(v);
    return { ...v, cellar: { _id: cellar._id, name: cellar.name }, vintage: bottle.vintage || null };
  });
}

// A resolved row is worth showing only to someone who answered it.
const recipientMaySee = (i, userId) => i.status !== 'resolved'
  || (i.recipients || []).some((r) => String(r.user) === String(userId) && r.response);

// The recipient's view of one inquiry: their own row only, never other
// recipients' answers. The stored 'answered' means SOMEONE answered; to a
// recipient who has not, it would say another owner replied, so they see
// 'open' until they answer themselves. 'resolved' and 'closed' pass through:
// neither says whether anyone answered.
function recipientRow(i, userId) {
  const mine = (i.recipients || []).find((r) => String(r.user) === String(userId));
  const shown = moveTargetView(i.status === 'resolved' ? i.replyMoveTo : i.moveTo);
  return {
    _id: i._id,
    status: i.status === 'answered' && !mine?.response ? 'open' : i.status,
    question: i.question,
    wine: i.wineDefinition
      ? { _id: i.wineDefinition._id, name: i.wineDefinition.name, producer: i.wineDefinition.producer || null }
      : null,
    bottle: mine?.bottle || null,
    responded: !!mine?.response,
    myResponse: mine?.response || null,
    respondedAt: mine?.respondedAt || null,
    // Only set once a curator has resolved it — the reply the owner is owed.
    curatorReply: i.ownerReply || null,
    // The wine the curator thinks the bottle may belong to, as named with the
    // message the recipient is reading: the reply's once the inquiry is
    // resolved, else the question's. Null when none was named or it is gone.
    moveTo: shown,
    // When they moved a bottle of the wine THERE (noteBottleMoved): a move to
    // the question's wine is not shown beside another wine the reply named.
    movedAt: shown && mine?.movedAt && String(mine.movedTo) === String(shown._id) ? mine.movedAt : null,
    resolvedAt: i.resolvedAt || null,
    createdAt: i.createdAt,
    expiresAt: i.expiresAt || null,
  };
}

/** Where a notification about an inquiry sends its recipient (frontend route). */
const questionLink = (inquiryId) => `/questions/${inquiryId}`;

/**
 * A bottle page of this wine the caller can open NOW, or null: the bottle
 * that made them a recipient while it is still reachable, else their newest
 * bottle of the wine still in a cellar, else their newest one at all (a drunk
 * bottle's page shows the question card too — it is keyed by the wine). Only
 * cellars that still exist and that they own or are a member of. Resolved
 * when the notification is clicked, so a bottle or cellar deleted after the
 * question went out does not lead to "bottle not found".
 *
 * `notConsumed` leaves out drunk, gifted and sold bottles (one on order
 * counts): for a caller whose message sends the member to something only a
 * bottle they still have can do, such as "Change wine" after a fix that was
 * not applied (services/wineCorrectionNotify). With none, null.
 */
async function liveBottleLink(userId, wineId, preferBottleId, { notConsumed = false } = {}) {
  if (!wineId || !isValidId(String(wineId))) return null;
  const cellarIds = await Cellar.find(reachableCellars(userId)).distinct('_id');
  if (!cellarIds.length) return null;
  const mine = { wineDefinition: wineId, cellar: { $in: cellarIds }, ...(notConsumed ? { status: { $nin: CONSUMED_STATUSES } } : {}) };
  // The original bottle by id: found however many bottles of the wine there
  // are, not only among the newest of them.
  const preferred = preferBottleId && isValidId(String(preferBottleId))
    ? await Bottle.findOne({ _id: preferBottleId, ...mine }).select('cellar').lean()
    : null;
  if (preferred) return `/cellars/${preferred.cellar}/bottles/${preferred._id}`;
  const bottles = await Bottle.find(mine)
    .select('cellar status')
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();
  const pick = bottles.find((b) => !NOT_IN_CELLAR_STATUSES.includes(b.status)) || bottles[0];
  return pick ? `/cellars/${pick.cellar}/bottles/${pick._id}` : null;
}

/**
 * One inquiry addressed to the caller, in the recipient view (without the
 * list's cellar and vintage), plus `link`: a bottle page of the wine they can
 * open now (null when they have none left — the question then shows on its
 * own page). Someone else's inquiry, a missing one and one no longer visible
 * all answer not_found alike.
 *
 * @returns {Promise<{ok:true, inquiry:object} | {ok:false, code:'not_found', message:string}>}
 */
async function inquiryForRecipient(userId, inquiryId) {
  const notFound = { ok: false, code: 'not_found', message: 'Inquiry not found' };
  if (!isValidId(String(inquiryId))) return notFound;
  const row = await WineOwnerInquiry.findOne({
    _id: inquiryId,
    'recipients.user': userId,
    $or: visibleFor(new Date()),
  }).populate(RECIPIENT_POPULATE).lean();
  if (!row || !recipientMaySee(row, userId)) return notFound;
  const view = recipientRow(row, userId);
  const link = await liveBottleLink(userId, view.wine?._id, view.bottle);
  return { ok: true, inquiry: { ...view, link } };
}

/**
 * The one unanswered question addressed to `userId` about `wineId`, or null —
 * for the bottle dossier, where the owner has the bottle in view and can read
 * the back label. Same active rule as the list; only rows the caller has NOT
 * answered, because the point is to prompt an answer. `moveTo` is the wine
 * the question suggests the bottle belongs to (moveTargetView), or null.
 */
async function openQuestionForRecipient(userId, wineId) {
  if (!isValidId(String(wineId))) return null;
  const row = await WineOwnerInquiry.findOne({
    wineDefinition: wineId,
    $or: activeFor(new Date()),
    recipients: { $elemMatch: { user: userId, response: null } },
  }).select('question createdAt expiresAt moveTo').populate('moveTo', MOVE_TARGET_SELECT).lean();
  if (!row) return null;
  return {
    inquiryId: row._id,
    question: row.question,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt || null,
    moveTo: moveTargetView(row.moveTo),
  };
}

/**
 * Keeps `recipients.movedAt` and `recipients.movedTo` true. Called by
 * bottleOps.changeBottleWine after a bottle of `ownerId` went from one wine to
 * another, whatever surface made the move (the web dialog, MCP
 * change_bottle_wine, an undo). The owner's entry gets the day and the wine:
 *   - on an inquiry about the old wine that suggests the new one;
 *   - on an inquiry that suggests the new one, where the entry says a bottle
 *     went to the old one (the question named one wine, the reply another, and
 *     the bottle goes on from the first to the second).
 * Where a bottle comes back to an inquiry's wine from the wine its entry names,
 * the entry is cleared. Resolves when the writes are done; a failure is the
 * caller's to log, never to show.
 */
async function noteBottleMoved({ ownerId, fromWineId, toWineId, now = new Date() }) {
  if (!ownerId || !fromWineId || !toWineId) return;
  const suggestsNew = [{ moveTo: toWineId }, { replyMoveTo: toWineId }];
  const stamp = { $set: { 'recipients.$.movedAt': now, 'recipients.$.movedTo': toWineId } };
  await Promise.all([
    WineOwnerInquiry.updateMany({ wineDefinition: fromWineId, $or: suggestsNew, recipients: { $elemMatch: { user: ownerId } } }, stamp),
    WineOwnerInquiry.updateMany({ $or: suggestsNew, recipients: { $elemMatch: { user: ownerId, movedTo: fromWineId } } }, stamp),
    WineOwnerInquiry.updateMany(
      { wineDefinition: toWineId, recipients: { $elemMatch: { user: ownerId, movedTo: fromWineId } } },
      { $set: { 'recipients.$.movedAt': null, 'recipients.$.movedTo': null } }
    ),
  ]);
}

/**
 * One immutable answer per recipient. Shared by the REST respond route and
 * the MCP tool answer_curator_question — identical claim, refusal diagnosis,
 * asker notification and audit string on both surfaces (via distinguishes
 * them in the audit detail).
 *
 * @param {object} p
 * @param {string} p.inquiryId
 * @param {string} p.userId    the answering recipient
 * @param {*}      p.response  raw client value — sanitised here (1–RESPONSE_MAX plain chars)
 * @param {'rest'|'mcp'} [p.via]
 * @param {object|null} [p.req] for audit attribution only
 * @returns {{ok:true, inquiry, status:string}
 *         | {ok:false, code:'invalid_input'|'not_found'|'forbidden'|'conflict', message:string}}
 */
async function respondToOwnerInquiry({ inquiryId, userId, response, via = 'rest', req = null }) {
  if (!isValidId(String(inquiryId))) {
    return { ok: false, code: 'invalid_input', message: 'Invalid ID' };
  }
  // Plain text only, bounded even after strip — the curator reads it
  // verbatim in the review queue.
  const clean = stripHtml(typeof response === 'string' ? response : '');
  if (!clean) {
    return { ok: false, code: 'invalid_input', message: 'A response is required' };
  }
  if (clean.length > RESPONSE_MAX) {
    return { ok: false, code: 'invalid_input', message: `Response must be at most ${RESPONSE_MAX} characters` };
  }

  // Atomic claim: recipient + no prior answer + inquiry still answerable,
  // in ONE filter — two concurrent submits can't both write, and the `$`
  // positional update targets exactly the caller's recipient entry.
  const now = new Date();
  const inquiry = await WineOwnerInquiry.findOneAndUpdate(
    {
      _id: inquiryId,
      $or: activeFor(now),
      recipients: { $elemMatch: { user: userId, response: null } },
    },
    { $set: { 'recipients.$.response': clean, 'recipients.$.respondedAt': now, status: 'answered' } },
    { returnDocument: 'after' }
  ).populate('wineDefinition', 'name producer');

  if (!inquiry) {
    // Diagnose the refusal for a useful message (the write already failed
    // atomically — these reads only pick the message).
    const existing = await WineOwnerInquiry.findById(inquiryId)
      .select('status expiresAt recipients')
      .lean();
    if (!existing) return { ok: false, code: 'not_found', message: 'Inquiry not found' };
    const mine = (existing.recipients || []).find((r) => String(r.user) === String(userId));
    if (!mine) return { ok: false, code: 'forbidden', message: 'This inquiry was not addressed to you' };
    if (mine.response) return { ok: false, code: 'conflict', message: 'You already answered this inquiry — answers cannot be changed' };
    return { ok: false, code: 'conflict', message: 'This inquiry is no longer open' };
  }

  // Notify the asker (best-effort — never blocks the answer). The admin
  // review queue lives on /admin/wines; a somm asker reads answers over
  // MCP instead, so their notification carries no link.
  if (inquiry.askedBy) {
    const label = [inquiry.wineDefinition?.producer, inquiry.wineDefinition?.name].filter(Boolean).join(' — ') || 'a wine';
    User.findById(inquiry.askedBy).select('roles').lean()
      .then((asker) => {
        const link = asker?.roles?.includes('admin') ? '/admin/wines' : null;
        return createNotification(
          inquiry.askedBy,
          'owner_inquiry_response',
          'A bottle owner answered your inquiry',
          `An owner of ${label} answered your question — it is waiting in the owner-inquiry queue.`,
          link,
          'community'
        );
      })
      .catch(() => {});
  }

  // Ids and lengths only — the answer text is the owner's data, not audit detail.
  logAudit(req, 'user.ownerInquiry.respond',
    { type: 'WineOwnerInquiry', id: inquiry._id },
    {
      wineDefinitionId: inquiry.wineDefinition?._id || inquiry.wineDefinition,
      responseLength: clean.length,
      ...(via === 'mcp' ? { via: 'mcp' } : {}),
    });

  return { ok: true, inquiry, status: inquiry.status };
}

/**
 * Distinct owners of bottles referencing the wine, newest bottle first, one
 * entry per user, capped at RECIPIENT_CAP. Owners with ACTIVE bottles are the
 * primary audience (they can walk to the shelf and read the label); when the
 * wine has none, owners of consumed bottles are the fallback — they at least
 * held the bottle once. Only bottles in a cellar that still exists count, on
 * both passes. `cellar` is returned for callers' information only; it is not
 * stored on the inquiry, and notifications link to the question, not to it.
 */
async function buildRecipients(wineId) {
  const wineOid = new mongoose.Types.ObjectId(String(wineId));
  const ownersWith = (statusMatch) => Bottle.aggregate([
    { $match: { wineDefinition: wineOid, status: statusMatch } },
    // Only bottles in a cellar that still exists: a bottle in a cellar its
    // owner deleted keeps its status, but nobody can open it, so a question
    // linked to it would lead to "bottle not found". An owner whose only
    // bottles sit in a deleted cellar is not asked at all.
    { $lookup: { from: 'cellars', localField: 'cellar', foreignField: '_id', as: 'liveCellar', pipeline: [{ $match: { deletedAt: null } }, { $project: { _id: 1 } }] } },
    { $match: { 'liveCellar.0': { $exists: true } } },
    { $sort: { createdAt: -1 } },
    // latest makes the cap DETERMINISTIC: $group emits undefined order, and
    // without the re-sort on it the RECIPIENT_CAP kept would be arbitrary.
    { $group: { _id: '$user', bottle: { $first: '$_id' }, cellar: { $first: '$cellar' }, latest: { $first: '$createdAt' } } },
    // Demo visitors hold clones of real registry wines but can never answer
    // (respond is requireNonDemo) — without this exclusion they would crowd
    // real owners out of the cap.
    { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'owner' } },
    { $match: { 'owner.isDemo': { $ne: true } } },
    { $sort: { latest: -1 } },
    { $limit: RECIPIENT_CAP },
    { $project: { bottle: 1, cellar: 1 } },
  ]);

  let rows = await ownersWith({ $nin: NOT_IN_CELLAR_STATUSES });
  let fallbackUsed = false;
  if (rows.length === 0) {
    rows = await ownersWith({ $in: CONSUMED_STATUSES });
    fallbackUsed = true;
  }
  return {
    recipients: rows
      .filter((r) => r._id) // legacy rows without an owner cannot be asked
      .map((r) => ({ user: r._id, bottle: r.bottle, cellar: r.cellar })),
    fallbackUsed,
  };
}

/**
 * Create an owner inquiry on a wine and notify every recipient. Shared by
 * REST and MCP — identical validation, conflict semantics and audit string
 * on both surfaces (via distinguishes them in the audit detail).
 *
 * @param {object} p
 * @param {string} p.wineId
 * @param {string} p.userId   the asking curator (audit + askedBy)
 * @param {'rest'|'mcp'} p.via
 * @param {*}      p.question raw client value — sanitised here
 * @param {*}     [p.moveToWineId] the wine the bottles may belong to instead;
 *   the owners' card offers to move the bottle there (services/moveTarget)
 * @param {object|null} p.req  for audit attribution only
 * @returns {{ok:true, inquiry, wine, moveTo:object|null, recipientCount:number, fallbackUsed:boolean}
 *         | {ok:false, code:'invalid_input'|'not_found'|'no_owners'|'conflict', message:string}}
 */
async function createOwnerInquiry({ wineId, userId, via = 'rest', question, moveToWineId, req = null }) {
  // Plain text only, bounded even after strip — owners read it verbatim in
  // their inquiry card (same hygiene as proposal reasons).
  const clean = stripHtml(typeof question === 'string' ? question : '');
  if (!clean || clean.length < QUESTION_MIN) {
    return { ok: false, code: 'invalid_input', message: `A question of at least ${QUESTION_MIN} characters of plain text is required (HTML is stripped) — the owners read it verbatim.` };
  }
  if (clean.length > QUESTION_MAX) {
    return { ok: false, code: 'invalid_input', message: `The question must be at most ${QUESTION_MAX} characters.` };
  }
  if (!isValidId(String(wineId))) {
    return { ok: false, code: 'invalid_input', message: 'wine id must be a 24-hex id.' };
  }

  const wine = await WineDefinition.findById(wineId).select('name producer pendingIdentity draft');
  // A private draft answers not_found: nobody but its creator knows it exists,
  // and the creator IS the owner. `draft` is in the projection above, so the
  // check can see it.
  if (!wine || wine.draft === true) {
    return { ok: false, code: 'not_found', message: 'No registry wine with that id.' };
  }
  // Pending-identity wines are deliberately ASKABLE, even though the only owner
  // is often the creator, whose scan the curator already has. When the scan is
  // unreadable (a washed-out producer line, a label that simply doesn't print
  // the producer, a photo of a screen), the owner is holding the bottle and
  // can read the BACK label, which carries "Mis en bouteille par…". That is
  // strictly more information than the curator has, and it is the only path
  // that resolves the row at all: refusing it would leave such wines stuck in
  // the queue forever with no escalation.

  const target = await findMoveTarget(wine._id, moveToWineId);
  if (!target.ok) return target;

  const { recipients, fallbackUsed } = await buildRecipients(wine._id);
  if (recipients.length === 0) {
    return { ok: false, code: 'no_owners', message: 'No bottle owners found for this wine — nobody has (or had) a bottle of it to ask about.' };
  }

  const now = new Date();
  let inquiry;
  try {
    inquiry = await WineOwnerInquiry.create({
      wineDefinition: wine._id,
      askedBy: userId,
      askedVia: via,
      question: clean,
      moveTo: target.wine ? target.wine._id : null,
      recipients: recipients.map((r) => ({ user: r.user, bottle: r.bottle, notifiedAt: now })),
    });
  } catch (err) {
    // The one-open-per-wine partial unique index — a clean conflict, not a
    // stack trace, when a question is already out to the owners.
    if (err?.code === 11000) {
      return { ok: false, code: 'conflict', message: 'An open owner inquiry already exists for this wine — wait for its answers (or resolve it) before asking again.' };
    }
    throw err;
  }

  // In-app + push (existing notification consent surfaces), and email: the
  // bell alone leaves questions unanswered. The link opens the QUESTION,
  // which finds the owner's bottle when they click: a bottle link written now
  // goes dead when the bottle or its cellar is deleted later. Batch call: one
  // insertMany + capped push fan-out.
  const label = wineLabel(wine);
  createNotifications(recipients.map((r) => ({
    userId: r.user,
    type: 'owner_inquiry',
    title: 'A curator has a question about your wine',
    message: `Can you help verify the record for ${label}? Open your bottle to read and answer the question.`,
    link: questionLink(inquiry._id),
    category: 'community',
  }))).catch(() => {});

  // The email copy, in the background so the curator's call never waits on
  // mail (each send is bounded at 10 s). Who gets one, and the one-a-day
  // cap, live in services/ownerInquiryEmail.
  emailInquiryRecipients({ inquiry, wineLabel: label, questionPath: questionLink(inquiry._id), now })
    .then(({ emailed }) => {
      if (emailed > 0) {
        logAudit(req, 'admin.wine.ownerInquiry.emailed',
          { type: 'wine', id: wine._id },
          { inquiryId: inquiry._id, emailed, ...(via === 'mcp' ? { via: 'mcp' } : {}) });
      }
    })
    .catch((err) => console.error('Owner question emails failed:', err.message));

  logAudit(req, 'admin.wine.ownerInquiry.create',
    { type: 'wine', id: wine._id },
    {
      inquiryId: inquiry._id,
      wine: label,
      recipients: recipients.length,
      fallbackUsed,
      ...(target.wine ? { moveToWineId: target.wine._id } : {}),
      ...(via === 'mcp' ? { via: 'mcp' } : {}),
    });

  return { ok: true, inquiry, wine, moveTo: target.wine, recipientCount: recipients.length, fallbackUsed };
}

/**
 * Resolve an inquiry and — this is the point — tell the owners who answered.
 *
 * Shared by the admin REST queue and the somm MCP tool resolve_owner_inquiry,
 * so neither surface can drift on what the owner is told. Two texts, two
 * audiences, never mixed: `note` is the curator's record (admin-only, always
 * required — it is what the queue reads back), `ownerReply` is written TO the
 * owners and reaches them verbatim.
 *
 * Only recipients who actually ANSWERED are notified. A recipient who ignored
 * the question is owed nothing, and "thanks for your answer" to someone who
 * never gave one reads as a bug.
 *
 * @param {object} p
 * @param {string} p.inquiryId
 * @param {string} p.userId       the resolving curator
 * @param {*}      p.note         curator record, 5–500 after strip (required)
 * @param {*}     [p.ownerReply]  user-facing reply; blank sends a plain thank-you
 * @param {*}     [p.moveToWineId] the wine the reply says the bottle belongs to;
 *   needs an owner reply, which is where the owner reads why (services/moveTarget)
 * @param {'rest'|'mcp'} [p.via]
 * @param {object|null} [p.req]   for audit attribution only
 * @returns {{ok:true, inquiry, notified:number, replySent:string|null, moveTo:object|null}
 *         | {ok:false, code:'invalid_input'|'not_found'|'conflict', message:string}}
 */
async function resolveOwnerInquiry({ inquiryId, userId, note, ownerReply, moveToWineId, via = 'rest', req = null }) {
  // Plain text only, bounded even after strip (proposal-reject hygiene).
  const cleanNote = stripHtml(typeof note === 'string' ? note : '');
  if (!cleanNote || cleanNote.length < NOTE_MIN) {
    return { ok: false, code: 'invalid_input', message: `A resolution note of at least ${NOTE_MIN} characters is required — say what was done with the answers.` };
  }
  if (cleanNote.length > NOTE_MAX) {
    return { ok: false, code: 'invalid_input', message: `Resolution note must be at most ${NOTE_MAX} characters.` };
  }
  if (ownerReply != null && typeof ownerReply !== 'string') {
    return { ok: false, code: 'invalid_input', message: 'The owner reply must be text.' };
  }
  const cleanReply = stripHtml(typeof ownerReply === 'string' ? ownerReply : '');
  if (cleanReply.length > OWNER_REPLY_MAX) {
    return { ok: false, code: 'invalid_input', message: `The owner reply must be at most ${OWNER_REPLY_MAX} characters.` };
  }
  if (!isValidId(String(inquiryId))) {
    return { ok: false, code: 'invalid_input', message: 'inquiry id must be a 24-hex id.' };
  }

  const oid = new mongoose.Types.ObjectId(String(inquiryId));
  // A wine named with the reply is checked against the inquiry's own wine
  // before anything is written. The reply is where the owner reads why, so a
  // target without one is refused.
  let target = { ok: true, wine: null };
  if (moveToWineId !== undefined && moveToWineId !== null && moveToWineId !== '') {
    if (!cleanReply) {
      return { ok: false, code: 'invalid_input', message: 'A wine to move the bottle to needs an owner reply: it is where the owner reads why.' };
    }
    const asked = await WineOwnerInquiry.findById(oid).select('wineDefinition').lean();
    if (!asked) return { ok: false, code: 'not_found', message: 'No inquiry with that id.' };
    target = await findMoveTarget(asked.wineDefinition, moveToWineId);
    if (!target.ok) return target;
  }

  // Atomic claim: only an active row can be resolved, so the second of two
  // concurrent resolves loses cleanly (the wineProposals decide pattern) —
  // which is also what stops two curators double-notifying the same owners.
  const inquiry = await WineOwnerInquiry.findOneAndUpdate(
    { _id: oid, status: { $in: ['open', 'answered'] } },
    { $set: {
      status: 'resolved',
      resolvedBy: userId,
      resolvedAt: new Date(),
      resolutionNote: cleanNote,
      ownerReply: cleanReply || null,
      replyMoveTo: target.wine ? target.wine._id : null,
    } },
    { returnDocument: 'after' }
  ).populate('wineDefinition', 'name producer');

  if (!inquiry) {
    const exists = await WineOwnerInquiry.exists({ _id: oid });
    return exists
      ? { ok: false, code: 'conflict', message: 'This inquiry has already been resolved or closed.' }
      : { ok: false, code: 'not_found', message: 'No inquiry with that id.' };
  }

  const answered = (inquiry.recipients || []).filter((r) => r.response);

  logAudit(req, 'admin.wine.ownerInquiry.resolve',
    { type: 'WineOwnerInquiry', id: inquiry._id },
    {
      wineDefinitionId: inquiry.wineDefinition?._id || inquiry.wineDefinition,
      responses: answered.length,
      note: cleanNote,
      // Length only — the reply is correspondence with named users, not audit
      // detail (same line the respond path draws around the answer text).
      ownerReplyLength: cleanReply.length,
      notified: answered.length,
      ...(target.wine ? { moveToWineId: target.wine._id } : {}),
      ...(via === 'mcp' ? { via: 'mcp' } : {}),
    });
  // The question is settled, and with it what the wine's maturity rows waited for.
  await releaseDeferred([inquiry.wineDefinition?._id || inquiry.wineDefinition]);

  if (answered.length === 0) {
    return { ok: true, inquiry, notified: 0, replySent: cleanReply || null, moveTo: target.wine };
  }

  const label = wineLabel(inquiry.wineDefinition);

  // In-app + push only — the ask is emailed, this thank-you is not: the owner
  // who answered has just been in the app. Best-effort: a
  // notification failure must not un-resolve an inquiry that is already
  // written (the wine-report close draws the same line). The link opens the
  // question, which finds a bottle of the wine the owner can open when they
  // click — the reply shows on its card.
  const fallback = `Thank you — your answer helped settle the record for ${label}.`;
  createNotifications(answered.map((r) => ({
    userId: r.user,
    type: 'owner_inquiry_resolved',
    title: 'A curator replied about your wine',
    message: cleanReply || fallback,
    link: questionLink(inquiry._id),
    category: 'community',
  }))).catch(() => {});

  return { ok: true, inquiry, notified: answered.length, replySent: cleanReply || null, moveTo: target.wine };
}

/**
 * Lazy retention sweep (no cron): OPEN inquiries past expiresAt become
 * 'closed' with resolvedAt stamped, which also arms the model's 180-day TTL
 * hard-delete. Runs ahead of every queue read (admin list, /mine, MCP list)
 * so an expired inquiry can never be answered or resolved late.
 */
async function sweepExpiredInquiries() {
  const now = new Date();
  const res = await WineOwnerInquiry.updateMany(
    { status: 'open', expiresAt: { $lt: now } },
    { $set: { status: 'closed', resolvedAt: now, resolutionNote: EXPIRY_NOTE } }
  );
  const closed = res.modifiedCount || 0;
  if (closed > 0) {
    logAudit(null, 'admin.wine.ownerInquiry.close', {}, { reason: 'expired', count: closed });
  }
  return closed;
}

// A question asked under the current window ends a few milliseconds short of
// "asked + window": its end is set when the document is built, and Mongoose
// stamps createdAt just after. Without this slack every boot would move such
// a question by those milliseconds and write an audit row for nothing.
const EXTEND_SLACK_MS = 60 * 1000;

/**
 * Gives every inquiry still waiting (open or answered) the whole answer
 * window from the day it was asked: a stored `expiresAt` that ends sooner is
 * moved out to it. Closed and resolved inquiries are left as they are. Called
 * by server.js at boot, before the server listens and a sweep can run; a
 * second run finds nothing. Returns the number of inquiries extended.
 */
async function extendAnswerWindows() {
  const wholeWindow = { $add: ['$createdAt', ANSWER_WINDOW_MS] };
  const res = await WineOwnerInquiry.updateMany(
    {
      status: { $in: ['open', 'answered'] },
      createdAt: { $type: 'date' },
      expiresAt: { $type: 'date' },
      $expr: { $lt: ['$expiresAt', { $subtract: [wholeWindow, EXTEND_SLACK_MS] }] },
    },
    [{ $set: { expiresAt: wholeWindow } }],
    { updatePipeline: true }
  );
  const extended = res.modifiedCount || 0;
  if (extended > 0) {
    logAudit(null, 'admin.wine.ownerInquiry.extend', {}, { reason: 'answer_window', days: ANSWER_WINDOW_DAYS, count: extended });
  }
  return extended;
}

/**
 * One page of the curator review queue, needs-attention-first: answered (has
 * owner answers waiting) > open > resolved/closed, newest first within rank —
 * the status enum sorts uselessly on its own, so the rank is derived. Shared
 * by the admin REST list and the MCP list so the two queues can never
 * disagree on order. Returns lean rows WITHOUT population: each surface
 * projects its own privacy level (admin sees recipient emails, the MCP list
 * anonymises recipients entirely).
 */
async function queryInquiryPage(filter, { limit, offset }) {
  const [rows, total, pendingCount, answeredCount] = await Promise.all([
    WineOwnerInquiry.aggregate([
      { $match: filter },
      { $addFields: { _rank: { $switch: {
        branches: [
          { case: { $eq: ['$status', 'answered'] }, then: 0 },
          { case: { $eq: ['$status', 'open'] }, then: 1 },
        ],
        default: 2,
      } } } },
      { $sort: { _rank: 1, createdAt: -1 } },
      { $skip: offset },
      { $limit: limit },
      { $project: { _rank: 0 } },
    ]),
    WineOwnerInquiry.countDocuments(filter),
    WineOwnerInquiry.countDocuments({ status: { $in: ['open', 'answered'] } }),
    WineOwnerInquiry.countDocuments({ status: 'answered' }),
  ]);
  return { rows, total, pendingCount, answeredCount };
}

/**
 * Wine-merge lifecycle (called by performWineMerge, services/wineMergeOps.js):
 * ACTIVE inquiries follow the bottles to the keeper. 'answered' rows always
 * re-point — they carry owner answers that must stay reachable in the queue.
 * The (at most one) 'open' row re-points too, unless the keeper already has
 * its own open inquiry — then it closes with a reason, mirroring the
 * correction-proposal auto-close wording (resolvedBy stays null: lifecycle,
 * not a reviewer's judgement).
 */
async function repointInquiriesForWineMerge(sourceId, targetId, keeperLabel, req = null) {
  const closeNote = `Closed automatically: the wine was merged into "${keeperLabel}". Ask again on that wine if the question still applies.`.slice(0, 500);

  const answered = await WineOwnerInquiry.updateMany(
    { wineDefinition: sourceId, status: 'answered' },
    { $set: { wineDefinition: targetId } }
  );

  const closeOpen = () => WineOwnerInquiry.updateMany(
    { wineDefinition: sourceId, status: 'open' },
    { $set: { status: 'closed', resolvedAt: new Date(), resolutionNote: closeNote } }
  );

  let closedCount = 0;
  let repointedOpen = 0;
  const keeperHasOpen = await WineOwnerInquiry.exists({ wineDefinition: targetId, status: 'open' });
  if (keeperHasOpen) {
    closedCount = (await closeOpen()).modifiedCount || 0;
  } else {
    try {
      repointedOpen = (await WineOwnerInquiry.updateMany(
        { wineDefinition: sourceId, status: 'open' },
        { $set: { wineDefinition: targetId } }
      )).modifiedCount || 0;
    } catch (err) {
      // Raced with a fresh ask on the keeper: the one-open-per-wine index
      // refused the re-point — fall back to the close path.
      if (err?.code !== 11000) throw err;
      closedCount = (await closeOpen()).modifiedCount || 0;
    }
  }

  if (closedCount > 0) {
    logAudit(req, 'admin.wine.ownerInquiry.close',
      { type: 'wine', id: sourceId },
      { reason: 'merge', count: closedCount, targetId });
  }
  return { repointed: repointedOpen + (answered.modifiedCount || 0), closed: closedCount };
}

/**
 * Wine-delete lifecycle: with the wine gone there is nothing left to verify
 * — close every active inquiry with the reason on the row.
 */
async function closeInquiriesForWineDelete(wineId, req = null) {
  const res = await WineOwnerInquiry.updateMany(
    { wineDefinition: wineId, status: { $in: ['open', 'answered'] } },
    { $set: {
      status: 'closed',
      resolvedAt: new Date(),
      resolutionNote: 'Closed automatically: the wine was deleted before the inquiry was resolved.',
    } }
  );
  const closed = res.modifiedCount || 0;
  if (closed > 0) {
    logAudit(req, 'admin.wine.ownerInquiry.close',
      { type: 'wine', id: wineId },
      { reason: 'wine-deleted', count: closed });
  }
  return closed;
}

module.exports = {
  QUESTION_MIN,
  QUESTION_MAX,
  RECIPIENT_CAP,
  NOTE_MIN,
  NOTE_MAX,
  RESPONSE_MAX,
  OWNER_REPLY_MAX,
  REPLY_VISIBLE_DAYS,
  EXPIRY_NOTE,
  buildRecipients,
  createOwnerInquiry,
  resolveOwnerInquiry,
  listInquiriesForRecipient,
  inquiryForRecipient,
  liveBottleLink,
  questionLink,
  openQuestionForRecipient,
  noteBottleMoved,
  respondToOwnerInquiry,
  sweepExpiredInquiries,
  extendAnswerWindows,
  queryInquiryPage,
  repointInquiriesForWineMerge,
  closeInquiriesForWineDelete,
};
