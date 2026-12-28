const mongoose = require('mongoose');

const discussionReportSchema = new mongoose.Schema({
  // Null where somebody without an account reported a published write-up of a
  // tasting: the link is all it takes to read one.
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
    required: function () { return !this.tasting; },
    index: true
  },
  // What is reported: one of discussion, reply or tasting is set
  discussion: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Discussion',
    default: null
  },
  reply: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'DiscussionReply',
    default: null
  },
  // The tasting whose published write-up it is about (services/tastingWriteupReports)
  tasting: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Tasting',
    default: null
  },
  reason: {
    type: String,
    enum: ['spam', 'harassment', 'off_topic', 'inappropriate', 'other'],
    required: true
  },
  details: {
    type: String,
    trim: true,
    maxlength: 1000
  },
  status: {
    type: String,
    enum: ['pending', 'resolved', 'dismissed'],
    default: 'pending',
    index: true
  },
  resolvedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  resolvedAt: {
    type: Date
  },
  // When what it says was written: words added to a waiting report on a write-up
  // make it a new one (services/tastingWriteupReports), and a moderator's screen
  // says by this which one it has read.
  createdAt: {
    type: Date,
    default: Date.now
  }
});

discussionReportSchema.index({ status: 1, createdAt: -1 });
// The reports on one write-up. "After the first id there can be" is every id:
// MongoDB does not use an index filtered by $type to look one of them up.
const HAS_ID = { $gt: new mongoose.Types.ObjectId('0'.repeat(24)) };
discussionReportSchema.index({ tasting: 1, status: 1 }, { partialFilterExpression: { tasting: HAS_ID } });
// A member has one report on a write-up waiting, also where two are sent in one moment.
discussionReportSchema.index(
  { tasting: 1, user: 1 },
  { unique: true, partialFilterExpression: { tasting: HAS_ID, user: HAS_ID, status: 'pending' } }
);

module.exports = mongoose.model('DiscussionReport', discussionReportSchema);
