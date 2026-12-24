/**
 * Journal entry operations — ONE implementation for both surfaces (the REST
 * routes in routes/journal.js and the MCP capture_tasting_note tool), so
 * sanitisation, reference validation, the mention-notification policy and
 * audit logging can never drift between the UI and an AI caller. Same pattern
 * as services/bottleOps.js / services/rackOps.js.
 */
const mongoose = require('mongoose');
const JournalEntry = require('../models/JournalEntry');
const Bottle = require('../models/Bottle');
const User = require('../models/User');
const WineDefinition = require('../models/WineDefinition');
const { logAudit } = require('./audit');
const { createNotification } = require('./notifications');
const { stripHtml } = require('../utils/sanitize');
const { readGridPatch, mergeGrid } = require('./tastingGrid');
const { GRID_FIELDS } = require('../config/tastings');
const { isValidId } = require('../utils/validation');
const { getCellarRole } = require('../utils/cellarAccess');

const MAX_PAIRINGS = 20;
// What a pairing's notes hold (models/JournalEntry); the notes saved from a tasting are fitted to it.
const PAIRING_NOTES_MAX = 500;
const MAX_PEOPLE = 20;
const MAX_PHOTOS = 10;
const OCCASIONS = ['dinner', 'tasting', 'celebration', 'casual', 'gift', 'travel', 'other'];

// A pairing's tasting grid (services/tastingGrid), which a tasting's saved
// notes bring along and an edit sends back: one that is none is dropped, like
// the other fields of a pairing.
function gridOf(raw) {
  const { patch } = readGridPatch(raw ?? null, GRID_FIELDS);
  return patch ? mergeGrid(null, patch, GRID_FIELDS) : null;
}

/**
 * The id a pairing names its bottle or its wine by, or null. An entry is sent
 * out with the two in full, so an entry that comes back as it was sent has them
 * so: their id is what is kept, or an edit of its text would cut the line off
 * from its bottle and its wine.
 */
function refOf(raw) {
  const id = raw?._id ?? raw;
  return isValidId(id) || id instanceof mongoose.Types.ObjectId ? id : null;
}

/**
 * Shape-level sanitisation of a journal entry body. Throws { status: 400 }
 * on values that must be rejected rather than silently dropped (mood).
 */
function sanitizeEntry(body) {
  const {
    date, title, occasion, people, pairings, mood, notes, photos, visibility
  } = body;

  const clean = {};

  if (date) clean.date = new Date(date);
  if (title != null) clean.title = stripHtml(String(title)).slice(0, 200);
  if (occasion && OCCASIONS.includes(occasion)) clean.occasion = occasion;
  if (mood != null) {
    const m = parseInt(mood, 10);
    if (Number.isInteger(m) && m >= 1 && m <= 5) clean.mood = m;
    else {
      // Reject instead of silently nulling — a PUT with mood: 7 would
      // otherwise erase the stored value without any indication.
      const err = new Error('Mood must be a whole number between 1 and 5');
      err.status = 400;
      throw err;
    }
  }
  if (notes != null) clean.notes = stripHtml(String(notes)).slice(0, 2000);
  if (visibility && ['private', 'public'].includes(visibility)) clean.visibility = visibility;

  if (Array.isArray(photos)) {
    clean.photos = photos.slice(0, MAX_PHOTOS).filter(p => typeof p === 'string');
  }

  if (Array.isArray(people)) {
    clean.people = people.slice(0, MAX_PEOPLE).map(p => ({
      name: stripHtml(String(p.name || '')).slice(0, 100),
      user: p.user && isValidId(p.user) ? p.user : null
    })).filter(p => p.name.length > 0);
  }

  if (Array.isArray(pairings)) {
    clean.pairings = pairings.slice(0, MAX_PAIRINGS).map(p => ({
      dish: stripHtml(String(p.dish || '')).slice(0, 200),
      bottle: refOf(p.bottle),
      wine: refOf(p.wine),
      wineName: stripHtml(String(p.wineName || '')).slice(0, 200),
      vintage: stripHtml(String(p.vintage || '')).slice(0, 12),
      notes: stripHtml(String(p.notes || '')).slice(0, PAIRING_NOTES_MAX),
      grid: gridOf(p.grid)
    }));
  }

  return clean;
}

/**
 * Ownership/existence validation for the references sanitizeEntry accepted by
 * shape alone. Mirrors sanitizeEntry's style: invalid references
 * are silently dropped (nulled), never a hard 400 — exactly like a malformed
 * ObjectId already is.
 *
 *  - pairings[].bottle must resolve to a bottle the author can access: their
 *    own bottle, or one in a cellar where they hold any role (getCellarRole,
 *    same check the bottles routes use). Otherwise a foreign bottle id would
 *    be populated back as {vintage, wine name/producer/type}.
 *  - pairings[].wine is a public WineDefinition ref → existence check only.
 */
async function validatePairingRefs(clean, userId) {
  if (!Array.isArray(clean.pairings) || clean.pairings.length === 0) return;

  const bottleIds = [...new Set(clean.pairings.filter(p => p.bottle).map(p => String(p.bottle)))];
  if (bottleIds.length) {
    const bottles = await Bottle.find({ _id: { $in: bottleIds } })
      .select('user cellar')
      .populate('cellar', 'user members deletedAt')
      .lean();
    const accessible = new Set(
      bottles
        .filter(b =>
          String(b.user) === String(userId) ||
          (b.cellar && !b.cellar.deletedAt && getCellarRole(b.cellar, userId))
        )
        .map(b => String(b._id))
    );
    for (const p of clean.pairings) {
      if (p.bottle && !accessible.has(String(p.bottle))) p.bottle = null;
    }
  }

  const wineIds = [...new Set(clean.pairings.filter(p => p.wine).map(p => String(p.wine)))];
  if (wineIds.length) {
    const wines = await WineDefinition.find({ _id: { $in: wineIds } }).select('_id').lean();
    const existing = new Set(wines.map(w => String(w._id)));
    for (const p of clean.pairings) {
      if (p.wine && !existing.has(String(p.wine))) p.wine = null;
    }
  }
}

/**
 * Create a journal entry: sanitise → validate refs → create → mention
 * notifications (public entries only) → audit. The single write path for both
 * surfaces. Returns { entry } (unpopulated doc) or { error: {status, message} }.
 *
 * opts.auditMeta rides into the journal.create audit row (e.g. { via: 'mcp' }).
 */
async function createEntry(userId, body, req, opts = {}) {
  let clean;
  try {
    clean = sanitizeEntry(body);
  } catch (err) {
    if (err.status === 400) return { error: { status: 400, message: err.message } };
    throw err;
  }
  if (!clean.date || isNaN(clean.date.getTime())) {
    return { error: { status: 400, message: 'Valid date is required' } };
  }

  await validatePairingRefs(clean, userId);

  const entry = await JournalEntry.create({ user: userId, ...clean });

  // Notify tagged Cellarion users (public entries only). The mention policy
  // lives HERE so no surface can accidentally re-introduce notification spam
  // from private or machine-written entries. Decided from the VALIDATED input
  // (`clean`), not the driver's return value — the created doc echo is a
  // storage detail; the policy input is what was accepted for writing.
  if (clean.visibility === 'public' && clean.people?.some((p) => p.user)) {
    const sender = await User.findById(userId).select('username displayName').lean();
    const senderName = sender?.displayName || sender?.username || 'Someone';
    for (const person of clean.people) {
      if (person.user && String(person.user) !== String(userId)) {
        createNotification(
          person.user,
          'journal_mention',
          'Journal Mention',
          `${senderName} mentioned you in a journal entry: "${clean.title || 'Untitled'}"`,
          // No link: journal entries are private to their owner (there is no
          // route or endpoint to view another user's entry), so a per-entry
          // deep link would 404. Keep the notification informational-only.
          null,
          undefined,
          userId // actor — lets GDPR erasure remove this on the mentioner's deletion
        );
      }
    }
  }

  logAudit(req, 'journal.create', { type: 'journal', id: entry._id }, opts.auditMeta);
  return { entry };
}

/**
 * Update one of the user's entries (owner-scoped): sanitise → validate refs →
 * save → audit. A date that is sent must be a real one, as on create; a field
 * that is not sent keeps what is stored. Called by PUT /api/journal/:id; no
 * MCP tool edits an entry. Returns { entry } (the saved doc), { notFound: true }
 * or { error: { status, message } }.
 */
async function updateEntry(userId, entryId, body, req, opts = {}) {
  if (!isValidId(String(entryId))) return { error: { status: 400, message: 'Invalid ID' } };
  const entry = await JournalEntry.findOne({ _id: entryId, user: userId });
  if (!entry) return { notFound: true };

  let clean;
  try {
    clean = sanitizeEntry(body);
  } catch (err) {
    if (err.status === 400) return { error: { status: 400, message: err.message } };
    throw err;
  }
  if (clean.date !== undefined && isNaN(clean.date.getTime())) {
    return { error: { status: 400, message: 'Valid date is required' } };
  }

  await validatePairingRefs(clean, userId);
  Object.assign(entry, clean);
  await entry.save();

  logAudit(req, 'journal.update', { type: 'journal', id: entry._id }, opts.auditMeta);
  return { entry };
}

/**
 * Delete one of the user's entries (owner-scoped) with the audit row. Returns
 * { deleted: boolean, entry? }. Shared by the REST DELETE route and the MCP
 * tasting-note undo, so a reversal is audited exactly like a manual deletion.
 */
async function deleteEntry(userId, entryId, req, opts = {}) {
  if (!isValidId(String(entryId))) return { deleted: false };
  const entry = await JournalEntry.findOneAndDelete({ _id: entryId, user: userId });
  if (!entry) return { deleted: false };
  logAudit(req, 'journal.delete', { type: 'journal', id: entry._id }, opts.auditMeta);
  return { deleted: true, entry };
}

module.exports = {
  sanitizeEntry, validatePairingRefs, createEntry, updateEntry, deleteEntry,
  OCCASIONS, MAX_PAIRINGS, PAIRING_NOTES_MAX, MAX_PEOPLE,
};
