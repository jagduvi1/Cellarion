const mongoose = require('mongoose');

/**
 * ExchangeRateSnapshot — one document per calendar day.
 *
 * Stores the USD-based exchange rates of that day.
 * Bottles and market-price entries reference a date (not the full map),
 * so the same rates are never duplicated across many documents.
 */
const exchangeRateSnapshotSchema = new mongoose.Schema({
  date: {
    type: String, // 'YYYY-MM-DD'
    required: true,
    unique: true,
    index: true
  },
  rates: {
    type: Map,
    of: Number,
    required: true
  },
  fetchedAt: {
    type: Date,
    default: Date.now
  },
  // Where the rates come from. Unset: the daily fetch (utils/exchangeRates,
  // open.er-api.com, about 160 currencies). 'ecb': the European Central
  // Bank's reference rates (about 30 currencies, business days only), added
  // once for the days before the first daily fetch
  // (services/exchangeRateBackfill).
  source: {
    type: String,
    enum: ['ecb'],
  }
}, { versionKey: false });

module.exports = mongoose.model('ExchangeRateSnapshot', exchangeRateSnapshotSchema);
