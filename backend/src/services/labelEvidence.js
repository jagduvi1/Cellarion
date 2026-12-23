// Is there a label to look at before a wine is researched on the web? The
// maturity queue answers it per row, because a scan that nobody opens is
// deleted a few days after its wine was published (services/labelScanAccess).
//
// Facts only, never an image, its id or its address: get_pending_wine_images
// serves the pictures and audits every private one a curator reads.

const Bottle = require('../models/Bottle');
const BottleImage = require('../models/BottleImage');
const { mayCurationReadScan } = require('./labelScanAccess');

const PUBLIC_PHOTO = { status: 'approved', visibility: 'public', kind: { $ne: 'label-scan' } };

/** Which of the wines have a published photo, on the wine or on one of its bottles. */
async function winesWithPublicPhoto(wineIds) {
  const found = new Set((await BottleImage.distinct('wineDefinition', { ...PUBLIC_PHOTO, wineDefinition: { $in: wineIds } })).map(String));
  const rest = wineIds.filter((id) => !found.has(String(id)));
  if (!rest.length) return found;
  const bottles = await Bottle.find({ wineDefinition: { $in: rest } }).select('wineDefinition').lean();
  if (!bottles.length) return found;
  const wineOf = new Map(bottles.map((b) => [String(b._id), String(b.wineDefinition)]));
  const shown = await BottleImage.distinct('bottle', { ...PUBLIC_PHOTO, bottle: { $in: bottles.map((b) => b._id) } });
  for (const id of shown) found.add(wineOf.get(String(id)));
  return found;
}

/**
 * What get_pending_wine_images would show a curator for each wine: the owner's
 * label scan while curation may read it, and published photos. Caller: the MCP
 * tool list_maturity_queue.
 *
 * @param {object[]} wines  lean wines with _id, scanImage, scanImageBack, pendingIdentity and draft
 * @returns {Promise<Map<string, { scan: boolean, scanUntil: Date|null, publicPhoto: boolean }>>}
 *   by wine id, only the wines that have something; scanUntil is when the last
 *   readable frame is deleted, null when no date is set
 */
async function labelEvidenceFor(wines) {
  const byId = new Map((wines || []).filter(Boolean).map((w) => [String(w._id), w]));
  const out = new Map();
  if (!byId.size) return out;
  const list = [...byId.values()];
  const scanIds = list.flatMap((w) => [w.scanImage, w.scanImageBack]).filter(Boolean);
  const [scans, shown] = await Promise.all([
    scanIds.length ? BottleImage.find({ _id: { $in: scanIds } }).select('retainUntil').lean() : [],
    winesWithPublicPhoto(list.map((w) => w._id)),
  ]);
  const scanById = new Map(scans.map((s) => [String(s._id), s]));
  for (const [id, wine] of byId) {
    const readable = [wine.scanImage, wine.scanImageBack]
      .map((s) => s && scanById.get(String(s)))
      .filter((s) => s && mayCurationReadScan(wine, s));
    const publicPhoto = shown.has(id);
    if (!readable.length && !publicPhoto) continue;
    const dates = readable.map((s) => s.retainUntil).filter(Boolean).map((d) => new Date(d).getTime());
    out.set(id, {
      scan: readable.length > 0,
      scanUntil: readable.length && dates.length === readable.length ? new Date(Math.max(...dates)) : null,
      publicPhoto,
    });
  }
  return out;
}

module.exports = { labelEvidenceFor };
