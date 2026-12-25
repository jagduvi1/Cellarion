/**
 * Give wines another spelling or name of their producer, with everything that hangs on it:
 * the keys (the model's save hooks), the search index, the public address and the text
 * their vectors are made from. The plan comes from services/producerSpelling (planRename),
 * which has checked that no two of them become one wine. Callers:
 * services/wineProposalDecisionOps and services/producerNamesOps.
 *
 * A name is not a new wine, so no tasting profile is written again: one that described the
 * record still does, and its input snapshot follows the name, or the next sweep would take
 * it for an old one.
 */
const { logAudit, logger } = require('./audit');
const { reembedActiveVintages } = require('./embeddingJob');
const { submitUrls } = require('./indexNow');
const { profileInputsSnapshot } = require('./enrichmentJob');
const searchService = require('./search');

/** `wines`: [{ doc, from, newKey }]. Returns { renamed, failed }: documents. One that fails stays as it was. */
async function renameProducer(wines, to, req, detail = {}) {
  const renamed = [];
  const failed = [];
  for (const { doc, from, newKey } of wines) {
    const snapshotWasCurrent = Boolean(doc.aiProfile?.inputsSnapshot) && doc.aiProfile.inputsSnapshot === profileInputsSnapshot(doc);
    doc.producer = to;
    doc.normalizedKey = newKey;
    if (snapshotWasCurrent) doc.aiProfile.inputsSnapshot = profileInputsSnapshot(doc);
    try {
      await doc.save();
    } catch (err) {
      logger.error({ err, wine: String(doc._id) }, 'A wine could not get the new name of its producer');
      failed.push(doc);
      continue;
    }
    renamed.push(doc);
    logAudit(req, 'admin.wine.producer_consolidate', { type: 'wine', id: doc._id }, { from, to, ...detail });
    searchService.indexWine(doc._id);
    submitUrls(`/wines/${doc._id}`);
    reembedActiveVintages(doc._id).catch((err) => logger.warn({ err, wine: String(doc._id) }, 'A renamed wine kept its old vectors'));
  }
  return { renamed, failed };
}

module.exports = { renameProducer };
