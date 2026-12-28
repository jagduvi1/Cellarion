/**
 * What the key of an add-on is for, and the rights it may carry.
 *
 * An add-on is another app a member connects on the consent screen. Its OAuth
 * client row carries API_AUDIENCE (models/OAuthClient), and so does every key
 * issued to it (models/ApiToken). Nothing here applies to a client or a key
 * without that mark.
 *
 * The rights:
 *   identity     — who the add-on acts for: user name, language, currency and
 *                  rating scale. Every add-on has it. No email address, nothing
 *                  from a cellar.
 *   wishlist_add — put a wine on the member's wishlist. Not read, change or
 *                  remove what is on it, nor say that a wine was there already.
 *   bottles_add  — add a bottle to a cellar the member picks, and see the names
 *                  of their cellars to offer that choice. Not read, move, edit
 *                  or drink a bottle.
 *   wine_match   — ask about wines the add-on names, one or a list of them (a
 *                  restaurant's): how many bottles of each the member has, how it
 *                  is rated, how well it fits their taste, whether it is on their
 *                  wishlist. Not list their wines or their wishes.
 *   wine_similar — with wine_match, up to three wines in the member's cellars that are most
 *                  like the asked one, with their bottles and ratings. A right of its own,
 *                  because it names wines nobody asked about: an add-on that asks about
 *                  many can get to know much of a cellar. Alone it opens nothing.
 *   wine_tell    — tell Cellarion about a wine it does not know, with a photo of
 *                  the label if there is one. Not part of wine_match, because
 *                  something is sent and kept. Not add the wine to anything of
 *                  the member's.
 *   taste_read   — a summary of what the member chooses: which types, countries,
 *                  regions, grapes and producers, and how they rate them. It
 *                  counts wines and names none.
 *   cellar_read  — read the member's cellars, racks and bottles: which wines, where
 *                  they lie, what was drunk. Not the scope `read`: that one also
 *                  opens /api/mcp, the notifications, the event stream and the
 *                  drink-window years, and an add-on gets none of them.
 *   cellar_details — with cellar_read, what the member wrote about each bottle and
 *                  paid for it: prices, when and where they bought it, ratings, notes and
 *                  their own data fields. A
 *                  right of its own, so that a member can show their wines and keep
 *                  the rest. Alone it opens nothing.
 *   wishlist_read — read the member's wishlist, with their notes and shop links.
 *   bottles_drink — mark one bottle that is in the cellar as drunk, with the rating and
 *                  the note the member gives it in the add-on. The member can bring the
 *                  bottle back for two days (services/bottleOps restoreBottle), and few
 *                  can be marked in a day.
 *   bottles_change — change what stands on a bottle, and move it to another place, rack or
 *                  cellar (services/addOnChange). The cellar's log has each change with
 *                  what was there before. Not delete a bottle, push another one out of its
 *                  place or hand one over to somebody else.
 *
 * The cellars behind bottles_add, bottles_drink, bottles_change, wine_match, wine_similar
 * and taste_read are those the member owns or may edit (utils/cellarAccess addOnCellars),
 * never one they may only view. The
 * two cellar rights read every cellar the member can see (addOnReadableCellars). The
 * wishlist is only the member's own.
 *
 * Rules for all of them, and for any right added here:
 *  - none deletes anything, or touches the cellars, the racks and who shares them:
 *    a wrong change can be put right, and a cellar that is gone cannot;
 *  - a call opened by one never runs a paid AI model (a label scan, a chat); an
 *    embedding call is allowed;
 *  - its answer never holds drink-window years;
 *  - a key that carries them never reaches /api/mcp (audienceRefusal in
 *    middleware/apiTokenAuth) and never carries read, consume or write (the
 *    validator on `scopes` in models/ApiToken).
 *
 * The calls each one opens are its rules in middleware/apiTokenAuth. A right
 * without a rule there opens nothing: `cellar_details` has none, and only adds to
 * what cellar_read answers (services/addOnReads), and `wine_similar` to what wine_match
 * does (services/wineCheck).
 *
 * REGISTRABLE_SCOPES is what a builder can ask for beside `identity` when they
 * register an add-on (services/addOnOps), in the order a member reads them: the
 * narrow ones first.
 *
 * The names: no ':' and no '.', because the labels in Settings are i18next
 * keys built from them and i18next splits a key on both. A name stored on a
 * key or on an add-on's client row (`scopes` in models/OAuthClient) cannot be
 * renamed or removed without migrating both collections: saving either row,
 * as revoking a key does, validates its scopes again.
 *
 * The list is kept apart from MCP_PERSONAL_SCOPES (config/constants) on
 * purpose: that one is advertised to and granted to AI clients.
 */
const API_AUDIENCE = 'api';
const ADDON_BASE_SCOPE = 'identity';
const REGISTRABLE_SCOPES = Object.freeze(['wishlist_add', 'bottles_add', 'wine_match', 'wine_similar', 'wine_tell', 'taste_read', 'wishlist_read', 'cellar_read', 'cellar_details', 'bottles_drink', 'bottles_change']);
const ADDON_SCOPES = Object.freeze([ADDON_BASE_SCOPE, ...REGISTRABLE_SCOPES]);

// How many connections there may be (services/addOnConnections counts them), and
// how much one of them can do in a day.
const ADDON_LIMITS = Object.freeze({
  // Members of an add-on that Cellarion has not checked (services/addOnChecked).
  membersUnchecked: 25,
  // A member counts among them for this many days after a key of theirs was
  // last issued or refreshed, also when the connection has ended.
  memberIdleDays: 30,
  // Add-ons one member can have connected.
  connectionsPerMember: 20,
  // Keys one member can hold for one add-on: a phone, a tablet, a reinstall.
  keysPerConnection: 5,
  // Requests an add-on can make for all its members together in 15 minutes
  // (services/addOnTraffic). For one member it has the allowance of any other caller
  // (config/rateLimits api and write).
  requestsPerWindow: 6000,
  // One that runs on its members' own phones and computers:
  requestsPerWindowOnDevices: 60000,
  // What one add-on can do for one member in a UTC day (services/addOnUsage).
  // Wines asked about, each of a list counts. Three long wine lists of a restaurant:
  checksPerDay: 500,
  // Wines in one list (services/wineCheck):
  winesPerList: 50,
  // Bottles, wishes and wines that are told, together, one that is answered with candidates too:
  addsPerDay: 100,
  // Bottles marked as drunk: an evening with friends, and not a cellar:
  drinksPerDay: 20,
  // Changes and moves of bottles: sorting a large rack once:
  changesPerDay: 300,
  // Registry wines created by those adds. The member's own allowance
  // (services/apiNewWines) holds as well; the smaller one counts.
  newWinesPerDay: 20,
  // Times one add-on can read the cellar, the wishlist or the taste of one member in
  // 10 minutes, together (routes/addOns):
  readsPerWindow: 60,
  // The most wishes in one answer, the newest first (services/addOnReads):
  wishesRead: 1000,
  // Wines a member has told Cellarion about that still wait for a curator, by all
  // their add-ons together (services/apiWineTell). Telling costs one tap, and each
  // wine is work for a person.
  toldWaiting: 30,
  // Of those, by one add-on:
  toldWaitingPerAddOn: 20,
});

module.exports = { API_AUDIENCE, ADDON_BASE_SCOPE, ADDON_SCOPES, REGISTRABLE_SCOPES, ADDON_LIMITS };
