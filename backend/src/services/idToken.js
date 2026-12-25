/**
 * Sign in with Cellarion (OpenID Connect): the signed answer to "who is this member"
 * for an add-on whose sign-in library asks for `openid`. It says what
 * GET /api/add-ons/me says, and no email address. Called by routes/mcpOAuth (/token
 * and /keys); there is no MCP twin.
 *
 * Nobody has to set anything up: the server makes its keys, and another one every
 * three months. Libraries read the public ones from /keys.
 */
const crypto = require('crypto');
const { promisify } = require('util');
const jwt = require('jsonwebtoken');
const OAuthSigningKey = require('../models/OAuthSigningKey');
const { describeMember } = require('./addOnMember');
const { logger } = require('./audit');
const { issuer } = require('./mcpOAuth');

const ALGORITHM = 'RS256'; // the one every library has to know
const DAY_MS = 24 * 60 * 60 * 1000;
const SIGNS_FOR_MS = 90 * DAY_MS;
const TOKEN_TTL_SEC = 60 * 60;

const makePair = promisify(crypto.generateKeyPair);

// ── Keeping the private key ─────────────────────────────────────────────────

const sealingKey = () => Buffer.from(crypto.hkdfSync('sha256', process.env.JWT_SECRET, '', 'oauth-signing-key', 32));

function seal(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', sealingKey(), iv);
  const sealed = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64');
}

/** Null when JWT_SECRET is another one than when it was sealed. */
function open(text) {
  const bytes = Buffer.from(text, 'base64');
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', sealingKey(), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
  } catch {
    return null;
  }
}

// ── The keys ────────────────────────────────────────────────────────────────

/** RFC 7638: a name made from the key itself. */
const nameOf = ({ e, kty, n }) => crypto.createHash('sha256').update(JSON.stringify({ e, kty, n })).digest('base64url');

async function makeKey() {
  const { publicKey, privateKey } = await makePair('rsa', { modulusLength: 2048 });
  const { kty, n, e } = publicKey.export({ format: 'jwk' });
  const kid = nameOf({ kty, n, e });
  const createdAt = new Date(Date.now());
  await OAuthSigningKey.create({
    kid, publicKey: { kty, n, e }, privateKey: seal(privateKey.export({ type: 'pkcs8', format: 'der' })), createdAt,
    // Gone a day after the last token it can have signed.
    expiresAt: new Date(createdAt.getTime() + SIGNS_FOR_MS + TOKEN_TTL_SEC * 1000 + DAY_MS),
  });
  return { kid, privateKey, signsUntil: createdAt.getTime() + SIGNS_FOR_MS };
}

async function findKey() {
  const row = await OAuthSigningKey.findOne({ createdAt: { $gt: new Date(Date.now() - SIGNS_FOR_MS) } }).sort({ createdAt: -1 }).lean();
  if (!row) return null;
  const der = open(row.privateKey);
  if (!der) {
    logger.warn({ kid: row.kid }, 'JWT_SECRET is another one than when this signing key was made: a new key takes its place');
    return null;
  }
  return { kid: row.kid, privateKey: crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }), signsUntil: row.createdAt.getTime() + SIGNS_FOR_MS };
}

let current = null; // { kid, privateKey, signsUntil }
let looking = null; // one search at a time: two sign-ins at once must not make two keys

async function signingKey() {
  if (current && current.signsUntil > Date.now()) return current;
  looking ??= (async () => (await findKey()) || makeKey())().finally(() => { looking = null; });
  current = await looking;
  return current;
}

/**
 * The public keys, as a library reads them (RFC 7517). REST: GET /api/mcp/oauth/keys. Returns
 * { keys }. Only those the server can still sign with: JWT_SECRET is changed because somebody
 * may know the old one, and then a key sealed with that is worth nothing any more.
 */
async function publicKeys() {
  const rows = (await OAuthSigningKey.find({ expiresAt: { $gt: new Date() } }).sort({ createdAt: -1 }).lean()).filter((row) => open(row.privateKey));
  return { keys: rows.map(({ kid, publicKey: { kty, n, e } }) => ({ kty, use: 'sig', alg: ALGORITHM, kid, n, e })) };
}

// ── The token ───────────────────────────────────────────────────────────────

/** An ID token for this member and this add-on. `nonce` is the word the library sent with the request, if it sent one. */
async function issueIdToken(userId, client, nonce) {
  const [key, member] = await Promise.all([signingKey(), describeMember(userId, { clientId: client.clientId, rights: [] })]);
  const claims = { preferred_username: member.username, locale: member.language, ...(nonce ? { nonce } : {}) };
  return jwt.sign(claims, key.privateKey, {
    algorithm: ALGORITHM, keyid: key.kid, issuer: issuer(), subject: member.id, audience: client.clientId, expiresIn: TOKEN_TTL_SEC,
  });
}

module.exports = { ALGORITHM, SIGNS_FOR_MS, issueIdToken, publicKeys };
