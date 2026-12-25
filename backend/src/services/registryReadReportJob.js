/**
 * Daily registry readers report: the watch on who copies the registry.
 *
 * Yesterday's RegistryReadDay rows, ranked by DISTINCT wines read. A copy of
 * the registry is a reader with thousands of distinct wines in a day; a
 * person has tens. The report goes to admins as one in-app notification when
 * any reader passed the alert level, and is always logged so the numbers are
 * in the container log even on a quiet day. Anonymous readers past the hard
 * cap were already refused in real time (registryReadTracker); this catches
 * members, add-ons and crawlers, which are counted but never refused.
 *
 * An add-on can also copy slowly, a little under the level of a day every day. So the
 * different wines it was shown in a week are counted too, and it is reported on the
 * day it passes WEEK_LEVEL times the level of a day.
 */
const RegistryReadDay = require('../models/RegistryReadDay');
const User = require('../models/User');
const { createNotifications } = require('./notifications');
const { alertLevel, dayKey } = require('./registryReadTracker');

const TOP_N = 10;
const WEEK_DAYS = 7;
const WEEK_LEVEL = 3;

/** Top readers for one day, of every kind or of one, distinct-wines descending. */
async function topReaders(day, kind, n = TOP_N) {
  const rows = await RegistryReadDay.aggregate([
    { $match: { day, ...(kind ? { kind } : {}) } },
    { $project: { readerKey: 1, kind: 1, count: 1, blockedAt: 1, distinct: { $size: { $ifNull: ['$wines', []] } } } },
    { $sort: { distinct: -1, count: -1 } },
    { $limit: n },
  ]);
  return rows.map((r) => ({ readerKey: r.readerKey, kind: r.kind, distinct: r.distinct, reads: r.count, blocked: !!r.blockedAt }));
}

function yesterday() {
  return dayKey(new Date(Date.now() - 86400e3));
}

/** How many different wines each add-on was shown in the week that ends with `day`, by its reader key. */
async function weekOfAddOns(day) {
  const first = dayKey(new Date(Date.parse(`${day}T00:00:00Z`) - (WEEK_DAYS - 1) * 86400e3));
  const rows = await RegistryReadDay.aggregate([
    { $match: { kind: 'addon', day: { $gte: first, $lte: day } } },
    { $unwind: '$wines' },
    { $group: { _id: { reader: '$readerKey', wine: '$wines' } } },
    { $group: { _id: '$_id.reader', distinct: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [r._id, r.distinct]));
}

/** The add-ons that passed the level of a week on this day: over it now, and not the day before. */
async function slowCopiers(day) {
  const level = WEEK_LEVEL * alertLevel('addon');
  const over = [...await weekOfAddOns(day)].filter(([, distinct]) => distinct > level);
  if (!over.length) return [];
  const before = await weekOfAddOns(dayKey(new Date(Date.parse(`${day}T00:00:00Z`) - 86400e3)));
  return over.filter(([reader]) => !((before.get(reader) || 0) > level)).map(([readerKey, distinct]) => ({ readerKey, distinct }));
}

/**
 * @param {string} [day] YYYY-MM-DD (UTC); defaults to yesterday.
 * @returns {Promise<{day:string, readers:Array, alerted:Array, slow:Array}>}
 */
async function runRegistryReadReport(day = yesterday()) {
  // The add-ons are asked for apart too: their level is so much lower that busy
  // members could keep one out of the first ten.
  const [readers, addOns, slow] = await Promise.all([topReaders(day), topReaders(day, 'addon'), slowCopiers(day)]);
  const alerted = [...readers.filter((r) => r.kind !== 'addon'), ...addOns].filter((r) => r.distinct > alertLevel(r.kind));

  const line = (r) => `${r.readerKey} (${r.kind}) ${r.distinct} distinct wines, ${r.reads} reads${r.blocked ? ', refused' : ''}`;
  console.log(`[registryRead] ${day}: top readers — ${readers.length ? readers.map(line).join('; ') : 'none'}`);

  const lines = [...alerted.map(line), ...slow.map((r) => `${r.readerKey} (addon) ${r.distinct} distinct wines in ${WEEK_DAYS} days`)];
  if (lines.length) {
    const admins = await User.find({ roles: 'admin' }).select('_id').lean();
    const title = `Registry readers ${day}: ${lines.length} past the alert level`;
    const message = lines.join('\n');
    await createNotifications(admins.map((a) => ({
      userId: a._id, type: 'registry_read_alert', title, message, link: null,
    })));
  }
  return { day, readers, alerted, slow };
}

module.exports = { runRegistryReadReport };
