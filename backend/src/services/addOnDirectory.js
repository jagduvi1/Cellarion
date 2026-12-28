/**
 * The add-ons everybody can look through, at /add-ons. REST: GET
 * /api/add-ons/directory and /directory/:slug (routes/addOns.js), for anybody, signed in
 * or not. There is no MCP twin.
 *
 * Only add-ons an admin said yes to are here (services/addOnChecked), each with the copy
 * of its page that was read. One that was stopped, or has become another one since, is not
 * here. The order is the alphabet, ours among the others, and after it those that are
 * coming soon: nobody can pay for a place.
 */
const AddOn = require('../models/AddOn');
const OAuthClient = require('../models/OAuthClient');
const { ADDON_BASE_SCOPE, API_AUDIENCE } = require('../config/addOnRights');
const { DEJA_BU, DEJA_BU_PAGE } = require('../config/builtInAddOn');
const { errorBody } = require('../config/errorCodes');
const { isShown } = require('./addOnChecked');
const { urlOf } = require('./addOnPictures');

/** The one sentence in the languages it was translated to: the page picks the reader's own. */
const purposesOf = (page) => (page?.texts || []).map(({ language, purpose }) => ({ language, purpose }));

/** One add-on in the list. `clientId` lets a member's own list say that it is connected. */
const cardOf = (entry) => ({
  slug: entry.slug,
  clientId: entry.clientId,
  name: entry.name,
  operator: entry.operator,
  purpose: entry.purpose,
  texts: purposesOf(entry),
  platforms: entry.platforms || [],
  isFree: !!entry.isFree,
  cost: entry.cost,
  logoUrl: entry.logoUrl,
  // One that is coming soon has no mark: nobody has tried it.
  comingSoon: !!entry.comingSoon,
  checkedAt: entry.comingSoon ? null : entry.checkedAt,
});

const pageOf = (entry) => ({
  ...cardOf(entry),
  about: entry.about,
  texts: (entry.texts || []).map(({ language, purpose, about }) => ({ language, purpose, about })),
  languages: entry.languages || [],
  // Our own app: the page says of the others that we have not read their code.
  ...(entry.clientId === DEJA_BU.clientId ? { builtIn: true } : {}),
  website: entry.website,
  privacyUrl: entry.privacyUrl,
  getUrl: entry.comingSoon ? null : entry.getUrl,
  pictures: entry.pictures,
  // What it can ask for. The member ticks each when they connect it.
  rights: [ADDON_BASE_SCOPE, ...entry.rights.filter((right) => right !== ADDON_BASE_SCOPE)],
  needs: entry.rights.filter((right) => !!entry.needs?.includes(right)),
});

const ofBuilder = (addOn, client) => ({
  ...addOn.shown,
  clientId: addOn.clientId,
  logoUrl: urlOf(addOn.shown.logo),
  pictures: (addOn.shown.pictures || []).map(urlOf),
  checkedAt: addOn.check.checkedAt,
  rights: client.scopes || [],
  needs: addOn.needs || [],
});

/** Every add-on that is shown, from the rows that match. */
async function entries(filter = {}) {
  const [addOns, own] = await Promise.all([
    AddOn.find({ 'shown.slug': { $type: 'string' }, ...filter }).lean(),
    OAuthClient.findOne({ clientId: DEJA_BU.clientId }).select('stopped').lean(),
  ]);
  const clients = await OAuthClient.find({ clientId: { $in: addOns.map((a) => a.clientId) }, audience: API_AUDIENCE })
    .select('clientId scopes redirectUris stopped').lean();
  const clientOf = new Map(clients.map((client) => [client.clientId, client]));
  const theirs = addOns
    .map((addOn) => ({ addOn, client: clientOf.get(addOn.clientId) }))
    .filter(({ addOn, client }) => client && !client.stopped && isShown(addOn, client))
    .map(({ addOn, client }) => ofBuilder(addOn, client));
  const isOurs = own && !own.stopped && (!filter['shown.slug'] || filter['shown.slug'] === DEJA_BU_PAGE.slug);
  return isOurs ? [...theirs, { ...DEJA_BU, ...DEJA_BU_PAGE }] : theirs;
}

/** GET /api/add-ons/directory. Returns { addOns }. */
async function listDirectory() {
  const byName = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
  const cards = (await entries()).map(cardOf);
  return { addOns: cards.sort((a, b) => a.comingSoon - b.comingSoon || byName.compare(a.name, b.name)) };
}

/** GET /api/add-ons/directory/:slug. Returns { addOn } or a 404. */
async function directoryPage(slug) {
  const [entry] = typeof slug === 'string' ? await entries({ 'shown.slug': slug }) : [];
  if (entry) return { addOn: pageOf(entry) };
  const { error, ...rest } = errorBody('addon_not_found');
  return { error: { status: 404, message: error, ...rest } };
}

module.exports = { listDirectory, directoryPage, purposesOf };
