const mongoose = require('mongoose');
const { LIMITS } = require('../utils/lightFrames');
const { LEDS_PER_PLACE, MAX_NUDGE, MAX_SIZE_NUDGE } = require('../utils/lightMapping');

// A light map: which LEDs of a light controller sit behind which place of a
// rack (docs/cellar-lights.md, "Setting up a rack"). One map for each rack,
// lit by one controller. The sums are utils/lightMapping; who may read and
// change a map is services/lightMapOps.
//
// `places` is STORED, never worked out again when the map is used: a later
// change in the rack geometry code must never move someone's lights. The
// set-up fills it from the rack's numbering (utils/rackLightRows) when the
// map is saved.
//
// `shape` is the rack as it was then. A rack that was resized, changed type or
// renumbered since no longer matches it (rackLightRows.sameShape), and the
// map is not used for light until it is saved again.
//
// `user` is who made the map: the controller's owner, the only one who may
// change it. `cellar` is the rack's cellar, kept here so the map goes with the
// cellar's purge.

const MAX_RUNS = 400;
const MAX_ENTRIES = 400;

const shapeSchema = new mongoose.Schema({
  type: { type: String, required: true },
  rows: { type: Number, required: true },
  cols: { type: Number, required: true },
  isModular: { type: Boolean, default: false },
  renumberedAt: { type: Date, default: null },
  // The parts of typeConfig that decide the numbering, as one string
  // (rackLightRows.numberingConfig).
  config: { type: String, default: '' },
}, { _id: false });

const runSchema = new mongoose.Schema({
  output: { type: Number, required: true, min: 0, max: LIMITS.outputs - 1 },
  ledFirst: { type: Number, required: true, min: 0, max: LIMITS.leds - 1 },
  ledLast: { type: Number, required: true, min: 0, max: LIMITS.leds - 1 },
  // One entry for each stretch of LEDs, in order along the run; an entry
  // lists the places that share it, the first in front.
  places: {
    type: [[Number]],
    required: true,
    validate: { validator: (list) => list.length >= 1 && list.length <= MAX_ENTRIES, message: `A run holds 1 to ${MAX_ENTRIES} entries` },
  },
  // This run lies between another run's places on the same output (the top
  // layer of a double-height row), so the two may light neighbouring LEDs.
  shares: { type: Boolean, default: undefined },
}, { _id: false });

const nudgeSchema = new mongoose.Schema({
  place: { type: Number, required: true, min: 1 },
  by: { type: Number, required: true, min: -MAX_NUDGE, max: MAX_NUDGE },
  // LEDs more (or fewer) than the map's ledsPerPlace light behind this place.
  size: { type: Number, min: -MAX_SIZE_NUDGE, max: MAX_SIZE_NUDGE, default: undefined },
}, { _id: false });

const rackLightMapSchema = new mongoose.Schema({
  rack: { type: mongoose.Schema.Types.ObjectId, ref: 'Rack', required: true, unique: true },
  cellar: { type: mongoose.Schema.Types.ObjectId, ref: 'Cellar', required: true, index: true },
  controller: { type: mongoose.Schema.Types.ObjectId, ref: 'LightController', required: true, index: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  shape: { type: shapeSchema, required: true },
  runs: {
    type: [runSchema],
    validate: { validator: (list) => list.length >= 1 && list.length <= MAX_RUNS, message: `A light map holds 1 to ${MAX_RUNS} runs` },
  },
  // LEDs lit behind one place: 1 to 4; null lights the whole cell of the place
  // (utils/lightMapping).
  ledsPerPlace: { type: Number, enum: [...LEDS_PER_PLACE, null], default: null },
  nudges: { type: [nudgeSchema], default: [] },
}, { timestamps: true });

module.exports = mongoose.model('RackLightMap', rackLightMapSchema);
