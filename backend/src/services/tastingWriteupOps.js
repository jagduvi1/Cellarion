/**
 * The write-up of a closed tasting — the ONE implementation behind REST PUT
 * /api/tastings/:id/writeup and MCP publish_tasting_writeup: its host saves the
 * text, publishes the page and takes it down again; and a moderator takes a page
 * down. What a page holds and who sees what of a write-up is
 * services/tastingWriteup, the reports on one services/tastingWriteupReports.
 *
 * Text and publication are one update. What is sent with "publish" is what goes
 * public, so an older text saved in between is never published by it. A page has
 * a link of its own for each publication: once it is taken down the link is dead
 * for good, and the next publication makes another one.
 */
const crypto = require('crypto');
const Tasting = require('../models/Tasting');
const User = require('../models/User');
const { isValidId } = require('../utils/validation');
const { stripHtml } = require('../utils/sanitize');
const { logAudit, logger } = require('./audit');
const { LIMITS } = require('../config/tastings');
const { freezeResults } = require('./tastingOps');
const { isPublished, awaitsNewText } = require('./tastingWriteup');
const { resolveWriteupReports } = require('./tastingWriteupReports');
const { REFUSE, DEMO_REFUSAL, invalid, refuse, loadForHost, auditDetail } = require('./tastingShared');

// What MongoDB answers where a unique index says no.
const DUPLICATE_KEY = 11000;
// As much raw text as utils/sanitize stripHtml reads; it drops the rest without a word.
const RAW_MAX = 10000;

// 22 characters, the shape services/tastingShared JOIN_CODE reads.
const mintToken = () => crypto.randomBytes(16).toString('base64url');

/**
 * What the host typed, as it is kept: plain text with its line breaks. A tab is
 * a space. Other control characters go, and with them the marks that turn the
 * direction of writing around, which can make a line read as another one.
 * → { text } | { error }
 */
function cleanWriteupText(raw) {
  if (raw === null) return { text: '' };
  if (typeof raw !== 'string') return invalid('text must be text');
  if (raw.length > RAW_MAX) return invalid(`text too long (max ${LIMITS.writeup} characters)`);
  const text = stripHtml(raw)
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/(?!\n)\p{Cc}/gu, '')
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > LIMITS.writeup ? invalid(`text too long (max ${LIMITS.writeup} characters)`) : { text };
}

/** What this request changes on the write-up as it was read. → { live, textChanged, publishing, unpublishing, changed: [names] } */
function changeOf(tasting, { text, published }) {
  const live = isPublished(tasting);
  const textChanged = text !== undefined && text !== (tasting.writeup?.text || '');
  const publishing = published === true && !live;
  const unpublishing = published === false && live;
  return { live, textChanged, publishing, unpublishing, changed: [textChanged && 'text', (publishing || unpublishing) && 'published'].filter(Boolean) };
}

/** Why these words may not be put before the public, or null. A draft and a page taken down by its host are never refused. */
async function publicRefusal(req, tasting, does, { published, shown }) {
  const { live, textChanged, publishing, unpublishing } = does;
  if (!publishing && !(live && textChanged && !unpublishing)) return null;
  // They meant to save a draft, on a screen that has not heard of the publication.
  if (shown?.published === false && published === undefined) return REFUSE.changed();
  if (req.user.isDemo) return DEMO_REFUSAL();
  const member = await User.findById(req.user.id).select('discussionBan');
  if (member && member.isDiscussionBanned()) return refuse(403, { error: 'You are banned from discussions, so you cannot publish a write-up or change one that is published.' });
  if (publishing && !textChanged && awaitsNewText(tasting.writeup)) return REFUSE.writeupTakenDown();
  return null;
}

/** The one write: null when the write-up is no longer as it was read. */
async function storeWriteup(tasting, does, text) {
  const { token, takenDownAt } = tasting.writeup || {};
  const now = new Date();
  try {
    return await Tasting.findOneAndUpdate(
      // Published by the same link, or not at all, and no moderator in between. Null is also "never".
      { _id: tasting._id, host: tasting.host, status: 'closed', 'writeup.token': does.live ? token : null, 'writeup.takenDownAt': takenDownAt || null },
      {
        $set: {
          ...(does.textChanged ? { 'writeup.text': text, 'writeup.editedAt': now } : {}),
          ...(does.publishing ? { 'writeup.token': mintToken(), 'writeup.publishedAt': now, 'writeup.takenDownAt': null } : {}),
          ...(does.unpublishing ? { 'writeup.token': null, 'writeup.publishedAt': null } : {}),
        },
        $inc: { version: 1 },
      },
      { new: true },
    ).lean();
  } catch (err) {
    // Another page has this very link: as good as a miss, and the next try makes another.
    if (err?.code !== DUPLICATE_KEY) throw err;
    return null;
  }
}

/**
 * Save the text, publish the page, take it down, or both at once. Host only, for
 * a closed tasting with a wine in it. `text` is the whole text (null or ''
 * empties it; a page without one shows the results alone) and `published` whether
 * its page is there. While it is, a text that is saved shows on it at once: with
 * `shown`, { published } as the person's screen had it, a text meant as a draft is
 * refused where the page has been published since.
 *
 * A demo account and a member who is banned from discussions may write and take
 * down, and put no words before the public. A page a moderator took down is
 * published again once its text has changed.
 * REST PUT /api/tastings/:id/writeup and MCP publish_tasting_writeup.
 * → { tasting, changed } | { error }: `changed` names what differs from before,
 * 'text' and 'published'; with neither nothing was written
 */
async function setWriteup({ req, via }, id, { text: raw, published, shown } = {}) {
  if (raw === undefined && published === undefined) return invalid('Nothing to change');
  if (published !== undefined && typeof published !== 'boolean') return invalid('published must be true or false');
  if (shown !== undefined && shown !== null && typeof shown.published !== 'boolean') return invalid('shown must say whether the page was published as the person saw it');
  const { text, error } = raw === undefined ? {} : cleanWriteupText(raw);
  if (error) return { error };

  // Twice at most: where another call got there first the second pass reads what
  // it did. Of two that publish at once the later finds the page there, and both
  // are answered with the one link.
  for (let attempt = 0; attempt < 2; attempt++) {
    const loaded = await loadForHost(req.user.id, id);
    if (loaded.error) return loaded;
    const { tasting } = loaded;
    if (tasting.status !== 'closed') return REFUSE.notClosed();
    if (!tasting.wines.length) return invalid('A tasting without wines has no write-up.');
    const does = changeOf(tasting, { text, published });
    if (!does.changed.length) return { tasting, changed: [] };
    const refusal = await publicRefusal(req, tasting, does, { published, shown });
    if (refusal) return refusal;
    if (does.publishing) {
      // The page reads the frozen figures alone: a close that was cut short left none.
      const record = await freezeResults(tasting);
      if (!record || !record.wines.every((wine) => wine.result)) return REFUSE.changed();
    }
    const updated = await storeWriteup(tasting, does, text);
    if (updated) {
      const what = does.publishing ? 'publish' : does.unpublishing ? 'unpublish' : 'save';
      logAudit(req, `tasting.writeup.${what}`, { type: 'tasting', id: updated._id }, auditDetail(via, { chars: (updated.writeup.text || '').length }));
      return { tasting: updated, changed: does.changed };
    }
  }
  return REFUSE.changed();
}

// When the text the moderator read was last changed: an ISO time, or null for one that never was.
function readShownText(shown) {
  if (shown === undefined || shown === null) return {};
  const editedAt = shown.editedAt ? new Date(shown.editedAt) : null;
  if (editedAt && Number.isNaN(editedAt.getTime())) return invalid('shown.editedAt must be the time the text was last changed, as the queue had it');
  return { filter: { 'writeup.editedAt': editedAt } };
}

/**
 * A moderator takes a page down: its link is dead from the next request, the
 * text stays with its host, who is told so where they write it, and the reports
 * on it are dealt with. With `shown`, { editedAt } as the queue had it, a text
 * the host has changed since is not taken down unread. The route lets in
 * moderators and admins only. No MCP twin, like all moderation.
 * REST POST /api/tastings/:id/writeup/takedown.
 * → { takenDown: true, reports: how many were waiting } | { error }, with
 * `already: true` where it had been taken down before
 */
async function takeDownWriteup({ req, via }, id, { shown } = {}) {
  if (!isValidId(id)) return REFUSE.notFound();
  const read = readShownText(shown);
  if (read.error) return read;
  const now = new Date();
  const published = { _id: id, 'writeup.token': { $gt: '' } };
  const taken = await Tasting.findOneAndUpdate(
    { ...published, ...read.filter },
    { $set: { 'writeup.token': null, 'writeup.publishedAt': null, 'writeup.takenDownAt': now }, $inc: { version: 1 } },
    { projection: '_id' },
  ).lean();
  if (!taken) {
    if (await Tasting.exists(published)) return REFUSE.changed();
    if (!await Tasting.exists({ _id: id, 'writeup.takenDownAt': { $ne: null } })) return REFUSE.notFound();
  }
  let reports = 0;
  try {
    reports = await resolveWriteupReports(id, req.user.id, now);
  } catch (err) {
    logger.warn({ err, tasting: String(id) }, 'a write-up was taken down, and the reports on it are still waiting');
  }
  if (taken) logAudit(req, 'tasting.writeup.takedown', { type: 'tasting', id: taken._id }, auditDetail(via, { reports }));
  return { takenDown: true, reports, ...(taken ? {} : { already: true }) };
}

module.exports = { setWriteup, takeDownWriteup };
