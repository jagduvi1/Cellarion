/**
 * Whose requests are counted together when an add-on calls.
 *
 * The limiters in app.js count by address, before anybody is signed in. An add-on that
 * runs on a server calls for all its members from one address, so they would share the
 * allowance of one. Its requests are counted by add-on and member instead, and all of
 * them together against a limit of the add-on's own.
 *
 * Only while add-ons are open to members, and only for a key that was found good:
 * middleware/apiTokenAuth and /token (routes/mcpOAuth) say so here. A request that
 * merely looks like an add-on's is counted by its address, or a made-up key for each
 * request would be a fresh allowance for each.
 *
 * A key that has run out goes on counting for its member: it was a real one, so it is
 * worth no fresh allowance, and counted by its address a member who goes on asking with
 * it would use up what everybody who comes from the add-on's server shares, and lock
 * them out the moment their own keys run out. It no longer counts against the add-on's
 * total: the answer is a refusal that costs nothing.
 *
 * What is remembered is in memory: after a restart the first call of each key counts
 * by its address once more, and a key that was replaced before the restart does from
 * then on.
 */
const ApiToken = require('../models/ApiToken');
const { ADDON_LIMITS } = require('../config/addOnRights');
const { builtInAddOn } = require('../config/builtInAddOn');
const { isOpen } = require('../config/featureFlags');
const { rateLimitKey } = require('../utils/clientIp');

// A bound on the memory and not a limit: past it the key heard of longest ago is
// counted by its address again.
const MOST_KEYS = 20000;
const known = new Map(); // the hash of a key → { clientId, member, until }

/** This key is an add-on's, and good until `expiresAt`. `token`: its ApiToken row; `client`: the add-on's OAuthClient row. */
function rememberKey({ tokenHash, oauthClientId, user, expiresAt }, client) {
  known.delete(tokenHash);
  // Without a secret it runs on its members' own devices, and each of them has the key in hand.
  const onDevices = client.tokenEndpointAuthMethod === 'none';
  known.set(tokenHash, { clientId: oauthClientId, member: String(user), until: new Date(expiresAt).getTime(), onDevices });
  if (known.size > MOST_KEYS) known.delete(known.keys().next().value);
}

// The calls a key of an add-on has a use for (middleware/apiTokenAuth). On any other it
// must not be worth a fresh allowance.
const THEIRS = /^\/api\/(add-ons\/|wines\/(check|check-list|tell)\b|bottles\/?(\?|$)|wishlist\/?(\?|$)|tokens\/self\b)/i;

/**
 * This key was an add-on's and has run out: middleware/apiTokenAuth found its row. A key
 * that is remembered already stays as it is.
 */
function rememberEnded({ tokenHash, oauthClientId, user, expiresAt }) {
  if (known.has(tokenHash)) return;
  known.set(tokenHash, { clientId: oauthClientId, member: String(user), until: new Date(expiresAt).getTime(), onDevices: false });
  if (known.size > MOST_KEYS) known.delete(known.keys().next().value);
}

/** The add-on and the member a request is for, or null when it is counted like any other. */
function addOnBehind(req) {
  if (!isOpen('addOns') || !THEIRS.test(req.originalUrl)) return null;
  const credential = /^Bearer (cel_.+)$/.exec(req.headers.authorization || '')?.[1];
  const hash = credential && ApiToken.hashToken(credential);
  return (hash && known.get(hash)) || null;
}

const hasRunOut = (found) => found.until <= Date.now();

/** The key the limiters of app.js count a request under. */
function trafficKey(req) {
  const found = addOnBehind(req);
  return found ? `addon:${found.clientId}:${found.member}` : rateLimitKey(req);
}

/**
 * The options of the limiter that holds one add-on to its total (app.js). An add-on on
 * its members' devices has a larger one: no server of its own stands behind it, and some
 * members who ask and ask would lock out all the others. Our own app has none.
 */
const totalPerAddOn = Object.freeze({
  windowMs: 15 * 60 * 1000,
  max: (req) => (addOnBehind(req).onDevices ? ADDON_LIMITS.requestsPerWindowOnDevices : ADDON_LIMITS.requestsPerWindow),
  keyGenerator: (req) => addOnBehind(req).clientId,
  skip: (req) => {
    const found = addOnBehind(req);
    return !found || hasRunOut(found) || builtInAddOn(found.clientId) !== null;
  },
});

module.exports = { rememberKey, rememberEnded, trafficKey, totalPerAddOn };
