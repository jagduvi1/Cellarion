const mongoose = require('mongoose');
const { LIMITS } = require('../utils/lightFrames');

// A light controller: a small device on the owner's network (an ESP32 with
// LED strips behind the bottles, or any client that speaks the same protocol)
// that shows light in one cellar. It belongs to one user and is placed in one
// cellar.
//
// Identity: the controller's lights-scoped ApiToken (1:1), the way a climate
// device has its climate token (models/ClimateDevice). The token is minted
// with the controller and ends with it (services/lightControllerOps).
//
// firmware, outputs, budgetMa and lastRssi are what the device says about
// itself in its status report, lastSeenAt when Cellarion last heard from it
// (routes/lightsDevice.js). No person types them in: how long a strip is and
// how much current it may draw are facts of the physical build, so the device
// is their one source and Cellarion only keeps the last report to show it.

const MAX_CONTROLLERS_PER_USER = Math.max(1, parseInt(process.env.LIGHTS_MAX_CONTROLLERS_PER_USER, 10) || 5);
// One controller drives at most this many strips, and this many LEDs on all
// of them together. Both are limits of the lights protocol (utils/lightFrames),
// not of one board.
const MAX_OUTPUTS = LIMITS.outputs;
const MAX_LEDS = LIMITS.leds;
// rgb: three colours for each LED; rgbw: a white LED beside them.
const OUTPUT_KINDS = ['rgb', 'rgbw'];
const NAME_MAX = 100;
const FIRMWARE_MAX = 100;
const MAX_BUDGET_MA = 100000;

const outputSchema = new mongoose.Schema({
  leds: { type: Number, required: true, min: 1, max: MAX_LEDS },
  kind: { type: String, enum: OUTPUT_KINDS, default: 'rgb' },
}, { _id: false });

const lightControllerSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  // The cellar it lights. Nullable: a controller can be added before it is
  // placed, and is detached when its owner loses the cellar.
  cellar: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Cellar',
    default: null,
    index: true,
  },
  name: {
    type: String,
    required: [true, 'Controller name is required'],
    trim: true,
    maxlength: [NAME_MAX, 'Controller name too long'],
  },
  // The lights-scoped ApiToken this controller authenticates with (1:1).
  token: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'ApiToken',
    required: true,
    unique: true,
  },
  firmware: { type: String, trim: true, maxlength: FIRMWARE_MAX, default: '' },
  outputs: {
    type: [outputSchema],
    default: [],
    validate: [
      { validator: (list) => list.length <= MAX_OUTPUTS, message: `A controller has at most ${MAX_OUTPUTS} outputs` },
      {
        validator: (list) => list.reduce((sum, o) => sum + (o.leds || 0), 0) <= MAX_LEDS,
        message: `A controller has at most ${MAX_LEDS} LEDs on all outputs together`,
      },
    ],
  },
  // The most current the device lets its strips draw, in mA.
  budgetMa: { type: Number, min: 0, max: MAX_BUDGET_MA, default: null },
  lastRssi: { type: Number, default: null },
  lastSeenAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
});

module.exports = mongoose.model('LightController', lightControllerSchema);
module.exports.MAX_CONTROLLERS_PER_USER = MAX_CONTROLLERS_PER_USER;
module.exports.MAX_OUTPUTS = MAX_OUTPUTS;
module.exports.MAX_LEDS = MAX_LEDS;
module.exports.OUTPUT_KINDS = OUTPUT_KINDS;
module.exports.NAME_MAX = NAME_MAX;
module.exports.FIRMWARE_MAX = FIRMWARE_MAX;
module.exports.MAX_BUDGET_MA = MAX_BUDGET_MA;
