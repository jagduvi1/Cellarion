/**
 * A member tells Cellarion about a wine it does not know: the body behind POST
 * /api/wines/tell (routes/wines.js), for an add-on's key, and the third twin of
 * services/apiBottleAdd and services/apiWishlistAdd. The wine is resolved by
 * services/apiWineResolve like theirs. No AI is asked. There is no MCP twin: an
 * assistant has request_wine_addition.
 *
 * The wine becomes a row that waits for a curator, the member's own as any add of
 * theirs would make it, with a tip on it (models/WineTip). On a server that makes its
 * members' wines public at once it is public at once too, and there is nobody to tell.
 *
 * Nobody learns here that others told the wine: a member who tells one that another
 * told gets a row of their own and the answer of the first (services/wineTips).
 */
const BottleImage = require('../models/BottleImage');
const WineDefinition = require('../models/WineDefinition');
const WineTip = require('../models/WineTip');
const { ADDON_LIMITS } = require('../config/addOnRights');
const { errorBody } = require('../config/errorCodes');
const { takeOne, addOnNewWineAllowance } = require('./addOnUsage');
const { apiNewWine, apiWineIdentity, publicWineUrl, registryWineIds } = require('./apiNewWines');
const { resolveApiWine } = require('./apiWineResolve');
const { logAudit } = require('./audit');
const { persistLabelScan } = require('./imageOps');
const { unlinkImageFiles } = require('./imageProcessor');
const { encodeKeptPhoto } = require('./photoFormat');
const { recordRead, readerFor } = require('./registryReadTracker');
const { WAITING, isWaiting, wordsOf, settleTips } = require('./wineTips');
const inTurn = require('../utils/inTurn');

// A small file can open to a huge canvas, and a photo of a label needs far less than
// the 64 megapixels an upload may have (services/imageSanitizer MAX_PIXELS).
const MAX_PHOTO_PIXELS = 4096 * 4096;
const NAMES = [{ path: 'country', select: 'name' }, { path: 'region', select: 'name' }];

/** There is nothing to tell: the member can see the wine. `country` and `region` must be populated. */
async function knownWine(wine, req, { created = false } = {}) {
  if (!created) await recordRead(readerFor(req), registryWineIds([wine]));
  return { status: 200, body: { wine: { ...apiWineIdentity(wine), url: publicWineUrl(wine) } } };
}

/**
 * The photo as Cellarion keeps one: upright, no larger than its other photos, and
 * drawn anew, so without what the phone wrote into the file (the place, the time,
 * the device). Throws on anything that is no JPEG, PNG or WebP, or too large to open.
 */
async function labelPhoto(sent) {
  // Buffer.from makes room for as much as an object says it holds.
  if (typeof sent !== 'string') throw new Error('Not a photo in base64');
  return encodeKeptPhoto(Buffer.from(sent, 'base64'), { maxPixels: MAX_PHOTO_PIXELS });
}

/**
 * Whether a waiting row that was there already is the wine the member means now. One
 * key can stand for several wines (a red and a white, a Riserva), and the member has
 * one row for it. Held against what they said when they told it, as a curator can have
 * corrected the row since; against the row itself when they have only added the wine.
 */
async function meansThisRow(wine, words, req) {
  const told = await WineTip.findOne({ user: req.user.id, wineDefinition: wine._id }).select('words').lean();
  return words === (told ? told.words : wordsOf(wine));
}

/**
 * The new wines this telling may make: today's allowance, or none while as many of
 * the member's wait for a curator as may. One they told before is no new wine, and can
 * always be told again. Tellings in flight together read the same number, so a burst
 * can pass the limit by what the day still allows.
 */
async function tellingAllowance(req, newWines) {
  // Of all their add-ons, and of this one: a faulty one must not take the place of the others.
  const mine = { user: req.user.id };
  const [all, its] = await Promise.all([WineTip.countDocuments(mine), WineTip.countDocuments({ ...mine, addOn: req.apiToken.addOn.clientId })]);
  const { toldWaiting, toldWaitingPerAddOn } = ADDON_LIMITS;
  if (all < toldWaiting && its < toldWaitingPerAddOn) return addOnNewWineAllowance(req, newWines);
  const limit = all < toldWaiting ? toldWaitingPerAddOn : toldWaiting;
  return { left: 0, refusal: { status: 429, body: errorBody('told_wines_waiting', { limit }), freesKey: true } };
}

/**
 * The member's row for the wine they tell, with their tip on it: { wine }. Or { answer }:
 * there is no room for it, or nothing to tell.
 */
async function rowToTell(newWine, newWines, req) {
  const { answer, wine, created } = await resolveApiWine({ newWine }, req, { allowance: await tellingAllowance(req, newWines) });
  if (answer) return { answer };
  if (!isWaiting(wine)) return { answer: await knownWine(wine, req, { created }) };
  const words = wordsOf(newWine);
  if (!created && !(await meansThisRow(wine, words, req))) return { answer: await knownWine(wine, req) };
  await putTip(wine, words, req);
  return { wine };
}

/** Put the member's tip on their row. Told again, it is kept as long as a new one. */
async function putTip(wine, words, req) {
  const put = () => WineTip.updateOne({ user: req.user.id, wineDefinition: wine._id }, { $set: { words, toldAt: new Date() }, $setOnInsert: { addOn: req.apiToken.addOn.clientId } }, { upsert: true });
  // Two at the same moment both make the row, and the unique index lets one of them.
  const { upsertedCount } = await put().catch((err) => { if (err?.code === 11000) return put(); throw err; });
  if (upsertedCount) logAudit(req, 'wine.tell', { type: 'wine', id: wine._id }, { via: 'api', name: wine.name, producer: wine.producer || null });
}

/** A photo that nothing points at, which no sweep would find. */
async function dropPhoto(image) {
  await unlinkImageFiles(image);
  await BottleImage.deleteOne({ _id: image._id });
}

/**
 * Keep the photo as the row's label scan, and return it. A row has one, and the first
 * stays. But where a curator said that the label names no producer, another photo is
 * what can change that: it takes the place of the first, and the row is back in the
 * curators' list.
 */
async function keepPhoto(photo, wine, req) {
  const judged = wine.identityUnavailable === true;
  if (!judged && (wine.scanImage || wine.scanImageBack)) return null;
  const image = await persistLabelScan({ buffer: photo, userId: req.user.id, wineDefinition: wine._id });
  if (!image) return null;
  const before = await WineDefinition.findOneAndUpdate(
    { _id: wine._id, ...WAITING, ...(judged ? { identityUnavailable: true } : { scanImage: null, scanImageBack: null }) },
    { $set: { scanImage: image._id, ...(judged ? { identityUnavailable: false } : {}) } },
  ).select('scanImage').lean();
  if (!before) {
    // Another request was first, or the row is not waiting any more.
    await dropPhoto(image);
    return null;
  }
  const first = before.scanImage && await BottleImage.findOne({ _id: before.scanImage, uploadedBy: req.user.id });
  if (first) await dropPhoto(first);
  if (judged) logAudit(req, 'wine.tell', { type: 'wine', id: wine._id }, { via: 'api', backInQueue: true });
  return image;
}

/**
 * Tell Cellarion about one wine for the member an add-on acts for.
 * REST: POST /api/wines/tell. Returns the answer for utils/apiAnswer: 201
 * { told, wine } for a wine that waits for a curator now; 200 { wine } for one that the
 * member can see and that is not told by this, and 200 { candidates } for one that may
 * be known; or a refusal.
 *
 * @param {object} req
 * @param {{ newWine: object, photo?: string }} body `photo`: a JPEG, PNG or WebP of
 *   the front label in base64
 */
async function tellApiWine(req, body) {
  const newWine = apiNewWine(body?.newWine);
  if (!newWine) return { status: 400, body: { error: 'A wine (newWine) is required' } };

  const { refusal, newWines } = await takeOne(req, 'adds');
  if (refusal) return refusal;

  // Before the wine, so that a photo nobody can open leaves nothing behind.
  let photo;
  try {
    photo = body.photo == null ? null : await labelPhoto(body.photo);
  } catch {
    return { status: 400, body: errorBody('label_photo_invalid') };
  }

  // One at a time for a member: how many wait is counted first, and the tip is put last.
  const { answer, wine } = await inTurn(req.user.id, () => rowToTell(newWine, newWines, req));
  if (answer) return answer;
  const image = photo && await keepPhoto(photo, wine, req);

  // Read after the tip was put: a curator who publishes from here on finds it.
  const now = await WineDefinition.findById(wine._id).populate(NAMES).lean();
  if (!now) {
    if (image) await dropPhoto(image);
    return { status: 409, body: { error: 'This wine was changed at the same moment. Send the request again.' }, freesKey: true };
  }
  if (isWaiting(now)) return { status: 201, body: { told: true, wine: { name: now.name, producer: now.producer || null } } };
  settleTips(now._id); // not waited for, and it never throws
  return knownWine(now, req);
}

module.exports = { tellApiWine };
