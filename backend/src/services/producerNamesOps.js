/**
 * Connect two names of one producer, take one back, and list them. MCP:
 * connect_producer_names, disconnect_producer_names and list_producer_names
 * (mcp/tools/somm/producerNames.js); there is no REST twin.
 *
 * Connecting gives every wine that is stored under the other name the one in use today. Two
 * wines that would become the same one are left as they are and told: which of them stays is
 * a merge, and that is decided apart. Nobody's cellar changes; a page shows the older name
 * beside an older vintage (utils/producerNames producerOnLabel).
 *
 * Returns { error: { code, message } } or what is described at each function.
 */
const AuditLog = require('../models/AuditLog');
const ProducerNames = require('../models/ProducerNames');
const WineDefinition = require('../models/WineDefinition');
const { logAudit } = require('./audit');
const { otherNamesFor, producerOf } = require('./producerNames');
const { planRename, resolveCanonicalProducerSpelling, displaySpelling } = require('./producerSpelling');
const { renameProducer } = require('./producerRename');
const searchService = require('./search');
const { isIdentitySentinel, normalizeString } = require('../utils/normalize');
const { isSameProducerName } = require('../utils/producerNames');
const { escapeRegex } = require('../utils/sanitize');
const { normalizeStyleUrl } = require('../utils/sweetnessStyle');
const { producerSegment } = require('../utils/wineIdentity');

// Of a curator, and of an admin: past that a name is a project of its own.
const MOST_RENAMED = Object.freeze({ curator: 25, admin: 200 });
// Of a curator in a day. A connection gives other people's records another name at once,
// with nobody reading it first, so one account does not make them without end. An admin
// has no such number.
const MOST_A_DAY = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const OLDEST_VINTAGE = 1800;

const refused = (code, message) => ({ error: { code, message } });

/** The public wines stored under this name, in any of its spellings. */
async function winesNamed(name, country) {
  const rows = await WineDefinition.find({
    canonicalKey: new RegExp(`^${escapeRegex(producerSegment(name))}:`), country, nonWine: { $ne: true }, pendingIdentity: { $ne: true },
  });
  return rows.filter((row) => isSameProducerName(row.producer, name));
}

/** Give the wines under these names the list of the others, after it has changed. */
async function tellWines(names, country) {
  const lists = new Map(); // a stored name → what its wines carry
  for (const wine of (await Promise.all(names.map((name) => winesNamed(name, country)))).flat()) {
    if (!lists.has(wine.producer)) lists.set(wine.producer, await otherNamesFor(wine.producer, country));
    const others = lists.get(wine.producer);
    // Not saved whole: the names are no part of what the save hooks work out.
    await WineDefinition.updateOne({ _id: wine._id }, { ...(others.length ? { $set: { otherProducers: others, updatedAt: new Date() } } : { $unset: { otherProducers: 1 }, $set: { updatedAt: new Date() } }) });
    searchService.indexWine(wine._id);
  }
}

/** What is wrong with the input, or null. */
function problemOf({ name, other, kind, lastVintage, sourceUrl }) {
  if ([name, other].some((one) => !producerSegment(one || '') || isIdentitySentinel(one))) return refused('invalid_input', 'Both names must be the name of a producer.');
  if (isSameProducerName(name, other)) return refused('invalid_input', 'These are two spellings of one name. Correct the spelling on the wine instead.');
  if (lastVintage != null) {
    if (kind !== 'former') return refused('invalid_input', 'Only a former name has a last vintage.');
    if (!Number.isInteger(lastVintage) || lastVintage < OLDEST_VINTAGE || lastVintage > new Date().getFullYear()) return refused('invalid_input', 'The last vintage must be a year that is over.');
  }
  return normalizeStyleUrl(sourceUrl).ok ? null : refused('invalid_input', 'A page that says so is needed: a link that starts with https:// or http://.');
}

/** The row the other name goes into: { row, entry } with `entry` when it is there already, or a refusal. */
async function rowFor(name, other, country) {
  const [known, theirs] = await Promise.all([producerOf(name, country), producerOf(other, country)]);
  if (known && !isSameProducerName(known.name, name)) return refused('conflict', `"${name}" is another name of "${known.name}", which is the one in use today. Connect "${other}" with "${known.name}".`);
  if (known && theirs && String(known._id) !== String(theirs._id)) return refused('conflict', `"${other}" belongs to "${theirs.name}" already. Take that back first if it is wrong.`);
  if (theirs && !known) {
    if (!isSameProducerName(theirs.name, other)) return refused('conflict', `"${other}" is another name of "${theirs.name}" already. Connect "${theirs.name}" with "${name}" if it was renamed again.`);
    return { row: await ProducerNames.findById(theirs._id) }; // renamed once more
  }
  const row = known ? await ProducerNames.findById(known._id) : new ProducerNames({
    // As the registry writes it, when it has the producer.
    name: displaySpelling(await resolveCanonicalProducerSpelling(displaySpelling(name), normalizeString(name), { countryId: country })), country, others: [],
  });
  return { row, entry: row.others.find((one) => isSameProducerName(one.name, other)) };
}

/**
 * How many names this account connected in the last day. Counted on the activity log,
 * which has a row for each: two in the same moment may both pass on the last one.
 */
const connectedToday = (userId) => AuditLog.countDocuments({
  'actor.userId': userId, action: 'producer_names.connect', timestamp: { $gt: new Date(Date.now() - DAY_MS) },
});

/** A wine that would become the same as another: both, so that a merge can be filed. */
async function clashOf({ doc, newKey }, planned) {
  const twin = await WineDefinition.findOne({ normalizedKey: newKey }).select('name producer').lean()
    || planned.find((one) => one.newKey === newKey && one.doc !== doc)?.doc;
  return { wineId: String(doc._id), name: doc.name, twinId: twin ? String(twin._id) : null };
}

/**
 * Say that `other` is another name of the producer `name`, the one in use today. `kind`:
 * 'former' (with the last vintage that had it, when that is known) or 'also'. Sent again, it
 * changes the year, the source and the note. `dryRun`: only tell what would happen.
 * Returns { name, others, renamed, clashes }: the names, the wines that got the name in use
 * today as { wineId, name }, and those that would become one with another wine. A curator
 * who is no admin is refused past MOST_A_DAY connections in a day.
 */
async function connectProducerNames({ name, other, kind = 'former', lastVintage = null, countryId, sourceUrl, note = null }, req, { dryRun = false, asAdmin = false } = {}) {
  const problem = problemOf({ name, other, kind, lastVintage, sourceUrl });
  if (problem) return problem;
  const { row, entry, error } = await rowFor(name, other, countryId);
  if (error) return { error };

  const previous = row.name;
  const isRenamedAgain = !isSameProducerName(row.name, name);
  if (isRenamedAgain) row.name = displaySpelling(name);
  const said = { kind, lastVintage, sourceUrl: normalizeStyleUrl(sourceUrl).href, note, connectedBy: req.user.id, connectedAt: new Date() };
  if (entry) Object.assign(entry, said);
  else row.others.push({ name: isRenamedAgain ? previous : displaySpelling(other), ...said });

  const docs = await winesNamed(other, countryId);
  const most = asAdmin ? MOST_RENAMED.admin : MOST_RENAMED.curator;
  if (docs.length > most) return refused('conflict', `${docs.length} wines are stored under "${other}", and at most ${most} get another name in one go.${asAdmin ? '' : ' An admin can do more.'}`);
  const plan = await planRename(docs, row.name);
  const stays = new Set(plan.clashes.map((clash) => clash.wineId));
  const goes = plan.wines.filter(({ doc }) => !stays.has(String(doc._id)));
  const clashes = await Promise.all(plan.wines.filter(({ doc }) => stays.has(String(doc._id))).map((one) => clashOf(one, plan.wines)));
  const answer = (renamed) => ({
    name: row.name, others: row.others.map((one) => ({ name: one.name, kind: one.kind, lastVintage: one.lastVintage, sourceUrl: one.sourceUrl })),
    renamed: renamed.map((doc) => ({ wineId: String(doc._id), name: doc.name })), clashes,
  });
  if (dryRun) return answer(goes.map(({ doc }) => doc));
  if (!asAdmin && await connectedToday(req.user.id) >= MOST_A_DAY) {
    return refused('rate_limited', `A curator connects at most ${MOST_A_DAY} names a day. This one can be made tomorrow, or by an admin today.`);
  }

  // First the names: a wine that is saved below reads them.
  await row.save();
  const { renamed } = await renameProducer(goes, row.name, req, { via: 'producer-names' });
  if (renamed.length) {
    const its = row.others.find((one) => isSameProducerName(one.name, other));
    its.renamed.addToSet(...renamed.map((doc) => doc._id));
    await row.save();
  }
  await tellWines([row.name, ...row.others.map((one) => one.name)], countryId);
  logAudit(req, 'producer_names.connect', { type: 'producerNames', id: row._id }, { name: row.name, other, kind, lastVintage, sourceUrl: said.sourceUrl, renamed: renamed.length, clashes: clashes.length });
  return answer(renamed);
}

/**
 * Take the other name back: the two are two producers again, and the wines that got the name
 * of today by connecting them have their own back, unless somebody has changed it since.
 * Returns { name, others, renamed, clashes } as connecting does.
 */
async function disconnectProducerNames({ other, countryId }, req) {
  const known = await producerOf(other, countryId);
  const row = known && await ProducerNames.findById(known._id);
  const entry = row?.others.find((one) => isSameProducerName(one.name, other));
  if (!entry) return refused('not_found', `"${other}" is connected with no other name.`);
  const { name: back, renamed: ids } = entry;
  const names = [row.name, ...row.others.map((one) => one.name)];
  row.others = row.others.filter((one) => one !== entry);
  if (row.others.length) await row.save();
  else await row.deleteOne();

  const docs = (await WineDefinition.find({ _id: { $in: ids } })).filter((doc) => isSameProducerName(doc.producer, row.name));
  const plan = await planRename(docs, back);
  const stays = new Set(plan.clashes.map((clash) => clash.wineId));
  const { renamed } = await renameProducer(plan.wines.filter(({ doc }) => !stays.has(String(doc._id))), back, req, { via: 'producer-names' });
  await tellWines(names, countryId);
  logAudit(req, 'producer_names.disconnect', { type: 'producerNames', id: row._id }, { name: row.name, other: back, renamed: renamed.length, clashes: stays.size });
  return {
    name: row.name, others: row.others.map((one) => ({ name: one.name, kind: one.kind, lastVintage: one.lastVintage, sourceUrl: one.sourceUrl })),
    renamed: renamed.map((doc) => ({ wineId: String(doc._id), name: doc.name })),
    clashes: await Promise.all(plan.wines.filter(({ doc }) => stays.has(String(doc._id))).map((one) => clashOf(one, plan.wines))),
  };
}

/** The producers with several names, the last changed first: { total, rows }. `query`: a part of any of their names. */
async function listProducerNames({ query = '', limit = 20, offset = 0 } = {}) {
  const words = new RegExp(escapeRegex(query.trim()), 'i');
  const filter = query.trim() ? { $or: [{ name: words }, { 'others.name': words }] } : {};
  const [total, rows] = await Promise.all([
    ProducerNames.countDocuments(filter),
    ProducerNames.find(filter).sort({ updatedAt: -1, _id: -1 }).skip(offset).limit(limit).populate('country', 'name').lean(),
  ]);
  return { total, rows };
}

module.exports = { connectProducerNames, disconnectProducerNames, listProducerNames, MOST_RENAMED, MOST_A_DAY };
