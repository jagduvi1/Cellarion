const https = require('https');
const ExchangeRateSnapshot = require('../models/ExchangeRateSnapshot');
const { normalizeCurrency } = require('../config/currencies');

/**
 * Fetches current USD-based exchange rates from open.er-api.com.
 * Returns a plain rates object like { USD: 1, EUR: 0.92, SEK: 10.5, ... }
 * Returns null on failure — callers should degrade gracefully.
 */
function fetchExchangeRates() {
  return new Promise((resolve) => {
    const req = https.get('https://open.er-api.com/v6/latest/USD', (res) => {
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        try {
          const data = JSON.parse(raw);
          resolve(data.result === 'success' && data.rates ? data.rates : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    // Hard outbound timeout: without it a DNS blackhole / TCP stall on the
    // third-party API hangs the awaiting request handler up to the OS timeout.
    req.setTimeout(5000, () => { req.destroy(); resolve(null); });
  });
}

/**
 * Returns today's ExchangeRateSnapshot, creating it (with a fresh API call)
 * if one does not exist yet. At most one outbound rate-fetch per calendar day.
 * Returns null if rates are unavailable — callers degrade gracefully.
 */
let lastFailedFetchAt = 0;
const NEGATIVE_CACHE_MS = 5 * 60 * 1000; // back off from a failing upstream

async function getOrCreateDailySnapshot() {
  const today = new Date().toISOString().slice(0, 10); // 'YYYY-MM-DD'

  const existing = await ExchangeRateSnapshot.findOne({ date: today }).lean();
  if (existing) return existing;

  // Negative cache: if a fetch failed recently, don't re-attempt for a few
  // minutes. Otherwise every price-related request while the upstream is down
  // opens a fresh socket and waits out the timeout.
  if (Date.now() - lastFailedFetchAt < NEGATIVE_CACHE_MS) return null;

  const rates = await fetchExchangeRates();
  if (!rates) { lastFailedFetchAt = Date.now(); return null; }

  // Upsert handles concurrent requests on the same day
  const snapshot = await ExchangeRateSnapshot.findOneAndUpdate(
    { date: today },
    { $setOnInsert: { date: today, rates, fetchedAt: new Date() } },
    { upsert: true, returnDocument: 'after', lean: true }
  );
  forgetStoredRateDays();
  return snapshot;
}

// The stored days, ascending, for getRatesForDays. A snapshot is only ever
// added, never changed or removed, so the list is kept in memory: dropped
// when this process stores a day, and re-read after STORED_DAYS_TTL_MS in
// case a script stored one.
const STORED_DAYS_TTL_MS = 10 * 60 * 1000;
let storedDays = null; // { dates, loadedAt }

async function loadStoredDays() {
  if (storedDays && Date.now() - storedDays.loadedAt < STORED_DAYS_TTL_MS) return storedDays.dates;
  // Only the date, without _id: MongoDB answers from the date index alone and
  // reads no snapshot document.
  const dates = (await ExchangeRateSnapshot.find({}, { _id: 0, date: 1 }).sort({ date: 1 }).lean())
    .map(s => s.date);
  storedDays = { dates, loadedAt: Date.now() };
  return dates;
}

/**
 * Drops the in-memory list of stored days, so the next getRatesForDays reads
 * it again. Called after a snapshot is stored: getOrCreateDailySnapshot and
 * services/exchangeRateBackfill.
 */
function forgetStoredRateDays() {
  storedDays = null;
}

/**
 * Fetches the snapshot for a single date string ('YYYY-MM-DD').
 * Returns null if no snapshot exists for that date.
 */
function getSnapshotForDate(date) {
  if (!date) return Promise.resolve(null);
  return ExchangeRateSnapshot.findOne({ date }).lean();
}

/**
 * The newest stored snapshot no more than `maxAgeDays` days old (today
 * included), or null. For a job that must not lose its run to one failed
 * fetch: a recent day's rates stand in for today's.
 */
function getRecentSnapshot(maxAgeDays) {
  const cutoff = new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return ExchangeRateSnapshot.findOne({ date: { $gte: cutoff } }).sort({ date: -1 }).lean();
}

/**
 * Batch-fetches snapshots for an array of date strings.
 * Returns a Map<date, rates> for quick lookups.
 */
async function getSnapshotsForDates(dates) {
  if (!dates || dates.length === 0) return new Map();
  const snapshots = await ExchangeRateSnapshot.find({ date: { $in: dates } }).lean();
  return new Map(snapshots.map(s => [s.date, s.rates]));
}

/**
 * The rates to convert at for each of the given days ('YYYY-MM-DD'): the
 * day's own snapshot, else the newest one before it, else the oldest one
 * stored (for days before the first snapshot). Snapshots are only taken on
 * days the app needs a rate, and the ECB history
 * (services/exchangeRateBackfill) has business days only, so an exact match
 * alone would send many days to today's rate. Returns Map<day, rates>; empty
 * when no snapshot is stored. The cellar page asks on every visit: the stored
 * dates come from memory (loadStoredDays), then one query reads the rates of
 * the dates picked.
 */
async function getRatesForDays(days) {
  const wanted = [...new Set((days || []).filter(Boolean))];
  if (wanted.length === 0) return new Map();
  const stored = await loadStoredDays();
  if (stored.length === 0) return new Map();

  // Newest stored date on or before `day`, else the oldest stored date.
  const pick = (day) => {
    let lo = 0, hi = stored.length - 1, found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (stored[mid] <= day) { found = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return stored[found === -1 ? 0 : found];
  };
  const pickedFor = new Map(wanted.map(day => [day, pick(day)]));
  const snapshots = await ExchangeRateSnapshot.find({ date: { $in: [...new Set(pickedFor.values())] } }).lean();
  const ratesOf = new Map(snapshots.map(s => [s.date, s.rates]));

  const result = new Map();
  for (const [day, picked] of pickedFor) {
    if (ratesOf.has(picked)) result.set(day, ratesOf.get(picked));
  }
  return result;
}

/**
 * Converts an amount from one currency to another using a USD-based rates map.
 * Returns null if the conversion is not possible (missing rates, same currency is handled as a no-op).
 *
 * @param {number} amount
 * @param {string} from  - ISO currency code of the source amount
 * @param {string} to    - ISO currency code of the target
 * @param {object} rates - plain rates map { USD: 1, EUR: 0.92, ... }
 * @returns {number|null}
 */
function convertCurrency(amount, from, to, rates) {
  if (!amount || !from || !to) return null;
  // An alias reads as its code ("EURO" → "EUR"), so a bottle stored before
  // writes normalised it still converts (config/currencies).
  from = normalizeCurrency(from);
  to = normalizeCurrency(to);
  // Same-currency is a no-op even without a rates map — callers legitimately
  // pass rates=null when no snapshot exists, and USD→USD must still work.
  if (from === to) return amount;
  if (!rates) return null;
  const fromRate = rates[from];
  const toRate   = rates[to];
  if (!fromRate || !toRate) return null;
  return (amount / fromRate) * toRate;
}

module.exports = {
  getOrCreateDailySnapshot, getSnapshotForDate, getRecentSnapshot, getSnapshotsForDates, getRatesForDays,
  forgetStoredRateDays, convertCurrency,
};
