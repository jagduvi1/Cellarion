const express = require('express');
const { optionalAuth } = require('../middleware/auth');
const { requireFeatureOpen, toNobody } = require('../middleware/featureOpen');
const { writeupReadLimiter, writeupReportLimiter } = require('../middleware/tastingLimits');
const asyncHandler = require('../utils/asyncHandler');
const { publicPage } = require('../services/tastingView');
const { reportWriteup } = require('../services/tastingWriteupReports');

// The page of a tasting's published write-up, for anyone who has its link:
// /api/tasting-writeups. Its host writes and publishes it in routes/tastings.js.
//
// The link is all it takes, to read the page and to report it, so no route here
// asks for an account. An answer is never kept by anything on the way: a page
// that is taken down is gone with the next request.
//
// Closed while the `tastings` flag is off, and to everybody while only the super
// admin has tastings: a link is no account. Mounted ahead of the app's
// per-address limiters, with its own (middleware/tastingLimits). A personal API
// token does not reach these routes (middleware/apiTokenAuth has no entry).

const router = express.Router();
router.use(requireFeatureOpen('tastings', toNobody));
router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  next();
});

const sendError = (res, error) => res.status(error.status).json(error.body);

// GET /api/tasting-writeups/:token → { page }, or the one 404 there is for a link that opens nothing.
router.get('/:token', writeupReadLimiter, asyncHandler(async (req, res) => {
  const result = await publicPage(req.params.token);
  return result.error ? sendError(res, result.error) : res.json(result);
}));

// Behind optionalAuth, which reads a session that ran out as nobody's. A report
// sent with one is a member's: taken for nobody's it would be in no export and
// outlive their account. The 401 makes the app renew the session and send it again.
const sessionThatHolds = (req, res, next) => (req.headers.authorization && !req.user ? res.status(401).json({ error: 'Your session has ended. Send the report again.' }) : next());

// POST /api/tasting-writeups/:token/report { reason, details? } → 201 { reported: true }
router.post('/:token/report', writeupReportLimiter, optionalAuth, sessionThatHolds, asyncHandler(async (req, res) => {
  const result = await reportWriteup({ req }, req.params.token, req.body || {});
  return result.error ? sendError(res, result.error) : res.status(201).json(result);
}));

module.exports = router;
