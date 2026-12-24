const mongoose = require('mongoose');
const { TASTER_STATES, LIMITS } = require('../config/tastings');

// A group of members who taste together again and again. It holds who is in it
// and who organises it, and nothing else: its evenings are the tastings that
// name it (models/Tasting `group`), and its history, its tables and the
// settings the next evening starts with are read from those
// (services/tastingGroupView, tastingGroupOps).
//
// Members only. A guest, or a taster on paper, is a person without an account
// whose name is deleted 30 days after an evening, so nothing here is about one.

const { ObjectId } = mongoose.Schema.Types;

const memberSchema = new mongoose.Schema({
  user: { type: ObjectId, ref: 'User', required: true },
  // Invited, joined by their own yes, or declined. The row of one who declined
  // stays for a while, so the organiser cannot ask again at once
  // (config/tastings GROUP_INVITE_RETENTION_DAYS).
  state: { type: String, enum: TASTER_STATES, default: 'invited' },
  invitedAt: { type: Date, default: null },
  // Who has been in it longest gets the group when its organiser's account goes.
  joinedAt: { type: Date, default: null },
  declinedAt: { type: Date, default: null },
});

const tastingGroupSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: LIMITS.groupName },
  // The organiser. They always have a row of their own that has joined.
  owner: { type: ObjectId, ref: 'User', required: true },
  members: {
    type: [memberSchema],
    default: [],
    validate: { validator: (v) => !v || v.length <= LIMITS.groupMembers, message: `A group holds at most ${LIMITS.groupMembers} members` },
  },
  // Who was a member and left, or was taken out, and when: the organiser is
  // not offered them again as somebody to invite (services/tastingGroupView).
  // Kept as long as a no is, and gone at once when they are invited again.
  former: {
    type: [new mongoose.Schema({ user: { type: ObjectId, ref: 'User', required: true }, leftAt: { type: Date, required: true } }, { _id: false })],
    default: [],
  },
  // The tastings started from the group on one day (config/tastings groupSendsPerDay).
  sends: {
    type: new mongoose.Schema({ day: { type: String, maxlength: 10 }, count: { type: Number, min: 0, default: 0 } }, { _id: false }),
    default: null,
  },
}, { timestamps: true });

tastingGroupSchema.index({ 'members.user': 1 });
tastingGroupSchema.index({ 'former.user': 1 });
tastingGroupSchema.index({ owner: 1 });

module.exports = mongoose.model('TastingGroup', tastingGroupSchema);
