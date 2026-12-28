const mongoose = require('mongoose');
const { producerSegment } = require('../utils/wineIdentity');

/**
 * A producer that has more than one name: it was renamed (Château de Santenay is Philippe le
 * Hardi now), or it is known by two. One row for each such producer; one with a single name
 * has none. The wines are stored under `name`, the one in use today, and carry the others in
 * WineDefinition.otherProducers.
 *
 * Shared data that a curator writes, each name with the page that says so
 * (services/producerNamesOps). Two estates that merely sound alike are never joined here:
 * everybody's next bottle of the one would land on the wine of the other.
 */
const otherNameSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  // 'former': it was called this before. 'also': both names are in use.
  kind: { type: String, enum: ['former', 'also'], required: true },
  // The last vintage with a former name on the label. Null when nobody knows.
  lastVintage: { type: Number, default: null },
  sourceUrl: { type: String, required: true },
  note: { type: String, default: null },
  // The wines that were stored under this name, so that taking it back can undo it.
  renamed: { type: [mongoose.Schema.Types.ObjectId], default: [] },
  connectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  connectedAt: { type: Date, default: Date.now },
}, { _id: false });

const producerNamesSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  country: { type: mongoose.Schema.Types.ObjectId, ref: 'Country', required: true },
  others: { type: [otherNameSchema], default: [] },
  // The comparison key of each name, for finding the row. It folds more than one estate
  // into one key, so what is found is compared name by name (utils/producerNames).
  segments: { type: [String], default: [] },
}, { timestamps: true });

producerNamesSchema.index({ segments: 1, country: 1 });

producerNamesSchema.pre('validate', function () {
  this.segments = [...new Set([this.name, ...this.others.map((other) => other.name)].map(producerSegment).filter(Boolean))];
});

module.exports = mongoose.model('ProducerNames', producerNamesSchema);
