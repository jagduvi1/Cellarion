const express = require('express');
const rateLimit = require('express-rate-limit');
const WineList = require('../models/WineList');
const Cellar = require('../models/Cellar');
const { generateWineListPdf, refuseWhenPdfLineIsFull, buildSections } = require('../services/wineListPdf');
const { loadForGuests } = require('../services/wineListForGuests');
const { rateLimitKey } = require('../utils/clientIp');

const router = express.Router();

// Rate limiter: 120 requests per 15 min per IP. Generous on purpose — a full
// restaurant's guests often share one NAT'd IP, and each menu view is a
// single request (responses are also cached 5 min downstream).
const publicPdfLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  keyGenerator: (req) => rateLimitKey(req),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
});

router.use(publicPdfLimiter);

// Wine lists survive their cellar's reversible soft-delete (restorable for
// 30 days), but the public menu must go dark for that window — a deleted
// cellar's list staying live would leak data the owner asked to remove. Its
// members come along: their fields and wines are what the list may show.
async function liveCellarOf(wineList) {
  const cellar = await Cellar.findById(wineList.cellar).select('user members deletedAt').lean();
  return cellar && !cellar.deletedAt ? cellar : null;
}

// GET /api/wine-lists/public/:shareToken — published list as JSON for the
// public web menu (/menu/:shareToken). Strips inventory data: guests see the
// menu, not the stock counts.
router.get('/:shareToken', async (req, res) => {
  try {
    const wineList = await WineList.findOne({
      shareToken: req.params.shareToken,
      isPublished: true,
    }).lean();
    if (!wineList) return res.status(404).json({ error: 'Wine list not found or not published' });
    const cellar = await liveCellarOf(wineList);
    if (!cellar) return res.status(404).json({ error: 'Wine list not found or not published' });

    const branding = wineList.branding || {};
    const layout = wineList.layout || {};
    const hidePrices = !!layout.hidePrices;

    const { wineMap, ownFields } = await loadForGuests(wineList, cellar);
    const sections = buildSections(wineList, wineMap, ownFields).map(s => ({
      title: s.title,
      level: s.level || 0,
      isGlassSection: !!s.isGlassSection,
      wines: s.wines.map(w => ({
        name: w.name,
        producer: w.producer,
        vintage: w.vintage,
        bottleSize: w.bottleSize,
        country: w.country,
        region: w.region,
        appellation: w.appellation,
        grapes: w.grapes,
        type: w.type,
        byGlass: w.byGlass,
        lastBottle: w.lastBottle,
        // Sent only when the list shows counts (layout.showStock): this
        // endpoint has no auth, so a count the list does not show is absent.
        ...(w.bottleCount != null ? { bottleCount: w.bottleCount } : {}),
        // The own fields and notes the list shows, as printed texts and nothing
        // else: no key, no raw value, nothing that was not chosen for the list.
        ...(w.fieldsBefore ? { fieldsBefore: w.fieldsBefore } : {}),
        ...(w.fieldsBelow ? { fieldsBelow: w.fieldsBelow } : {}),
        // A list that hides its prices never sends them: this endpoint has
        // no auth, so "hidden" must mean absent from the payload.
        ...(hidePrices ? {} : { price: w.price, glassPrice: w.glassPrice }),
      })),
    }));

    res.setHeader('Cache-Control', 'public, max-age=300'); // 5 min cache
    res.json({
      name: wineList.name,
      language: wineList.language || 'en',
      branding: {
        restaurantName: branding.restaurantName || '',
        tagline: branding.tagline || '',
        logoUrl: branding.logoUrl || null,
        footerText: branding.footerText || '',
      },
      layout: {
        colorScheme: layout.colorScheme || 'classic',
        fontFamily: layout.fontFamily || 'serif',
        currencySymbol: layout.currencySymbol || '$',
        hidePrices,
      },
      sections,
    });
  } catch (error) {
    if (error.code === 'busy') {
      return res.status(503).set('Retry-After', '5').json({ error: 'Many wine lists are being opened right now. Try again in a moment.' });
    }
    console.error('Public wine list error:', error);
    res.status(500).json({ error: 'Failed to load wine list' });
  }
});

// GET /api/wine-lists/public/:shareToken/pdf — public PDF download
router.get('/:shareToken/pdf', async (req, res) => {
  try {
    const wineList = await WineList.findOne({
      shareToken: req.params.shareToken,
      isPublished: true,
    });
    if (!wineList) return res.status(404).json({ error: 'Wine list not found or not published' });
    const cellar = await liveCellarOf(wineList);
    if (!cellar) return res.status(404).json({ error: 'Wine list not found or not published' });

    // Defence-in-depth for the heap-buffered render, one at a time: the
    // write-side pre-save cap stops any NEW list exceeding
    // MAX_ENTRIES_PER_LIST, but refuse to render a pre-existing over-cap list
    // here too rather than hold up every other PDF / OOM the worker.
    const totalEntries = (wineList.autoGroupEntries?.length || 0) +
      (wineList.sections || []).reduce((n, s) => n + (s.entries?.length || 0), 0);
    if (totalEntries > (WineList.MAX_ENTRIES_PER_LIST || 500)) {
      return res.status(413).json({ error: 'This wine list is too large to render as a PDF.' });
    }

    refuseWhenPdfLineIsFull();
    const { wineMap, ownFields } = await loadForGuests(wineList, cellar);

    // QR code on the printed PDF points at the web menu, which is what a
    // phone wants — the PDF itself stays one tap away from there. /menu is a
    // frontend route, so without FRONTEND_URL we cannot know a host that
    // serves it — fall back to the self-referencing PDF URL, which is valid
    // on whatever host handled this request.
    const publicUrl = process.env.FRONTEND_URL
      ? `${process.env.FRONTEND_URL}/menu/${req.params.shareToken}`
      : `${req.protocol}://${req.get('host')}/api/wine-lists/public/${req.params.shareToken}/pdf`;

    const pdfStream = await generateWineListPdf(wineList, wineMap, { publicUrl, ownFields, isGone: () => res.destroyed });
    if (!pdfStream) return undefined;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(wineList.name || 'wine-list')}.pdf"`);
    res.setHeader('Cache-Control', 'public, max-age=300'); // 5 min cache
    pdfStream.pipe(res);
  } catch (error) {
    if (error.code === 'busy') {
      return res.status(503).set('Retry-After', '10').json({ error: 'Many wine lists are being printed right now. Try again in a moment.' });
    }
    console.error('Public PDF error:', error);
    res.status(500).json({ error: 'Failed to generate PDF' });
  }
});

module.exports = router;
