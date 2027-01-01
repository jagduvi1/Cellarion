/**
 * A wine a self-hosted install contributes (services/registryContributionIntake) that the
 * registry already has: its request is linked to that wine without waiting for an admin.
 * Nothing is added to the registry by it. The install learns the answer like any other, from
 * GET /v1/requests, and drink windows sent along become suggestions in the maturity queue as
 * they do when an admin links it (wineRequestOps.completeRequestResolve).
 *
 * Nobody looks at such a link afterwards, so it is made only when the two are written the
 * same: producer, name and appellation, or producer and name where one side states no
 * appellation and the registry has no other wine of that name. Anything both sides state
 * that differs (country, type, colour, sweetness, tier) leaves the request in the queue.
 *
 * Callers: routes/bridgeV1.js when a contribution arrives, and the nightly scheduler job for
 * the ones that wait, whose wine may have been published or renamed since.
 */
const WineDefinition = require('../models/WineDefinition');
const WineRequest = require('../models/WineRequest');
const { findExactRegistryWine, rowColourConflict } = require('./importMatching');
const { completeRequestResolve } = require('./wineRequestOps');
const { logAudit, logger } = require('./audit');
const { generateWineKey, normalizeString, resolveCountryName } = require('../utils/normalize');
const { conflictingStyleTerms } = require('../utils/styleTerms');
const { escapeRegex } = require('../utils/sanitize');

const NOTE = 'The registry already has this wine.';
// Requests looked at in one nightly run.
const SWEEP_MAX = 500;

const startingWith = (key) => ({ normalizedKey: new RegExp(`^${escapeRegex(key)}`) });

// The one wine of this producer and name, when the registry has one and one side or the
// other states no appellation. Two stated places are two wines until someone has looked.
async function onlyWineOfThatName(item) {
  const rows = await WineDefinition.find(startingWith(generateWineKey(item.wineName, item.producer)))
    .populate(['country', { path: 'labelSweetness', select: 'name band scale regulated -_id' }]).limit(2);
  if (rows.length !== 1 || (item.appellation && rows[0].appellation)) return null;
  return rows[0];
}

const tiers = (classification) => String(classification || '').split(',').map(normalizeString).filter(Boolean);

// A tier only one side states, unless the name both carry says it ("Gran Reserva").
function tierConflict(item, wine) {
  const [a, b] = [tiers(item.classification), tiers(wine.classification)];
  const name = ` ${normalizeString(item.wineName)} `;
  const unshared = [...a.filter((t) => !b.includes(t)), ...b.filter((t) => !a.includes(t))];
  return unshared.some((t) => !name.includes(` ${t} `));
}

function contradicts(item, wine) {
  const differ = (said, recorded) => !!said && !!recorded && normalizeString(said) !== normalizeString(recorded);
  return differ(item.country && resolveCountryName(item.country), wine.country?.name)
    || differ(item.type, wine.type)
    || !!rowColourConflict(item, wine)
    || differ(item.sweetness, wine.labelSweetness?.name)
    || !!conflictingStyleTerms({ name: item.wineName }, wine)
    || tierConflict(item, wine);
}

/** The registry wine this contribution is, or null when a person has to look. */
async function findKnownWine({ wineName, producer, hints }) {
  const item = { ...(hints || {}), wineName, producer };
  if (!wineName || !producer) return null;
  const exact = await findExactRegistryWine(item);
  // The same wine with another sweetness beside it: which one is meant is not known.
  const variant = exact && await WineDefinition.exists({ _id: { $ne: exact._id }, ...startingWith(exact.normalizedKey) });
  const wine = exact ? (variant ? null : exact) : await onlyWineOfThatName(item);
  // What the bridge does not serve cannot be linked on the install.
  if (!wine || wine.nonWine || wine.pendingIdentity || wine.draft || wine.canary) return null;
  return contradicts(item, wine) ? null : wine;
}

/**
 * Link a pending contribution to the wine the registry already has. Returns that wine, or
 * null when it stays in the queue. Never throws: a request that could not be linked is
 * simply decided by an admin.
 */
async function linkKnownContribution(wineRequest, { req = null, via = 'arrival' } = {}) {
  try {
    const hints = wineRequest.hints?.toObject ? wineRequest.hints.toObject() : wineRequest.hints;
    const wine = await findKnownWine({ wineName: wineRequest.wineName, producer: wineRequest.producer, hints });
    if (!wine) return null;
    if (!(await completeRequestResolve(wineRequest, wine, { adminNotes: NOTE }))) return null;
    logAudit(req, 'wineRequest.auto_linked', { type: 'wineRequest', id: wineRequest._id }, { linkedWineId: String(wine._id), via });
    return wine;
  } catch (err) {
    logger.warn({ err, requestId: String(wineRequest._id) }, '[bridge] contribution not linked; it stays in the queue');
    return null;
  }
}

/** The contributions still waiting, tried again. Returns { looked, linked }. */
async function linkWaitingContributions() {
  const waiting = await WineRequest.find({
    status: 'pending', requestType: 'new_wine', via: 'bridge', producer: { $nin: [null, ''] },
  }).sort({ createdAt: -1 }).limit(SWEEP_MAX);
  let linked = 0;
  for (const wineRequest of waiting) {
    if (await linkKnownContribution(wineRequest, { via: 'nightly' })) linked++;
  }
  return { looked: waiting.length, linked };
}

module.exports = { findKnownWine, linkKnownContribution, linkWaitingContributions };
