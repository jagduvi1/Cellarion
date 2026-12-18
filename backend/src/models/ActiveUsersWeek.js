const mongoose = require('mongoose');

/**
 * One completed Monday–Sunday week of the admin stats page's active-users
 * figure (services/activeUsers): how many accounts were present in exactly 1,
 * 2, 3 and all 4 of the four weeks ending with this one, and how many in this
 * week itself. Saved by a weekly job because the audit log behind the figure
 * keeps only AuditLog.TTL_DAYS of history; these rows let the line reach
 * further back than that.
 *
 * Counts only, no account reference: not personal data, so it has no place in
 * the GDPR export or deletion registry. Written once per week and view, never
 * changed, never expired — two small rows a week.
 */
const activeUsersWeekSchema = new mongoose.Schema({
  // Monday 00:00 UTC of the week.
  weekStart: { type: Date, required: true },
  // false = customers only (the page's default view); true = admins counted too.
  includesAdmins: { type: Boolean, required: true },
  // Accounts present in exactly 1, 2, 3 and 4 of the four weeks, in that order.
  byWeeksSeen: {
    type: [Number],
    required: true,
    validate: { validator: (v) => Array.isArray(v) && v.length === 4, message: 'byWeeksSeen holds four counts' },
  },
  seenInWeek: { type: Number, required: true },
  createdAt: { type: Date, default: Date.now },
});

activeUsersWeekSchema.index({ includesAdmins: 1, weekStart: 1 }, { unique: true });

module.exports = mongoose.model('ActiveUsersWeek', activeUsersWeekSchema);
