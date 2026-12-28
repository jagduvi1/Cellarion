/**
 * The add-on every server has from the start (config/builtInAddOn).
 *
 * WHY THIS TEST EXISTS:
 * It never passes the form a member's add-on is checked by (services/addOnOps),
 * so its words, rights and addresses are held against the same limits here. Its
 * client id is in the app on people's phones, and which address a server answers
 * at is what keeps a dishonest server from collecting an answer meant for
 * another one.
 */
const { LIMITS, URL_MAX } = require('../models/AddOn');
const { REGISTRABLE_SCOPES } = require('./addOnRights');
const { isAddOnId, isAllowedRedirectUri } = require('../services/mcpOAuth');
const { nameProblem, hasHiddenCharacters } = require('../utils/addOnName');
const { DEJA_BU, versionOf, builtInAddOn, returnAddress } = require('./builtInAddOn');

const saved = process.env.FRONTEND_URL;
afterEach(() => {
  if (saved === undefined) delete process.env.FRONTEND_URL;
  else process.env.FRONTEND_URL = saved;
});

test('its client id is the one the app sends, and reads as an add-on\'s', () => {
  expect(DEJA_BU.clientId).toBe('addon_deja_bu');
  expect(isAddOnId(DEJA_BU.clientId)).toBe(true);
});

test('what it says would pass the form of a registered add-on, but for its two names, which nobody else can take', () => {
  for (const [field, { min, max }] of Object.entries(LIMITS)) {
    expect([field, DEJA_BU[field].length >= min && DEJA_BU[field].length <= max, hasHiddenCharacters(DEJA_BU[field])]).toEqual([field, true, false]);
  }
  for (const address of [DEJA_BU.website, DEJA_BU.privacyUrl]) {
    expect([new URL(address).protocol, address.length <= URL_MAX]).toEqual(['https:', true]);
  }
  expect([nameProblem(DEJA_BU.name), nameProblem(DEJA_BU.operator)]).toEqual(['reserved', 'reserved']);
  expect(DEJA_BU.rights.filter((right) => !REGISTRABLE_SCOPES.includes(right))).toEqual([]);
  // Whoever connects it gets all it does: nothing in it is optional.
  expect(DEJA_BU.needs).toEqual(DEJA_BU.rights);
});

test('found by its own id only', () => {
  expect(builtInAddOn(DEJA_BU.clientId)).toEqual({ ...DEJA_BU, version: expect.stringMatching(/^[0-9a-f]{32}$/) });
  for (const other of ['', undefined, 'deja_bu', 'addon_deja_bu ', 'ADDON_DEJA_BU', '__proto__']) expect(builtInAddOn(other)).toBeNull();
});

test('another word or another right is another version, so an approve page that is open meanwhile is read again', () => {
  const { version } = builtInAddOn(DEJA_BU.clientId);
  expect(versionOf({ ...DEJA_BU })).toBe(version);
  for (const change of [{ purpose: `${DEJA_BU.purpose} ` }, { cost: 'Not free' }, { rights: DEJA_BU.rights.slice(1) }]) {
    expect([change, versionOf({ ...DEJA_BU, ...change })]).not.toEqual([change, version]);
  }
});

test('only cellarion.app itself answers at the first address, every other server at the second', () => {
  const HOSTED = 'https://scan.cellarion.app/connected';
  const OWN = 'https://scan.cellarion.app/connected/own';
  const at = (address) => { process.env.FRONTEND_URL = address; return returnAddress(); };
  expect([at('https://cellarion.app'), at('https://cellarion.app/')]).toEqual([HOSTED, HOSTED]);
  for (const other of ['http://localhost', 'https://wine.example.com', 'http://cellarion.app', 'https://cellarion.app.example.com', 'https://staging.cellarion.app', '']) {
    expect([other, at(other)]).toEqual([other, OWN]);
  }
  // Not set: the address other code falls back to is cellarion.app's, and this server is not it.
  delete process.env.FRONTEND_URL;
  expect(returnAddress()).toBe(OWN);
  for (const address of [HOSTED, OWN]) expect(isAllowedRedirectUri(address)).toBe(true);
});
