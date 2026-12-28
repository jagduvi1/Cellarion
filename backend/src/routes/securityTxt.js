const express = require('express');
const rateLimit = require('express-rate-limit');
const SiteConfig = require('../models/SiteConfig');
const asyncHandler = require('../utils/asyncHandler');
const { rateLimitKey } = require('../utils/clientIp');
const { logger } = require('../services/audit');
const { buildSecurityTxt } = require('../services/securityTxt');

const router = express.Router();

// Mounted at the origin root, outside the API limiters, so it carries its own.
router.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  keyGenerator: (req) => rateLimitKey(req),
  standardHeaders: true,
  legacyHeaders: false,
}));

// GET /.well-known/security.txt — public. The address is the one GET /api/settings
// already shows everybody. Without the database the project's own contact is still told.
// ⚠️ The frontend nginx must proxy the path to the backend (frontend/nginx.conf).
router.get('/', asyncHandler(async (req, res) => {
  const doc = await SiteConfig.findOne({ key: 'contactEmail' }).lean().catch((err) => {
    logger.warn({ err }, 'security.txt: the contact address could not be read');
    return null;
  });
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.type('text/plain').send(buildSecurityTxt({ contactEmail: doc?.value }));
}));

module.exports = router;
