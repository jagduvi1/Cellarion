/**
 * What an add-on is told about the member it acts for: who they are, and the
 * cellars they can add to. REST only, with an add-on's key: GET /api/add-ons/me
 * and GET /api/add-ons/cellars (routes/addOns); findEditableCellar is also the
 * cellar check of an add-on's POST /api/bottles (services/apiBottleAdd). The
 * answers name every field they send.
 */
const crypto = require('crypto');
const Cellar = require('../models/Cellar');
const OAuthClient = require('../models/OAuthClient');
const User = require('../models/User');
const { API_AUDIENCE } = require('../config/addOnRights');
const { addOnCellars, getCellarRole } = require('../utils/cellarAccess');

const MEMBER_ID_LENGTH = 32;

/**
 * The id one add-on knows one member by: always the same for the two of them,
 * and not the account's id, which is the key to everything else here and could
 * never be taken back once an add-on has stored it. It hides nothing by itself:
 * the user name stands beside it.
 */
async function memberIdFor(userId, clientId) {
  const { memberIdSalt } = await OAuthClient.findOne({ clientId, audience: API_AUDIENCE }).select('memberIdSalt').lean();
  return crypto.createHmac('sha256', memberIdSalt).update(String(userId)).digest('hex').slice(0, MEMBER_ID_LENGTH);
}

// What the app itself falls back to when the member has chosen nothing.
const preference = (user, name) => user.preferences?.[name] || User.schema.path(`preferences.${name}`).options.default;

/**
 * Who the add-on acts for, and the rights that count now.
 * REST: GET /api/add-ons/me. Returns { id, sub, clientId, username, language, currency,
 * ratingScale, rights }. `sub` is the id once more, under the name a sign-in library looks
 * for (services/idToken). `clientId` is the add-on's own, for one whose server is handed a
 * key: it tells the key from another add-on's.
 */
async function describeMember(userId, { clientId, rights }) {
  const [id, user] = await Promise.all([
    memberIdFor(userId, clientId),
    User.findById(userId).select('username preferences').lean(),
  ]);
  return {
    id,
    sub: id,
    clientId,
    username: user.username,
    language: preference(user, 'language'),
    currency: preference(user, 'currency'),
    ratingScale: preference(user, 'ratingScale'),
    rights,
  };
}

/**
 * The cellars an add-on can add to: those the member owns or may edit
 * (utils/cellarAccess addOnCellars), in the order GET /api/cellars lists
 * them. REST: GET /api/add-ons/cellars. Returns { cellars: [{ _id, name, userRole }] }.
 * userRole, 'owner' or 'editor', tells the member's own "Home" from one that is
 * shared with them. Whose that one is, an add-on is not told.
 */
async function listEditableCellars(userId) {
  const cellars = await Cellar.find(addOnCellars(userId)).sort({ createdAt: -1 }).select('name user members').lean();
  return { cellars: cellars.map((cellar) => ({ _id: cellar._id, name: cellar.name, userRole: getCellarRole(cellar, userId) })) };
}

/** One of those cellars, or null: for one the member may only view, a stranger's, a deleted one and an unknown id alike. */
const findEditableCellar = (userId, cellarId) => Cellar.findOne({ _id: cellarId, ...addOnCellars(userId) });

module.exports = { describeMember, listEditableCellars, findEditableCellar };
