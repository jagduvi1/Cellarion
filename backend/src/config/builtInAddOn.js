/**
 * Déjà Bu, the add-on every server has from the start: our own app for a phone.
 * It carries the client id below, the same on every server, so nobody has to
 * register it before a member can connect it.
 *
 * What it says about itself is here and in no AddOn row, because such a row is
 * what a member registered: it has an owner, who can change and remove it. So
 * there is none: it is in no builder's list, and no editing route, export or
 * erasure of a member's add-ons reaches it. What requests are judged by is its
 * OAuthClient row, as for every add-on; services/builtInAddOn writes that at each
 * start.
 *
 * It is subject to the flag `addOns` like every other add-on.
 */
const crypto = require('crypto');
const { isHostedCellarion } = require('./hostedInstance');

const DEJA_BU = Object.freeze({
  // Never changed: the app that is installed on phones sends it, and members' keys are bound to it.
  clientId: 'addon_deja_bu',
  name: 'Déjà Bu',
  purpose: 'Look up a wine in the shop: do I have it, how is it rated, is it close to my taste?',
  operator: 'Cellarion',
  website: 'https://scan.cellarion.app',
  privacyUrl: 'https://scan.cellarion.app/privacy',
  cost: 'Free',
  rights: Object.freeze(['wishlist_add', 'bottles_add', 'wine_match', 'wine_tell']),
});

// What `updatedAt` is for a registered add-on: another one as soon as a word or a
// right above is another, so an approve page that was open meanwhile is read again
// (services/addOnConnections consentRecord).
const versionOf = (facts) => crypto.createHash('sha256').update(JSON.stringify(facts)).digest('hex').slice(0, 32);
const VERSION = versionOf(DEJA_BU);

/** What the built-in add-on with this client id says about itself, with its `version`; null for every other id. */
const builtInAddOn = (clientId) => (clientId === DEJA_BU.clientId ? { ...DEJA_BU, version: VERSION } : null);

/**
 * The one address the app is answered at. Both are the app's own; which one
 * depends on the server, and each server knows only its own. With one for all, a
 * dishonest server a member typed into the app could send their browser on to the
 * real page at cellarion.app and be handed the answer for it. This way
 * cellarion.app refuses the address the app gives to other servers, and an answer
 * that comes to the other one does not count in the app.
 */
const returnAddress = () => (isHostedCellarion() ? 'https://scan.cellarion.app/connected' : 'https://scan.cellarion.app/connected/own');

module.exports = { DEJA_BU, versionOf, builtInAddOn, returnAddress };
