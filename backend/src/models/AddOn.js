const mongoose = require('mongoose');

/**
 * AddOn — an add-on a member registered: whose it is, and what it says about
 * itself. Members read all of it on the approve screen (services/
 * addOnConnections), except the contact address, which is for Cellarion only.
 *
 * Its rights, its return addresses and where it runs are not here. They live
 * on its one OAuthClient row (`clientId`), because that row is what the consent
 * flow and every request are judged by, and a second copy could differ.
 *
 * services/addOnOps writes the rows and holds every rule a field has to pass;
 * the limits below are read there. The name's key is unique across all
 * accounts, so the index decides who has a name (utils/addOnName).
 *
 * Personal data of the owner: exported and erased with the account
 * (services/userData/credentialsAndUsage).
 */
const MAX_PER_OWNER = 5;
const LIMITS = Object.freeze({
  name: Object.freeze({ min: 2, max: 60 }),
  purpose: Object.freeze({ min: 10, max: 200 }),
  operator: Object.freeze({ min: 2, max: 80 }),
  cost: Object.freeze({ min: 1, max: 120 }),
});
const URL_MAX = 300;

const text = ({ min, max }) => ({ type: String, required: true, trim: true, minlength: min, maxlength: max });

const addOnSchema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true, immutable: true },
  name: text(LIMITS.name),
  // nameKey(name): equal for two names that look the same.
  nameKey: { type: String, required: true, unique: true },
  // One sentence on what it adds.
  purpose: text(LIMITS.purpose),
  // Who runs it: a person or a company.
  operator: text(LIMITS.operator),
  website: { type: String, required: true, maxlength: URL_MAX },
  privacyUrl: { type: String, required: true, maxlength: URL_MAX },
  contactEmail: { type: String, required: true, maxlength: 254 },
  // What it costs, in the builder's own words: "Free" is an answer. Cellarion
  // handles no payment.
  cost: text(LIMITS.cost),
  // The public id of its OAuthClient row.
  clientId: { type: String, required: true, unique: true, immutable: true },
  // The add-on rules the builder accepted (config/legal), and when.
  rulesVersion: { type: String, required: true },
  rulesAcceptedAt: { type: Date, required: true },
}, { timestamps: true });

module.exports = mongoose.model('AddOn', addOnSchema);
module.exports.MAX_PER_OWNER = MAX_PER_OWNER;
module.exports.LIMITS = LIMITS;
module.exports.URL_MAX = URL_MAX;
