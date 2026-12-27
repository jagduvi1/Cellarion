const mongoose = require('mongoose');

/**
 * Where something of the registry lies: one point on the map, and the source it comes
 * from. A region has one (models/Region); an appellation or a producer can carry the same.
 *
 * `ref` is the Wikidata item the point was checked against, for example "Q1216". Empty for
 * a point that was set by hand.
 */
const placeSchema = new mongoose.Schema({
  lat: { type: Number, required: true, min: -90, max: 90 },
  lng: { type: Number, required: true, min: -180, max: 180 },
  ref: { type: String, trim: true },
}, { _id: false });

module.exports = placeSchema;
