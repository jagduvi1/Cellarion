// The European Central Bank's reference rates for the days before this
// install's first daily rate fetch, added once. What was paid converts at the
// rate of its price day (utils/paidPrice); without these days, every purchase
// made before the first stored snapshot converts at that snapshot's rate.

const https = require('https');
const zlib = require('zlib');
const ExchangeRateSnapshot = require('../models/ExchangeRateSnapshot');
const SiteConfig = require('../models/SiteConfig');
const { forgetStoredRateDays } = require('../utils/exchangeRates');
const { logger } = require('./audit');

// Every euro reference rate since 4 January 1999 in one file (about 8 MB,
// 1 MB gzipped), updated each business day.
const ECB_HISTORY_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.xml';
const DONE_KEY = 'exchangeRateBackfill';
const FETCH_TIMEOUT_MS = 2 * 60 * 1000;
// Twice the file's size: a longer answer is not the history, and a garbled
// one costs the parser more than its length.
const MAX_BYTES = 16 * 1024 * 1024;
const WRITE_BATCH = 500;
// The file lists the newest day first, so one cut short loses the oldest:
// the full history reaches back to the euro's first year.
const FIRST_EURO_YEAR = '1999';

const DAY_RE = /<Cube\s+time=["'](\d{4}-\d{2}-\d{2})["']\s*>([\s\S]*?)<\/Cube>/g;
const RATE_RE = /<Cube\s+currency=["']([A-Z]{3})["']\s+rate=["']([0-9.]+)["']\s*\/>/g;

/** The ECB history file: resolves { text }, or { error } when it cannot be read. */
function fetchEcbHistory() {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const req = https.get(ECB_HISTORY_URL, { headers: { 'Accept-Encoding': 'gzip' } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        finish({ error: `HTTP ${res.statusCode}` });
        return;
      }
      const body = res.headers['content-encoding'] === 'gzip' ? res.pipe(zlib.createGunzip()) : res;
      const chunks = [];
      let size = 0;
      body.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          req.destroy();
          finish({ error: 'too large' });
          return;
        }
        chunks.push(chunk);
      });
      body.on('end', () => finish({ text: Buffer.concat(chunks).toString('utf8') }));
      body.on('error', (err) => finish({ error: err.message }));
      res.on('error', (err) => finish({ error: err.message }));
    });
    req.on('error', (err) => finish({ error: err.message }));
    timer = setTimeout(() => {
      req.destroy();
      finish({ error: 'timeout' });
    }, FETCH_TIMEOUT_MS);
  });
}

/**
 * The days of the ECB history file as USD-based rates, the base every stored
 * snapshot uses: a currency's rate is its euro rate divided by the dollar's,
 * and the euro's is one over the dollar's. A day without a dollar rate is
 * left out. Returns [{ date, rates }], oldest first.
 */
function parseEcbHistory(xml) {
  const days = [];
  for (const [, date, body] of String(xml || '').matchAll(DAY_RE)) {
    const perEuro = {};
    for (const [, code, value] of body.matchAll(RATE_RE)) {
      const rate = Number(value);
      if (Number.isFinite(rate) && rate > 0) perEuro[code] = rate;
    }
    const usdPerEuro = perEuro.USD;
    if (!usdPerEuro) continue;
    const rates = { USD: 1, EUR: 1 / usdPerEuro };
    for (const [code, rate] of Object.entries(perEuro)) {
      if (code !== 'USD') rates[code] = rate / usdPerEuro;
    }
    days.push({ date, rates });
  }
  return days.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/**
 * Adds the ECB reference rates for every day before the first snapshot the
 * daily fetch stored (before today on an install with none), once per
 * install: a SiteConfig marker records the run. A stored day is never
 * replaced. Caller: the daily scheduler job (services/scheduler), so a failed
 * fetch is tried again the next day. Returns { added, before } when it ran,
 * { skipped: 'done' } after that, { failed } when the file could not be used.
 */
async function backfillExchangeRates({ fetchHistory = fetchEcbHistory, now = new Date() } = {}) {
  if (await SiteConfig.exists({ key: DONE_KEY })) return { skipped: 'done' };

  const fetched = await fetchHistory();
  if (!fetched || !fetched.text) {
    logger.warn({ error: fetched?.error }, 'ECB exchange-rate history could not be fetched; trying again tomorrow');
    return { failed: 'fetch' };
  }
  const days = parseEcbHistory(fetched.text);
  if (days.length === 0 || !days[0].date.startsWith(FIRST_EURO_YEAR)) {
    logger.warn({ days: days.length, first: days[0]?.date }, 'ECB exchange-rate history is incomplete; trying again tomorrow');
    return { failed: 'incomplete' };
  }

  const today = now.toISOString().slice(0, 10);
  const firstDaily = await ExchangeRateSnapshot.findOne({ source: { $ne: 'ecb' } }, { _id: 0, date: 1 })
    .sort({ date: 1 }).lean();
  const before = firstDaily && firstDaily.date < today ? firstDaily.date : today;
  const toAdd = days.filter((d) => d.date < before);

  const at = new Date();
  let added = 0;
  for (let i = 0; i < toAdd.length; i += WRITE_BATCH) {
    // $setOnInsert: a day stored meanwhile keeps its own rates.
    const result = await ExchangeRateSnapshot.bulkWrite(toAdd.slice(i, i + WRITE_BATCH).map((d) => ({
      updateOne: {
        filter: { date: d.date },
        update: { $setOnInsert: { date: d.date, rates: d.rates, fetchedAt: at, source: 'ecb' } },
        upsert: true,
      },
    })), { ordered: false });
    added += result.upsertedCount || 0;
  }
  if (added > 0) forgetStoredRateDays();

  await SiteConfig.updateOne(
    { key: DONE_KEY },
    { $set: { value: { source: 'ecb', added, before, at }, updatedAt: at } },
    { upsert: true }
  );
  logger.info({ added, before }, 'ECB exchange-rate history added');
  return { added, before };
}

module.exports = { backfillExchangeRates, parseEcbHistory, fetchEcbHistory, DONE_KEY };
