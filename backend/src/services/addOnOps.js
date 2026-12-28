/**
 * Add-ons a member builds — the ONE implementation behind the builder's routes
 * of REST /api/add-ons (routes/addOns.js); there is no MCP twin. The add-ons a
 * member connects are services/addOnConnections. Our own app is no member's: it
 * has no AddOn row, and nothing here reaches it (config/builtInAddOn). An add-on
 * is two rows: AddOn says
 * whose it is and what it tells members, and its OAuthClient row holds what the
 * consent flow and every request are judged by (rights, return addresses, the
 * hash of the secret).
 *
 * The two are not written in one transaction, so an AddOn row whose client row
 * is missing is an expected state: a registration or a removal that stopped
 * half-way. It is listed as `incomplete`, and removing it finishes the job.
 *
 * Every change confirms the account password. Returns
 * { error: { status, message, code?, …fields } } | { …result } like
 * lightControllerOps. No answer but the one that makes a secret holds it, and
 * none ever holds its hash: every read of a client row names CLIENT_FIELDS.
 */
const AddOn = require('../models/AddOn');
const ApiToken = require('../models/ApiToken');
const OAuthClient = require('../models/OAuthClient');
const User = require('../models/User');
const { API_AUDIENCE, ADDON_BASE_SCOPE, ADDON_LIMITS, ADDON_SCOPES, REGISTRABLE_SCOPES } = require('../config/addOnRights');
const { DEJA_BU } = require('../config/builtInAddOn');
const { CURRENT_ADDON_RULES_VERSION } = require('../config/legal');
const { errorBody } = require('../config/errorCodes');
const { nameKey, nameProblem, hasHiddenCharacters } = require('../utils/addOnName');
const { isValidEmail, isValidId } = require('../utils/validation');
const { noPasswordError } = require('../utils/staffAccount');
const { tellAdminsOfChange } = require('./addOnCheck');
const { checkView, isChecked } = require('./addOnChecked');
const { deleteUnused, urlOf } = require('./addOnPictures');
const { logAudit, logger } = require('./audit');
const eventBus = require('./eventBus');
const { connectionFilter, isAllowedRedirectUri, issuer } = require('./mcpOAuth');

const { MAX_PER_OWNER, LIMITS, URL_MAX } = AddOn;
const MAX_REDIRECT_URIS = 5;
const REDIRECT_URI_MAX = 500;
const CLIENT_FIELDS = 'clientId clientName tokenEndpointAuthMethod scopes redirectUris stopped';

// Where an add-on runs decides how it proves itself: a server can keep a
// secret, an app on a phone or a computer cannot. Fixed at registration.
const AUTH_METHODS = Object.freeze({ server: 'client_secret_basic', device: 'none' });

const err = (status, message, extra = {}) => ({ error: { status, message, ...extra } });
// A refusal with a listed code (config/errorCodes.js), so the app can show it
// in the person's language.
const coded = (status, body) => {
  const { error, ...rest } = body;
  return err(status, error, rest);
};
const notFound = () => coded(404, errorBody('addon_not_found'));
const limitReached = () => coded(400, errorBody('addon_limit', { max: MAX_PER_OWNER }));
const incomplete = () => coded(409, errorBody('addon_incomplete'));
const ownerStopped = () => coded(409, errorBody('addon_owner_stopped'));
/** Whether Cellarion has stopped an add-on of this builder. */
const hasStopped = async (userId) => (await listAddOns(userId)).addOns.some((addOn) => addOn.stopped);
const fieldInvalid = (field) => coded(400, errorBody('addon_field_invalid', { field }));
const addressesInvalid = () => coded(400, errorBody('addon_return_addresses_invalid', { max: MAX_REDIRECT_URIS }));

// ── Reading a body ──────────────────────────────────────────────────────────
// One reader for each field, called with whatever the body held under its name.
// Each returns { value } or a refusal, and lets nothing but strings through.

const trimmed = (raw) => (typeof raw === 'string' ? raw.trim() : '');
const fits = (text, { min, max }) => text.length >= min && text.length <= max;

// The name, and who runs the add-on: both under the rules of utils/addOnName,
// so that neither "Cellarion AB" nor our own app can stand as the operator. Two
// add-ons may share an operator, not a name.
function readNameLike(raw, limits, tooShort) {
  const text = trimmed(raw);
  const problem = fits(text, limits) ? nameProblem(text) : 'short';
  if (problem === 'short') return tooShort();
  if (problem === 'reserved') return coded(400, errorBody('addon_name_reserved'));
  if (problem === 'characters') return coded(400, errorBody('addon_name_characters'));
  return { value: text };
}

const nameInvalid = () => coded(400, errorBody('addon_name_invalid', LIMITS.name));

function readText(field, raw) {
  const text = trimmed(raw);
  return fits(text, LIMITS[field]) && !hasHiddenCharacters(text) ? { value: text } : fieldInvalid(field);
}

// An address on this server's own host, or on that of our own app, would let an
// add-on show Cellarion's name as its own website, or as the place a member is
// sent back to. On another port too, unless this server has a port of its own: on one
// computer at home the add-on may be the next service.
const bareHost = (host) => host.replace(/^www\./, '').replace(/\.+(?=:|$)/, '');
const isOurHost = (url) => [issuer(), DEJA_BU.website].map((address) => new URL(address))
  .some((ours) => (ours.port ? bareHost(url.host) === bareHost(ours.host) : bareHost(url.hostname) === bareHost(ours.hostname)));

// Stored as the parser writes it: a look-alike host becomes punycode, and a
// character that turns the text around is escaped.
function readHttpsAddress(field, raw) {
  const refused = () => coded(400, errorBody('addon_https_required'));
  let url;
  try { url = new URL(trimmed(raw)); } catch { return refused(); }
  if (url.protocol !== 'https:' || url.username || url.password || isOurHost(url)) return refused();
  return url.href.length <= URL_MAX ? { value: url.href } : fieldInvalid(field);
}

function readEmail(raw) {
  const email = trimmed(raw);
  return isValidEmail(email) ? { value: email } : coded(400, errorBody('addon_email_invalid'));
}

const shown = (value) => String(typeof value === 'string' ? value : JSON.stringify(value)).slice(0, 40);

// The rights beside `identity`, which every add-on has whether asked for or not.
function readRights(raw) {
  const refused = (right) => coded(400, errorBody('addon_rights_invalid', { right: shown(right) }));
  if (!Array.isArray(raw)) return refused(raw);
  const strange = raw.findIndex((right) => right !== ADDON_BASE_SCOPE && !REGISTRABLE_SCOPES.includes(right));
  if (strange !== -1) return refused(raw[strange]);
  return { value: REGISTRABLE_SCOPES.filter((right) => raw.includes(right)) };
}

// /authorize compares a return address character by character, so it is stored
// exactly as typed. That is why it may hold nothing a person would not see, and
// why '#' is looked for in the text: the parser reports none for "…/cb#".
function isReturnAddress(uri) {
  if (typeof uri !== 'string' || uri.length > REDIRECT_URI_MAX) return false;
  if (!/^[\x21-\x7e]+$/.test(uri) || uri.includes('#') || !isAllowedRedirectUri(uri)) return false;
  const url = new URL(uri);
  return !url.username && !url.password && !isOurHost(url);
}

function readRedirectUris(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_REDIRECT_URIS) return addressesInvalid();
  return raw.every(isReturnAddress) ? { value: [...raw] } : addressesInvalid();
}

const READERS = Object.freeze({
  name: (raw) => readNameLike(raw, LIMITS.name, nameInvalid),
  purpose: (raw) => readText('purpose', raw),
  operator: (raw) => readNameLike(raw, LIMITS.operator, () => fieldInvalid('operator')),
  website: (raw) => readHttpsAddress('website', raw),
  privacyUrl: (raw) => readHttpsAddress('privacyUrl', raw),
  contactEmail: readEmail,
  cost: (raw) => readText('cost', raw),
  rights: readRights,
  needs: readRights,
  redirectUris: readRedirectUris,
});
const FIELDS = Object.freeze(Object.keys(READERS));

/**
 * The named fields of a body as { values }, or the first refusal. Nothing else in
 * the body is looked at. What the add-on `has` already is not judged again: the
 * form sends every field along with each change, and a rule that has become
 * stricter since must not keep the rest from being saved.
 */
function readFields(body, names, has = {}) {
  const values = {};
  for (const name of names) {
    const isKept = has[name] !== undefined && JSON.stringify(body[name]) === JSON.stringify(has[name]);
    const read = isKept ? { value: has[name] } : READERS[name](body[name]);
    if (read.error) return read;
    values[name] = read.value;
  }
  return { values };
}

// ── The two rows ────────────────────────────────────────────────────────────

const clientOf = (addOn) => ({ clientId: addOn.clientId, audience: API_AUDIENCE });
const liveKeysOf = (addOn) => ({ oauthClientId: addOn.clientId, ...connectionFilter(API_AUDIENCE), revokedAt: null });

const findOwn = (userId, id) => (isValidId(id) ? AddOn.findOne({ _id: id, owner: userId }).lean() : null);
const findClient = (addOn) => OAuthClient.findOne(clientOf(addOn)).select(CLIENT_FIELDS).lean();

const pageView = (page) => ({
  about: page?.about || '',
  texts: (page?.texts || []).map(({ language, purpose, about }) => ({ language, purpose: purpose || '', about: about || '' })),
  languages: page?.languages || [],
  platforms: page?.platforms || [],
  isFree: !!page?.isFree,
  comingSoon: !!page?.comingSoon,
  getUrl: page?.getUrl || '',
  logoUrl: urlOf(page?.logo),
  // By their names the builder says which to keep, and in which order.
  pictures: (page?.pictures || []).map((name) => ({ name, url: urlOf(name) })),
});

/**
 * An add-on as its owner sees it, from its two rows (`client` null or undefined
 * when that row is missing). Named fields only. Read by the functions below
 * and by the data export (services/userData/credentialsAndUsage).
 */
function addOnView(addOn, client) {
  const rights = ADDON_SCOPES.filter((right) => right === ADDON_BASE_SCOPE || !!client?.scopes?.includes(right));
  return {
    id: addOn._id,
    clientId: addOn.clientId,
    name: addOn.name,
    purpose: addOn.purpose,
    operator: addOn.operator,
    website: addOn.website,
    privacyUrl: addOn.privacyUrl,
    contactEmail: addOn.contactEmail,
    cost: addOn.cost,
    runsOn: client ? (client.tokenEndpointAuthMethod === AUTH_METHODS.device ? 'device' : 'server') : null,
    rights,
    needs: rights.filter((right) => !!addOn.needs?.includes(right)),
    redirectUris: client?.redirectUris || [],
    rulesVersion: addOn.rulesVersion,
    rulesAcceptedAt: addOn.rulesAcceptedAt,
    createdAt: addOn.createdAt,
    updatedAt: addOn.updatedAt,
    incomplete: !client,
    // When Cellarion stopped it and why (services/addOnAdmin), or null.
    stopped: client?.stopped ? { at: client.stopped.at, reason: client.stopped.reason } : null,
    // Its page as the builder has it now (services/addOnPage), what Cellarion said about
    // it, and the address where everybody sees the copy that was checked.
    page: pageView(addOn.page),
    check: checkView(addOn, client),
    slug: addOn.shown?.slug || null,
  };
}

/**
 * Null when the password is the account's, otherwise the refusal. 403 for a
 * wrong one, never 401: the session is fine, and the app answers a 401 by
 * refreshing the session and sending the request again.
 */
async function refuseUnconfirmed(req, userId, password) {
  if (!password || typeof password !== 'string') return coded(400, errorBody('password_confirmation_required'));
  const user = await User.findById(userId);
  if (!user) return err(404, 'User not found');
  const failed = (reason) => logAudit(req, 'addon.confirm_failed', { type: 'user', id: user._id }, { reason });
  if (!user.password) {
    failed('no_password');
    return err(403, noPasswordError(user, 'This account signs in with Google and has no password yet. Set one first (Settings → Set a password), then try again.'), { code: 'no_password' });
  }
  if (!(await user.comparePassword(password))) {
    failed('incorrect_password');
    return coded(403, errorBody('password_incorrect'));
  }
  return null;
}

const nameTaken = () => coded(409, errorBody('addon_name_taken'));

// The unique index on nameKey decides who has a name; clientId is unique too.
async function claimName(write) {
  try {
    return { addOn: await write() };
  } catch (error) {
    if (error.code === 11000 && error.keyPattern?.nameKey) return nameTaken();
    throw error;
  }
}

// Two renames sent at once can reach the two rows in opposite order. Whoever
// wrote the client row last looks at the AddOn row after that, so the consent
// screen never keeps a name the index has given back for others to take.
async function settleName(addOn, written) {
  const now = await AddOn.findOne({ _id: addOn._id }).select('name').lean();
  if (!now || now.name === written) return;
  await OAuthClient.updateOne({ ...clientOf(addOn), clientName: written }, { $set: { clientName: now.name } });
}

/** A new secret with the hash to store. The secret itself is answered once and never stored. */
function newSecret() {
  const secret = OAuthClient.generateClientSecret();
  return { secret, hash: OAuthClient.hashSecret(secret) };
}

// ── What a member can do ────────────────────────────────────────────────────

/**
 * The add-ons a member registered, newest first, with the cap and the version
 * of the rules a new one is registered under.
 * REST: GET /api/add-ons. Returns { addOns, max, rules }.
 */
async function listAddOns(userId) {
  const addOns = await AddOn.find({ owner: userId }).sort({ createdAt: -1 }).lean();
  const clients = await OAuthClient.find({ clientId: { $in: addOns.map((a) => a.clientId) }, audience: API_AUDIENCE })
    .select(CLIENT_FIELDS).lean();
  const byId = new Map(clients.map((client) => [client.clientId, client]));
  return {
    addOns: addOns.map((addOn) => addOnView(addOn, byId.get(addOn.clientId))),
    max: MAX_PER_OWNER,
    rules: { version: CURRENT_ADDON_RULES_VERSION },
  };
}

/** What a body says, without the fields that are undefined. */
const definedOf = (body) => Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined));

/**
 * Register an add-on. `rights` may be left out: then it gets `identity` alone. `needs`,
 * those of them a member cannot leave out, may be left out too: then all are optional.
 * REST: POST /api/add-ons. Returns { addOn, clientSecret? }: the secret only
 * for one that runs on a server, and never readable again.
 */
async function registerAddOn({ req }, userId, body = {}) {
  const read = readFields({ rights: [], needs: [], ...definedOf(body) }, FIELDS);
  if (read.error) return read;
  if (body.runsOn !== 'server' && body.runsOn !== 'device') return coded(400, errorBody('addon_runs_on_invalid'));
  if (body.acceptRules !== true) return coded(400, errorBody('addon_rules_required'));
  const refused = await refuseUnconfirmed(req, userId, body.password);
  if (refused) return refused;
  // The erasure of an account looks for its add-ons once
  // (services/userData/credentialsAndUsage); one registered while it runs would
  // stay behind with nobody to remove it. Editing and removing stay open.
  if (!(await User.exists({ _id: userId, deletionScheduledFor: null }))) {
    return err(403, 'Your account is scheduled for deletion. Cancel the deletion first, then register the add-on.');
  }
  if (await AddOn.countDocuments({ owner: userId }) >= MAX_PER_OWNER) return limitReached();
  // Or a stopped add-on would be back in a minute under another name.
  if (await hasStopped(userId)) return ownerStopped();

  const { rights, redirectUris, ...own } = read.values;
  // The AddOn row first: only it can be refused (the name), and a client row
  // without one would be an add-on nobody can see or remove.
  const claimed = await claimName(() => AddOn.create({
    ...own,
    owner: userId,
    nameKey: nameKey(own.name),
    clientId: OAuthClient.generateAddOnClientId(),
    rulesVersion: CURRENT_ADDON_RULES_VERSION,
    rulesAcceptedAt: new Date(),
  }));
  if (claimed.error) return claimed;
  const { addOn } = claimed;

  const made = body.runsOn === 'server' ? newSecret() : null;
  let client;
  let onePastTheCap;
  try {
    client = await OAuthClient.create({
      ...clientOf(addOn),
      clientName: addOn.name,
      redirectUris,
      scopes: rights,
      tokenEndpointAuthMethod: AUTH_METHODS[body.runsOn],
      clientSecretHash: made ? made.hash : null,
      memberIdSalt: OAuthClient.generateMemberIdSalt(),
    });
    // Requests sent at once all counted before any was saved (the password
    // check is slow), so count again now that this one is. Two that race
    // exactly may both go; none is ever kept past the cap.
    onePastTheCap = await AddOn.countDocuments({ owner: userId }) > MAX_PER_OWNER;
  } catch (error) {
    // The builder is told that it failed and never sees the secret, so nothing
    // may stay: the name would be taken by an add-on they do not know they have.
    await endAddOn(addOn)
      .catch((cleanupError) => logger.warn({ err: cleanupError, addOnId: addOn._id }, 'Could not remove an add-on whose registration failed'));
    throw error;
  }
  if (onePastTheCap) {
    await endAddOn(addOn);
    return limitReached();
  }

  const view = addOnView(addOn, client);
  logAudit(req, 'addon.registered', { type: 'addOn', id: addOn._id }, { name: view.name, clientId: view.clientId, rights: view.rights });
  return { addOn: view, ...(made ? { clientSecret: made.secret } : {}) };
}

/**
 * Change what the body holds of an add-on's fields. A right that is taken off
 * leaves every live key. Where an add-on runs never changes.
 * REST: PATCH /api/add-ons/:id. Returns { addOn }.
 *
 * The order is what makes a save that stopped half-way harmless: the AddOn row
 * can refuse the name, and nothing else has changed then; the steps after it
 * write whole values and not differences, so saving again completes them.
 */
async function updateAddOn({ req }, userId, id, body = {}) {
  const addOn = await findOwn(userId, id);
  if (!addOn) return notFound();
  const client = await findClient(addOn);
  const read = readFields(body, FIELDS.filter((field) => body[field] !== undefined), { ...addOn, redirectUris: client?.redirectUris });
  if (read.error) return read;
  const refused = await refuseUnconfirmed(req, userId, body.password);
  if (refused) return refused;
  if (!client) return incomplete();
  // The name of one that is stopped must not come back on another of the same builder.
  if (read.values.name !== undefined && read.values.name !== addOn.name && await hasStopped(userId)) return coded(409, errorBody('addon_name_while_stopped'));

  const { rights, redirectUris, ...own } = read.values;
  // An update and not a save(): updatedAt moves also when only the client row
  // changes.
  const claimed = await claimName(() => AddOn.findOneAndUpdate(
    { _id: addOn._id, owner: userId },
    { $set: { ...own, ...(own.name ? { nameKey: nameKey(own.name) } : {}) } },
    { returnDocument: 'after' },
  ).lean());
  if (claimed.error) return claimed;
  if (!claimed.addOn) return notFound();

  const saved = await OAuthClient.findOneAndUpdate(
    clientOf(addOn),
    { $set: { clientName: claimed.addOn.name, ...(redirectUris ? { redirectUris } : {}), ...(rights ? { scopes: rights } : {}) } },
    { returnDocument: 'after' },
  ).select(CLIENT_FIELDS).lean();
  if (!saved) return incomplete();

  // Both rows are written: logged now, so that a step below that fails cannot
  // leave the change without its audit row.
  const before = addOnView(addOn, client);
  const view = addOnView(claimed.addOn, saved);
  const changed = FIELDS.filter((field) => JSON.stringify(before[field]) !== JSON.stringify(view[field]));
  logAudit(req, 'addon.updated', { type: 'addOn', id: addOn._id }, { fields: changed });

  await settleName(addOn, claimed.addOn.name);
  if (isChecked(addOn, client) && !isChecked(claimed.addOn, saved)) {
    const members = (await ApiToken.distinct('user', liveKeysOf(addOn))).length;
    if (members > ADDON_LIMITS.membersUnchecked) tellAdminsOfChange(claimed.addOn, members); // not waited for, and it never throws
  }

  // Every request is judged by the client row as well (middleware/apiTokenAuth),
  // so this only keeps the stored keys true. Never `identity`: a key without a
  // scope could not be saved again, not even to end it.
  if (rights) {
    await ApiToken.updateMany(liveKeysOf(addOn), { $pull: { scopes: { $nin: [ADDON_BASE_SCOPE, ...saved.scopes] } } });
  }
  return { addOn: view };
}

/**
 * Give an add-on that runs on a server a new secret; the old one stops working
 * at once. Keys it already holds go on until they have to be refreshed.
 * REST: POST /api/add-ons/:id/secret. Returns { addOn, clientSecret }: the
 * secret, which is never readable again.
 */
async function replaceSecret({ req }, userId, id, body = {}) {
  const addOn = await findOwn(userId, id);
  if (!addOn) return notFound();
  const refused = await refuseUnconfirmed(req, userId, body.password);
  if (refused) return refused;
  const client = await findClient(addOn);
  if (!client) return incomplete();
  if (client.tokenEndpointAuthMethod === AUTH_METHODS.device) return coded(400, errorBody('addon_no_secret'));

  const { secret, hash } = newSecret();
  const { matchedCount } = await OAuthClient.updateOne(clientOf(addOn), { $set: { clientSecretHash: hash } });
  if (!matchedCount) return incomplete();
  logAudit(req, 'addon.secret_replaced', { type: 'addOn', id: addOn._id });
  return { addOn: addOnView(addOn, client), clientSecret: secret };
}

/**
 * Remove an add-on: everyone who connected it loses the connection at once. Not one
 * that is stopped: its name and the reason would go with it.
 * REST: DELETE /api/add-ons/:id. Returns { message }.
 */
async function removeAddOn({ req }, userId, id, body = {}) {
  const addOn = await findOwn(userId, id);
  if (!addOn) return notFound();
  const refused = await refuseUnconfirmed(req, userId, body.password);
  if (refused) return refused;
  if ((await findClient(addOn))?.stopped) return ownerStopped();

  const keysEnded = await endAddOn(addOn);
  logAudit(req, 'addon.removed', { type: 'addOn', id: addOn._id }, { name: addOn.name, clientId: addOn.clientId, keysEnded });
  return { message: 'Add-on removed' };
}

/**
 * Take an add-on away with everything that works through it. Called by
 * removeAddOn, by an admin (services/addOnAdmin), by a registration that failed or
 * went past the cap, and by the
 * erasure of its owner's account (services/userData/credentialsAndUsage), which is why it
 * writes no audit row and does not ask whether the feature is open. Returns how
 * many live keys it ended.
 *
 * The client row goes first: without it no code, no refresh and no request
 * works any more, whatever happens to the rest. The AddOn row goes last, so an
 * add-on that was not taken away completely is still there to be removed again;
 * each step is fine with what an earlier try has done.
 */
async function endAddOn(addOn) {
  await OAuthClient.deleteOne(clientOf(addOn));
  const live = await ApiToken.find(liveKeysOf(addOn)).select('_id').lean();
  if (live.length) {
    await ApiToken.updateMany(liveKeysOf(addOn), { $set: { revokedAt: new Date() } });
    for (const key of live) eventBus.dropToken(key._id);
  }
  // Who ran it may be a person's name: no key that has ended needs it.
  await ApiToken.updateMany({ oauthClientId: addOn.clientId }, { $unset: { 'consent.operator': 1, 'consent.website': 1, 'consent.privacyUrl': 1 } });
  // Read once more: a picture may have been added since the caller read the row.
  const last = await AddOn.findOne({ _id: addOn._id }).select('page shown').lean();
  await AddOn.deleteOne({ _id: addOn._id });
  await deleteUnused(last, null);
  return live.length;
}

module.exports = {
  // For services/addOnPage, which looks after the page of the same rows.
  coded, findClient, findOwn, notFound, readHttpsAddress,
  CLIENT_FIELDS, addOnView, listAddOns, registerAddOn, updateAddOn, replaceSecret, removeAddOn, endAddOn,
};
