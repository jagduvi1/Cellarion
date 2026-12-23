// The curator's look at label close-ups: the ones members changed on published
// photos (BottleImage.labelChange, written by services/labelCropOps) and the
// published photos reported only for a wrong close-up. Read and decided through
// the MCP photo tools (mcp/tools/sommImages.js: list_image_queue with queue
// "label_crop", and check_photo_label); there is no REST twin. A change is live
// from the moment it is made, so nothing waits on this list: it only finds the
// few that made a close-up worse.

const BottleImage = require('../models/BottleImage');
const { logAudit, logger } = require('./audit');
const { cleanBox, labelView, setManualLabel, restoreLabel } = require('./labelCrop');
const { dismissImageReport, isPublished } = require('./imageModerationOps');
const { isValidId } = require('../utils/validation');

const LABEL_REASON = 'label-crop';
const PUBLISHED = { kind: { $ne: 'label-scan' }, status: 'approved', visibility: 'public', processedUrl: { $type: 'string' } };
// Open reports are few; a flood of them must not turn into an endless $in.
const REPORTED_MAX = 500;
// On some rows reportedAt was stamped a moment after the createdAt of the
// report that set it. No answered report can be this close to a newer
// reportedAt: a curator's answer and another member's report lie between them.
const REPORTED_AT_SLACK_MS = 1000;

const fail = (code, message) => ({ ok: false, code, message });

/**
 * Whether the reports still waiting for an answer (made since reportedAt;
 * answered ones stay on the photo as history) are all about the close-up. A
 * photo also reported for something else is the admin's, in the reported queue.
 */
function reportedForLabelOnly(img) {
  if (!img || !img.reportedAt) return false;
  const since = new Date(img.reportedAt).getTime() - REPORTED_AT_SLACK_MS;
  const open = (img.reports || []).filter((r) => new Date(r.createdAt).getTime() >= since);
  return open.length > 0 && open.every((r) => r.reason === LABEL_REASON);
}

/** The query for the photos whose close-up waits for a look. */
async function labelCheckFilter() {
  const reported = await BottleImage.find({ ...PUBLISHED, reportedAt: { $ne: null }, 'reports.reason': LABEL_REASON })
    .select('reports.reason reports.createdAt reportedAt').limit(REPORTED_MAX).lean();
  const ids = reported.filter(reportedForLabelOnly).map((r) => r._id);
  return {
    ...PUBLISHED,
    $or: [{ 'labelChange.at': { $type: 'date' } }, ...(ids.length ? [{ _id: { $in: ids } }] : [])],
  };
}

/**
 * Decide one photo on the list. `decision`:
 *   'keep'     — the close-up is right as it is
 *   'put_back' — return to the close-up before the change
 *   'fix'      — set `box` instead ({ x, y, w, h } in fractions, null = whole photo)
 * Takes the photo off the list and answers its close-up reports. MCP
 * check_photo_label calls it for a curator. Returns { ok: true, label,
 * reportAnswered } or { ok: false, code, message } with code 'not_found' |
 * 'invalid_input' | 'conflict'.
 */
async function checkPhotoLabel({ req, user = req.user, via }, imageId, { decision, box } = {}) {
  if (!isValidId(imageId)) return fail('invalid_input', 'Invalid ID');
  const image = await BottleImage.findById(imageId)
    .select('kind status visibility processedUrl label labelChange reports reportedAt').lean();
  if (!image || image.kind === 'label-scan' || !isPublished(image) || !image.processedUrl) {
    return fail('not_found', 'No published photo with that id');
  }
  const changed = !!image.labelChange;
  const reported = reportedForLabelOnly(image);
  if (!changed && !reported) return fail('conflict', 'The close-up of this photo has already been checked');

  let label = image.label;
  let stored = true;
  try {
    if (decision === 'keep') {
      if (changed) {
        // Only the change that was read: a newer one still needs its own look.
        const res = await BottleImage.updateOne(
          { _id: image._id, 'labelChange.at': image.labelChange.at },
          { $set: { labelChange: null } }
        );
        stored = res.matchedCount > 0;
      }
    } else if (decision === 'put_back') {
      if (!changed) return fail('invalid_input', 'Nobody changed this close-up, so there is nothing to put back. Use "fix" with a box.');
      label = await restoreLabel(image, image.labelChange.before);
      stored = !!label;
    } else if (decision === 'fix') {
      const clean = box === null ? null : cleanBox(box);
      if (box !== null && !clean) {
        return fail('invalid_input', '"fix" needs box: { x, y, w, h } as fractions of the photo, each side at least 0.05, or null for the whole photo.');
      }
      label = await setManualLabel(image, clean, { change: null });
      stored = !!label;
    } else {
      return fail('invalid_input', 'decision must be "keep", "put_back" or "fix"');
    }
  } catch (err) {
    logger.warn({ err, imageId: String(image._id) }, 'Label crop could not be cut');
    return fail('conflict', 'The close-up could not be cut from this photo. Nothing was changed.');
  }
  if (!stored) return fail('conflict', 'The photo or its close-up changed meanwhile. List the queue again.');

  if (reported) await dismissImageReport({ imageId: String(image._id), actorId: user.id, req, via });
  logAudit(req, 'image.labelCheck', { type: 'image', id: image._id }, { via, decision, changed, reported, whole: !(label && label.box) });
  return { ok: true, label: labelView(label), reportAnswered: reported };
}

/**
 * A curator published a PENDING photo (MCP review_image) with its close-up
 * drawn on it and left the close-up as it was: a change waiting on it needs no
 * second look on the list. Not for a photo that was already public: any member
 * may have moved its close-up after the curator listed it. Records an
 * image.labelCheck row like "keep", marked atPhotoReview, when a change was
 * waiting. Returns nothing.
 */
async function closeUpSeen({ req, via }, imageId) {
  // The row as it was, or null when no change was waiting.
  const image = await BottleImage.findOneAndUpdate(
    { _id: imageId, 'labelChange.at': { $type: 'date' } },
    { $set: { labelChange: null } },
    { returnDocument: 'before', projection: { label: 1 } }
  ).lean();
  if (!image) return;
  logAudit(req, 'image.labelCheck', { type: 'image', id: image._id }, {
    via, decision: 'keep', changed: true, reported: false, whole: !(image.label && image.label.box), atPhotoReview: true,
  });
}

module.exports = { labelCheckFilter, checkPhotoLabel, reportedForLabelOnly, closeUpSeen };
