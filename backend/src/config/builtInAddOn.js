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
  rights: Object.freeze(['wishlist_add', 'bottles_add', 'wine_match', 'wine_similar', 'wine_tell']),
  // All of them: whoever connects the app gets all it does.
  needs: Object.freeze(['wishlist_add', 'bottles_add', 'wine_match', 'wine_similar', 'wine_tell']),
});

// Its page in the list of add-ons (services/addOnDirectory), beside the facts above. It has
// no builder and nobody to ask for a check, so what others get from an admin is written here.
// The pictures are files of the app itself (frontend/public/add-on-pictures). They may not lie
// in a folder called add-ons: nginx would answer /add-ons with that folder, not with the page.
const DEJA_BU_PAGE = Object.freeze({
  slug: 'deja-bu',
  about: [
    'You stand in a shop with a bottle in your hand. Point your phone at the label, and Déjà Bu tells you whether you have the wine at home, how you rated it, whether it is on your wishlist and whether it is close to your taste.',
    'Put it on your wishlist or in your cellar with one tap. The label is read on your phone.',
    'We made this app to show what an add-on can be. It is open source: take the code and make your own app of it.',
  ].join('\n\n'),
  // What it says in the other languages the app speaks.
  texts: Object.freeze([
    {
      language: 'de',
      purpose: 'Einen Wein im Laden nachschlagen: Habe ich ihn, wie ist er bewertet, liegt er nah an meinem Geschmack?',
      about: [
        'Du stehst im Laden und hast eine Flasche in der Hand. Richte dein Handy auf das Etikett, und Déjà Bu sagt dir, ob du den Wein zu Hause hast, wie du ihn bewertet hast, ob er auf deiner Wunschliste steht und ob er nah an deinem Geschmack liegt.',
        'Einmal tippen, und er ist auf deiner Wunschliste oder in deinem Keller. Das Etikett wird direkt auf deinem Handy gelesen.',
        'Wir haben diese App gemacht, um zu zeigen, was ein Add-on sein kann. Ihr Code ist offen: Nimm ihn und mach deine eigene App daraus.',
      ].join('\n\n'),
    },
    {
      language: 'fr',
      purpose: 'Vérifiez un vin en magasin : est-ce que je l\'ai, quelle note a-t-il, est-il proche de mes goûts ?',
      about: [
        'Vous êtes au magasin, une bouteille à la main. Pointez votre téléphone vers l\'étiquette, et Déjà Bu vous dit si vous avez ce vin chez vous, quelle note vous lui avez donnée, s\'il est dans votre liste d\'envies et s\'il est proche de vos goûts.',
        'Un seul geste, et il est dans votre liste d\'envies ou dans votre cave. L\'étiquette est lue sur votre téléphone.',
        'Nous avons créé cette application pour montrer ce que peut être un module complémentaire. Son code est ouvert : prenez-le et faites-en votre propre application.',
      ].join('\n\n'),
    },
  ].map(Object.freeze)),
  languages: Object.freeze(['en', 'de', 'fr']),
  platforms: Object.freeze(['android']),
  isFree: true,
  getUrl: 'https://play.google.com/store/apps/details?id=app.cellarion.scan',
  logoUrl: '/add-on-pictures/deja-bu/logo.webp',
  pictures: Object.freeze(['yes', 'camera', 'which', 'no'].map((name) => `/add-on-pictures/deja-bu/${name}.webp`)),
  checkedAt: '2026-12-25T00:00:00.000Z',
});

// No other add-on gets one of these as its address (services/addOnCheck): ours, and the
// pages of the app that lie beside the add-ons.
const RESERVED_SLUGS = Object.freeze([DEJA_BU_PAGE.slug, 'connect', 'build', 'directory']);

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

module.exports = { DEJA_BU, DEJA_BU_PAGE, RESERVED_SLUGS, versionOf, builtInAddOn, returnAddress };
