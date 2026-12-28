const { siteBaseUrl } = require('../utils/siteUrl');

const REPO = 'https://github.com/jagduvi1/Cellarion';
const VALID_DAYS = 180;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The text of /.well-known/security.txt (RFC 9116): where to report a security
 * problem. The first contact is the project's private reporting, which is right
 * for every server that runs this code; the second is the server's own public
 * contact address, when its admin has set one. `Expires` moves with the day it
 * is asked for, so the file never goes stale on a server nobody touches.
 * Caller: GET /.well-known/security.txt (routes/securityTxt.js).
 */
function buildSecurityTxt({ contactEmail = null, now = new Date() } = {}) {
  const expires = new Date((Math.floor(now.getTime() / DAY_MS) + VALID_DAYS) * DAY_MS);
  const email = typeof contactEmail === 'string' && /^[^\s@<>]+@[^\s@<>]+$/.test(contactEmail.trim())
    ? contactEmail.trim()
    : null;
  return [
    '# Found a security problem? Please report it here, not in a public issue.',
    `Contact: ${REPO}/security/advisories/new`,
    ...(email ? [`Contact: mailto:${email}`] : []),
    `Expires: ${expires.toISOString()}`,
    'Preferred-Languages: en, sv',
    `Canonical: ${siteBaseUrl()}/.well-known/security.txt`,
    `Policy: ${REPO}/blob/main/SECURITY.md`,
    '',
  ].join('\n');
}

module.exports = { buildSecurityTxt };
