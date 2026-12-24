const express = require('express');
const { requireAuth, requireRole } = require('../../middleware/auth');
const SiteConfig = require('../../models/SiteConfig');
const rateLimitsConfig = require('../../config/rateLimits');
const { logAudit } = require('../../services/audit');
const { updateSiteConfig } = require('../../utils/siteConfig');

const router = express.Router();

// All routes require admin
router.use(requireAuth, requireRole('admin'));

// GET /api/admin/settings/rate-limits
router.get('/rate-limits', async (req, res) => {
  try {
    res.json({
      config:   rateLimitsConfig.get(),
      defaults: rateLimitsConfig.defaults
    });
  } catch (err) {
    console.error('Admin get rate-limits error:', err);
    res.status(500).json({ error: 'Failed to load rate limit settings' });
  }
});

// PATCH /api/admin/settings/rate-limits
//
// Partial update: any group/field that isn't sent is left at its current value,
// so the UI can split the editor into multiple panels each with its own Save.
//
// Bounded ranges per field are enforced server-side. Admin tuning is a trusted
// surface (requireRole('admin')), but the bounds also serve as guardrails
// against typos that would silently disable a safety mechanism (e.g. setting
// accountLockout.threshold to 9999 effectively turns lockout off).
router.patch('/rate-limits', async (req, res) => {
  try {
    const { api, write, auth, accountLockout, chatBurst, aiDailyBudget, aiImportPerRequestCap, aiGlobalDailyCap, imageUploadBurst, demo, mcp, registryRead, bridge, apiWines } = req.body;

    const previous = { ...rateLimitsConfig.get() };

    const errors = [];

    const requireIntInRange = (path, val, min, max) => {
      if (val === undefined) return true;
      if (!Number.isInteger(val) || val < min || val > max) {
        errors.push(`${path} must be an integer between ${min} and ${max}`);
        return false;
      }
      return true;
    };

    // Per-IP request caps (api/write/auth share the same {max} shape)
    for (const [name, group] of Object.entries({ api, write, auth })) {
      if (group !== undefined) {
        requireIntInRange(`${name}.max`, group.max, 1, 10000);
      }
    }

    // Account lockout — threshold attempts within windowMs, locks for durationMs
    if (accountLockout !== undefined) {
      requireIntInRange('accountLockout.threshold',    accountLockout.threshold,    3,           1000);
      requireIntInRange('accountLockout.windowMs',     accountLockout.windowMs,     60_000,      24 * 60 * 60 * 1000);
      requireIntInRange('accountLockout.durationMs',   accountLockout.durationMs,   60_000,      30 * 24 * 60 * 60 * 1000);
      requireIntInRange('accountLockout.emailDedupMs', accountLockout.emailDedupMs, 0,           30 * 24 * 60 * 60 * 1000);
    }

    // Chat burst limiter — max requests per user per windowMs
    if (chatBurst !== undefined) {
      requireIntInRange('chatBurst.max',      chatBurst.max,      1,      1000);
      requireIntInRange('chatBurst.windowMs', chatBurst.windowMs, 10_000, 60 * 60 * 1000);
    }

    // Shared per-user daily Anthropic-call budget (0 = unlimited)
    if (aiDailyBudget !== undefined) {
      requireIntInRange('aiDailyBudget.max', aiDailyBudget.max, 0, 1_000_000);
    }

    // AI identify fan-out cap per /import/validate request (frontend batches at 25)
    if (aiImportPerRequestCap !== undefined) {
      requireIntInRange('aiImportPerRequestCap.max', aiImportPerRequestCap.max, 1, 2000);
    }

    // Site-wide daily Anthropic-call kill-switch (0 = disabled)
    if (aiGlobalDailyCap !== undefined) {
      requireIntInRange('aiGlobalDailyCap.max', aiGlobalDailyCap.max, 0, 10_000_000);
    }

    // Per-user photo-upload burst (config/rateLimits.js). Floor 5 keeps a typo
    // from effectively disabling uploads; window floor matches the other bursts.
    if (imageUploadBurst !== undefined) {
      requireIntInRange('imageUploadBurst.max',      imageUploadBurst.max,      5,      10_000);
      requireIntInRange('imageUploadBurst.windowMs', imageUploadBurst.windowMs, 60_000, 24 * 60 * 60 * 1000);
    }

    // Ephemeral public-demo accounts. globalMax=0 is the demo kill-switch
    // (demo-login always 429s), so the lower bound is 0. ttlMs floor of 5 min
    // keeps the reaper meaningful; createWindowMs floor of 1 min matches the
    // other burst windows.
    if (demo !== undefined) {
      requireIntInRange('demo.createMax',      demo.createMax,      1,       1000);
      requireIntInRange('demo.createWindowMs', demo.createWindowMs, 60_000,  24 * 60 * 60 * 1000);
      requireIntInRange('demo.globalMax',      demo.globalMax,      0,       100_000);
      requireIntInRange('demo.ttlMs',          demo.ttlMs,          5 * 60_000, 24 * 60 * 60 * 1000);
    }

    // MCP kill switches (0 = off, 1 = on). enabled=0 shuts the whole AI
    // surface; publicEnabled=0 shuts only the anonymous endpoint.
    // userMax/ipMax are the protocol-endpoint limits: per-USER
    // fair share and the pre-auth per-IP flood guard. Floors keep a typo from
    // effectively bricking the surface (userMax 10 ≈ one short exchange);
    // ipMax must stay well above userMax or one shared egress IP throttles
    // before any user reaches their own allowance.
    // registerMax bounds OAuth Dynamic Client Registration per IP per hour. The
    // floor is 10 rather than 0 — dropping it lower
    // would block new connections outright rather than merely slow abuse.
    // oauthMax bounds the rest of the OAuth AS per IP per 15 min. Its floor is
    // deliberately high (100): every connected client refreshes its access
    // token at least hourly and a hosted platform does that for its whole user
    // base from one egress IP, so a low value here disconnects real people
    // mid-conversation — the exact failure the exemption exists to prevent.
    if (mcp !== undefined) {
      requireIntInRange('mcp.enabled',       mcp.enabled,       0, 1);
      requireIntInRange('mcp.publicEnabled', mcp.publicEnabled, 0, 1);
      requireIntInRange('mcp.userMax',       mcp.userMax,       10, 100_000);
      requireIntInRange('mcp.ipMax',         mcp.ipMax,         100, 1_000_000);
      requireIntInRange('mcp.registerMax',   mcp.registerMax,   10, 100_000);
      requireIntInRange('mcp.oauthMax',      mcp.oauthMax,      100, 1_000_000);
    }

    // The upper bounds are deliberately near the size of the registry: a cap
    // far above it refuses nobody, which is the safety mechanism switched off
    // by a typo rather than by a decision.
    // Registry lockdown: DISTINCT wines per reader per UTC day — the
    // one number that tells a person browsing from a copier. The anonymous
    // cap refuses for the rest of the day; the member level only puts a
    // reader in the daily report. Floors keep a typo from refusing someone
    // adding a case (20) or reporting every member every morning (50).
    // There is no 0 here on purpose: the endpoints have their own switches.
    if (registryRead !== undefined) {
      requireIntInRange('registryRead.anonymousDailyDistinct', registryRead.anonymousDailyDistinct, 20, 20_000);
      requireIntInRange('registryRead.memberAlertDistinct',    registryRead.memberAlertDistinct,    50, 50_000);
      requireIntInRange('registryRead.addOnAlertDistinct',     registryRead.addOnAlertDistinct,     50, 50_000);
    }

    // Registry Bridge quotas per key per UTC day, plus the per-minute burst
    // (services/bridgeQuota.js, routes/bridgeV1.js). Floors: ten fetches
    // keeps adding a bottle possible on the tightest setting; one change
    // check is what the weekly refresh needs; five a minute is a person.
    if (bridge !== undefined) {
      requireIntInRange('bridge.enabled',        bridge.enabled,        0,  1);
      requireIntInRange('bridge.searches',       bridge.searches,       10, 100_000);
      requireIntInRange('bridge.fetches',        bridge.fetches,        10, 100_000);
      requireIntInRange('bridge.changeChecks',   bridge.changeChecks,   1,  1_000);
      requireIntInRange('bridge.contributions',  bridge.contributions,  1,  10_000);
      requireIntInRange('bridge.burstPerMinute', bridge.burstPerMinute, 5,  10_000);
    }

    // New registry wines per member per UTC day through an API token
    // (services/apiNewWines.js). 0 is a decision, not a typo: the API then
    // adds bottles of wines the registry already has and creates none.
    if (apiWines !== undefined) {
      requireIntInRange('apiWines.dailyMax', apiWines.dailyMax, 0, 100_000);
    }

    if (errors.length > 0) {
      return res.status(400).json({ error: errors[0], errors });
    }

    const updated = {
      // Spread previous first so groups not exposed by this handler
      // (aiBurst, and any future groups) survive the wholesale
      // rateLimitsConfig.set() below instead of being dropped.
      ...previous,
      imageUploadBurst: {
        max:      imageUploadBurst?.max      ?? previous.imageUploadBurst?.max      ?? rateLimitsConfig.defaults.imageUploadBurst.max,
        windowMs: imageUploadBurst?.windowMs ?? previous.imageUploadBurst?.windowMs ?? rateLimitsConfig.defaults.imageUploadBurst.windowMs,
      },
      api:   { max: api?.max   ?? previous.api.max   },
      write: { max: write?.max ?? previous.write.max },
      auth:  { max: auth?.max  ?? previous.auth.max  },
      accountLockout: {
        threshold:    accountLockout?.threshold    ?? previous.accountLockout.threshold,
        windowMs:     accountLockout?.windowMs     ?? previous.accountLockout.windowMs,
        durationMs:   accountLockout?.durationMs   ?? previous.accountLockout.durationMs,
        emailDedupMs: accountLockout?.emailDedupMs ?? previous.accountLockout.emailDedupMs,
      },
      chatBurst: {
        max:      chatBurst?.max      ?? previous.chatBurst.max,
        windowMs: chatBurst?.windowMs ?? previous.chatBurst.windowMs,
      },
      aiDailyBudget: {
        max: aiDailyBudget?.max ?? previous.aiDailyBudget?.max ?? rateLimitsConfig.defaults.aiDailyBudget.max,
      },
      aiImportPerRequestCap: {
        max: aiImportPerRequestCap?.max ?? previous.aiImportPerRequestCap?.max ?? rateLimitsConfig.defaults.aiImportPerRequestCap.max,
      },
      aiGlobalDailyCap: {
        max: aiGlobalDailyCap?.max ?? previous.aiGlobalDailyCap?.max ?? rateLimitsConfig.defaults.aiGlobalDailyCap.max,
      },
      demo: {
        createMax:      demo?.createMax      ?? previous.demo?.createMax      ?? rateLimitsConfig.defaults.demo.createMax,
        createWindowMs: demo?.createWindowMs ?? previous.demo?.createWindowMs ?? rateLimitsConfig.defaults.demo.createWindowMs,
        globalMax:      demo?.globalMax      ?? previous.demo?.globalMax      ?? rateLimitsConfig.defaults.demo.globalMax,
        ttlMs:          demo?.ttlMs          ?? previous.demo?.ttlMs          ?? rateLimitsConfig.defaults.demo.ttlMs,
      },
      registryRead: {
        anonymousDailyDistinct: registryRead?.anonymousDailyDistinct ?? previous.registryRead?.anonymousDailyDistinct ?? rateLimitsConfig.defaults.registryRead.anonymousDailyDistinct,
        memberAlertDistinct:    registryRead?.memberAlertDistinct    ?? previous.registryRead?.memberAlertDistinct    ?? rateLimitsConfig.defaults.registryRead.memberAlertDistinct,
        addOnAlertDistinct:     registryRead?.addOnAlertDistinct     ?? previous.registryRead?.addOnAlertDistinct     ?? rateLimitsConfig.defaults.registryRead.addOnAlertDistinct,
      },
      bridge: {
        enabled:        bridge?.enabled        ?? previous.bridge?.enabled        ?? rateLimitsConfig.defaults.bridge.enabled,
        searches:       bridge?.searches       ?? previous.bridge?.searches       ?? rateLimitsConfig.defaults.bridge.searches,
        fetches:        bridge?.fetches        ?? previous.bridge?.fetches        ?? rateLimitsConfig.defaults.bridge.fetches,
        changeChecks:   bridge?.changeChecks   ?? previous.bridge?.changeChecks   ?? rateLimitsConfig.defaults.bridge.changeChecks,
        contributions:  bridge?.contributions  ?? previous.bridge?.contributions  ?? rateLimitsConfig.defaults.bridge.contributions,
        burstPerMinute: bridge?.burstPerMinute ?? previous.bridge?.burstPerMinute ?? rateLimitsConfig.defaults.bridge.burstPerMinute,
      },
      apiWines: {
        dailyMax: apiWines?.dailyMax ?? previous.apiWines?.dailyMax ?? rateLimitsConfig.defaults.apiWines.dailyMax,
      },
      mcp: {
        enabled:       mcp?.enabled       ?? previous.mcp?.enabled       ?? rateLimitsConfig.defaults.mcp.enabled,
        publicEnabled: mcp?.publicEnabled ?? previous.mcp?.publicEnabled ?? rateLimitsConfig.defaults.mcp.publicEnabled,
        userMax:       mcp?.userMax       ?? previous.mcp?.userMax       ?? rateLimitsConfig.defaults.mcp.userMax,
        ipMax:         mcp?.ipMax         ?? previous.mcp?.ipMax         ?? rateLimitsConfig.defaults.mcp.ipMax,
        registerMax:   mcp?.registerMax   ?? previous.mcp?.registerMax   ?? rateLimitsConfig.defaults.mcp.registerMax,
        oauthMax:      mcp?.oauthMax      ?? previous.mcp?.oauthMax      ?? rateLimitsConfig.defaults.mcp.oauthMax,
      },
    };

    await updateSiteConfig('rateLimits', updated, req.user.id);

    rateLimitsConfig.set(updated);

    logAudit(req, 'admin.settings.rate_limits.update', {}, { from: previous, to: updated });

    res.json({ config: updated });
  } catch (err) {
    console.error('Admin update rate-limits error:', err);
    res.status(500).json({ error: 'Failed to update rate limit settings' });
  }
});

// GET /api/admin/settings/contact-email
router.get('/contact-email', async (req, res) => {
  try {
    const doc = await SiteConfig.findOne({ key: 'contactEmail' }).lean();
    res.json({ contactEmail: doc?.value ?? null });
  } catch (err) {
    console.error('Admin get contact-email error:', err);
    res.status(500).json({ error: 'Failed to load contact email setting' });
  }
});

// PATCH /api/admin/settings/contact-email
router.patch('/contact-email', async (req, res) => {
  try {
    const { contactEmail } = req.body;
    if (typeof contactEmail !== 'string' || !contactEmail.trim()) {
      return res.status(400).json({ error: 'contactEmail must be a non-empty string' });
    }
    const trimmed = contactEmail.trim();
    // RFC 5321 max email length is 254; guard before regex to prevent ReDoS
    if (trimmed.length > 254) {
      return res.status(400).json({ error: 'contactEmail must be a valid email address' });
    }
    // Basic email format check
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      return res.status(400).json({ error: 'contactEmail must be a valid email address' });
    }
    await updateSiteConfig('contactEmail', trimmed, req.user.id);
    logAudit(req, 'admin.settings.contact_email.update', {}, { contactEmail: trimmed });
    res.json({ contactEmail: trimmed });
  } catch (err) {
    console.error('Admin update contact-email error:', err);
    res.status(500).json({ error: 'Failed to update contact email setting' });
  }
});

// GET /api/admin/settings/new-member-emails — the switch for the one email a
// new member gets two days after joining (services/newMemberEmails), and how
// many went out in the last 30 days.
router.get('/new-member-emails', async (req, res) => {
  try {
    const { getSettings } = require('../../services/newMemberEmails');
    const { EMAIL_VERIFICATION_ENABLED } = require('../../services/mailgun');
    const User = require('../../models/User');
    const settings = await getSettings();
    const since30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const [cellar, empty] = await Promise.all(['cellar', 'empty'].map((kind) =>
      User.countDocuments({ newMemberEmailSentAt: { $gte: since30 }, newMemberEmailKind: kind })));
    res.json({ ...settings, mailConfigured: EMAIL_VERIFICATION_ENABLED, sentLast30Days: { cellar, empty } });
  } catch (err) {
    console.error('Admin get new-member-emails error:', err);
    res.status(500).json({ error: 'Failed to load the new-member email setting' });
  }
});

// ── Review of contributions (config/contributionReview) ────────────────────
// Who may switch it: the install's highest authority. Where a super admin is
// configured (cellarion.app) only they may — turning review off there would
// publish every member's contribution to a shared registry. On a server
// without one (most self-hosted installs) any admin may.
const { requireSuperAdmin, checkIsSuperAdmin } = require('../../middleware/superAdmin');
const superAdminConfigured = () => !!(process.env.SUPER_ADMIN_EMAIL || '').trim();
const requireReviewSwitcher = (req, res, next) => (superAdminConfigured() ? requireSuperAdmin(req, res, next) : next());

// GET /api/admin/settings/contribution-review — { enabled, updatedAt,
// canChange, waiting: { photos, values, fields, corrections } }: the switch,
// whether this admin may change it, and what is still in the queues (turning
// review off decides nothing already waiting).
router.get('/contribution-review', async (req, res) => {
  try {
    const contributionReview = require('../../config/contributionReview');
    const BottleImage = require('../../models/BottleImage');
    const RegistryDataValue = require('../../models/RegistryDataValue');
    const RegistryDataKey = require('../../models/RegistryDataKey');
    const WineCorrectionProposal = require('../../models/WineCorrectionProposal');
    const User = require('../../models/User');
    let canChange = true;
    if (superAdminConfigured()) {
      const me = await User.findById(req.user.id).select('email').lean();
      canChange = !!me && checkIsSuperAdmin(req, me.email);
    }
    const [photos, values, fields, corrections] = await Promise.all([
      BottleImage.countDocuments({ status: 'processed', kind: { $ne: 'label-scan' } }),
      RegistryDataValue.countDocuments({ status: 'suggested' }),
      RegistryDataKey.countDocuments({ status: 'proposed' }),
      WineCorrectionProposal.countDocuments({ status: 'pending' }),
    ]);
    res.json({ ...contributionReview.get(), canChange, waiting: { photos, values, fields, corrections } });
  } catch (err) {
    console.error('Admin get contribution-review error:', err);
    res.status(500).json({ error: 'Failed to load the review setting' });
  }
});

// PATCH /api/admin/settings/contribution-review — body { enabled }.
router.patch('/contribution-review', requireReviewSwitcher, async (req, res) => {
  try {
    const { enabled } = req.body || {};
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled must be true or false' });
    }
    const contributionReview = require('../../config/contributionReview');
    const doc = await updateSiteConfig('contributionReview', { enabled }, req.user.id);
    contributionReview.set({ enabled, updatedAt: doc?.updatedAt ? new Date(doc.updatedAt).toISOString() : new Date().toISOString() });
    logAudit(req, 'admin.settings.contribution_review.update', {}, { enabled });
    res.json(contributionReview.get());
  } catch (err) {
    console.error('Admin update contribution-review error:', err);
    res.status(500).json({ error: 'Failed to update the review setting' });
  }
});

// ── How imports treat new wines (config/importPolicy) ──────────────────────
// Changed by the same authority as the review switch above: checkNewWines
// decides whether a member's file reaches the shared registry unchecked.
const asyncHandler = require('../../utils/asyncHandler');
const IMPORT_POLICY_FIELDS = ['aiLookup', 'checkNewWines'];

// GET /api/admin/settings/import-policy — { aiLookup, checkNewWines,
// updatedAt, canChange, reviewOn, checking, waiting, aiAvailable }: the two
// switches, whether this admin may change them, whether the server reviews
// contributions at all (checkNewWines does nothing without it), whether new
// wines are in fact held back, how many wines wait for a check now, and
// whether an AI provider is configured (aiLookup does nothing without one).
router.get('/import-policy', asyncHandler(async (req, res) => {
  const importPolicy = require('../../config/importPolicy');
  const contributionReview = require('../../config/contributionReview');
  const WineDefinition = require('../../models/WineDefinition');
  const User = require('../../models/User');
  let canChange = true;
  if (superAdminConfigured()) {
    const me = await User.findById(req.user.id).select('email').lean();
    canChange = !!me && checkIsSuperAdmin(req, me.email);
  }
  const waiting = await WineDefinition.countDocuments({ uncheckedIdentity: true, identityUnavailable: { $ne: true }, draft: { $ne: true }, nonWine: { $ne: true } });
  res.json({
    ...importPolicy.get(), canChange, reviewOn: contributionReview.isOn(), checking: importPolicy.checksNewWines(), waiting,
    // Whether there is an AI provider to look anything up with at all.
    aiAvailable: require('../../services/aiProvider').isConfigured(),
  });
}));

// PATCH /api/admin/settings/import-policy — body { aiLookup?, checkNewWines? }.
// Turning checkNewWines off publishes nothing already waiting: those wines
// stay in the curators' queue until each is checked.
router.patch('/import-policy', requireReviewSwitcher, asyncHandler(async (req, res) => {
  const body = req.body || {};
  const sent = IMPORT_POLICY_FIELDS.filter((f) => body[f] !== undefined);
  if (sent.length === 0) {
    return res.status(400).json({ error: `Send at least one of: ${IMPORT_POLICY_FIELDS.join(', ')}` });
  }
  const bad = sent.find((f) => typeof body[f] !== 'boolean');
  if (bad) return res.status(400).json({ error: `${bad} must be true or false` });

  const importPolicy = require('../../config/importPolicy');
  const { aiLookup, checkNewWines } = { ...importPolicy.get(), ...Object.fromEntries(sent.map((f) => [f, body[f]])) };
  const doc = await updateSiteConfig('importPolicy', { aiLookup, checkNewWines }, req.user.id);
  importPolicy.set({ aiLookup, checkNewWines, updatedAt: doc?.updatedAt ? new Date(doc.updatedAt).toISOString() : new Date().toISOString() });
  logAudit(req, 'admin.settings.import_policy.update', {}, { aiLookup, checkNewWines });
  res.json(importPolicy.get());
}));

// PATCH /api/admin/settings/new-member-emails — body { enabled }. Turning it
// on starts from now: accounts created before that never get one.
router.patch('/new-member-emails', async (req, res) => {
  try {
    const { enabled } = req.body || {};
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled must be true or false' });
    }
    const { setEnabled } = require('../../services/newMemberEmails');
    const settings = await setEnabled(enabled, req.user.id);
    logAudit(req, 'admin.settings.new_member_emails.update', {}, { enabled });
    res.json(settings);
  } catch (err) {
    console.error('Admin update new-member-emails error:', err);
    res.status(500).json({ error: 'Failed to update the new-member email setting' });
  }
});

// GET /api/admin/settings/ticket-emails — the switch for the email the
// contact address gets when a support ticket needs an answer
// (services/supportTicketNotice), and the two things without which nothing
// is sent: a configured mail server and a contact address.
router.get('/ticket-emails', asyncHandler(async (req, res) => {
  const { getSettings } = require('../../services/supportTicketNotice');
  const { EMAIL_VERIFICATION_ENABLED } = require('../../services/mailgun');
  const [settings, contact] = await Promise.all([
    getSettings(),
    SiteConfig.findOne({ key: 'contactEmail' }).lean(),
  ]);
  res.json({ ...settings, mailConfigured: EMAIL_VERIFICATION_ENABLED, contactEmailSet: !!contact?.value });
}));

// PATCH /api/admin/settings/ticket-emails — { enabled: true | false }
router.patch('/ticket-emails', asyncHandler(async (req, res) => {
  const { enabled } = req.body || {};
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: 'enabled must be true or false' });
  }
  const { setEnabled } = require('../../services/supportTicketNotice');
  const settings = await setEnabled(enabled, req.user.id);
  logAudit(req, 'admin.settings.ticket_emails.update', {}, { enabled });
  res.json(settings);
}));

// GET /api/admin/settings/inactive-accounts — the switch for deleting unused
// accounts (services/inactiveAccounts), the rule it applies, what it would do
// today (so the admin sees the effect before turning it on), and what it did
// in the last 30 days.
router.get('/inactive-accounts', async (req, res) => {
  try {
    const ia = require('../../services/inactiveAccounts');
    const { EMAIL_VERIFICATION_ENABLED } = require('../../services/mailgun');
    const AuditLog = require('../../models/AuditLog');
    const since30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    // What the job did is read from its own audit rows (the stamps on accounts
    // disappear when a timeline ends, so they would undercount).
    const audited = (action, detail = {}) => AuditLog.countDocuments({ action, timestamp: { $gte: since30 }, ...detail });
    const User = require('../../models/User');
    const [settings, preview, onTimeline, firstNotices, finalNotices, deleted] = await Promise.all([
      ia.getSettings(),
      ia.preview(),
      // Accounts on a timeline right now, whether or not a step is due today.
      User.countDocuments({ 'inactivityNotice.firstSentAt': { $ne: null } }),
      audited('user.inactivity_notice', { 'detail.notice': 'first' }),
      audited('user.inactivity_notice', { 'detail.notice': 'final' }),
      audited('user.inactivity_deleted'),
    ]);
    const today = preview.counts || {};
    res.json({
      ...settings,
      mailConfigured: EMAIL_VERIFICATION_ENABLED,
      rule: {
        monthsWithContent: ia.MONTHS_WITH_CONTENT,
        monthsEmpty: ia.MONTHS_EMPTY,
        firstNoticeDays: ia.FIRST_NOTICE_DAYS,
        finalNoticeDays: ia.FINAL_NOTICE_DAYS,
      },
      // Use has been recorded since this day; nobody counts as unused from
      // earlier, so no account can be deleted before the earliest date.
      trackedSince: preview.trackedSince,
      earliestDeletion: ia.addMonths(preview.trackedSince, ia.MONTHS_EMPTY),
      today: {
        first: today.first || 0,
        final: today.final || 0,
        delete: today.delete || 0,
        exempt: Object.entries(today)
          .filter(([k]) => k.startsWith('skip:') && k !== 'skip:active')
          .reduce((n, [, v]) => n + v, 0),
      },
      onTimeline,
      last30Days: { firstNotices, finalNotices, deleted },
    });
  } catch (err) {
    console.error('Admin get inactive-accounts error:', err);
    res.status(500).json({ error: 'Failed to load the inactive-account setting' });
  }
});

// PATCH /api/admin/settings/inactive-accounts — body { enabled }. Turning it
// on restarts every timeline: nobody is deleted without a fresh 30-day notice.
router.patch('/inactive-accounts', async (req, res) => {
  try {
    const { enabled } = req.body || {};
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled must be true or false' });
    }
    const { setEnabled } = require('../../services/inactiveAccounts');
    const settings = await setEnabled(enabled, req.user.id);
    logAudit(req, 'admin.settings.inactive_accounts.update', {}, { enabled });
    res.json(settings);
  } catch (err) {
    console.error('Admin update inactive-accounts error:', err);
    res.status(500).json({ error: 'Failed to update the inactive-account setting' });
  }
});

module.exports = router;
