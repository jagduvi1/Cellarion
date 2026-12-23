/**
 * The write-up of a closed tasting — the ONE implementation behind REST PUT
 * /api/tastings/:id/writeup and MCP publish_tasting_writeup: its host saves the
 * text, publishes the page and takes it down again; and a moderator takes a page
 * down. What a page holds and who sees what of a write-up is
 * services/tastingWriteup, the reports on one services/tastingWriteupReports.
 *
 * Text and publication are one update. What is sent with "publish" is what goes
 * public, so an older text saved in between is never published by it. And a text
 * that is replaced is kept nowhere, so whoever replaces it says which one they
 * read (`shown`), by when it was last changed: another one is not lost to a
 * screen that is behind. A page has a link of its own for each publication: once
 * it is taken down the link is dead for good, and the next publication makes
 * another one.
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

// Is this, between a '<' and its '>', a tag somebody pasted: its name in small letters, and at most attributes with a value?
const isTag = (inside) => /^\/?[a-z][a-z0-9-]*\s*\/?$/.test(inside) || (/^[a-z]/.test(inside) && /\s[a-z][a-z-]*=\S/.test(inside));

/**
 * Glasses go by letters, so a host writes "A<B". utils/sanitize stripHtml takes
 * that for a tag, as a browser would, and drops what follows it. A '<' that
 * opens no tag gets the space on either side that a written comparison has, and
 * nothing is lost. What looks like a tag is left to stripHtml.
 */
const spaceComparisons = (text) => text.replace(/<([^<>]*)(>?)/g, (all, inside, end, at) => {
  if (!/^[a-z/!?]/i.test(inside) || (end && isTag(inside))) return all;
  return `${at > 0 && /\S/.test(text[at - 1]) ? ' ' : ''}< ${inside}${end}`;
});

/**
 * What the host typed, as it is kept: plain text with its line breaks. A tab is
 * a space. Other control characters go, and with them the marks that turn the
 * direction of writing around, which can make a line read as another one: all of
 * them before the markup, or a '<' and a name they stood between would become a tag.
 * → { text } | { error }
 */
function cleanWriteupText(raw) {
  if (raw === null) return { text: '' };
  if (typeof raw !== 'string') return invalid('text must be text');
  const tooLong = () => invalid(`text too long (max ${LIMITS.writeup} characters)`);
  if (raw.length > RAW_MAX) return tooLong();
  const typed = spaceComparisons(raw
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/(?!\n)\p{Cc}/gu, '')
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, ''));
  if (typed.length > RAW_MAX) return tooLong();
  const text = stripHtml(typed).replace(/\n{3,}/g, '\n\n').trim();
  return text.length > LIMITS.writeup ? tooLong() : { text };
}

/**
 * A text is known by when it was last changed: an ISO time, or null for one that
 * never was. → { at: a Date or null } | { error }
 */
function readVersion(editedAt) {
  const at = editedAt ? new Date(editedAt) : null;
  return at && Number.isNaN(at.getTime()) ? invalid('shown.editedAt must be the time the text was last changed, as it was shown') : { at };
}
const sameVersion = (one, other) => (one ? new Date(one).getTime() : null) === (other ? new Date(other).getTime() : null);

/**
 * What the person's screen had, as setWriteup is told: { published } the page
 * there or not, { editedAt } the text. → { published, seen } | { error }, `seen`
 * undefined where nothing was said of the text
 */
function readShown(shown) {
  if (shown === undefined || shown === null) return {};
  const { published, editedAt } = shown;
  if (published === undefined ? editedAt === undefined : typeof published !== 'boolean') {
    return invalid('shown must say whether the page was published as the person saw it, or which text they read');
  }
  const { at, error } = editedAt === undefined ? {} : readVersion(editedAt);
  return error ? { error } : { published, seen: at };
}

/** What this request changes on the write-up as it was read. → { live, textChanged, publishing, unpublishing, changed: [names] } */
function changeOf(tasting, { text, published }) {
  const live = isPublished(tasting);
  const textChanged = text !== undefined && text !== (tasting.writeup?.text || '');
  const publishing = published === true && !live;
  const unpublishing = published === false && live;
  return { live, textChanged, publishing, unpublishing, changed: [textChanged && 'text', (publishing || unpublishing) && 'published'].filter(Boolean) };
}

/** Would this request replace a text the person has not seen, or publish one? Sending the very text that is there is seeing it. */
const isUnseen = (tasting, does, text, seen) => seen !== undefined
  && (does.textChanged || (does.publishing && text === undefined)) && !sameVersion(tasting.writeup?.editedAt, seen);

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

/** The one write: null when the write-up is no longer as it was read. A text that was sent stands there after it, changed or not. */
async function storeWriteup(tasting, does, text) {
  const { token, takenDownAt, editedAt } = tasting.writeup || {};
  const now = new Date();
  try {
    return await Tasting.findOneAndUpdate(
      // Published by the same link, or not at all, with the same text, and no moderator in between. Null is also "never".
      {
        _id: tasting._id, host: tasting.host, status: 'closed',
        'writeup.token': does.live ? token : null, 'writeup.takenDownAt': takenDownAt || null, 'writeup.editedAt': editedAt || null,
      },
      {
        $set: {
          ...(text !== undefined ? { 'writeup.text': text } : {}),
          ...(does.textChanged ? { 'writeup.editedAt': now } : {}),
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
 * its page is there. While it is, a text that is saved shows on it at once.
 * `shown` is what the person had before them: with { published } a text meant as a
 * draft is refused where the page has been published since, with { editedAt } a
 * text is refused that would replace another one than they read, and so is
 * publishing one unread.
 *
 * A demo account and a member who is banned from discussions may write and take
 * down, and put no words before the public. A page a moderator took down is
 * published again once its text has changed.
 * REST PUT /api/tastings/:id/writeup and MCP publish_tasting_writeup.
 * → { tasting, changed } | { error }: `changed` names what differs from before,
 * 'text' and 'published'; with neither nothing was written. `why: 'text'` beside
 * the error says that the text there is not the one they read
 */
async function setWriteup({ req, via }, id, { text: raw, published, shown } = {}) {
  if (raw === undefined && published === undefined) return invalid('Nothing to change');
  if (published !== undefined && typeof published !== 'boolean') return invalid('published must be true or false');
  const had = readShown(shown);
  if (had.error) return had;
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
    const refusal = await publicRefusal(req, tasting, does, { published, shown: had });
    if (refusal) return refusal;
    if (isUnseen(tasting, does, text, had.seen)) return { ...REFUSE.changed(), why: 'text' };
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
  const { at, error } = shown === undefined || shown === null ? {} : readVersion(shown.editedAt);
  if (error) return { error };
  const now = new Date();
  const published = { _id: id, 'writeup.token': { $gt: '' } };
  const taken = await Tasting.findOneAndUpdate(
    { ...published, ...(at === undefined ? {} : { 'writeup.editedAt': at }) },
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
