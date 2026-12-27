require('dotenv').config();

// Validate required environment variables before any setup
const requiredEnv = ['JWT_SECRET', 'MEILI_MASTER_KEY'];
const missingEnv = requiredEnv.filter(key => !process.env[key]);
if (missingEnv.length > 0) {
  console.error(`FATAL: Missing required environment variables: ${missingEnv.join(', ')}`);
  process.exit(1);
}

// Reject weak / placeholder JWT secrets. Every access token is HS256-signed
// with this single symmetric key, and the project is open-source — so a
// deployment shipping a short or well-known default secret lets an attacker
// forge tokens for any user/role. Presence alone is not enough.
const JWT_PLACEHOLDERS = new Set([
  'change-me-to-a-strong-random-string',
  'dev-secret-change-me-in-production',
  'changeme', 'change-me', 'secret', 'your-secret-key', 'your_jwt_secret',
]);
if (process.env.JWT_SECRET.length < 32 || JWT_PLACEHOLDERS.has(process.env.JWT_SECRET.trim().toLowerCase())) {
  console.error('FATAL: JWT_SECRET is too weak. Use a random string of at least 32 characters, e.g. `openssl rand -hex 32`.');
  process.exit(1);
}

// Reject weak / placeholder MEILI_MASTER_KEY the same way. The key authenticates
// every request to Meilisearch; a deployment copying .env.example verbatim would
// otherwise boot with a publicly-known master key. Meili itself requires >=16
// chars in production mode — match that floor and block the shipped placeholders.
const MEILI_PLACEHOLDERS = new Set([
  'change-me-to-a-strong-random-string',
  'change-me-in-production',
  'masterkey', 'change-me', 'changeme',
]);
const meiliKey = process.env.MEILI_MASTER_KEY.trim();
if (meiliKey.length < 16 || MEILI_PLACEHOLDERS.has(meiliKey.toLowerCase())) {
  console.error('FATAL: MEILI_MASTER_KEY is too weak. Use a random string of at least 16 characters, e.g. `openssl rand -hex 16`.');
  process.exit(1);
}

if (!(process.env.SMTP_HOST && process.env.MAIL_FROM)
    && !(process.env.MAILGUN_API_KEY && process.env.MAILGUN_DOMAIN)) {
  console.warn('Warning: no email set up (SMTP_HOST + MAIL_FROM, or MAILGUN_API_KEY + MAILGUN_DOMAIN) — email verification disabled.');
}

// Backstop: log unhandled rejections instead of letting Node's default policy
// kill the process. Individual code paths should still settle their promises —
// this exists so one missed edge (e.g. an SDK emitting an unlistened event)
// can't take the whole backend down.
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});

// Stop signals (a deploy sends SIGTERM). Until the server is up there is
// nothing to finish, so a signal during boot exits at once; once it listens,
// this becomes the graceful routine (services/shutdown).
let shutdown = (signal) => {
  console.log(`[shutdown] ${signal} before the server started — exiting`);
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

const fs = require('fs');
const mongoose = require('mongoose');
const app = require('./src/app');
const connectDB = require('./src/config/db');
const { loadRuntimeConfig } = require('./src/config/runtime');
const searchService = require('./src/services/search');
const eventBus = require('./src/services/eventBus');
const mcpSessions = require('./src/mcp/sessions');
const { startScheduler, stopScheduler } = require('./src/services/scheduler');
const { cleanupOrphanedImages, whenProcessingIdle } = require('./src/services/imageProcessor');
const { createShutdown } = require('./src/services/shutdown');

const PORT = process.env.PORT || 5000;

// Ensure upload directories exist
['/app/uploads/originals', '/app/uploads/processed', '/app/uploads/labels', '/app/uploads/scans'].forEach(dir => {
  fs.mkdirSync(dir, { recursive: true });
});

// Connect to MongoDB, initialize search, then start server
connectDB().then(async () => {
  // The settings admins change at run time (rate limits, AI settings, the
  // announcement, feature flags) are read from the database now that it is
  // connected, before the migrations, the scheduler or a request use them.
  // A config that cannot be read keeps its code defaults; the boot goes on.
  await loadRuntimeConfig();

  // The day this install started recording when accounts are used: set once,
  // the first time a version with User.lastActiveAt boots (services/lastActive).
  // The inactive-account rule never counts an account as unused from earlier.
  try {
    await require('./src/services/lastActive').ensureTrackingSince();
  } catch (err) {
    console.error('[boot] Could not record the last-active tracking start:', err.message);
  }

  // Our own add-on is known to every server (config/builtInAddOn).
  try {
    await require('./src/services/builtInAddOn').ensureBuiltInAddOn();
  } catch (err) {
    console.error('[boot] The built-in add-on could not be written (will retry next boot):', err.message);
  }

  // Migration: drop old non-partial cellar name index so Mongoose can create the
  // updated partial one (user_1_name_1 with partialFilterExpression: {deletedAt: null}).
  // Only drop when the existing index actually lacks the partial filter — the new
  // index has the same auto-generated name, so an unconditional drop would remove
  // and rebuild it on every boot (and briefly lose duplicate-name protection).
  try {
    const mongoose = require('mongoose');
    const cellarIndexes = await mongoose.connection.collection('cellars').indexes();
    const nameIdx = cellarIndexes.find(i => i.name === 'user_1_name_1');
    if (nameIdx && !nameIdx.partialFilterExpression) {
      await mongoose.connection.collection('cellars').dropIndex('user_1_name_1');
      console.log('[migration] Dropped old cellar name index — partial index will be created by Mongoose');
    }
  } catch {
    // Collection doesn't exist yet (first deploy) — nothing to do
  }

  // Migration: remove explicit rfidTag nulls from stored racks. The unique
  // sparse index indexes explicit nulls, so a second null would fail with
  // E11000; the unlink route $unsets the field, it never writes null.
  try {
    const mongoose = require('mongoose');
    const res = await mongoose.connection.collection('racks')
      .updateMany({ rfidTag: { $type: 'null' } }, { $unset: { rfidTag: 1 } });
    if (res.modifiedCount > 0) {
      console.log(`[migration] Unset explicit null rfidTag on ${res.modifiedCount} rack(s)`);
    }
  } catch {
    // Collection doesn't exist yet — nothing to do
  }

  // Migration: photos learn their bottle's vintage.
  // Rows written before the field carry no `vintage` key; after this, every
  // row does, so a later boot finds nothing to do.
  try {
    const { backfillImageVintages } = require('./src/services/imageVintageBackfill');
    const n = await backfillImageVintages();
    if (n > 0) console.log(`[migration] Set vintage on ${n} photo(s) from their bottles`);
  } catch (err) {
    console.error('[migration] Photo vintage backfill failed (will retry next boot):', err.message);
  }

  // Migration: accounts that unsubscribed from all email before owner-question
  // emails existed get that category stored off, so Settings shows it off and
  // a later save cannot withdraw their unsubscribe. Idempotent.
  try {
    const { storeOptedOutOwnerQuestions } = require('./src/services/ownerInquiryEmail');
    const n = await storeOptedOutOwnerQuestions();
    if (n > 0) console.log(`[migration] Owner-question emails stored off for ${n} unsubscribed account(s)`);
  } catch (err) {
    console.error('[migration] Owner-question opt-out backfill failed (will retry next boot):', err.message);
  }

  // Migration: a curator's question still waiting for its owners gets the
  // whole answer window (config/ownerInquiries.js) from the day it was asked;
  // one stored with an earlier end is moved out to it. Runs before the server
  // listens, so no queue read can close such a question first. A question
  // that has the whole window is left alone, so a later boot finds nothing.
  try {
    const { extendAnswerWindows } = require('./src/services/ownerInquiryOps');
    const n = await extendAnswerWindows();
    if (n > 0) console.log(`[migration] Answer window extended on ${n} owner question(s)`);
  } catch (err) {
    console.error('[migration] Owner-question answer window failed (will retry next boot):', err.message);
  }

  // Migration: a wine list that prints € or £ is in that currency, also when its
  // stored currency says something else. Idempotent.
  try {
    const { matchCurrencyToSymbol } = require('./src/services/wineListCurrency');
    const n = await matchCurrencyToSymbol();
    if (n > 0) console.log(`[migration] Currency set from the printed symbol on ${n} wine list(s)`);
  } catch (err) {
    console.error('[migration] Wine list currency failed (will retry next boot):', err.message);
  }

  // Migration: a country without a code gets the one its name stands for, so it is
  // on the world map. Idempotent.
  try {
    const { backfillCountryCodes } = require('./src/services/countryCodeBackfill');
    const n = await backfillCountryCodes();
    if (n > 0) console.log(`[migration] ISO code set on ${n} countr${n === 1 ? 'y' : 'ies'}`);
  } catch (err) {
    console.error('[migration] Country code backfill failed (will retry next boot):', err.message);
  }

  // Migration: every region the checked list knows gets its place on the map. After the
  // codes above, because the list goes by country code. Idempotent.
  try {
    const { backfillRegionPlaces } = require('./src/services/regionPlaceBackfill');
    const n = await backfillRegionPlaces();
    if (n > 0) console.log(`[migration] Place set on ${n} region${n === 1 ? '' : 's'}`);
  } catch (err) {
    console.error('[migration] Region place backfill failed (will retry next boot):', err.message);
  }

  // Migration: new accounts get drink-window email and push on by default.
  // Older accounts with nothing stored for them get it stored off, so the new
  // default never switches anyone on. Idempotent.
  try {
    const { storeDrinkWindowDefaultsOff } = require('./src/services/drinkWindowNotifier');
    const n = await storeDrinkWindowDefaultsOff();
    if (n > 0) console.log(`[migration] Drink-window email/push stored off on ${n} older value(s)`);
  } catch (err) {
    console.error('[migration] Drink-window default backfill failed (will retry next boot):', err.message);
  }

  // Migration: a wine name's star grade is part of its keys ("Auslese**" and
  // "Auslese***" are two wines). Re-keys the few names that carry stars. The
  // scan is an unanchored regex over the whole registry, so it runs ONCE: a
  // SiteConfig marker records a complete run (names created since get their
  // keys at creation), and a run with failures leaves no marker and retries
  // next boot. A restore from backup brings the marker back with the data it
  // describes.
  try {
    const SiteConfig = require('./src/models/SiteConfig');
    const MARKER = 'migration.starGradeRekey';
    if (!(await SiteConfig.exists({ key: MARKER }))) {
      const { run: rekeyStarGradeWines } = require('./src/scripts/rekey-star-grade-wines');
      const r = await rekeyStarGradeWines({ apply: true });
      if (r.rekeyed.length || r.canonical.length) {
        console.log(`[migration] Star-grade keys: ${r.rekeyed.length} dedup key(s), ${r.canonical.length} canonical key(s) updated`);
      }
      for (const line of [...r.skipped, ...r.failed]) console.warn('[migration] Star-grade keys:', line);
      if (!r.failed.length) {
        await SiteConfig.updateOne(
          { key: MARKER },
          { $set: { value: { at: new Date(), rekeyed: r.rekeyed.length, canonical: r.canonical.length, skipped: r.skipped.length }, updatedAt: new Date() } },
          { upsert: true },
        );
      }
    }
  } catch (err) {
    console.error('[migration] Star-grade re-key failed (will retry next boot):', err.message);
  }

  // Barcodes onto the wine (services/barcodeRegistry.js), once: every barcode
  // members' bottles carry is attached to the public wine most of them name.
  // The unique index is built before the server listens, so one barcode can
  // only land on one wine; the backfill itself runs in the background, since
  // the lookup falls back to members' bottles until it is done.
  try {
    const SiteConfig = require('./src/models/SiteConfig');
    const MARKER = 'migration.barcodesOnWine';
    if (!(await SiteConfig.exists({ key: MARKER }))) {
      await require('./src/models/WineDefinition').init();
      require('./src/services/barcodeRegistry').backfillBarcodes()
        .then(async (r) => {
          console.log(`[migration] Barcodes onto the wine: ${JSON.stringify(r)}`);
          await SiteConfig.updateOne(
            { key: MARKER },
            { $set: { value: { at: new Date(), ...r }, updatedAt: new Date() } },
            { upsert: true },
          );
        })
        .catch((err) => console.error('[migration] Barcodes onto the wine failed (will retry next boot):', err.message));
    }
  } catch (err) {
    console.error('[migration] Barcodes onto the wine: the index could not be built (will retry next boot):', err.message);
  }

  try {
    await searchService.initialize();
  } catch (err) {
    console.warn('Meilisearch initialization failed, continuing with MongoDB search:', err.message);
  }

  // The classification taxonomy (src/data/classifications.json) on a registry
  // that has none yet: a fresh install, or the first boot after the feature
  // shipped. Idempotent; the migration script re-seeds on --apply.
  try {
    const seeded = await require('./src/services/classificationOps').ensureClassificationSeed();
    if (seeded.seeded) console.log(`[seed] classification taxonomy: ${seeded.created} rows`);
  } catch (err) {
    console.error('[seed] classification taxonomy failed (will retry next boot):', err.message);
  }

  // The standard wine-record fields (ABV, Closure), each one the registry has
  // no row for yet — a fresh install, or an install whose admin had added
  // fields of their own before this shipped. A name the admin already decided
  // about is never touched. Idempotent.
  try {
    const keys = await require('./src/services/registryKeySeed').ensureStandardKeys();
    if (keys.seeded) console.log(`[seed] standard registry fields: ${keys.created}`);
  } catch (err) {
    console.error('[seed] standard registry fields failed (will retry next boot):', err.message);
  }

  // The label sweetness terms (src/data/sweetness-terms.json) on a registry
  // that has none yet — the same rule as the classification seed above.
  try {
    const sweetnessOps = require('./src/services/sweetnessOps');
    const terms = await sweetnessOps.ensureSweetnessSeed();
    if (terms.seeded) console.log(`[seed] sweetness terms: ${terms.created} rows`);
    // Warm from the first request: the display name reads a term's other
    // spellings from the in-memory copy (sweetnessOps termSpellings).
    await sweetnessOps.loadTerms();
  } catch (err) {
    console.error('[seed] sweetness terms failed (will retry next boot):', err.message);
  }

  // Purge expired soft-deleted reply texts on startup and every 24h
  const DiscussionReply = require('./src/models/DiscussionReply');
  DiscussionReply.purgeExpiredDeletes().catch(() => {});
  const purgeTimer = setInterval(() => DiscussionReply.purgeExpiredDeletes().catch(() => {}), 24 * 60 * 60 * 1000);

  // Clean up orphaned images on startup and every hour
  cleanupOrphanedImages().catch(() => {});
  const cleanupTimer = setInterval(() => cleanupOrphanedImages().catch(() => {}), 60 * 60 * 1000);

  // Start scheduled jobs (drink-window notifier, value snapshots)
  startScheduler();

  const server = app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });
  // Bound how long a single request may take to arrive so a slow/stalled client
  // (or a slowloris) can't tie up a socket indefinitely. These cap REQUEST
  // receipt, not response duration, so streaming responses (Cellar Chat SSE)
  // are unaffected — they send their request quickly and stream the reply.
  server.requestTimeout = 120000; // 2 min to receive the full request
  server.headersTimeout = 65000;  // 65s to receive request headers

  // From here a stop signal finishes the work in progress before exiting.
  shutdown = createShutdown({
    server,
    stopJobs: async () => {
      clearInterval(purgeTimer);
      clearInterval(cleanupTimer);
      await stopScheduler();
    },
    closeStreams: () => {
      eventBus.closeAll();
      // The light controllers' streams and the cellars' light scenes.
      // Required here, not at the top, as the drains below: they log through
      // services/audit, which loads the models, and the routes have loaded
      // them already.
      require('./src/services/lightSceneOps').closeAll();
      require('./src/services/lightBus').closeAll();
      mcpSessions.closeAllSessions('shutdown');
    },
    // The import's photo queue finishes the photo in hand. Required here, not
    // at the top: the routes already loaded it, and server.js itself stays
    // free of the models (config/runtime.boot.test.js loads it without them).
    drains: [whenProcessingIdle, () => require('./src/services/importPhotos').stopImportPhotos()],
    closeDb: () => mongoose.disconnect(),
  });
});
