const cron = require('node-cron');
const { runDrinkWindowCheck } = require('./drinkWindowNotifier');
const { runNewMemberEmails } = require('./newMemberEmails');
const { runCellarValueSnapshots } = require('./cellarValueSnapshotJob');
const { runCommunityPriceAggregation } = require('./communityPriceJob');
const { runUserDeletionJob } = require('./userDeletionJob');
const { runCellarRetentionPurge } = require('./cellarRetentionJob');
const { runTrashRetentionPurge } = require('./bottleTrash');
const { runRecommendationEmailScrub } = require('./recommendationRetentionJob');
const { runTastingRetention } = require('./tastingRetentionJob');
const { runMcpSnapshotScrub } = require('./mcpSnapshotRetentionJob');
const { runScanImageRetentionSweep } = require('./scanImageRetentionJob');
const { runWineDraftExpirySweep } = require('./wineDraftExpiryJob');
const { runUncheckedWineSweep } = require('./uncheckedWineSweepJob');
const { linkWaitingContributions } = require('./contributionAutolink');
const { runSearchIndexReconcile } = require('./searchReconcileJob');
const { runSecurityAlertCheck } = require('./securityAlertJob');
const { runSecurityWatch } = require('./securityWatch');
const { runAiCapAlertCheck } = require('./aiCapAlertJob');
const { runSmtpPassExpiryCheck } = require('./smtpPassExpiryJob');
const { runClimateOfflineCheck } = require('./climateOfflineJob');
const { runDemoSweep } = require('./demoSweepJob');
const { runRegistryHealthCheck } = require('./registryHealthJob');
const DiscussionReply = require('../models/DiscussionReply');
const { runRegistryReadReport } = require('./registryReadReportJob');
const embeddingJob = require('./embeddingJob');
const registryBridge = require('./registryBridge');
const { runReceiptRetentionSweep } = require('./receiptArchive');
const { runDeprecationReminders } = require('./apiDeprecationNotices');
const { runInactiveAccounts } = require('./inactiveAccounts');
const { backfillExchangeRates } = require('./exchangeRateBackfill');
const { runLabelBackfill } = require('./labelCrop');
const { recordActiveUserWeeks } = require('./globalStatsService');

/**
 * Start all scheduled cron jobs.
 * Call once from server.js after DB connection is established.
 */
function startScheduler() {
  // Drink window check: daily at 06:00 UTC
  cron.schedule('0 6 * * *', async () => {
    console.log('[scheduler] Running drink window check…');
    try {
      await runDrinkWindowCheck();
    } catch (err) {
      console.error('[scheduler] Drink window check failed:', err);
    }
  });

  // New-member emails: daily at 17:00 UTC, early evening in Europe, when most
  // members use the app. Off until an admin turns them on (newMemberEmails).
  cron.schedule('0 17 * * *', async () => {
    try {
      await runNewMemberEmails();
    } catch (err) {
      console.error('[scheduler] New-member emails failed:', err);
    }
  });

  // Cellar value snapshots: weekly on Sunday at 01:00 UTC
  cron.schedule('0 1 * * 0', async () => {
    console.log('[scheduler] Running cellar value snapshots…');
    try {
      await runCellarValueSnapshots();
    } catch (err) {
      console.error('[scheduler] Cellar value snapshot failed:', err);
    }
  });

  // Community release-price aggregation: weekly on Sunday at 02:00 UTC
  // (after the value snapshots). Cheap; release prices are stable.
  cron.schedule('0 2 * * 0', async () => {
    console.log('[scheduler] Running community price aggregation…');
    try {
      await runCommunityPriceAggregation();
    } catch (err) {
      console.error('[scheduler] Community price aggregation failed:', err);
    }
  });

  // User account deletion: daily at 03:00 UTC (after 7-day cooling-off)
  cron.schedule('0 3 * * *', async () => {
    console.log('[scheduler] Running user deletion job…');
    try {
      await runUserDeletionJob();
    } catch (err) {
      console.error('[scheduler] User deletion job failed:', err);
    }
  });

  // Cellar/rack retention purge: daily at 04:00 UTC (after user deletion).
  // Hard-deletes soft-deleted cellars/racks past the promised 30-day window.
  cron.schedule('0 4 * * *', async () => {
    console.log('[scheduler] Running cellar retention purge…');
    try {
      await runCellarRetentionPurge();
    } catch (err) {
      console.error('[scheduler] Cellar retention purge failed:', err);
    }
    // Bottles in "Recently deleted" past their 30 days go for good, with
    // their own photos (services/bottleTrash).
    try {
      await runTrashRetentionPurge();
    } catch (err) {
      console.error('[scheduler] Recently-deleted purge failed:', err);
    }
    // The original text of a soft-deleted forum reply is kept 30 days for
    // moderation, then cleared (DiscussionReply.purgeExpiredDeletes).
    try {
      await DiscussionReply.purgeExpiredDeletes();
    } catch (err) {
      console.error('[scheduler] Soft-deleted reply purge failed:', err);
    }
  });

  // External recipient-email retention scrub: daily at 04:30 UTC (after the
  // cellar retention purge). Blanks Recommendation.recipientEmail on documents
  // older than 90 days — third-party PII with no account-based erasure path.
  cron.schedule('30 4 * * *', async () => {
    console.log('[scheduler] Running recommendation email retention scrub…');
    try {
      await runRecommendationEmailScrub();
    } catch (err) {
      console.error('[scheduler] Recommendation email scrub failed:', err);
    }
  });

  // Tastings: daily at 04:50 UTC. Closes the tastings nobody closed, and
  // deletes the guests of tastings closed 30 days ago, the old invitations to
  // tasting groups and the old reports on write-ups (services/
  // tastingRetentionJob says which and why).
  cron.schedule('50 4 * * *', async () => {
    try {
      await runTastingRetention();
    } catch (err) {
      console.error('[scheduler] Tasting retention failed:', err);
    }
  });

  // MCP delete snapshots: hourly at :41. A deleted bottle's snapshot is only
  // usable inside the undo window; after it, the contents are cleared.
  cron.schedule('41 * * * *', async () => {
    try {
      await runMcpSnapshotScrub();
    } catch (err) {
      console.error('[scheduler] MCP snapshot scrub failed:', err);
    }
  });

  // Unattached label-scan sweep: daily at 04:45 UTC (after the email scrub).
  // Deletes label frames that were scanned but never became part of a wine,
  // after 30 days — files first, then documents.
  cron.schedule('45 4 * * *', async () => {
    console.log('[scheduler] Running label-scan retention sweep…');
    try {
      await runScanImageRetentionSweep();
    } catch (err) {
      console.error('[scheduler] Label-scan retention sweep failed:', err);
    }
  });

  // Search-index reconciliation: daily at 02:37 (container clock; the whole
  // schedule assumes it): late enough that the Sunday 02:00 jobs need not be
  // done within minutes, which nothing enforces on a small box, and the
  // off-minute keeps fleet load off the :00/:15/:30 marks. Deletes index
  // documents whose Mongo row is gone (a restore rewinds the database but not
  // the index). Read-mostly and delete-only — see services/searchReconcileJob.
  cron.schedule('37 2 * * *', async () => {
    console.log('[scheduler] Running search-index reconciliation…');
    try {
      await runSearchIndexReconcile();
    } catch (err) {
      console.error('[scheduler] Search-index reconciliation failed:', err);
    }
  });

  // Receipt-scan beta archive: hourly at :17. Deletes every kept receipt past
  // its retention — record AND file — plus orphaned files (services/
  // receiptArchive). Hourly so "kept for 5 days" is true to within the hour.
  cron.schedule('17 * * * *', async () => {
    try {
      await runReceiptRetentionSweep();
    } catch (err) {
      console.error('[scheduler] Receipt retention sweep failed:', err);
    }
  });

  // Security spike check: every 15 minutes. Cheap audit-log query, emails
  // only when thresholds are crossed (with 4h cooldown per spike type).
  cron.schedule('*/15 * * * *', async () => {
    try {
      const result = await runSecurityAlertCheck();
      if (result?.sent) console.log('[scheduler] Security alert sent:', result.triggers);
    } catch (err) {
      console.error('[scheduler] Security alert check failed:', err);
    }
  });

  // Security watch: every minute. One small read of the newest audit rows;
  // emails the contact address when an admin-only action happened or
  // something happened to an account that holds a role.
  cron.schedule('* * * * *', async () => {
    const result = await runSecurityWatch();
    if (result?.sent) console.log(`[scheduler] Security watch: ${result.events} event(s) emailed`);
  });

  // Climate sensor offline detection: every 15 minutes. Cheap indexed query
  // over devices that have posted before; one notification per silence
  // (recovery is handled by the ingest route when the device returns).
  cron.schedule('*/15 * * * *', async () => {
    try {
      const result = await runClimateOfflineCheck();
      if (result?.notified > 0) console.log('[scheduler] Climate offline notifications sent:', result.notified);
    } catch (err) {
      console.error('[scheduler] Climate offline check failed:', err);
    }
  });

  // Site-wide AI cap early warning: every 15 minutes, offset (7,22,37,52) from
  // the jobs around it. One small read; emails the contact address once per
  // threshold (50%, 80%, 100% of the daily cap) per UTC day.
  cron.schedule('7,22,37,52 * * * *', async () => {
    try {
      const result = await runAiCapAlertCheck();
      if (result?.sent) console.log('[scheduler] AI cap alert sent:', result.pct + '%');
    } catch (err) {
      console.error('[scheduler] AI cap alert check failed:', err);
    }
  });

  // Label crops: every 10 minutes, offset (3,13,…). Finds the label on photos
  // that have none yet, or whose crop an older finder made — up to 300 per
  // run, one at a time (services/labelCrop). Once every photo has one, a run
  // is a single query that finds nothing.
  cron.schedule('3,13,23,33,43,53 * * * *', async () => {
    try {
      await runLabelBackfill();
    } catch (err) {
      console.error('[scheduler] Label crop backfill failed:', err);
    }
  });

  // Ephemeral demo sweep: every 15 minutes, offset (5,20,35,50) so it doesn't
  // pile onto the two */15 jobs above. Fully erases expired demo accounts + all
  // cloned data via the purgeUserData cascade. A short cadence keeps dead demo
  // data (and the global-ceiling headroom) from accumulating between the hourly-
  // scale TTLs. Cheap: a partial-indexed query over only demo rows.
  cron.schedule('5,20,35,50 * * * *', async () => {
    try {
      const result = await runDemoSweep();
      if (result?.deleted > 0) console.log('[scheduler] Demo sweep deleted', result.deleted, 'expired demo account(s)');
    } catch (err) {
      console.error('[scheduler] Demo sweep failed:', err);
    }
  });

  // Registry health: weekly on Monday at 05:00 UTC (quiet slot — Sunday has
  // the value/price jobs, 06:00 has drink-window). Read-only counts over the
  // registry's detection nets; notifies admins only when a metric regresses
  // against the previous run.
  cron.schedule('0 5 * * 1', async () => {
    console.log('[scheduler] Running registry health check…');
    try {
      await runRegistryHealthCheck();
    } catch (err) {
      console.error('[scheduler] Registry health check failed:', err);
    }
  });

  // Incremental embedding catch-all: weekly on Monday at 05:30 UTC (after the
  // registry health check). Curation writes re-embed inline, but this sweeps
  // up anything that slipped (a failed inline call, a script-driven change) —
  // textHash-keyed, so an up-to-date registry makes this a near-no-op.
  // "Already running" is fine, not an error: someone started a manual run.
  cron.schedule('30 5 * * 1', async () => {
    console.log('[scheduler] Running weekly incremental embedding sweep…');
    try {
      await embeddingJob.start({ mode: 'incremental' });
    } catch (err) {
      if (/already running/i.test(err.message)) {
        console.log('[scheduler] Embedding job already running — sweep skipped');
      } else {
        console.error('[scheduler] Weekly embedding sweep failed:', err.message);
      }
    }
  });

  // Registry readers report: daily at 05:15 UTC, after the day's counters
  // have closed. Lists yesterday's top readers by distinct wines and notifies
  // admins about anyone past the alert level — the alarm the canaries are the
  // evidence for.
  cron.schedule('15 5 * * *', async () => {
    console.log('[scheduler] Running registry readers report…');
    try {
      await runRegistryReadReport();
    } catch (err) {
      console.error('[scheduler] Registry readers report failed:', err);
    }
  });

  // Registry Bridge (self-hosted installs): weekly on Monday at 06:30 UTC,
  // refresh the wines copied from the shared registry — one change check for
  // the ids this install holds, then re-fetch the ones that changed. A no-op
  // when REGISTRY_BRIDGE_KEY is not set (every hosted-instance run).
  cron.schedule('30 6 * * 1', async () => {
    if (!registryBridge.isEnabled()) return;
    console.log('[scheduler] Running registry bridge refresh…');
    try {
      const r = await registryBridge.refreshHeld();
      console.log('[scheduler] Registry bridge refresh:', JSON.stringify(r));
    } catch (err) {
      console.error('[scheduler] Registry bridge refresh failed:', err);
    }
  });

  // Registry Bridge request sync (self-hosted installs): hourly at :29, finish
  // the wine requests this install forwarded once cellarion.app has answered
  // them — copy the wine and move the waiting bottles, or pass on a decline.
  // A no-op when REGISTRY_BRIDGE_KEY is not set.
  cron.schedule('29 * * * *', async () => {
    if (!registryBridge.isEnabled()) return;
    try {
      await registryBridge.syncForwardedRequests();
    } catch (err) {
      console.error('[scheduler] Registry bridge request sync failed:', err);
    }
  });

  // Registry Bridge contributions (self-hosted installs): hourly at :47, apart
  // from the :29 request sync and the Monday 06:30 refresh, whose registry
  // calls would otherwise share one minute's burst limit. Link the approved
  // offers, record the declined ones, then send what is queued as far as
  // today's allowance goes (services/registryContributionOps). A no-op when
  // REGISTRY_BRIDGE_KEY is not set.
  cron.schedule('47 * * * *', async () => {
    if (!registryBridge.isEnabled()) return;
    const contributions = require('./registryContributionOps');
    try {
      await contributions.syncContributions();
    } catch (err) {
      console.error('[scheduler] Registry bridge contribution sync failed:', err);
    }
    try {
      await contributions.sendQueued();
    } catch (err) {
      console.error('[scheduler] Registry bridge contribution send failed:', err);
    }
  });

  // API deprecation reminders: daily at 08:11 UTC, morning in Europe, on an
  // off-minute. Reminds the owners of tokens still calling a route on its way
  // out as the sunset nears (config/apiDeprecations), at most once per token
  // and reminder; past the sunset it only clears the token markers
  // (services/apiDeprecationNotices).
  cron.schedule('11 8 * * *', async () => {
    try {
      const r = await runDeprecationReminders();
      if (r?.sent || r?.cleared) console.log('[scheduler] API deprecation reminders:', JSON.stringify(r));
    } catch (err) {
      console.error('[scheduler] API deprecation reminders failed:', err);
    }
  });

  // Inactive accounts: daily at 09:13 UTC, so a notice arrives in the European
  // morning. Off until an admin turns it on, and idle while email is not
  // configured (services/inactiveAccounts).
  cron.schedule('13 9 * * *', async () => {
    try {
      const r = await runInactiveAccounts();
      if (r?.first || r?.final || r?.deleted || r?.cleared || r?.failed) {
        console.log('[scheduler] Inactive accounts:', JSON.stringify(r));
      }
    } catch (err) {
      console.error('[scheduler] Inactive accounts failed:', err);
    }
  });

  // SMTP password expiry: daily at 07:07 UTC, morning in Europe. Emails the
  // contact address 30, 14, 7, 3 and 1 day before SMTP_PASS_EXPIRES and on the
  // day; idle when that is not set (services/smtpPassExpiryJob).
  cron.schedule('7 7 * * *', async () => {
    try {
      const r = await runSmtpPassExpiryCheck();
      if (r?.sent) console.log('[scheduler] SMTP password expiry warning sent:', JSON.stringify(r));
    } catch (err) {
      console.error('[scheduler] SMTP password expiry check failed:', err);
    }
  });

  // Private-draft expiry: hourly, because the 24-hour warning before an empty
  // draft is deleted cannot be honoured by a daily pass.
  cron.schedule('23 * * * *', async () => {
    try {
      const r = await runWineDraftExpirySweep();
      if (r.warned || r.deleted || r.published || r.merged || r.errors) {
        console.log('[scheduler] Wine-draft expiry sweep:', JSON.stringify(r));
      }
    } catch (err) {
      console.error('[scheduler] Wine-draft expiry sweep failed:', err);
    }
  });

  // Wines waiting for a curator's check that no bottle points at any more
  // (an import redone, a cellar deleted): daily at 05:10 UTC, after the
  // cellar-retention and trash purges of the night have released their
  // bottles.
  cron.schedule('10 5 * * *', async () => {
    try {
      const r = await runUncheckedWineSweep();
      if (r.removed || r.errors) console.log('[scheduler] Unchecked-wine sweep:', JSON.stringify(r));
    } catch (err) {
      console.error('[scheduler] Unchecked-wine sweep failed:', err);
    }
  });

  // Wines self-hosted installs contributed that still wait for an admin, tried
  // again: daily at 05:38 UTC. The registry may have the wine since the request
  // came in (published, or renamed to what the install calls it).
  cron.schedule('38 5 * * *', async () => {
    try {
      const r = await linkWaitingContributions();
      if (r.linked) console.log('[scheduler] Waiting contributions linked:', JSON.stringify(r));
    } catch (err) {
      console.error('[scheduler] Linking waiting contributions failed:', err);
    }
  });

  // ECB exchange-rate history: daily at 03:19 UTC until it has run once (a
  // SiteConfig marker), a single read after that. Adds the rates of the days
  // before the first daily rate fetch; a failed fetch waits for the next day
  // (services/exchangeRateBackfill).
  cron.schedule('19 3 * * *', async () => {
    try {
      const r = await backfillExchangeRates();
      if (r.added !== undefined) console.log('[scheduler] ECB exchange-rate history:', JSON.stringify(r));
    } catch (err) {
      console.error('[scheduler] ECB exchange-rate history failed:', err);
    }
  });

  // Active users per week (admin stats page): Mondays at 01:23, once the week
  // is over. Saves every completed week the audit log can still see that has
  // no saved row, so a missed Monday is caught up on the next one.
  cron.schedule('23 1 * * 1', async () => {
    try {
      const r = await recordActiveUserWeeks();
      if (r.customers || r.withAdmins) console.log('[scheduler] Active-user weeks saved:', JSON.stringify(r));
    } catch (err) {
      console.error('[scheduler] Active-user weeks failed:', err);
    }
  });

  console.log('[scheduler] Cron jobs registered (active-user-weeks weekly Mon 01:23, wine-draft-expiry hourly :23, unchecked-wine-sweep daily 05:10 UTC, contribution-autolink daily 05:38 UTC, exchange-rate-history daily 03:19 UTC (until done once), drink-window daily 06:00 UTC, new-member-emails daily 17:00 UTC (off until turned on), value-snapshot weekly Sun 01:00 UTC, community-price weekly Sun 02:00 UTC, search-reconcile daily 02:37, user-deletion daily 03:00 UTC, cellar-retention daily 04:00 UTC, recommendation-email-scrub daily 04:30 UTC, label-scan-retention daily 04:45 UTC, security-spike every 15 min, climate-offline every 15 min, ai-cap-alert every 15 min offset, demo-sweep every 15 min offset, label-crops every 10 min offset, registry-health weekly Mon 05:00 UTC, embed-sweep weekly Mon 05:30 UTC, bridge-refresh weekly Mon 06:30 UTC, bridge-contributions hourly :47, smtp-pass-expiry daily 07:07 UTC, api-deprecation-reminders daily 08:11 UTC, inactive-accounts daily 09:13 UTC (off until turned on))');
}

/**
 * Stop every scheduled job, so no new run starts (graceful shutdown,
 * services/shutdown). A run already under way is not waited for: the jobs are
 * capped, re-runnable sweeps, and the next process picks up at the next tick.
 */
async function stopScheduler() {
  await Promise.allSettled([...cron.getTasks().values()].map((task) => task.stop()));
}

module.exports = { startScheduler, stopScheduler };
