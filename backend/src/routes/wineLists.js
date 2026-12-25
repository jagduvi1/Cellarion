// Wine lists: /api/wine-lists. A list belongs to its cellar: everyone the cellar
// is shared with may look at its lists, its owner and editors may change them,
// and to anybody else they do not exist (middleware/cellarAccess and
// middleware/wineListAccess, on every route below).
const express = require('express');
const crypto = require('crypto');
const { isDeepStrictEqual } = require('util');
const multer = require('multer');
// The write routes are demo-blocked like their MCP twins —
// an anonymous demo session must not publish a public, branded wine list or
// consume disk with logos and duplicates. Reads stay open for the demo tour.
const { requireAuth, requireNonDemo } = require('../middleware/auth');
const { requireCellarAccess } = require('../middleware/cellarAccess');
const { requireWineListAccess } = require('../middleware/wineListAccess');
const liveWindowLimiter = require('../middleware/liveWindowLimiter');
const asyncHandler = require('../utils/asyncHandler');
const rateLimitsConfig = require('../config/rateLimits');
const { errorBody } = require('../config/errorCodes');
const WineList = require('../models/WineList');
const Cellar = require('../models/Cellar');
const { logAudit, logger } = require('../services/audit');
const { isValidId, coerceStringQuery } = require('../utils/validation');
const { editableCellars } = require('../utils/cellarAccess');
const { generateWineListPdf } = require('../services/wineListPdf');
const { stripImageMetadata } = require('../services/imageSanitizer');
const {
  loadWineMap, loadCellarWines, entryKey, allEntries, addableWineFilter, winesNotTheirs,
} = require('../services/wineListData');
const { loadOwnFields, loadAllFieldValues, loadFieldDefinitions } = require('../services/wineListFieldValues');
const { LOGO_DIR, ensureLogoDir, deleteLogoFile, copyLogoFile } = require('../services/wineListLogos');
const WineDefinition = require('../models/WineDefinition');
const Bottle = require('../models/Bottle');

const router = express.Router();

// Pending-identity wines (a label nobody could read — no producer yet) are
// ordinary wines on the lists of a cellar that holds them: they go on and come
// off like any other. A hidden row that is not the caller's to show, another
// member's private draft above all, is the one wine that cannot be added
// (services/wineListData: addableWineFilter, and loadWineMap for what renders).

// --- Logo upload setup ---
ensureLogoDir();
const logoStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, LOGO_DIR),
  filename: (req, file, cb) => {
    const uuid = crypto.randomUUID();
    const mimeToExt = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
    const ext = mimeToExt[file.mimetype] || '.jpg';
    cb(null, `${uuid}${ext}`);
  }
});
const logoUpload = multer({
  storage: logoStorage,
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp'];
    cb(allowed.includes(file.mimetype) ? null : new Error('Only JPEG, PNG, and WebP images are allowed'), allowed.includes(file.mimetype));
  },
  limits: { fileSize: 5 * 1024 * 1024 }
});

// Per-member cap on the two routes that write a logo file (an upload, or the
// copy a duplicated list gets). Its own counter, on the window and max of the
// photo upload budget, so one admin setting bounds what a member can put on
// disk in a sitting.
const logoFileLimiter = liveWindowLimiter({
  windowMs: () => rateLimitsConfig.get().imageUploadBurst.windowMs,
  max:      () => rateLimitsConfig.get().imageUploadBurst.max,
  keyGenerator: (req) => String(req.user?.id || ''),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    logAudit(req, 'system.rate_limit_exceeded', {}, { limiter: 'wine-list-logo', userId: req.user?.id });
    res.status(429).json({ error: 'Too many logo uploads or list copies. Please wait and try again later.' });
  }
});

// --- Helpers ---

// A save that found the list changed since it was loaded, or no longer valid.
// Answers it and returns true; false leaves the error to the caller.
function answeredSaveRefusal(err, res) {
  if (err.name === 'VersionError') {
    res.status(409).json(errorBody('wine_list_changed'));
    return true;
  }
  if (err.name === 'ValidationError' || err.name === 'CastError') {
    res.status(400).json({ error: 'Invalid wine list data' });
    return true;
  }
  return false;
}

/** Rows of { wine, vintage, bottleSize } with the own field values of the cellar's members beside
 *  each that has any: fieldValues = { <key id>: [{ value, count }] }. The editor prints them itself
 *  (frontend utils/wineListFields), because its preview shows choices that are not saved yet. */
async function withFieldValues(rows, cellar) {
  const lineOf = (row) => ({ wine: String(row.wine._id), vintage: row.vintage, bottleSize: row.bottleSize });
  const values = await loadAllFieldValues(cellar, rows.map(lineOf));
  return rows.map((row) => {
    const fieldValues = values.get(entryKey(lineOf(row)));
    return fieldValues ? { ...row, fieldValues } : row;
  });
}

// What PUT /:id writes. Publishing, the share link and the logo have routes of
// their own; a save never touches them, so it cannot undo one that arrives
// between its read and its write.
const SAVED_FIELDS = ['name', 'structureMode', 'language', 'sections', 'autoGrouping', 'autoGroupEntries', 'layout'];
const SAVED_BRANDING = ['restaurantName', 'tagline', 'footerText'];

/** Put the parts of a save's body that were sent on the list. */
function applySave(wineList, body) {
  for (const field of SAVED_FIELDS) {
    if (body[field] !== undefined) wineList[field] = body[field];
  }
  // One by one, never `branding` as a whole: logoUrl is server-generated by the
  // logo route only. A client-supplied value would flow into path.join() during
  // PDF rendering (path traversal).
  if (body.branding !== undefined) {
    for (const field of SAVED_BRANDING) wineList.set(`branding.${field}`, body.branding?.[field]);
  }
  // A client that sends groupBy without `levels` predates nested grouping:
  // its single level wins, so stored levels must not silently override it.
  if (body.autoGrouping && typeof body.autoGrouping === 'object' && !Array.isArray(body.autoGrouping.levels)) {
    wineList.autoGrouping.levels = [];
  }
}

const holdsNull = (rows) => rows === null || (Array.isArray(rows) && rows.includes(null));

/** A container of a save that is null, or has a null in it: Mongoose would store it, and nothing can read such a list. */
const hasNullContainer = ({ sections, autoGroupEntries }) => holdsNull(sections) || holdsNull(autoGroupEntries)
  || (Array.isArray(sections) && sections.some((s) => holdsNull(s?.entries)));

/** What a save writes, as plain values, to see whether one would change anything. */
function savedPart(wineList) {
  const list = wineList.toObject();
  return JSON.parse(JSON.stringify([
    ...SAVED_FIELDS.map((field) => list[field] ?? null),
    ...SAVED_BRANDING.map((field) => list.branding?.[field] ?? null),
  ]));
}

/** The wines on a list, in the container it uses and in the one it does not. */
const wineIdsOf = (wineList) => new Set(
  [...wineList.autoGroupEntries, ...wineList.sections.flatMap((s) => s.entries)].map((e) => String(e.wine)));

// =====================================================================
// Authenticated routes
// =====================================================================

// GET /api/wine-lists?cellar=:cellarId — the wine lists of a cellar
router.get('/', requireAuth, requireCellarAccess('viewer'), asyncHandler(async (req, res) => {
  const lists = await WineList.find({ cellar: req.cellar._id })
    .select('name structureMode isPublished shareToken createdAt updatedAt')
    .sort({ updatedAt: -1 })
    .lean();
  res.json(lists);
}));

// GET /api/wine-lists/cellar-wines?cellar=:cellarId&currency=:code — distinct
// wines in the cellar (active bottles grouped by wine + vintage + size, with
// stock and average purchase price) for the editor's picker. `currency` is the
// list's: the averages are in it, and null where today's rates cannot convert.
// Without it they are in whatever each wine was bought in. A row that an own
// field of a member has a value for carries it in fieldValues, and one with a
// note on its bottles the text a list shows of it in note, as resolvedWines does.
router.get('/cellar-wines', requireAuth, requireCellarAccess('viewer'), asyncHandler(async (req, res) => {
  const wines = await loadCellarWines(req.cellar._id, req.user.id, { currency: coerceStringQuery(req.query.currency) });
  res.json(await withFieldValues(wines, req.cellar));
}));

// POST /api/wine-lists — create a new wine list
router.post('/', requireAuth, requireNonDemo, requireCellarAccess('editor'), asyncHandler(async (req, res) => {
  const { name } = req.body;
  if (!name) return res.status(400).json({ error: 'cellar and name are required' });

  const wineList = new WineList({
    cellar: req.cellar._id,
    user: req.cellar.user, // the cellar owner's, like a bottle or a rack an editor adds
    name,
    structureMode: req.body.structureMode || 'auto',
  });

  // Inherit the currency of whoever makes it so a Swedish list doesn't start life in $
  if (typeof req.body.currency === 'string' && req.body.currency.trim()) {
    wineList.layout.currency = req.body.currency.trim().slice(0, 10);
  }
  if (typeof req.body.currencySymbol === 'string' && req.body.currencySymbol.trim()) {
    wineList.layout.currencySymbol = req.body.currencySymbol.trim().slice(0, 5);
  }

  try {
    await wineList.save();
  } catch (err) {
    if (answeredSaveRefusal(err, res)) return;
    throw err;
  }
  logAudit(req, 'winelist.create', { type: 'winelist', id: wineList._id, cellarId: wineList.cellar }, { name });
  res.status(201).json(wineList);
}));

// GET /api/wine-lists/:id — get wine list details.
// resolvedWines carries the populated wine + live stock for every entry, so
// the editor can label entries whose wine has no active bottles left (those
// are absent from the cellar-wines picker data). userRole is the caller's role
// in the cellar; __v the version a save may state (PUT, expectVersion).
router.get('/:id', requireAuth, requireWineListAccess('viewer'), asyncHandler(async (req, res) => {
  const { wineList, cellar } = req;
  const wineMap = await loadWineMap(wineList, cellar, { notes: true });
  const rows = [...wineMap.entries()].map(([key, v]) => {
    const [, vintage, bottleSize] = key.split('|');
    return { key, wine: v.wine, vintage, bottleSize, stock: v.stock, avgPrice: v.avgPrice, ...(v.note ? { note: v.note } : {}) };
  });
  const resolvedWines = await withFieldValues(rows, cellar);

  res.json({ ...wineList.toObject(), resolvedWines, userRole: req.cellarRole });
}));

// GET /api/wine-lists/:id/own-fields — { keys: [{ _id, name, type, unit,
// enumOptions, member? }] }: the own data fields the list's editor can offer,
// of everyone with access to the cellar. `member` is the display name of the
// member whose field it is, only on fields that share their name with another
// member's.
router.get('/:id/own-fields', requireAuth, requireWineListAccess('viewer'), asyncHandler(async (req, res) => {
  res.json({ keys: await loadFieldDefinitions(req.wineList, req.cellar) });
}));

// PUT /api/wine-lists/:id — update wine list
//
// Several people can have one list open, and the editor saves on its own.
// `expectVersion` is the __v of the list as the client read it, or as its last
// save answered it: a save made on an older one is refused, never written over
// what somebody else changed. Not sent → not checked.
router.put('/:id', requireAuth, requireNonDemo, requireWineListAccess('editor'), asyncHandler(async (req, res) => {
  const { wineList } = req;
  const { expectVersion } = req.body;
  if (expectVersion !== undefined && !Number.isInteger(expectVersion)) {
    return res.status(400).json({ error: 'expectVersion must be the __v of the wine list as you read it' });
  }
  if (hasNullContainer(req.body)) return res.status(400).json({ error: 'Invalid wine list data' });

  const before = savedPart(wineList);
  const had = wineIdsOf(wineList);
  try {
    applySave(wineList, req.body);
    await wineList.validate();
    // A save whose answer got lost is sent again. It writes nothing, so it is
    // over nobody's change, and its answer brings the client up to date.
    if (isDeepStrictEqual(savedPart(wineList), before)) return res.json(wineList);
    if (expectVersion !== undefined && expectVersion !== wineList.__v) {
      return res.status(409).json(errorBody('wine_list_changed'));
    }
    const notTheirs = await winesNotTheirs(req.user.id, [...wineIdsOf(wineList)].filter((id) => !had.has(id)));
    // The ids they sent, not a name: a stranger's hidden wine stays hidden.
    if (notTheirs.length) return res.status(400).json(errorBody('wine_list_private_wine', { wineIds: notTheirs }));
    await wineList.save();
  } catch (err) {
    if (answeredSaveRefusal(err, res)) return;
    throw err;
  }
  logAudit(req, 'winelist.update', { type: 'winelist', id: wineList._id, cellarId: wineList.cellar });
  res.json(wineList);
}));

// POST /api/wine-lists/:id/add-bottles — put the wines of MANY bottles on a
// list in one step (the cellar view's select mode).
// Entries are wine + vintage + size, so a case of twelve becomes ONE line, and
// a wine already on the list is reported as skipped, never duplicated. Same
// rules as the MCP add_to_list tool: writes go to the ACTIVE container only, a
// custom-structured list needs a section (created if new) unless it has
// exactly one. A bottle may be in any cellar the caller can edit. Prices are
// left for the editor: a menu price is a decision, not a purchase price.
// Body:     { bottleIds: string[] (≤500), section?: string }
// Response: { added, skipped: [{ id, reason }], list: { _id, name } }
//   reason ∈ 'not_found', 'no_wine' (none, or another member's private draft),
//   'already_on_list'
router.post('/:id/add-bottles', requireAuth, requireWineListAccess('editor'), asyncHandler(async (req, res) => {
  const { wineList } = req;
  const { bottleIds, section } = req.body || {};
  if (!Array.isArray(bottleIds) || bottleIds.length === 0) {
    return res.status(400).json({ error: 'bottleIds must be a non-empty array' });
  }
  if (bottleIds.length > 500) return res.status(400).json({ error: 'At most 500 bottles per request' });
  if (!bottleIds.every(isValidId)) {
    return res.status(400).json({ error: 'bottleIds must be valid bottle ids' });
  }

  // Target container, resolved exactly as the MCP tool does.
  let container;
  if (wineList.structureMode === 'custom') {
    const wanted = typeof section === 'string' ? section.trim().slice(0, 200) : '';
    if (!wanted) {
      if (wineList.sections.length !== 1) {
        return res.status(400).json({ error: 'This list uses custom sections — choose a section' });
      }
      container = wineList.sections[0].entries;
    } else {
      let sec = wineList.sections.find((s) => s.title.toLowerCase() === wanted.toLowerCase());
      if (!sec) {
        wineList.sections.push({ title: wanted, sortOrder: wineList.sections.length, entries: [] });
        sec = wineList.sections[wineList.sections.length - 1];
      }
      container = sec.entries;
    }
  } else {
    container = wineList.autoGroupEntries;
  }

  const ids = [...new Set(bottleIds.map(String))];
  const bottles = await Bottle.find({ _id: { $in: ids } }).select('cellar wineDefinition vintage bottleSize').lean();
  const byId = new Map(bottles.map((b) => [String(b._id), b]));
  const editable = new Set((await Cellar
    .find({ _id: { $in: [...new Set(bottles.map((b) => String(b.cellar)))] }, ...editableCellars(req.user.id) })
    .distinct('_id')).map(String));
  const wineIds = [...new Set(bottles.map((b) => b.wineDefinition && String(b.wineDefinition)).filter(Boolean))];
  const wines = wineIds.length
    ? await WineDefinition.find(await addableWineFilter(req.user.id, wineIds)).select('_id').lean()
    : [];
  const knownWine = new Set(wines.map((w) => String(w._id)));

  const keyOf = (wine, vintage, bottleSize) => entryKey({
    wine: String(wine),
    vintage: (vintage || 'NV').trim() || 'NV',
    bottleSize: (bottleSize || '750ml').trim() || '750ml',
  });
  // What is already on the list — EVERY active container, not only the one
  // this request writes to (a custom list's other sections count, as the
  // MCP add_to_list check does) — plus what this request adds.
  const present = new Set(allEntries(wineList).map((e) => keyOf(e.wine, e.vintage, e.bottleSize)));

  let added = 0;
  const skipped = [];
  for (const id of ids) {
    const b = byId.get(id);
    if (!b || !editable.has(String(b.cellar))) { skipped.push({ id, reason: 'not_found' }); continue; }
    const wineId = b.wineDefinition ? String(b.wineDefinition) : null;
    if (!wineId || !knownWine.has(wineId)) { skipped.push({ id, reason: 'no_wine' }); continue; }
    const key = keyOf(wineId, b.vintage, b.bottleSize);
    if (present.has(key)) { skipped.push({ id, reason: 'already_on_list' }); continue; }
    present.add(key);
    const [, vintage, bottleSize] = key.split('|');
    container.push({ wine: b.wineDefinition, vintage, bottleSize, sortOrder: container.length });
    added++;
  }

  if (added > 0) {
    try {
      await wineList.save();
    } catch (err) {
      // The sentence says how many wines a list can have.
      if (err.name === 'ValidationError') return res.status(400).json({ error: err.message });
      if (answeredSaveRefusal(err, res)) return;
      throw err;
    }
    logAudit(req, 'winelist.entry.add',
      { type: 'winelist', id: wineList._id, cellarId: wineList.cellar },
      { added, requested: ids.length, via: 'bulk' });
  }

  res.json({ added, skipped, list: { _id: wineList._id, name: wineList.name } });
}));

// DELETE /api/wine-lists/:id
router.delete('/:id', requireAuth, requireWineListAccess('editor'), asyncHandler(async (req, res) => {
  const wineList = await WineList.findOneAndDelete({ _id: req.wineList._id });
  if (!wineList) return res.status(404).json(errorBody('wine_list_not_found'));

  deleteLogoFile(wineList.branding?.logoUrl);
  logAudit(req, 'winelist.delete', { type: 'winelist', id: wineList._id, cellarId: wineList.cellar });
  res.json({ message: 'Wine list deleted' });
}));

// POST /api/wine-lists/:id/duplicate — copy a list (e.g. Spring → Summer menu)
router.post('/:id/duplicate', requireAuth, requireNonDemo, logoFileLimiter, requireWineListAccess('editor'), asyncHandler(async (req, res) => {
  const source = req.wineList.toObject();
  const { _id, shareToken, shareTokenCreatedAt, createdAt, updatedAt, __v, ...rest } = source;

  // The copy gets its own logo FILE, not just the same URL — otherwise
  // deleting or re-uploading on either list unlinks the other's logo
  if (rest.branding?.logoUrl) {
    rest.branding = { ...rest.branding, logoUrl: copyLogoFile(rest.branding.logoUrl) };
  }

  const copy = new WineList({
    ...rest,
    user: req.cellar.user,
    name: `${source.name} (copy)`.slice(0, 200),
    isPublished: false,
  });
  try {
    await copy.save();
  } catch (err) {
    // No list points at the copied file: it goes with the failed save.
    deleteLogoFile(rest.branding?.logoUrl);
    if (answeredSaveRefusal(err, res)) return;
    throw err;
  }

  logAudit(req, 'winelist.duplicate', { type: 'winelist', id: copy._id, cellarId: copy.cellar }, { sourceId: source._id });
  res.status(201).json(copy);
}));

// POST /api/wine-lists/:id/publish — generate token and publish.
// Two writes of these fields alone, not a save(): a list that is open in an
// editor keeps its version, so its next autosave is not taken for an old one.
router.post('/:id/publish', requireAuth, requireNonDemo, requireWineListAccess('editor'), asyncHandler(async (req, res) => {
  const { wineList } = req;
  const tooMany = WineList.entryCapError(wineList);
  if (tooMany) return res.status(400).json({ error: tooMany.message });

  const now = new Date();
  // Only a list without a link gets one: of two people who publish it at the
  // same moment, both answer the same link, and an old one keeps working.
  await WineList.updateOne(
    { _id: wineList._id, shareToken: null },
    { $set: { shareToken: crypto.randomBytes(32).toString('hex'), shareTokenCreatedAt: now } });
  const published = await WineList.findOneAndUpdate(
    { _id: wineList._id },
    { $set: { isPublished: true, updatedAt: now } },
    { returnDocument: 'after' }).select('shareToken').lean();
  if (!published) return res.status(404).json(errorBody('wine_list_not_found'));

  logAudit(req, 'winelist.publish', { type: 'winelist', id: wineList._id, cellarId: wineList.cellar });
  res.json({ shareToken: published.shareToken, isPublished: true });
}));

// POST /api/wine-lists/:id/unpublish — disable public URL
router.post('/:id/unpublish', requireAuth, requireWineListAccess('editor'), asyncHandler(async (req, res) => {
  const { wineList } = req;
  // Not a save(): that validates the whole stored list and its version, and a
  // list with a value over a later limit, or one being edited right now, must
  // still come offline.
  const { modifiedCount } = await WineList.updateOne(
    { _id: wineList._id, isPublished: true },
    { $set: { isPublished: false, updatedAt: new Date() } });
  if (modifiedCount) logAudit(req, 'winelist.unpublish', { type: 'winelist', id: wineList._id, cellarId: wineList.cellar });

  res.json({ isPublished: false });
}));

// GET /api/wine-lists/:id/preview-pdf — generate PDF preview (authenticated)
router.get('/:id/preview-pdf', requireAuth, requireWineListAccess('viewer'), asyncHandler(async (req, res) => {
  const { wineList, cellar } = req;
  const [wineMap, ownFields] = await Promise.all([loadWineMap(wineList, cellar), loadOwnFields(wineList, cellar)]);

  // Build public URL for QR code if published — points at the web menu.
  // /menu is a frontend route; without FRONTEND_URL fall back to the
  // self-referencing PDF URL (valid on whatever host serves the API).
  let publicUrl = null;
  if (wineList.isPublished && wineList.shareToken) {
    publicUrl = process.env.FRONTEND_URL
      ? `${process.env.FRONTEND_URL}/menu/${wineList.shareToken}`
      : `${req.protocol}://${req.get('host')}/api/wine-lists/public/${wineList.shareToken}/pdf`;
  }

  let pdfStream;
  try {
    pdfStream = await generateWineListPdf(wineList, wineMap, { publicUrl, ownFields, isGone: () => res.destroyed });
  } catch (err) {
    if (err.code !== 'busy') throw err;
    return res.status(503).set('Retry-After', '10').json({ error: 'Many wine lists are being printed right now. Try again in a moment.' });
  }
  if (!pdfStream) return undefined;

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(wineList.name || 'wine-list')}.pdf"`);
  pdfStream.pipe(res);
}));

// Wrap multer so its errors become 4xx instead of a masked 500 from the
// central handler (same pattern as cellarImport.js / images.js).
function handleLogoUpload(req, res, next) {
  logoUpload.single('logo')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Logo too large (max 5 MB)' });
      return res.status(400).json({ error: err.message || 'Invalid logo upload' });
    }
    next();
  });
}

// POST /api/wine-lists/:id/logo — upload restaurant logo
//
// The access check runs BEFORE the upload is stored: a request for a list the
// caller may not change is answered without a file ever reaching the disk. A
// stored file that no list comes to point at is removed on every way out:
// nothing else ever finds a logo except through a list's branding.logoUrl.
router.post('/:id/logo', requireAuth, requireNonDemo, logoFileLimiter, requireWineListAccess('editor'), handleLogoUpload, asyncHandler(async (req, res) => {
  const { wineList } = req;
  if (!req.file) return res.status(400).json({ error: 'No logo file provided' });
  const uploadedLogoUrl = `wine-list-logos/${req.file.filename}`;

  // Re-encode in place to strip EXIF/GPS metadata — logos shot on a phone
  // embed location, and the file ends up in shared/public PDFs.
  try {
    await stripImageMetadata(req.file.path);
  } catch (err) {
    logger.warn({ err, wineListId: String(wineList._id) }, 'Logo sanitization failed');
    deleteLogoFile(uploadedLogoUrl);
    return res.status(400).json({ error: 'Logo could not be processed — the file may be corrupt or too large' });
  }

  // A write of this field alone, as for publishing: the editor saves on its own
  // while a logo uploads, and neither may refuse the other. It answers the list
  // as it was, so of two uploads at once each removes the file it replaced.
  let previous;
  try {
    previous = await WineList.findOneAndUpdate(
      { _id: wineList._id },
      { $set: { 'branding.logoUrl': uploadedLogoUrl, updatedAt: new Date() } },
      { returnDocument: 'before' }).select('branding.logoUrl').lean();
  } catch (err) {
    deleteLogoFile(uploadedLogoUrl);
    throw err;
  }
  if (!previous) {
    deleteLogoFile(uploadedLogoUrl);
    return res.status(404).json(errorBody('wine_list_not_found'));
  }
  deleteLogoFile(previous.branding?.logoUrl);

  logAudit(req, 'winelist.logo', { type: 'winelist', id: wineList._id, cellarId: wineList.cellar });
  res.json({ logoUrl: uploadedLogoUrl });
}));

// GET /api/wine-lists/:id/stats — stock count + profit margin per entry
router.get('/:id/stats', requireAuth, requireWineListAccess('viewer'), asyncHandler(async (req, res) => {
  const { wineList } = req;
  const wineMap = await loadWineMap(wineList, req.cellar, { notes: false });

  // Build stats per distinct wine on the list. Out-of-stock wines stay
  // visible with stockCount 0 — that's the restock warning, not a reason
  // to hide the row.
  const stats = [];
  const seen = new Set();
  let totalRevenue = 0;
  let totalCost = 0;

  for (const entry of allEntries(wineList)) {
    const key = entryKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);

    const info = wineMap.get(key);
    if (!info) continue; // wine no longer in the registry

    const stockCount = info.stock;
    const avgCost = info.avgPrice;
    const listPrice = entry.listPrice != null ? entry.listPrice : avgCost;
    const margin = (avgCost != null && listPrice != null && avgCost > 0)
      ? Math.round(((listPrice - avgCost) / avgCost) * 100)
      : null;

    if (listPrice != null) totalRevenue += listPrice * stockCount;
    if (avgCost != null) totalCost += avgCost * stockCount;

    stats.push({
      key,
      wineName: info.wine.name || 'Unknown',
      producer: info.wine.producer || '',
      vintage: entry.vintage || 'NV',
      bottleSize: entry.bottleSize || '750ml',
      byGlass: !!entry.byGlass,
      glassPrice: entry.byGlass && entry.glassPrice != null ? Math.round(entry.glassPrice) : null,
      stockCount,
      purchasePrice: avgCost != null ? Math.round(avgCost) : null,
      listPrice: listPrice != null ? Math.round(listPrice) : null,
      marginPercent: margin,
    });
  }

  const totalMargin = totalCost > 0 ? Math.round(((totalRevenue - totalCost) / totalCost) * 100) : null;

  res.json({
    entries: stats,
    summary: {
      totalWines: stats.length,
      totalBottlesInStock: stats.reduce((sum, s) => sum + s.stockCount, 0),
      potentialRevenue: Math.round(totalRevenue),
      totalCost: Math.round(totalCost),
      overallMarginPercent: totalMargin,
    },
  });
}));

module.exports = router;
