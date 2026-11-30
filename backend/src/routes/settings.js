const express = require('express');
const SiteConfig = require('../models/SiteConfig');
const asyncHandler = require('../utils/asyncHandler');
const { demoOffered } = require('../config/demo');

const router = express.Router();

// GET /api/settings — publicly readable site settings. `demoOffered` tells the
// front page whether to show its demo button (config/demo).
router.get('/', asyncHandler(async (req, res) => {
  const doc = await SiteConfig.findOne({ key: 'contactEmail' }).lean();
  res.json({
    contactEmail: doc?.value ?? null,
    vapidPublicKey: process.env.VAPID_PUBLIC_KEY || null,
    demoOffered: demoOffered()
  });
}));

module.exports = router;
