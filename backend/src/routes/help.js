const express = require('express');
const router = express.Router();
const { sectionsFor } = require('../data/helpContent');
const { isOpen } = require('../config/featureFlags');

/**
 * GET /api/help
 * Public endpoint — no auth required.
 * Returns the help content for the Help page, without the sections about a
 * feature whose flag is off.
 */
router.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.json({ sections: sectionsFor(isOpen) });
});

module.exports = router;
