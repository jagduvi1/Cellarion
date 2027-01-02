const mongoose = require('mongoose');

const discussionReplySchema = new mongoose.Schema({
  discussion: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Discussion',
    required: true,
    index: true
  },
  author: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Author is required'],
    index: true
  },
  body: {
    type: String,
    required: [true, 'Body is required'],
    trim: true,
    minlength: [1, 'Reply cannot be empty'],
    // Raw HTML cap. Visible-text length is enforced in the route handler
    // (against DISCUSSION_MAX_LENGTHS.replyBody); this is the schema-level
    // hard ceiling.
    maxlength: [4000, 'Reply too long']
  },
  // Snapshot of the quoted reply — stored inline so it survives edits/deletes.
  // authorId mirrors the quoted reply's author at creation time so GDPR
  // erasure can anonymise the denormalised authorName snapshot when the quoted
  // user deletes their account (see userDataRegistry.js); a quote without
  // authorId is resolved via replyId at purge time.
  quote: {
    replyId: { type: mongoose.Schema.Types.ObjectId, ref: 'DiscussionReply', default: null },
    authorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    authorName: { type: String, default: null },
    body: { type: String, default: null }
  },
  // Optional wine reference — links this reply to a wine from the registry
  wineDefinition: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'WineDefinition',
    default: null
  },
  // Soft-delete: body is replaced with placeholder; original stored for mod review
  isDeleted: {
    type: Boolean,
    default: false
  },
  deletedAt: {
    type: Date,
    default: null
  },
  deletedBody: {
    type: String,
    default: null
  }
}, { timestamps: true });

// Thread view: replies in chronological order. With _id, as the order decides
// a reply's number and two can be written in the same millisecond.
discussionReplySchema.index({ discussion: 1, createdAt: 1, _id: 1 });

/**
 * Purge original body text from replies soft-deleted more than 30 days ago.
 * Safe to call on startup and periodically (idempotent).
 */
discussionReplySchema.statics.purgeExpiredDeletes = async function () {
  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const result = await this.updateMany(
    { isDeleted: true, deletedBody: { $ne: null }, deletedAt: { $lt: cutoff } },
    { $set: { deletedBody: null } }
  );
  if (result.modifiedCount > 0) {
    console.log(`[DiscussionReply] Purged original text from ${result.modifiedCount} expired soft-deleted replies`);
  }
};

module.exports = mongoose.model('DiscussionReply', discussionReplySchema);
