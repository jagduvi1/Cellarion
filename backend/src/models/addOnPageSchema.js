const mongoose = require('mongoose');
const { PLATFORMS } = require('../config/addOnPlatforms');

/**
 * The three parts of an AddOn row (models/AddOn) that belong to its page on Cellarion:
 *
 *   page  — what the builder writes and changes whenever they like. Only they and an
 *           admin see it.
 *   check — whether Cellarion has checked the add-on, and what exactly was checked
 *           (services/addOnChecked says what that means).
 *   shown — what everybody sees in the list of add-ons: a copy made at the moment an
 *           admin said yes, so that nothing is public that nobody has read.
 *
 * services/addOnPage writes the first, services/addOnCheck the other two. A picture is
 * a file name in the folder of services/addOnPictures.
 */
const PAGE_LIMITS = Object.freeze({
  about: Object.freeze({ min: 40, max: 2000 }),
  pictures: 4,
  // The largest file a builder can send for one.
  pictureMb: 5,
  address: 300,
});

const part = (fields) => new mongoose.Schema(fields, { _id: false });
const list = (type, extra = {}) => ({ type: [{ type, ...extra }], default: undefined });

const PAGE = {
  about: { type: String, maxlength: PAGE_LIMITS.about.max },
  platforms: list(String, { enum: PLATFORMS }),
  // Whether it costs nothing. What it costs otherwise is `cost`, in the builder's words.
  isFree: Boolean,
  // Where a member gets it or starts to use it: a page in an app shop, or its own site.
  getUrl: { type: String, maxlength: PAGE_LIMITS.address },
  logo: String,
  pictures: list(String),
};

const pageSchema = part(PAGE);

const checkSchema = part({
  // Set while the builder waits for an answer.
  askedAt: Date,
  // When the admins were last told that it waits. Gone with every answer of theirs.
  toldAt: Date,
  // When Cellarion last said yes, and to what.
  checkedAt: Date,
  facts: part({
    name: String, operator: String, website: String, privacyUrl: String, rights: list(String), redirectUris: list(String),
  }),
  // The last no, until the builder asks again: for the page, or because the mark was taken back.
  refused: part({ at: Date, reason: { type: String, maxlength: 300 } }),
});

const shownSchema = part({
  ...PAGE,
  // Its address: /add-ons/<slug>. Unique (models/AddOn).
  slug: { type: String, required: true },
  name: String,
  purpose: String,
  operator: String,
  website: String,
  privacyUrl: String,
  cost: String,
});

module.exports = { PAGE_LIMITS, pageSchema, checkSchema, shownSchema };
