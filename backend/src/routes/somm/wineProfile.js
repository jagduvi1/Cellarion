const express = require('express');
const { requireAuth, requireSommOrAdmin } = require('../../middleware/auth');
const WineDefinition = require('../../models/WineDefinition');
const { isValidId } = require('../../utils/validation');
const { logAudit } = require('../../services/audit');
const searchService = require('../../services/search');
const {
  PROFILE_ENUMS,
  LIST_FIELDS,
  EDITABLE_FIELDS,
  RECORD_FIELDS,
  WINE_TYPES,
  GRAPES_MAX,
  GRAPE_NAME_MAX,
  DESCRIPTION_MAX,
  validateProfilePatch,
  resolveGrapeIdsStrict,
  applyProfilePatch,
  snapshotProfile,
} = require('../../services/wineProfileOps');
const { WINE_COLOURS, colourTypeConflict } = require('../../utils/wineColour');
const { LEVEL_MIN, LEVEL_MAX, AXES } = require('../../config/profileLevels');

const router = express.Router();
router.use(requireAuth);

/**
 * GET /api/somm/wine-profile/schema
 * The allowed values, so the UI's pickers and any MCP client describe the same
 * vocabulary the validator enforces instead of hardcoding a second copy.
 */
router.get('/schema', requireSommOrAdmin, (req, res) => {
  res.json({
    enums: PROFILE_ENUMS,
    // The same structure on five steps (config/profileLevels): for each axis
    // its level field, the name of each step, the word each reads as and the
    // steps each word covers.
    levels: { min: LEVEL_MIN, max: LEVEL_MAX, axes: AXES },
    lists: LIST_FIELDS,
    editableFields: EDITABLE_FIELDS,
    // Structural wine-record fields the same PUT can correct (type/grapes).
    recordFields: RECORD_FIELDS,
    wineTypes: WINE_TYPES,
    // The colour of a sparkling/dessert/fortified wine (utils/wineColour).
    wineColours: WINE_COLOURS,
    grapes: { max: GRAPES_MAX, nameMaxLength: GRAPE_NAME_MAX },
    descriptionMaxLength: DESCRIPTION_MAX,
  });
});

/**
 * PUT /api/somm/wine-profile/:wineId
 * Correct a wine's AI-generated tasting profile — and its structural type and
 * grapes. Sommelier/admin only.
 *
 * Field-level: an absent key leaves the field alone, an explicit null clears
 * it. That is deliberate — a curator must be able to drop prose they
 * do not trust while keeping the structured descriptors that are
 * right (and which, unlike the prose, are what the embedding text is built
 * from, so nulling a description costs semantic search nothing).
 *
 * A write that SETS profile values marks the profile curator-sourced, which
 * permanently exempts it from enrichmentJob re-generation in both modes, and
 * stamps profileReviewedAt so the row also leaves the admin low-confidence
 * queue. A write that ONLY clears does neither — the wine stays eligible for
 * re-enrichment. Type/grape corrections never touch the
 * profile's provenance; grape names resolve against the taxonomy match-only.
 *
 * bodyLevel, tanninLevel, acidityLevel and sweetnessLevel place the structure
 * on five steps (config/profileLevels). A level keeps a stored word it fits
 * and otherwise sets the word its step reads as; a word sent with it must be
 * one it fits. A level that changes the stored word is a correction like the
 * word itself; one that fits the stored word only refines it and leaves the
 * provenance alone.
 */
router.put('/:wineId', requireSommOrAdmin, async (req, res) => {
  try {
    if (!isValidId(req.params.wineId)) return res.status(400).json({ error: 'Invalid ID' });

    const check = validateProfilePatch(req.body);
    if (!check.ok) return res.status(400).json({ error: check.error });

    let grapeSubstitutions = [];
    if (Array.isArray(check.clean.grapes) && check.clean.grapes.length > 0) {
      const resolved = await resolveGrapeIdsStrict(check.clean.grapes);
      if (!resolved.ok) {
        return res.status(400).json({ error: `Not in the grape taxonomy: ${resolved.unmatched.join(', ')}` });
      }
      check.clean.grapes = resolved.ids;
      grapeSubstitutions = resolved.substitutions || [];
    }

    const wine = await WineDefinition.findById(req.params.wineId);
    // A user's private draft is nobody's curation work.
    if (!wine || wine.draft === true) return res.status(404).json({ error: 'Wine not found' });

    // A colour the wine's (resulting) type cannot carry is refused, not
    // accepted and silently dropped by the model hook.
    const colourErr = colourTypeConflict(check.clean.type || wine.type, check.clean.colour);
    if (colourErr) return res.status(400).json({ error: colourErr });

    const before = snapshotProfile(wine);
    applyProfilePatch(wine, check.clean, req.user.id);
    await wine.save();

    // The structured descriptors feed buildEmbeddingText, so both indexes are
    // now stale. Meili is nudged directly; the vectors are re-embedded inline,
    // so a correction reaches semantic search at once rather than at the weekly
    // incremental sweep (services/scheduler) — mirrors enrichmentJob's own
    // post-write re-embed.
    searchService.indexWine(wine._id).catch(() => {});
    require('../../services/embeddingJob').reembedActiveVintages(wine._id).catch(() => {});
    // Only where the install translates with its own AI (services/wineTextJob).
    if (check.clean.description) require('../../services/wineTextJob').translateSoon({ wineId: wine._id, kind: 'profile', english: check.clean.description });

    logAudit(req, 'somm.wineProfile.update', { type: 'wine', id: wine._id }, {
      wine: `${wine.producer} — ${wine.name}`,
      fields: Object.keys(check.clean),
      previousSource: before.source,
    });

    res.json({
      message: 'Tasting profile updated',
      aiProfile: wine.aiProfile,
      profileReviewedAt: wine.profileReviewedAt,
      // Additive: present so the panel can reflect record corrections too.
      type: wine.type,
      colour: wine.colour || null,
      grapes: wine.grapes,
      // The write path says when it stored a different name than was sent
      // (synonym/static-map canonicalisation).
      grapeSubstitutions,
    });
  } catch (error) {
    // Two saves of the same wine at once: the second finds it changed under it.
    if (error.name === 'VersionError') {
      return res.status(409).json({ error: 'This wine was modified by another request. Please refresh and try again.' });
    }
    console.error('Update wine profile error:', error);
    res.status(500).json({ error: 'Failed to update tasting profile' });
  }
});

module.exports = router;
