const mongoose = require('mongoose');

/**
 * What a member agreed to when they allowed an add-on, as it stood on the
 * approve screen: the add-on's own words about itself and the rights they
 * ticked. `consent` on models/OAuthAuthCode, copied to models/ApiToken when the
 * code is exchanged; absent on every row that is not an add-on's.
 *
 * It is a receipt, and the one lasting place for it: the builder can edit or
 * remove the add-on, and audit rows expire. So nothing narrows `rights` when a
 * right is taken away later; what the key may do is `scopes`.
 *
 * Nothing is required and no value is checked here. The facts come from the
 * server's own rows or, for our own app, from the code (config/builtInAddOn), and
 * the rights are the ones the member ticked, checked by /approve
 * (routes/mcpOAuth.js). And a key is validated again as a whole when it is ended:
 * a right that no longer exists must not keep a member from ending it.
 */
module.exports = new mongoose.Schema({
  at: Date,
  rights: [String],
  name: String,
  // Who runs it: a person or a company.
  operator: String,
  website: String,
  privacyUrl: String,
  // What it said it costs, in the builder's words.
  cost: String,
  // Whether Cellarion had checked the add-on by then.
  checked: Boolean,
}, { _id: false });
