const express = require('express');
const mongoose = require('mongoose');
const { requireAuth } = require('../middleware/auth');
const { idempotency } = require('../middleware/idempotency');
const WishlistItem = require('../models/WishlistItem');
const { escapeRegex } = require('../utils/sanitize');
const asyncHandler = require('../utils/asyncHandler');
const { parsePagination } = require('../utils/pagination');
const { coerceStringQuery } = require('../utils/validation');
const { WINE_TYPES } = require('../services/wineProfileOps');
// Mint-at-commit for the POST route's `newWine` branch (shared with POST
// /api/bottles) — findOrCreateWine itself is lazy-required inside the service.
const { resolveOrMintWine } = require('../services/wineCommit');
const { findVisibleWine } = require('../services/wineVisibility');
const { addApiWish } = require('../services/apiWishlistAdd');
const { sendApiAnswer } = require('../utils/apiAnswer');
const { MEMBER_WINE_HIDDEN_FIELDS } = require('../config/constants');
const { errorBody } = require('../config/errorCodes');
const {
  parseNewItemFields, addWishlistItem, updateWishlistItem, removeWishlistItem,
} = require('../services/wishlistOps');

const router = express.Router();

// All wishlist routes require authentication
router.use(requireAuth);

// The type filter's values: the wine types, plus 'other' for a drink that is
// not wine. As on the cellar page (services/bottleSearch), a non-wine drink is
// Other and never the type it was typed with — the list's type pill says the
// same (frontend utils/wineColour wineTypeLabel).
const TYPE_FILTERS = [...WINE_TYPES, 'other'];
const typeMatch = (type) => (type === 'other'
  ? { 'wineDefinition.nonWine': true }
  : { 'wineDefinition.type': type, 'wineDefinition.nonWine': { $ne: true } });

// What the search box reads: the wine's own names, its place and grapes, and
// what the member wrote on the item. The country and region are matched by
// the stored (English) name, which is the name the list shows.
const SEARCH_FIELDS = [
  'wineDefinition.name', 'wineDefinition.producer',
  'wineDefinition.country.name', 'wineDefinition.region.name', 'wineDefinition.grapes.name',
  'notes', 'shopUrl',
];

/**
 * GET /api/wishlist
 * List the authenticated user's wishlist items.
 * Query params:
 *   status  – 'wanted' | 'bought' | 'all' (default: 'all')
 *   type    – one of TYPE_FILTERS (default: every type)
 *   sort    – 'newest' | 'oldest' | 'name' | 'priority' (default: 'newest')
 *   search  – case-insensitive text in any of SEARCH_FIELDS
 *   limit   – pagination limit (max 100, default 50)
 *   skip    – pagination offset
 */
router.get('/', asyncHandler(async (req, res) => {
  const { status, sort = 'newest' } = req.query;
  const search = coerceStringQuery(req.query.search).trim();
  const type = coerceStringQuery(req.query.type);

  const filter = { user: new mongoose.Types.ObjectId(req.user.id) };
  if (status && status !== 'all') {
    if (!['wanted', 'bought'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status filter' });
    }
    filter.status = status;
  }
  if (type && !TYPE_FILTERS.includes(type)) {
    return res.status(400).json({ error: 'Invalid type filter' });
  }

  const { limit, offset: skip } = parsePagination(req.query, { limit: 50, maxLimit: 100 });

  // Build the aggregation so we can filter on populated wine fields
  const pipeline = [
    { $match: filter },
    // Populate wineDefinition
    {
      $lookup: {
        from: 'winedefinitions',
        localField: 'wineDefinition',
        foreignField: '_id',
        as: 'wineDefinition'
      }
    },
    { $unwind: '$wineDefinition' },
    // Populate country
    {
      $lookup: {
        from: 'countries',
        localField: 'wineDefinition.country',
        foreignField: '_id',
        as: 'wineDefinition.country'
      }
    },
    {
      $unwind: {
        path: '$wineDefinition.country',
        preserveNullAndEmptyArrays: true
      }
    },
    // Populate region
    {
      $lookup: {
        from: 'regions',
        localField: 'wineDefinition.region',
        foreignField: '_id',
        as: 'wineDefinition.region'
      }
    },
    {
      $unwind: {
        path: '$wineDefinition.region',
        preserveNullAndEmptyArrays: true
      }
    },
    // Populate grapes
    {
      $lookup: {
        from: 'grapes',
        localField: 'wineDefinition.grapes',
        foreignField: '_id',
        as: 'wineDefinition.grapes'
      }
    },
    // Same rule as the populates below: the list endpoint returns the whole
    // registry document, so it drops every member-hidden field
    // (config/constants). None of these is ever part of a wishlist answer:
    // createdBy and contribution name the contributing member, normalizedKey
    // carries a pending row's creator id verbatim, and the scan pointers and
    // front/back disagreements are CURATION evidence. The sweetness style
    // goes too: a $lookup ignores the model's select: false, and this list
    // does not send it in its outgoing shape.
    { $unset: [...MEMBER_WINE_HIDDEN_FIELDS, 'sweetnessStyle'].map((f) => `wineDefinition.${f}`) }
  ];

  if (type) pipeline.push({ $match: typeMatch(type) });
  if (search) {
    const escaped = escapeRegex(search);
    pipeline.push({
      $match: { $or: SEARCH_FIELDS.map((field) => ({ [field]: { $regex: escaped, $options: 'i' } })) },
    });
  }

  // Sort
  let sortStage;
  switch (sort) {
    case 'oldest':
      sortStage = { createdAt: 1 };
      break;
    case 'name':
      sortStage = { 'wineDefinition.name': 1, createdAt: -1 };
      break;
    case 'priority': {
      // high > medium > low
      pipeline.push({
        $addFields: {
          _priorityOrder: {
            $switch: {
              branches: [
                { case: { $eq: ['$priority', 'high'] }, then: 0 },
                { case: { $eq: ['$priority', 'medium'] }, then: 1 },
                { case: { $eq: ['$priority', 'low'] }, then: 2 }
              ],
              default: 1
            }
          }
        }
      });
      sortStage = { _priorityOrder: 1, createdAt: -1 };
      break;
    }
    default: // newest
      sortStage = { createdAt: -1 };
  }

  pipeline.push({ $sort: sortStage });

  // Count before pagination
  const countPipeline = [...pipeline, { $count: 'total' }];
  const [countResult] = await WishlistItem.aggregate(countPipeline);
  const total = countResult?.total || 0;

  pipeline.push({ $skip: skip }, { $limit: limit });

  // Remove internal sort field
  pipeline.push({ $project: { _priorityOrder: 0 } });

  const items = await WishlistItem.aggregate(pipeline);

  res.json({ items, total, limit, skip });
}));

// The item's own work — field checks, the duplicate check, the write, the
// audit row — is services/wishlistOps, the same body the MCP wishlist tools
// call. An error answers with its code where it has one.
const sendError = (res, error) => res.status(error.status).json(
  error.code ? errorBody(error.code) : { error: error.message });

/**
 * POST /api/wishlist
 * Add a wine to the authenticated user's wishlist.
 * Body: { wineDefinitionId, vintage?, notes?, priority?, shopUrl? }
 *   or: { newWine: { name, producer, country, region?, appellation?, type?,
 *                    grapes?, confirmCreate?, source?, scanImageId?,
 *                    scanImageBackId?, scanConflicts? }, vintage?, notes?, priority?, shopUrl? }
 *
 * Exactly one of wineDefinitionId | newWine. A wishlist item REQUIRES a real
 * registry row (the schema references WineDefinition, and the whole list UI
 * populates it), so wishing for a not-yet-registered wine is a legitimate
 * zero-bottle registry write — but the mint belongs HERE, at the commit,
 * not in step 1 of the AddToWishlist flow: a step-1 mint would leave an
 * orphan whenever the user confirms the wine and then abandons the form, the
 * same rule POST /api/bottles keeps for bottles. Shared implementation:
 * services/wineCommit (dedup soft zone → 200 { candidates }, nothing created;
 * wine.create audit + IndexNow on a real mint).
 *
 * With an add-on's key this is a documented operation of its own, with its own
 * body and answer (services/apiWishlistAdd). Such a program sends its writes
 * with an Idempotency-Key; the app sends none here, and without one nothing
 * changes.
 */
router.post('/', idempotency, async (req, res) => {
  try {
    if (req.apiToken?.addOn) return await sendApiAnswer(req, res, await addApiWish(req, req.body));

    const { wineDefinitionId, newWine } = req.body;

    if ((!wineDefinitionId && !newWine) || (wineDefinitionId && newWine)) {
      return res.status(400).json({ error: 'Provide wineDefinitionId or newWine (exactly one)' });
    }

    // Item-field validation BEFORE any registry work: a 400 on
    // notes/priority/vintage after the mint would leave the exact orphan
    // mint-at-commit exists to prevent.
    const parsed = parseNewItemFields(req.body);
    if (parsed.error) return sendError(res, parsed.error);

    let resolvedWineId;
    if (newWine) {
      // Registry write — the same demo bar POST /api/bottles has
      // (requireNonDemo): purgeUserData only reassigns createdBy on reap, so a
      // demo-minted row would persist forever. The by-id path stays open to
      // demo accounts (it references existing wines, writing nothing shared).
      if (req.user.isDemo) {
        return res.status(403).json({ error: 'This action is not available in the demo. Create a free account to use it.' });
      }
      // Drafts are for bottles: an empty draft is
      // deleted when its clock lapses, which would orphan a wishlist item.
      if (newWine.draft === true) {
        return res.status(400).json({ error: 'A wishlist wine cannot be a private draft — add it as a bottle first, or publish it.' });
      }
      const minted = await resolveOrMintWine(newWine, req);
      if (minted.error) {
        return res.status(minted.error.status).json({ error: minted.error.message });
      }
      if (minted.candidates) {
        // Nothing was created — the client re-submits with a picked wine id
        // or newWine + confirmCreate:true (same contract as POST /api/bottles).
        return res.status(200).json({ candidates: minted.candidates });
      }
      resolvedWineId = String(minted.wine._id);
    } else {
      if (!mongoose.Types.ObjectId.isValid(wineDefinitionId)) {
        return res.status(400).json({ error: 'Valid wineDefinitionId is required' });
      }
      // The id was taken on trust — no existence check at all, so a wish could
      // be filed against any id, including a stranger's pending row, whose
      // name then came back through the populated item.
      const wine = await findVisibleWine(wineDefinitionId, {
        // noDrafts: a wishlist item on an empty draft would be orphaned by its expiry.
        userId: req.user.id, roles: req.user.roles, select: '_id', lean: true, noDrafts: true,
      });
      if (!wine) return res.status(404).json({ error: 'Wine not found' });
      resolvedWineId = wineDefinitionId;
    }

    const added = await addWishlistItem({ req }, resolvedWineId, parsed.fields);
    if (added.error) return sendError(res, added.error);
    res.status(201).json({ item: added.item });
  } catch (err) {
    console.error('[wishlist] POST / error:', err);
    res.status(500).json({ error: 'Failed to add to wishlist' });
  }
});

/**
 * PUT /api/wishlist/:id
 * Update a wishlist item (notes, priority, status, vintage, shopUrl).
 * Only the owning user can update.
 */
router.put('/:id', async (req, res) => {
  try {
    const { notes, priority, status, vintage, shopUrl } = req.body;
    const updated = await updateWishlistItem({ req }, req.params.id, { notes, priority, status, vintage, shopUrl });
    if (updated.error) return sendError(res, updated.error);
    res.json({ item: updated.item });
  } catch (err) {
    console.error('[wishlist] PUT /:id error:', err);
    res.status(500).json({ error: 'Failed to update wishlist item' });
  }
});

/**
 * DELETE /api/wishlist/:id
 * Remove a wishlist item. Only the owning user can delete.
 */
router.delete('/:id', async (req, res) => {
  try {
    const removed = await removeWishlistItem({ req }, req.params.id);
    if (removed.error) return sendError(res, removed.error);
    res.json({ message: 'Removed from wishlist' });
  } catch (err) {
    console.error('[wishlist] DELETE /:id error:', err);
    res.status(500).json({ error: 'Failed to remove from wishlist' });
  }
});

module.exports = router;
