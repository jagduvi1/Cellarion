const express = require('express');
const mongoose = require('mongoose');
const { requireAuth } = require('../middleware/auth');
const { requireSuperAdmin } = require('../middleware/superAdmin');
const User = require('../models/User');
const Bottle = require('../models/Bottle');
const WineDefinition = require('../models/WineDefinition');
const Cellar = require('../models/Cellar');
const BottleImage = require('../models/BottleImage');
const WineRequest = require('../models/WineRequest');
const Rack = require('../models/Rack');
const WineEmbedding = require('../models/WineEmbedding');
const ChatUsage = require('../models/ChatUsage');
const BackupStatus = require('../models/BackupStatus');
const embeddingJob = require('../services/embeddingJob');
const enrichmentJob = require('../services/enrichmentJob');
const wineTextJob = require('../services/wineTextJob');
const vectorStore = require('../services/vectorStore');
const aiConfig = require('../config/aiConfig');
const announcementConfig = require('../config/announcement');
const featureFlags = require('../config/featureFlags');
const earlyAccess = require('../services/earlyAccess');
const { logAudit } = require('../services/audit');
const aiChat = require('../services/aiChat');
const aiProvider = require('../services/aiProvider');
const { summarizeCosts } = require('../services/aiCostLedger');
const { isEmbeddingConfigured, embeddingProviderName } = require('../services/embedding');
const { updateSiteConfig } = require('../utils/siteConfig');
const { parsePagination } = require('../utils/pagination');
const { escapeRegex } = require('../utils/sanitize');
const { redactUrlCredentials } = require('../utils/redactUrl');
const { coerceStringQuery } = require('../utils/validation');
const asyncHandler = require('../utils/asyncHandler');
const { describeMail, verifyMail } = require('../services/mailTransport');
const { AI_TEXT_LANGUAGES, normalizeAiTextLanguage } = require('../utils/profileLanguage');
const { PROMPT_MAX_LENGTHS, CONSUMED_STATUSES, NOT_IN_CELLAR_STATUSES } = require('../config/constants');

const router = express.Router();

// All super admin routes require auth + super admin check
router.use(requireAuth, requireSuperAdmin);

// ---------------------------------------------------------------------------
// GET /api/superadmin/overview
// Platform-wide aggregate counts, user breakdown, recent registrations
// ---------------------------------------------------------------------------
router.get('/overview', async (req, res) => {
  try {
    const [
      totalUsers,
      totalBottles,
      activeBottles,
      consumedBottles,
      totalWines,
      totalCellars,
      totalImages,
      totalRequests,
      totalRacks,
      recentUsers,
      byPlanRaw,
      byRoleRaw,
    ] = await Promise.all([
      User.countDocuments(),
      Bottle.countDocuments(),
      Bottle.countDocuments({ status: { $nin: NOT_IN_CELLAR_STATUSES } }),
      Bottle.countDocuments({ status: { $in: CONSUMED_STATUSES } }),
      WineDefinition.countDocuments(),
      Cellar.countDocuments({ deletedAt: null }),
      BottleImage.countDocuments(),
      WineRequest.countDocuments(),
      Rack.countDocuments(),
      User.find()
        .sort({ createdAt: -1 })
        .limit(10)
        .select('username email roles plan createdAt emailVerified')
        .lean(),
      User.aggregate([{ $group: { _id: '$plan', count: { $sum: 1 } } }]),
      User.aggregate([
        { $unwind: '$roles' },
        { $group: { _id: '$roles', count: { $sum: 1 } } },
      ]),
    ]);

    // Registrations per month — last 12 months
    const twelveMonthsAgo = new Date();
    twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 12);
    const registrationsOverTime = await User.aggregate([
      { $match: { createdAt: { $gte: twelveMonthsAgo } } },
      {
        $group: {
          _id: { year: { $year: '$createdAt' }, month: { $month: '$createdAt' } },
          count: { $sum: 1 },
        },
      },
      { $sort: { '_id.year': 1, '_id.month': 1 } },
    ]);

    const byPlan = Object.fromEntries(byPlanRaw.map(d => [d._id || 'free', d.count]));
    const byRole = Object.fromEntries(byRoleRaw.map(d => [d._id, d.count]));

    res.json({
      counts: {
        totalUsers,
        totalBottles,
        activeBottles,
        consumedBottles,
        totalWines,
        totalCellars,
        totalImages,
        totalRequests,
        totalRacks,
      },
      byPlan,
      byRole,
      registrationsOverTime,
      recentUsers,
    });
  } catch (error) {
    console.error('[superadmin] overview error:', error);
    res.status(500).json({ error: 'Failed to load overview' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/superadmin/mongodb
// Per-collection document counts, sizes, index info
// ---------------------------------------------------------------------------
router.get('/mongodb', async (req, res) => {
  try {
    const db = mongoose.connection.db;

    const [dbStats, rawCollections] = await Promise.all([
      db.command({ dbStats: 1 }),
      db.listCollections().toArray(),
    ]);

    const collectionStats = await Promise.all(
      rawCollections.map(async (col) => {
        try {
          const stats = await db.command({ collStats: col.name });
          return {
            name: col.name,
            count: stats.count ?? 0,
            size: stats.size ?? 0,
            storageSize: stats.storageSize ?? 0,
            avgObjSize: stats.avgObjSize ?? 0,
            totalIndexSize: stats.totalIndexSize ?? 0,
            nindexes: stats.nindexes ?? 0,
          };
        } catch {
          return { name: col.name, count: 0, size: 0, storageSize: 0, avgObjSize: 0, totalIndexSize: 0, nindexes: 0 };
        }
      })
    );

    collectionStats.sort((a, b) => b.count - a.count);

    res.json({
      database: dbStats.db,
      dataSize: dbStats.dataSize,
      storageSize: dbStats.storageSize,
      indexSize: dbStats.indexSize,
      collections: dbStats.collections,
      objects: dbStats.objects,
      avgObjSize: dbStats.avgObjSize ?? 0,
      collectionStats,
    });
  } catch (error) {
    console.error('[superadmin] mongodb error:', error);
    res.status(500).json({ error: 'Failed to load MongoDB stats' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/superadmin/services
// Health and latency for all external services
// ---------------------------------------------------------------------------
router.get('/services', async (req, res) => {
  const results = {};

  // MongoDB
  try {
    const t0 = Date.now();
    const ping = await mongoose.connection.db.admin().ping();
    results.mongodb = { status: ping.ok === 1 ? 'ok' : 'error', latencyMs: Date.now() - t0 };
  } catch (e) {
    results.mongodb = { status: 'error', error: e.message };
  }

  // Meilisearch health
  try {
    const meiliUrl = process.env.MEILI_URL || 'http://meilisearch:7700';
    const meiliKey = process.env.MEILI_SEARCH_KEY || process.env.MEILI_MASTER_KEY;
    const t0 = Date.now();
    const meiliRes = await fetch(`${meiliUrl}/health`, {
      headers: { Authorization: `Bearer ${meiliKey}` },
      signal: AbortSignal.timeout(5000),
    });
    const latencyMs = Date.now() - t0;
    const data = await meiliRes.json();
    results.meilisearch = { status: data.status || 'unknown', latencyMs };
  } catch (e) {
    console.error('[superadmin] Meilisearch health check failed:', e.message);
    results.meilisearch = { status: 'error', error: 'Service unavailable' };
  }

  // Meilisearch stats (index info)
  try {
    const meiliUrl = process.env.MEILI_URL || 'http://meilisearch:7700';
    const meiliKey = process.env.MEILI_SEARCH_KEY || process.env.MEILI_MASTER_KEY;
    const statsRes = await fetch(`${meiliUrl}/stats`, {
      headers: { Authorization: `Bearer ${meiliKey}` },
      signal: AbortSignal.timeout(5000),
    });
    const stats = await statsRes.json();
    results.meilisearchStats = stats;
  } catch {
    results.meilisearchStats = null;
  }

  // rembg
  try {
    const rembgUrl = process.env.REMBG_URL || 'http://rembg:5000';
    const t0 = Date.now();
    const rembgRes = await fetch(`${rembgUrl}/health`, { signal: AbortSignal.timeout(5000) });
    results.rembg = { status: rembgRes.ok ? 'ok' : 'error', latencyMs: Date.now() - t0 };
  } catch (e) {
    console.error('[superadmin] rembg health check failed:', e.message);
    results.rembg = { status: 'error', error: 'Service unavailable' };
  }

  // LLM provider (Anthropic by default; OpenAI-compatible when AI_PROVIDER=openai)
  results.anthropic = {
    configured: aiProvider.isConfigured(),
    provider: aiProvider.providerName(),
  };

  // Embedding provider (Voyage by default; OpenAI-compatible when EMBEDDING_PROVIDER=openai)
  results.voyageAI = {
    configured: isEmbeddingConfigured(),
    provider: embeddingProviderName(),
  };

  // Email: which provider sends (SMTP or Mailgun), where to, from which address,
  // and for SMTP whether the login works right now (5 s at most, nothing sent)
  results.email = { ...describeMail(), check: await verifyMail() };

  res.json(results);
});

// ---------------------------------------------------------------------------
// GET /api/superadmin/process
// Node.js process stats
// ---------------------------------------------------------------------------
router.get('/process', (req, res) => {
  const mem = process.memoryUsage();
  const uptimeSec = process.uptime();
  const d = Math.floor(uptimeSec / 86400);
  const h = Math.floor((uptimeSec % 86400) / 3600);
  const m = Math.floor((uptimeSec % 3600) / 60);
  const s = Math.floor(uptimeSec % 60);

  res.json({
    nodeVersion: process.version,
    pid: process.pid,
    platform: process.platform,
    arch: process.arch,
    uptimeSeconds: uptimeSec,
    uptimeFormatted: `${d}d ${h}h ${m}m ${s}s`,
    memory: {
      rssBytes: mem.rss,
      heapTotalBytes: mem.heapTotal,
      heapUsedBytes: mem.heapUsed,
      externalBytes: mem.external,
      heapUsedPct: Math.round((mem.heapUsed / mem.heapTotal) * 100),
    },
    env: {
      nodeEnv: process.env.NODE_ENV || 'development',
      port: process.env.PORT || 5000,
      frontendUrl: process.env.FRONTEND_URL || 'http://localhost:3000',
    },
  });
});

// ---------------------------------------------------------------------------
// GET /api/superadmin/users?limit=200&offset=0&search=
// All users with full details (no pagination limits enforced — super admin only)
// ---------------------------------------------------------------------------
router.get('/users', async (req, res) => {
  try {
    const { limit, offset } = parsePagination(req.query, { limit: 100, maxLimit: 500 });
    const filter = {};

    const search = coerceStringQuery(req.query.search).trim();
    if (search) {
      const re = new RegExp(escapeRegex(search), 'i');
      filter.$or = [{ username: re }, { email: re }];
    }
    if (req.query.plan) {
      filter.plan = String(req.query.plan);
    }
    if (req.query.role) {
      filter.roles = String(req.query.role);
    }

    const [users, total] = await Promise.all([
      User.find(filter)
        .select('username email roles plan planStartedAt planExpiresAt createdAt emailVerified')
        .sort({ createdAt: -1 })
        .skip(offset)
        .limit(limit)
        .lean(),
      User.countDocuments(filter),
    ]);

    res.json({ users, total, limit, offset });
  } catch (error) {
    console.error('[superadmin] users error:', error);
    res.status(500).json({ error: 'Failed to load users' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/superadmin/backups
// Backup health as REPORTED by the backup job (scripts/backup/backup.sh).
// The app only reads this report — it never accesses the backup repo or its
// credentials, so a compromise of the app can't reach the backups.
// ---------------------------------------------------------------------------
router.get('/backups', async (req, res) => {
  try {
    const doc = await BackupStatus.findById('latest').lean();
    if (!doc) return res.json({ configured: false });
    const lastRunAt = doc.lastRunAt ? new Date(doc.lastRunAt) : null;
    const ageHours = lastRunAt ? (Date.now() - lastRunAt.getTime()) / 3600000 : null;
    // Daily schedule → never-run or older than ~26h counts as stale.
    const stale = ageHours == null || ageHours > 26;
    // The job records the repository string it used. If an operator ever puts
    // credentials in it (rest:https://user:pass@host/…) they must not reach the
    // browser — the script redacts too, this is the backstop.
    res.json({ configured: true, stale, ageHours, ...doc, repo: redactUrlCredentials(doc.repo) });
  } catch (error) {
    console.error('[superadmin] backups error:', error);
    res.status(500).json({ error: 'Failed to load backup status' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/superadmin/ai
// AI pipeline status: config, embedding job, stored vectors, WineEmbedding stats
// ---------------------------------------------------------------------------
router.get('/ai', async (req, res) => {
  try {
    const cfg = aiConfig.getRaw();
    const jobStatus = embeddingJob.getStatus();
    const enrichStatus = enrichmentJob.getStatus();

    // Wine-enrichment coverage (how many wines have an AI profile)
    const [totalWines, enrichedWines] = await Promise.all([
      WineDefinition.countDocuments(),
      WineDefinition.countDocuments({ 'aiProfile.description': { $ne: null } }),
    ]);

    // WineEmbedding stats from MongoDB
    const [totalEmbeddings, byStatusRaw, byModelRaw, latestEmbedding] = await Promise.all([
      WineEmbedding.countDocuments(),
      WineEmbedding.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      WineEmbedding.aggregate([
        { $group: { _id: { model: '$model', indexVersion: '$indexVersion' }, count: { $sum: 1 } } },
        { $sort: { '_id.indexVersion': -1 } },
      ]),
      WineEmbedding.findOne().sort({ embeddedAt: -1 }).select('embeddedAt model indexVersion').lean(),
    ]);

    // The stored vectors (on the WineEmbedding rows) and the in-memory copy
    // the registry-wide search keeps while it is in use.
    let vectors = null;
    try {
      const active = aiConfig.get();
      vectors = await vectorStore.stats({ model: active.embeddingModel, indexVersion: active.vectorIndex });
    } catch (err) {
      console.error('[superadmin] vector stats failed:', err.message);
    }

    res.json({
      configured: {
        voyageAI:  isEmbeddingConfigured(),
        anthropic: aiProvider.isConfigured(),
      },
      // Lets the UI flag that model settings below are env-governed and inert
      // when a provider runs in openai mode (prompts still apply).
      providers: {
        llm: aiProvider.providerName(),
        embedding: embeddingProviderName(),
      },
      config: cfg,
      // Each editable prompt's cap, for the page's character counters.
      promptLimits: PROMPT_MAX_LENGTHS,
      // The codes the AI-text language select offers (utils/profileLanguage).
      aiTextLanguages: Object.keys(AI_TEXT_LANGUAGES),
      job: jobStatus,
      enrichmentJob: enrichStatus,
      enrichment: { totalWines, enrichedWines },
      vectors,
      embeddings: {
        total: totalEmbeddings,
        byStatus: Object.fromEntries(byStatusRaw.map(d => [d._id || 'unknown', d.count])),
        byModel: byModelRaw.map(d => ({
          model: d._id.model,
          indexVersion: d._id.indexVersion,
          count: d.count,
        })),
        lastEmbeddedAt: latestEmbedding?.embeddedAt || null,
      },
      chatEventLog: aiChat.getEventLog(),
    });
  } catch (error) {
    console.error('[superadmin] ai error:', error);
    res.status(500).json({ error: 'Failed to load AI stats' });
  }
});


// ---------------------------------------------------------------------------
// PATCH /api/superadmin/ai/chat-limit
// Update the global daily Cellar Chat limit (questions per user per day).
// Applies to every user regardless of plan. -1 = unlimited.
// ---------------------------------------------------------------------------
router.patch('/ai/chat-limit', async (req, res) => {
  const limit = parseInt(req.body.limit, 10);
  if (!Number.isInteger(limit) || limit < -1) {
    return res.status(400).json({ error: 'limit must be an integer of -1 (unlimited) or greater' });
  }
  try {
    const current = aiConfig.getRaw();
    const updated = { ...current, chatDailyLimit: limit };
    await updateSiteConfig('aiConfig', aiConfig.stripDefaultPrompts(updated), req.user.id);
    aiConfig.set(updated);
    res.json({ chatDailyLimit: limit });
  } catch (error) {
    console.error('[superadmin] chat-limit error:', error);
    res.status(500).json({ error: 'Failed to save chat limit' });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/superadmin/ai/enrichment-gate
// The two publication-gate thresholds (defaults: floor 0.40 / unknown-bar
// 0.55). Stored like every other aiConfig key, so
// tuning never needs a release; load() clamps junk back to the defaults.
// ---------------------------------------------------------------------------
router.patch('/ai/enrichment-gate', async (req, res) => {
  const floor = Number(req.body.floor);
  const unknownBar = Number(req.body.unknownBar);
  const bad = (v) => !Number.isFinite(v) || v < 0 || v > 1;
  if (bad(floor) || bad(unknownBar)) {
    return res.status(400).json({ error: 'floor and unknownBar must be numbers between 0 and 1' });
  }
  if (unknownBar < floor) {
    return res.status(400).json({ error: 'unknownBar must be at or above floor — the unknown-producer hold is the stricter check' });
  }
  try {
    const current = aiConfig.getRaw();
    const updated = { ...current, enrichmentHoldConfidenceFloor: floor, enrichmentHoldUnknownConfidenceBar: unknownBar };
    await updateSiteConfig('aiConfig', aiConfig.stripDefaultPrompts(updated), req.user.id);
    aiConfig.set(updated);
    res.json({ enrichmentHoldConfidenceFloor: floor, enrichmentHoldUnknownConfidenceBar: unknownBar });
  } catch (error) {
    console.error('[superadmin] enrichment-gate error:', error);
    res.status(500).json({ error: 'Failed to save gate thresholds' });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/superadmin/ai/enrichment-on-add
// Who pays for a new wine's first profile. At ~120 new
// wines a day the per-add hook — not the admin batch runs — is the steady API
// spend, and it targets the least reliable population: freshly scanned labels
// with no region, where the generation gate spends two calls and publishes
// nothing. Same aiConfig storage as the knobs above, so changing the policy
// (or turning it off entirely) never needs a release.
// ---------------------------------------------------------------------------
const ENRICHMENT_ON_ADD_MODES = ['always', 'sufficient', 'off'];
router.patch('/ai/enrichment-on-add', async (req, res) => {
  const mode = req.body.mode;
  const { sommMaturitySuggestEnabled, sommPriceSuggestEnabled } = req.body;
  if (!ENRICHMENT_ON_ADD_MODES.includes(mode)) {
    return res.status(400).json({ error: `mode must be one of: ${ENRICHMENT_ON_ADD_MODES.join(', ')}` });
  }
  for (const [k, v] of [['sommMaturitySuggestEnabled', sommMaturitySuggestEnabled], ['sommPriceSuggestEnabled', sommPriceSuggestEnabled]]) {
    if (v !== undefined && typeof v !== 'boolean') {
      return res.status(400).json({ error: `${k} must be a boolean` });
    }
  }
  try {
    const current = aiConfig.getRaw();
    const updated = {
      ...current,
      enrichmentOnAdd: mode,
      // Absent means unchanged, so a caller that only flips the policy does
      // not silently reset the sommelier switches.
      ...(sommMaturitySuggestEnabled !== undefined ? { sommMaturitySuggestEnabled } : {}),
      ...(sommPriceSuggestEnabled !== undefined ? { sommPriceSuggestEnabled } : {}),
    };
    await updateSiteConfig('aiConfig', aiConfig.stripDefaultPrompts(updated), req.user.id);
    aiConfig.set(updated);
    // Attribution rides on updateSiteConfig(req.user.id), same as the gate
    // and search knobs above — no separate audit row.
    res.json({
      enrichmentOnAdd: updated.enrichmentOnAdd,
      sommMaturitySuggestEnabled: updated.sommMaturitySuggestEnabled,
      sommPriceSuggestEnabled: updated.sommPriceSuggestEnabled,
    });
  } catch (error) {
    console.error('[superadmin] enrichment-on-add error:', error);
    res.status(500).json({ error: 'Failed to save the on-add policy' });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/superadmin/ai/enrichment-search
// The web-search rescue pilot's two knobs: kill-switch + daily
// cap. Same aiConfig storage as the gate above — turning the pilot off never
// needs a release, and load() clamps junk back to the defaults (on / 5).
// ---------------------------------------------------------------------------
router.patch('/ai/enrichment-search', async (req, res) => {
  const enabled = req.body.enabled;
  const dailyCap = Number(req.body.dailyCap);
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'enabled must be a boolean' });
  }
  if (!Number.isInteger(dailyCap) || dailyCap < 0 || dailyCap > 100) {
    return res.status(400).json({ error: 'dailyCap must be an integer between 0 and 100' });
  }
  try {
    const current = aiConfig.getRaw();
    const updated = { ...current, enrichmentSearchEnabled: enabled, enrichmentSearchDailyCap: dailyCap };
    await updateSiteConfig('aiConfig', aiConfig.stripDefaultPrompts(updated), req.user.id);
    aiConfig.set(updated);
    res.json({ enrichmentSearchEnabled: enabled, enrichmentSearchDailyCap: dailyCap });
  } catch (error) {
    console.error('[superadmin] enrichment-search error:', error);
    res.status(500).json({ error: 'Failed to save search settings' });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/superadmin/ai/prompt-caching
// The prompt-caching switch: on, the label-scan instructions and
// the import lookup's fixed rules carry Anthropic's cache marker (see
// services/labelScan.systemBlock); off, they are billed at the full price. A
// pure cost switch — the prompt the model reads is the same either way.
// ---------------------------------------------------------------------------
router.patch('/ai/prompt-caching', async (req, res) => {
  const { enabled } = req.body;
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'enabled must be a boolean' });
  }
  try {
    const current = aiConfig.getRaw();
    const updated = { ...current, promptCaching: enabled };
    await updateSiteConfig('aiConfig', aiConfig.stripDefaultPrompts(updated), req.user.id);
    aiConfig.set(updated);
    res.json({ promptCaching: enabled });
  } catch (error) {
    console.error('[superadmin] prompt-caching error:', error);
    res.status(500).json({ error: 'Failed to save prompt caching' });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/superadmin/ai/text-language  { language: '' | 'de' | … }
// The language for the AI-written wine texts (utils/profileLanguage): a
// shipped language code, or ''/'en' for off. Off is stored as NO key, so the
// document is the one it was before the setting existed. The tasting profile's
// prose and the note under a drink window are translated, beside the English, as
// they are written; the ones there already by the text translation job below.
// Audit-logged like the feature flags: it changes what the AI writes into every
// new profile.
// ---------------------------------------------------------------------------
router.patch('/ai/text-language', asyncHandler(async (req, res) => {
  const raw = req.body ? req.body.language : undefined;
  if (typeof raw !== 'string') {
    return res.status(400).json({ error: 'language must be a string' });
  }
  const language = normalizeAiTextLanguage(raw);
  if (!language && !['', 'en'].includes(raw.trim().toLowerCase())) {
    return res.status(400).json({ error: `language must be one of: ${['', ...Object.keys(AI_TEXT_LANGUAGES)].map((c) => `'${c}'`).join(', ')}` });
  }
  const { aiTextLanguage: before, ...rest } = aiConfig.getRaw();
  const updated = language ? { ...rest, aiTextLanguage: language } : rest;
  await updateSiteConfig('aiConfig', aiConfig.stripDefaultPrompts(updated), req.user.id);
  aiConfig.set(updated);
  logAudit(req, 'superadmin.ai_text_language', { type: 'aiConfig' }, { from: before || null, to: language || null });
  res.json({ aiTextLanguage: language });
}));

// ---------------------------------------------------------------------------
// The texts there are already, translated by this install's own AI into the
// language set above (services/wineTextJob).
//   GET  /api/superadmin/ai/text-translation         { job, missing }
//   POST /api/superadmin/ai/text-translation/start   202 { job }
//   POST /api/superadmin/ai/text-translation/stop    { job }
// ---------------------------------------------------------------------------
const TEXT_JOB_REFUSED = {
  no_language: { error: 'Choose a language first', code: 'text_translation_no_language' },
  running: { error: 'The texts are being translated already', code: 'text_translation_running' },
  no_ai: { error: 'No AI provider is set up on this server', code: 'text_translation_no_ai' },
};
router.get('/ai/text-translation', asyncHandler(async (req, res) => {
  res.json({ job: wineTextJob.getStatus(), missing: await wineTextJob.missing() });
}));
router.post('/ai/text-translation/start', asyncHandler(async (req, res) => {
  const { refused } = wineTextJob.start();
  if (refused) return res.status(409).json(TEXT_JOB_REFUSED[refused]);
  const job = wineTextJob.getStatus();
  logAudit(req, 'superadmin.ai_text_translation', { type: 'aiConfig' }, { language: job.language });
  res.status(202).json({ job });
}));
router.post('/ai/text-translation/stop', asyncHandler(async (req, res) => {
  wineTextJob.requestStop();
  res.json({ job: wineTextJob.getStatus() });
}));

// ---------------------------------------------------------------------------
// GET /api/superadmin/ai/costs?days=30
// Estimated AI spend per feature and per day, from the ledger every Claude
// call writes (services/aiCostLedger). Estimates from list prices — the
// Anthropic console is the bill. Aggregates only: no user appears in it.
// ---------------------------------------------------------------------------
router.get('/ai/costs', async (req, res) => {
  const days = parseInt(req.query.days, 10);
  try {
    res.json(await summarizeCosts({ days: Number.isInteger(days) ? days : 30 }));
  } catch (error) {
    console.error('[superadmin] ai costs error:', error);
    res.status(500).json({ error: 'Failed to load AI costs' });
  }
});


// ---------------------------------------------------------------------------
// PATCH /api/superadmin/ai/<*>-prompt and /api/superadmin/ai/<*>-model
//
// These settings routes all share the same shape, so they are registered from
// the route table below. Prompt routes validate a non-empty string within the
// key's cap (PROMPT_MAX_LENGTHS) and save the trimmed value into a single
// aiConfig key; model routes validate against the VALID_CHAT_MODELS allowlist
// and save a single aiConfig key. The console.error label is the path minus
// the '/ai/' prefix.
// ---------------------------------------------------------------------------
function registerPromptRoute(path, configKey, saveErrorMsg) {
  const label = path.slice('/ai/'.length);
  const maxLen = PROMPT_MAX_LENGTHS[configKey];
  router.patch(path, async (req, res) => {
    const { prompt } = req.body;
    if (typeof prompt !== 'string' || !prompt.trim()) {
      return res.status(400).json({ error: 'prompt must be a non-empty string' });
    }
    if (prompt.length > maxLen) {
      return res.status(400).json({ error: `prompt must be ${maxLen} characters or fewer` });
    }
    try {
      const current = aiConfig.getRaw();
      const updated = { ...current, [configKey]: prompt.trim() };
      await updateSiteConfig('aiConfig', aiConfig.stripDefaultPrompts(updated), req.user.id);
      aiConfig.set(updated);
      res.json({ [configKey]: updated[configKey] });
    } catch (error) {
      console.error(`[superadmin] ${label} error:`, error);
      res.status(500).json({ error: saveErrorMsg });
    }
  });
}

function registerModelRoute(path, configKey, saveErrorMsg) {
  const label = path.slice('/ai/'.length);
  router.patch(path, async (req, res) => {
    const { model } = req.body;
    const { VALID_CHAT_MODELS } = aiConfig;

    if (!model || !VALID_CHAT_MODELS.includes(model)) {
      return res.status(400).json({ error: `model must be one of: ${VALID_CHAT_MODELS.join(', ')}` });
    }

    try {
      const current = aiConfig.getRaw();
      const updated = { ...current, [configKey]: model };
      await updateSiteConfig('aiConfig', aiConfig.stripDefaultPrompts(updated), req.user.id);
      aiConfig.set(updated);
      res.json({ [configKey]: model });
    } catch (error) {
      console.error(`[superadmin] ${label} error:`, error);
      res.status(500).json({ error: saveErrorMsg });
    }
  });
}

// Route table (registration order preserved from the original handlers).
registerPromptRoute('/ai/system-prompt',        'chatSystemPrompt',   'Failed to save system prompt');
registerPromptRoute('/ai/label-scan-prompt',    'labelScanPrompt',    'Failed to save label scan prompt');
// The back-label rescue prompt (POST /api/wines/scan-label-back). No model
// route beside it: the back scan runs on labelScanModel, above.
registerPromptRoute('/ai/label-scan-back-prompt', 'labelScanBackPrompt', 'Failed to save back label scan prompt');
// The receipt scan prompt (POST /api/bottles/import/receipt). Like the back
// scan, it runs on labelScanModel — no model route of its own.
registerPromptRoute('/ai/receipt-scan-prompt',  'receiptScanPrompt',  'Failed to save receipt scan prompt');
registerPromptRoute('/ai/import-lookup-prompt', 'importLookupPrompt', 'Failed to save import lookup prompt');
registerModelRoute('/ai/import-lookup-model',   'importLookupModel',  'Failed to save import lookup model');
registerModelRoute('/ai/label-scan-model',      'labelScanModel',     'Failed to save label scan model');
registerPromptRoute('/ai/maturity-suggest-prompt', 'maturitySuggestPrompt', 'Failed to save maturity suggest prompt');
// The -nv route edits the non-vintage variant of the maturity suggest prompt
// (asks for year-offsets after purchase instead of calendar years).
registerPromptRoute('/ai/maturity-suggest-prompt-nv', 'maturitySuggestPromptNv', 'Failed to save NV maturity suggest prompt');
registerModelRoute('/ai/maturity-suggest-model', 'maturitySuggestModel', 'Failed to save maturity suggest model');
registerPromptRoute('/ai/price-suggest-prompt', 'priceSuggestPrompt', 'Failed to save price suggest prompt');
registerModelRoute('/ai/price-suggest-model',   'priceSuggestModel',  'Failed to save price suggest model');
registerPromptRoute('/ai/enrichment-prompt',    'enrichmentPrompt',   'Failed to save enrichment prompt');
registerModelRoute('/ai/enrichment-model',      'enrichmentModel',    'Failed to save enrichment model');

// ---------------------------------------------------------------------------
// PATCH /api/superadmin/ai/chat-model
// ---------------------------------------------------------------------------
router.patch('/ai/chat-model', async (req, res) => {
  const { model, fallbackModel } = req.body;
  const { VALID_CHAT_MODELS } = aiConfig;

  if (!model || !VALID_CHAT_MODELS.includes(model)) {
    return res.status(400).json({ error: `model must be one of: ${VALID_CHAT_MODELS.join(', ')}` });
  }
  if (fallbackModel !== undefined && fallbackModel !== null && !VALID_CHAT_MODELS.includes(fallbackModel)) {
    return res.status(400).json({ error: `fallbackModel must be one of: ${VALID_CHAT_MODELS.join(', ')} or null` });
  }

  try {
    const current = aiConfig.getRaw();
    // Validate the invariant against the EFFECTIVE pair — an omitted
    // fallbackModel keeps the stored one, which must not equal the new model.
    const effectiveFallback = fallbackModel !== undefined ? fallbackModel : current.chatModelFallback;
    if (effectiveFallback !== null && effectiveFallback !== undefined && effectiveFallback === model) {
      return res.status(400).json({ error: 'fallbackModel must be different from the primary model' });
    }
    const updated = {
      ...current,
      chatModel: model,
      chatModelFallback: effectiveFallback,
    };
    await updateSiteConfig('aiConfig', aiConfig.stripDefaultPrompts(updated), req.user.id);
    aiConfig.set(updated);
    res.json({ chatModel: model, chatModelFallback: updated.chatModelFallback });
  } catch (error) {
    console.error('[superadmin] chat-model error:', error);
    res.status(500).json({ error: 'Failed to save chat model' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/superadmin/chat-usage?days=30&limit=50&offset=0
// Per-user Cellar Chat usage: question count + token totals
// ---------------------------------------------------------------------------
router.get('/chat-usage', async (req, res) => {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 90);
    const { limit, offset } = parsePagination(req.query, { limit: 50, maxLimit: 500 });

    // Compute date range (inclusive)
    const since = new Date();
    since.setUTCDate(since.getUTCDate() - (days - 1));
    const sinceStr = since.toISOString().slice(0, 10);

    // Aggregate usage per user over the requested window
    const pipeline = [
      { $match: { date: { $gte: sinceStr } } },
      {
        $group: {
          _id:          '$userId',
          questions:    { $sum: '$count' },
          inputTokens:  { $sum: '$inputTokens' },
          outputTokens: { $sum: '$outputTokens' },
          lastActive:   { $max: '$date' },
        },
      },
      { $sort: { questions: -1 } },
    ];

    const allRows = await ChatUsage.aggregate(pipeline);
    const total = allRows.length;
    const page  = allRows.slice(offset, offset + limit);

    // Populate user info
    const userIds = page.map(r => r._id);
    const users   = await User.find({ _id: { $in: userIds } })
      .select('username email plan')
      .lean();
    const userMap = Object.fromEntries(users.map(u => [String(u._id), u]));

    const rows = page.map(r => {
      const u = userMap[String(r._id)] || {};
      return {
        userId:       r._id,
        username:     u.username || '(deleted)',
        email:        u.email    || null,
        plan:         u.plan     || 'free',
        questions:    r.questions,
        inputTokens:  r.inputTokens,
        outputTokens: r.outputTokens,
        totalTokens:  r.inputTokens + r.outputTokens,
        lastActive:   r.lastActive,
      };
    });

    res.json({ rows, total, limit, offset, days });
  } catch (error) {
    console.error('[superadmin] chat-usage error:', error);
    res.status(500).json({ error: 'Failed to load chat usage' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/superadmin/announcement
// Current site-wide announcement banner config
// ---------------------------------------------------------------------------
router.get('/announcement', (req, res) => {
  res.json({ config: announcementConfig.get() });
});

// ---------------------------------------------------------------------------
// PATCH /api/superadmin/announcement
// Set/clear the banner shown to all users (e.g. planned maintenance notice)
// ---------------------------------------------------------------------------
router.patch('/announcement', async (req, res) => {
  const { enabled, message, messageSv, type } = req.body;
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'enabled must be a boolean' });
  }
  if (typeof message !== 'string' || (enabled && !message.trim())) {
    return res.status(400).json({ error: 'message is required when the banner is enabled' });
  }
  if (message.length > 500 || (typeof messageSv === 'string' && messageSv.length > 500)) {
    return res.status(400).json({ error: 'messages must be 500 characters or fewer' });
  }
  if (!['info', 'warning'].includes(type)) {
    return res.status(400).json({ error: 'type must be info or warning' });
  }
  try {
    const updated = {
      enabled,
      message: message.trim(),
      messageSv: typeof messageSv === 'string' ? messageSv.trim() : '',
      type,
    };
    const doc = await updateSiteConfig('announcement', updated, req.user.id);
    // updatedAt doubles as the dismissal version on the client
    announcementConfig.set({ ...updated, updatedAt: doc.updatedAt.toISOString() });
    res.json({ config: announcementConfig.get() });
  } catch (error) {
    console.error('[superadmin] announcement error:', error);
    res.status(500).json({ error: 'Failed to save announcement' });
  }
});

// ---------------------------------------------------------------------------
// GET /api/superadmin/features
// The feature flags (config/featureFlags): each flagged feature's state
// (off / superadmin / beta / everyone), dates, linked forum thread and how much beta
// feedback came in, plus how many members try new features early.
// ---------------------------------------------------------------------------
router.get('/features', async (req, res) => {
  try {
    res.json(await earlyAccess.overview());
  } catch (error) {
    console.error('[superadmin] features error:', error);
    res.status(500).json({ error: 'Failed to load feature flags' });
  }
});

// ---------------------------------------------------------------------------
// PATCH /api/superadmin/features/:key  { state?, forumPath? }
// Moves a flag between off / superadmin / beta / everyone without a deploy, or
// links its forum thread. Entering beta announces the feature to the early-access
// members, going out to everyone thanks whoever sent feedback (each once —
// services/earlyAccess); `superadmin` tells nobody. Unlike the other site settings this one is
// audit-logged: it decides which screens members see.
// ---------------------------------------------------------------------------
router.patch('/features/:key', async (req, res) => {
  const key = featureFlags.FEATURE_KEYS.find((k) => k === req.params.key);
  if (!key) return res.status(404).json({ error: 'Unknown feature' });
  const { state, forumPath } = req.body || {};
  if (state === undefined && forumPath === undefined) {
    return res.status(400).json({ error: 'Send state and/or forumPath' });
  }
  const patch = {};
  if (state !== undefined) patch.state = state;
  if (forumPath !== undefined) {
    const parsed = featureFlags.parseForumPath(forumPath);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    patch.forumPath = parsed.value;
  }
  try {
    const result = await earlyAccess.changeFlag(key, patch, req.user.id);
    if (result.error) return res.status(result.error.status).json({ error: result.error.message });
    const { before, after, notified } = result;
    // The flag key goes in detail: resource.id is an ObjectId on the model,
    // and a string there fails the cast, so the row would never be written.
    logAudit(req, 'superadmin.feature_flag', { type: 'feature' }, {
      key,
      from: { state: before.state, forumPath: before.forumPath },
      to: { state: after.state, forumPath: after.forumPath },
      notified,
    });
    res.json({ feature: after, notified });
  } catch (error) {
    console.error('[superadmin] feature flag error:', error);
    res.status(500).json({ error: 'Failed to save the feature flag' });
  }
});

module.exports = router;
