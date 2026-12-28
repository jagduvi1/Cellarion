/**
 * The add-ons a member connects to their account: what the approve screen tells
 * them, what is kept of what they allowed, the list in Settings, and removing
 * one. The builder's side, registering an add-on and changing it, is
 * services/addOnOps. There is no MCP twin.
 *
 * REST: GET /api/add-ons/consent and /api/add-ons/connected (routes/addOns.js)
 * answer with consentView, listConnected and disconnect. /approve and /token
 * (routes/mcpOAuth.js) call whyBlocked, consentRecord, takeBack and makeRoom.
 *
 * A member is connected to an add-on while they hold a live key for it, and may
 * hold several: a phone and a tablet are two keys of one connection. Refusals
 * are { error: { status, message, code, …fields } }, as in services/addOnOps.
 */
const AddOn = require('../models/AddOn');
const ApiToken = require('../models/ApiToken');
const OAuthAuthCode = require('../models/OAuthAuthCode');
const OAuthClient = require('../models/OAuthClient');
const { ADDON_BASE_SCOPE, ADDON_LIMITS, ADDON_SCOPES, API_AUDIENCE } = require('../config/addOnRights');
const { DEJA_BU_PAGE, builtInAddOn } = require('../config/builtInAddOn');
const { errorBody } = require('../config/errorCodes');
const { isChecked } = require('./addOnChecked');
const { purposesOf } = require('./addOnDirectory');
const { logAudit } = require('./audit');
const eventBus = require('./eventBus');
const { isAddOnOpenFor } = require('./featureAccess');
const { clientTerms, connectionFilter, isAddOnId, redirectUriRegistered } = require('./mcpOAuth');

const DAY_MS = 24 * 60 * 60 * 1000;

const refusal = (status, { error, ...rest }) => ({ error: { status, message: error, ...rest } });

// Add-on keys, live and ended. connectionFilter names the audience, which the
// partial indexes on ApiToken need before they can be used.
const allKeys = (filter) => ({ ...filter, ...connectionFilter(API_AUDIENCE) });
const liveKeys = (filter) => ({ ...allKeys(filter), revokedAt: null });
const keysOf = (userId, clientId) => liveKeys({ user: userId, oauthClientId: clientId });

// Every right an add-on's client row still has, and those of them that are on
// any of these keys.
const rightsOf = (client) => clientTerms(client).offered(ADDON_SCOPES.join(' '));
const rightsOn = (keys, client) => rightsOf(client).filter((right) => keys.some((key) => key.scopes.includes(right)));

/** Whether a return address is on the member's own device: an app there and not a website receives the answer. */
const isThisDevice = ({ hostname }) => /^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname);

/** What an add-on says about itself, from the row its builder registered or, for our own, from the code. Null when there is none. */
const factsOf = async (clientId) => builtInAddOn(clientId) || AddOn.findOne({ clientId }).lean();
/** Another one whenever those facts, or what the add-on may do, have changed. */
const versionOf = (facts) => facts.version || facts.updatedAt.toISOString();
/** Whether an add-on is our own app. */
const isOurs = (clientId) => builtInAddOn(clientId) !== null;
/** When Cellarion checked it, for the mark on the approve screen; null for one without the mark. */
const checkedAtOf = (addOn, client) => {
  if (isOurs(client.clientId)) return DEJA_BU_PAGE.checkedAt;
  return isChecked(addOn, client) ? addOn.check.checkedAt : null;
};

// ── The approve screen ──────────────────────────────────────────────────────

/**
 * What the approve screen shows a member about the add-on that sent them there.
 * REST: GET /api/add-ons/consent. Returns { addOn, version, rights, needs, held,
 * returnTo, blocked } or a refusal. `needs`: those of `rights` the member allows
 * together or not at all; the others are optional. The page sends `version` to /approve, which
 * holds it against the add-on's row (consentRecord). `addOn.builtIn` is there
 * for our own app only: the page then says whose it is. Never in the answer: the
 * contact address, the owner, the other return addresses, how many members the
 * add-on has.
 */
async function consentView(userId, { clientId, redirectUri, scope }) {
  if (!clientId || !redirectUri) return refusal(400, errorBody('addon_link_invalid'));
  const [client, addOn] = await Promise.all([
    OAuthClient.findOne({ clientId, audience: API_AUDIENCE }).lean(),
    factsOf(clientId),
  ]);
  // The router lets the super admin in while add-ons are theirs alone: any other
  // add-on than our own is closed to them as well.
  if (!client || !addOn || !(await isAddOnOpenFor(clientId, userId))) return refusal(404, errorBody('addon_not_found'));
  if (!redirectUriRegistered(client, redirectUri)) return refusal(400, errorBody('addon_link_invalid'));

  const keys = await ApiToken.find(keysOf(userId, clientId)).select('scopes').lean();
  const { name, operator, website, privacyUrl } = addOn;
  const builtIn = isOurs(clientId);
  const checkedAt = checkedAtOf(addOn, client);
  // Beside the mark stand only words an admin has read.
  const { purpose, cost } = (checkedAt && addOn.shown) || addOn;
  const texts = purposesOf(builtIn ? DEJA_BU_PAGE : (checkedAt && addOn.shown) || addOn.page);
  const address = new URL(redirectUri);
  const rights = clientTerms(client).offered(scope);
  return {
    addOn: { name, purpose, texts, operator, website, privacyUrl, cost, checked: !!checkedAt, checkedAt, ...(builtIn ? { builtIn } : {}) },
    version: versionOf(addOn),
    rights,
    needs: rights.filter((right) => !!addOn.needs?.includes(right)),
    held: rightsOn(keys, client),
    returnTo: { host: address.host, thisDevice: isThisDevice(address) },
    blocked: await whyBlocked(userId, client),
  };
}

/**
 * Why this member cannot connect this add-on now: null, or the body of the
 * refusal (addon_stopped; addon_full and addon_connections_full, both with
 * { max }). Whoever has it connected and uses it is blocked only from one that is
 * stopped.
 */
async function whyBlocked(userId, client) {
  const { connectionsPerMember } = ADDON_LIMITS;
  if (client.stopped) return errorBody('addon_stopped');
  const full = await isFullFor(userId, client);
  if (full) return full;
  // Add-ons and not keys: one that connects again and again must not use up
  // the places of the others.
  const mine = await ApiToken.distinct('oauthClientId', liveKeys({ user: userId }));
  const isOneMore = !mine.includes(client.clientId);
  return isOneMore && mine.length >= connectionsPerMember ? errorBody('addon_connections_full', { max: connectionsPerMember }) : null;
}

/**
 * The refusal `addon_full` when an unchecked add-on has no place for this member, or
 * null. Also asked by /token (routes/mcpOAuth) once more after it has made a key:
 * `newKey` is that key and `since` when the request came, because a key of the same member
 * that was made meanwhile has not got a place either.
 *
 * A member takes one of the places for memberIdleDays after a key of theirs was last
 * issued or refreshed: both write `expiresAt`. Whether the key is still alive does not
 * matter, or an add-on that ends its keys after each use would never be full. So a place
 * frees itself when the app is no longer used; until then it is that member's own, and
 * they can come back to it, also later while nobody else has it. An ended key is there
 * to be counted: its row goes only with its member's account. An add-on with the mark,
 * and our own app, are not limited in this way.
 */
async function isFullFor(userId, client, { newKey = null, since = new Date() } = {}) {
  const { clientId } = client;
  const { membersUnchecked: max, memberIdleDays } = ADDON_LIMITS;
  const inUse = { expiresAt: { $gt: new Date(Date.now() - memberIdleDays * DAY_MS) } };
  // More than fit can have it, when it had the mark: they all keep it.
  if (await ApiToken.exists({ ...keysOf(userId, clientId), ...inUse, _id: { $ne: newKey }, createdAt: { $lt: since } })) return null;
  if (checkedAtOf(await factsOf(clientId), client)) return null;
  const others = await ApiToken.distinct('user', allKeys({ oauthClientId: clientId, ...inUse, user: { $ne: userId } }));
  return others.length >= max ? errorBody('addon_full', { max }) : null;
}

/** How many members take a place of each of these add-ons, by client id, counted as in isFullFor. For the builder (services/addOnPage). */
async function placesTaken(clientIds) {
  if (!clientIds.length) return new Map();
  const idleSince = new Date(Date.now() - ADDON_LIMITS.memberIdleDays * DAY_MS);
  const rows = await ApiToken.aggregate([
    { $match: allKeys({ oauthClientId: { $in: clientIds }, expiresAt: { $gt: idleSince } }) },
    { $group: { _id: { clientId: '$oauthClientId', user: '$user' } } },
    { $group: { _id: '$_id.clientId', members: { $sum: 1 } } },
  ]);
  return new Map(rows.map(({ _id, members }) => [_id, members]));
}

/**
 * The record of what a member allowed, and whom: kept on the code and then on
 * the key (`consent`), because the builder can rewrite the add-on's own row.
 * `version` is the one consentView answered with. Any other means that the row
 * is not what the member read: { error: 'changed' }. Without a row, 'unknown'.
 * `needs` beside it: what the add-on's row says cannot be left out.
 */
async function consentRecord(client, rights, version) {
  const addOn = await factsOf(client.clientId);
  if (!addOn) return { error: 'unknown' };
  if (version !== versionOf(addOn)) return { error: 'changed' };
  const { name, operator, website, privacyUrl } = addOn;
  const checked = !!checkedAtOf(addOn, client);
  // The price the member read (consentView).
  const { cost } = (checked && addOn.shown) || addOn;
  return { consent: { at: new Date(), rights, name, operator, website, privacyUrl, cost, checked }, needs: addOn.needs || [] };
}

/**
 * Take rights off everything this member allowed this add-on before: its codes,
 * which would become keys that carry them, and then the live keys. A used code
 * too: its key may be about to be stored, and /token ends a key whose code has
 * changed meanwhile (routes/mcpOAuth.js). Never `identity`: a key without a
 * scope could not be saved again, not even to end it. The record of the consent
 * stays as it is.
 */
async function takeBack(userId, client, rights) {
  const taken = rights.filter((right) => right !== ADDON_BASE_SCOPE);
  if (!taken.length) return;
  const pull = { $pull: { scopes: { $in: taken } } };
  await OAuthAuthCode.updateMany({ user: userId, clientId: client.clientId }, pull);
  await ApiToken.updateMany(keysOf(userId, client.clientId), pull);
}

/**
 * Before a member gets one more key for an add-on: end the oldest of those they
 * have, so that the new one keeps them within keysPerConnection. Returns how
 * many it ended.
 */
async function makeRoom(userId, client) {
  const past = await ApiToken.find(keysOf(userId, client.clientId))
    .sort({ createdAt: -1, _id: -1 }).skip(ADDON_LIMITS.keysPerConnection - 1).select('_id').lean();
  return past.length ? endKeys({ _id: { $in: past.map((key) => key._id) }, revokedAt: null }, past) : 0;
}

/** End the live keys a filter names, with whatever `keys` among them hold open. Returns how many it ended. */
async function endKeys(filter, keys) {
  const { modifiedCount } = await ApiToken.updateMany(filter, { $set: { revokedAt: new Date() } });
  for (const key of keys) eventBus.dropToken(key._id);
  return modifiedCount;
}

// ── In Settings ─────────────────────────────────────────────────────────────

/** One connected add-on, from the member's live keys for it (oldest first), what it says about itself and its client row. */
function connectedView(clientId, keys, addOn, client) {
  const newest = keys.at(-1);
  const gone = !addOn || !client;
  // What the member was told when they connected is all that is left of an
  // add-on that is gone.
  const facts = addOn || newest.consent || {};
  const used = keys.map((key) => key.lastUsedAt).filter(Boolean);
  return {
    clientId,
    name: facts.name || newest.name,
    operator: facts.operator || null,
    website: facts.website || null,
    privacyUrl: facts.privacyUrl || null,
    rights: gone ? [ADDON_BASE_SCOPE] : rightsOn(keys, client),
    connectedAt: keys[0].createdAt,
    lastUsedAt: used.length ? new Date(Math.max(...used)) : null,
    gone,
    // Why Cellarion stopped it, or null.
    stopped: client?.stopped ? client.stopped.reason : null,
  };
}

/**
 * The add-ons a member has connected, the latest connected first, one entry
 * for each whatever the number of keys.
 * REST: GET /api/add-ons/connected. Returns { connected }.
 */
async function listConnected(userId) {
  const keys = await ApiToken.find(liveKeys({ user: userId })).sort({ createdAt: 1 })
    .select('name scopes oauthClientId createdAt lastUsedAt consent').lean();
  const byClient = new Map();
  for (const key of keys) {
    if (!byClient.has(key.oauthClientId)) byClient.set(key.oauthClientId, []);
    byClient.get(key.oauthClientId).push(key);
  }

  const clientIds = [...byClient.keys()];
  const [addOns, clients] = await Promise.all([
    AddOn.find({ clientId: { $in: clientIds } }).lean(),
    OAuthClient.find({ clientId: { $in: clientIds }, audience: API_AUDIENCE }).select('clientId audience scopes stopped').lean(),
  ]);
  const rowFor = (rows, clientId) => rows.find((row) => row.clientId === clientId);
  return {
    // The entries stand in the order of their first keys; the page wants the latest on top.
    connected: [...byClient].reverse()
      .map(([clientId, held]) => connectedView(clientId, held, builtInAddOn(clientId) || rowFor(addOns, clientId), rowFor(clients, clientId))),
  };
}

/**
 * Remove a connected add-on: every key the member holds for it ends at once.
 * It asks no password, and works for an add-on that is gone or switched off.
 * REST: DELETE /api/add-ons/connected/:clientId. Returns { message } or a refusal.
 *
 * The codes go first, or one that is not used yet would become a new key after
 * the others had ended. A used one goes too: its key may be about to be stored,
 * and /token looks for the code once more when it is (routes/mcpOAuth.js).
 */
async function disconnect({ req }, userId, clientId) {
  // An assistant's codes are not for this list to end.
  if (!isAddOnId(clientId)) return refusal(404, errorBody('addon_not_connected'));
  await OAuthAuthCode.deleteMany({ user: userId, clientId });
  const keys = await ApiToken.find(keysOf(userId, clientId)).sort({ createdAt: -1 }).select('name').lean();
  // A request that ended none, because another one had, says that there was none.
  const keysEnded = keys.length ? await endKeys(keysOf(userId, clientId), keys) : 0;
  if (!keysEnded) return refusal(404, errorBody('addon_not_connected'));
  // The member is the resource: a client id is no ObjectId, and the row would be lost.
  logAudit(req, 'addon.disconnected', { type: 'user', id: userId }, { clientId, name: keys[0].name, keysEnded });
  return { message: 'Add-on removed from your account' };
}

module.exports = {
  consentView, whyBlocked, isFullFor, placesTaken, consentRecord, takeBack, makeRoom, listConnected, disconnect,
};
