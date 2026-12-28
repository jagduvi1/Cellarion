const mongoose = require('mongoose');

/**
 * One row for a member, an add-on and a UTC day: how many wine checks the
 * add-on made for the member, how many bottles and wishes it added and wines it
 * told, how many registry wines those created, and how many bottles it marked as
 * drunk and changed. The limits it is held to are
 * ADDON_LIMITS in config/addOnRights; services/addOnUsage does the counting.
 *
 * The add-on is its client id and not the key that called: a member can hold
 * several keys for one add-on, and connecting again makes a new one. The rows
 * outlive the connection for the same reason: removing an add-on and connecting
 * it again on the same day gives no new allowance.
 *
 * Retention is short (TTL): the rows are an operational counter. GDPR: they
 * carry the member's id, so they are purged with the account and listed in the
 * export (services/userData/credentialsAndUsage).
 */
const RETENTION_DAYS = 90;

const addOnUsageDaySchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  clientId: { type: String, required: true },
  day: { type: String, required: true }, // YYYY-MM-DD, UTC
  checks: { type: Number, default: 0 },
  adds: { type: Number, default: 0 },
  newWines: { type: Number, default: 0 },
  drinks: { type: Number, default: 0 },
  changes: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true },
});

addOnUsageDaySchema.index({ user: 1, clientId: 1, day: 1 }, { unique: true });
addOnUsageDaySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

addOnUsageDaySchema.statics.RETENTION_DAYS = RETENTION_DAYS;

module.exports = mongoose.model('AddOnUsageDay', addOnUsageDaySchema);
