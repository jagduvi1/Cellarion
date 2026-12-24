const rateLimit = require('express-rate-limit');
const { rateLimitKey } = require('../utils/clientIp');
const { coerceStringQuery } = require('../utils/validation');
const { logAudit } = require('../services/audit');
const { auditRequestOf } = require('../services/tastingShared');
const { RATE, WRITEUP_REPORTS } = require('../config/tastings');

// The limiters of the tasting routers. Two of them (routes/tastings.js,
// routes/tastingGuest.js) are for a table, and mounted ahead of the app's per-address
// limiters, because a table of tasters shares one address: twelve phones on
// one Wi-Fi, each polling and saving scores, are one "client" to a per-address
// count. So here every member and every guest has a budget of their own, and
// the address only a high ceiling against a flood. The third is the page of a
// write-up (routes/tastingWriteups.js), which anybody reads: there the address
// is all that can be counted.

// Whoever passes one is written down in the activity log. A guest without their
// address and their browser, like every action of theirs; where nobody is known
// yet, the address is all there is to say who it was.

const TOO_MANY = 'Too many requests, please try again later';
const limiter = (name, max, keyGenerator, skip, { windowMs = RATE.windowMs, error = TOO_MANY } = {}) => rateLimit({
  windowMs,
  max,
  keyGenerator,
  skip,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    logAudit(req.guest ? auditRequestOf(req, { user: null }) : req, 'system.rate_limit_exceeded', {}, { limiter: name, limit: max });
    res.status(429).json({ error });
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

/** Reading the page of a write-up, by address. */
const writeupReadLimiter = limiter('tastingWriteupReads', RATE.writeupReadsPerAddress, (req) => rateLimitKey(req));

/** Reporting one, by address: a few in a day. */
const writeupReportLimiter = limiter('tastingWriteupReports', WRITEUP_REPORTS.perAddress, (req) => rateLimitKey(req), undefined, {
  windowMs: WRITEUP_REPORTS.windowMs, error: 'You have sent several reports today. Try again tomorrow, or write to the address in the Privacy Policy.',
});

module.exports = { addressLimiter, joinLimiter, personLimiters, searchLimiter, writeupReadLimiter, writeupReportLimiter };
