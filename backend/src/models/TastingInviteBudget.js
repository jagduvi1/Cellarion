const mongoose = require('mongoose');

// The invitations a host sent in the last day, over all their tastings and the
// groups they organise: one document per host, a row for each batch that went
// out, with when and to how many. services/tastingInviteBudget takes from it before an invitation is
// written, in one guarded update, so invitations sent in the same moment
// cannot each find the whole budget free.
//
// No names and no tasting: who was invited is in the tasting, or the group. A batch
// older than a day is dropped by the next update, and the document a day
// after it was last asked (the TTL index), so nothing here outlives the day
// it counts.

const DAY_SECONDS = 24 * 60 * 60;

const batchSchema = new mongoose.Schema({
  at: { type: Date, required: true },
  members: { type: Number, min: 1, required: true },
});

const tastingInviteBudgetSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  batches: { type: [batchSchema], default: [] },
  // When the budget was last asked for invitations.
  askedAt: { type: Date, required: true },
}, { versionKey: false });

tastingInviteBudgetSchema.index({ user: 1 }, { unique: true });
tastingInviteBudgetSchema.index({ askedAt: 1 }, { expireAfterSeconds: DAY_SECONDS });

module.exports = mongoose.model('TastingInviteBudget', tastingInviteBudgetSchema);
