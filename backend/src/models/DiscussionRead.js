const mongoose = require('mongoose');

// Two things about a user and a discussion, written by services/threadReplies.
//
// lastReadAt: when they last opened it. Drives the "unread since your last
// visit" indicator on the discussion list. Inserted (or refreshed) lazily when
// the user fetches a discussion's replies, which keeps the upsert off the
// listing-endpoint hot path.
//
// readTo: how far they have read, as the time of the furthest reply that was on
// their screen. The thread opens there the next time. null is a visit that
// ended before the first reply. A row that lacks the field is from before it
// was kept, and counts as read up to lastReadAt, so it must not get a default.
const discussionReadSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  discussion: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Discussion',
    required: true,
    index: true
  },
  lastReadAt: {
    type: Date,
    default: Date.now
  },
  readTo: {
    type: Date
  }
}, { timestamps: false });

discussionReadSchema.index({ user: 1, discussion: 1 }, { unique: true });

module.exports = mongoose.model('DiscussionRead', discussionReadSchema);
