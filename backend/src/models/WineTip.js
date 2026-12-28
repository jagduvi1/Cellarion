const mongoose = require('mongoose');

/**
 * A member told Cellarion about a wine it does not know (POST /api/wines/tell,
 * services/apiWineTell). `wineDefinition` is the member's own row, which waits
 * for a curator; this says that they asked for the wine, and keeps the row while
 * they have no bottle of it.
 *
 * services/wineTips counts the tips for the curators' queue, never naming
 * anybody, and ends them: once the registry has the wine its member hears so and
 * the tip is deleted. One that no curator settles lapses (TTL) half a year after the
 * wine was last told, and the daily sweep (services/uncheckedWineSweepJob) then
 * removes the row.
 *
 * GDPR: exported, and deleted with the account (services/userData/requests).
 */
const RETENTION_DAYS = 180;

const wineTipSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  wineDefinition: { type: mongoose.Schema.Types.ObjectId, ref: 'WineDefinition', required: true, index: true },
  toldAt: { type: Date, required: true },
  // What the member said of the wine, as a hash (services/wineTips wordsOf): told in
  // other words, it is another wine that they mean.
  words: { type: String, required: true },
  // The add-on they told it through (its OAuth client id), for the limit of each.
  addOn: { type: String },
});

wineTipSchema.index({ user: 1, wineDefinition: 1 }, { unique: true });
wineTipSchema.index({ toldAt: 1 }, { expireAfterSeconds: RETENTION_DAYS * 24 * 60 * 60 });

module.exports = mongoose.model('WineTip', wineTipSchema);
