const rateLimit = require('express-rate-limit');
const { rateLimitKey } = require('../utils/clientIp');
const { coerceStringQuery } = require('../utils/validation');
const { logAudit } = require('../services/audit');
const { RATE } = require('../config/tastings');

// The limiters of the two tasting routers (routes/tastings.js,
// routes/tastingGuest.js). Both are mounted ahead of the app's per-address
// limiters, because a table of tasters shares one address: twelve phones on
// one Wi-Fi, each polling and saving scores, are one "client" to a per-address
// count. So here every member and every guest has a budget of their own, and
// the address only a high ceiling against a flood.

const limiter = (name, max, keyGenerator, skip) => rateLimit({
  windowMs: RATE.windowMs,
  max,
  keyGenerator,
  skip,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    logAudit(req, 'system.rate_limit_exceeded', {}, { limiter: name, limit: max });
    res.status(429).json({ error: 'Too many requests, please try again later' });
  },
});

const isRead = (req) => req.method === 'GET' || req.method === 'HEAD';
// What a host types in for a taster on paper: an entry, or the order of a flight (routes/tastings.js).
const isForPaper = (req) => req.method === 'PUT' && req.query.for !== undefined && /^\/[^/]+\/(entries\/|ranking\/?$)/.test(req.path);

/** Every request of a tasting router, by address: the flood ceiling. */
const addressLimiter = limiter('tastingAddress', RATE.perAddress, (req) => rateLimitKey(req));

/** Looking at a join link and joining by one, by address: nobody is known yet. */
const joinLimiter = limiter('tastingJoin', RATE.joinsPerAddress, (req) => rateLimitKey(req));

/**
 * Reads and writes of one person. `personKey(req)` names them: a member by
 * their account, a guest by the hash of their key, once that key is known to
 * be a guest's of the tasting it asks for (routes/tastingGuest.js). With
 * `paper`, on the router where a host types in other people's entries, those
 * come out of a budget of their own.
 */
function personLimiters(personKey, { paper = false } = {}) {
  const forPaper = (req) => paper && isForPaper(req);
  return [
    limiter('tastingReads', RATE.readsPerPerson, (req) => `r:${personKey(req)}`, (req) => !isRead(req)),
    limiter('tastingWrites', RATE.writesPerPerson, (req) => `w:${personKey(req)}`, (req) => isRead(req) || forPaper(req)),
    ...(paper ? [limiter('tastingPaperWrites', RATE.paperWritesPerHost, (req) => `p:${personKey(req)}`, (req) => !forPaper(req))] : []),
  ];
}

/** One member's searches through their list (?q=), on top of being a read; the list without a text is not counted. */
const searchLimiter = limiter('tastingSearches', RATE.searchesPerPerson, (req) => `s:${req.user.id}`, (req) => !coerceStringQuery(req.query.q).trim());

module.exports = { addressLimiter, joinLimiter, personLimiters, searchLimiter };
