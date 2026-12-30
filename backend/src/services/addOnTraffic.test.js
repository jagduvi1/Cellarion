/**
 * services/addOnTraffic — whose requests are counted together.
 *
 * WHY THIS TEST EXISTS:
 * The limiters run before anybody is signed in, so what a request says of itself may
 * not decide how it is counted: a made-up key for each request would be a fresh
 * allowance for each. Only a key that was found good counts for its member. That the
 * whole app counts this way is routes/addOnLimits.mongo.test.js.
 */
const http = require('http');
const express = require('express');
const rateLimit = require('express-rate-limit');
const ApiToken = require('../models/ApiToken');
const { ADDON_LIMITS } = require('../config/addOnRights');
const { DEJA_BU } = require('../config/builtInAddOn');
const featureFlags = require('../config/featureFlags');
const { rememberKey, rememberEnded, trafficKey, totalPerAddOn } = require('./addOnTraffic');

const ADDRESS = '203.0.113.7';
const asking = (credential, originalUrl = '/api/add-ons/me') => ({ ip: ADDRESS, originalUrl, headers: credential ? { authorization: `Bearer ${credential}` } : {} });
/** A key of an add-on for a member, found good. */
const ON_A_SERVER = { tokenEndpointAuthMethod: 'client_secret_basic' };
const ON_A_PHONE = { tokenEndpointAuthMethod: 'none' };
const good = (member, clientId = 'addon_1', expiresAt = new Date(Date.now() + 3600000), client = ON_A_SERVER) => {
  const raw = ApiToken.generateToken();
  rememberKey({ tokenHash: ApiToken.hashToken(raw), oauthClientId: clientId, user: member, expiresAt }, client);
  return raw;
};

beforeEach(() => featureFlags.set({ addOns: { state: 'everyone' } }));
afterAll(() => featureFlags.set({}));

test('while add-ons are closed to members, a key of one counts like any other request', () => {
  const key = good('dave');
  for (const state of ['off', 'superadmin']) {
    featureFlags.set({ addOns: { state } });
    expect(trafficKey(asking(key))).toBe(ADDRESS);
  }
});

test('a good key counts for its add-on and member, whatever the address and however many keys they have', () => {
  const [one, other] = [good('dave'), good('dave')];
  expect(trafficKey(asking(one))).toBe('addon:addon_1:dave');
  expect(trafficKey(asking(other))).toBe(trafficKey(asking(one)));
  expect(trafficKey(asking(good('carol')))).not.toBe(trafficKey(asking(one)));
  expect(trafficKey(asking(good('dave', 'addon_2')))).not.toBe(trafficKey(asking(one)));
});

test('anything else counts by its address: no key, a made-up one, a session', () => {
  for (const credential of [null, ApiToken.generateToken(), 'eyJhbGciOiJIUzI1NiJ9.e30.x']) {
    expect(trafficKey(asking(credential))).toBe(ADDRESS);
  }
});

// Counted by its address, one member who goes on asking with such a key would use up
// what everybody who comes from the add-on's server shares.
test('a key that has run out goes on counting for its member, and no longer against the total of its add-on', () => {
  const [live, over] = [good('dave'), good('dave', 'addon_1', new Date(Date.now() - 1))];
  expect(trafficKey(asking(over))).toBe('addon:addon_1:dave');
  expect([live, over].map((key) => totalPerAddOn.skip(asking(key)))).toEqual([false, true]);
});

test('a key that is first met after it has run out counts for its member from then on', () => {
  const [raw, known] = [ApiToken.generateToken(), good('carol')];
  expect(trafficKey(asking(raw))).toBe(ADDRESS);
  rememberEnded({ tokenHash: ApiToken.hashToken(raw), oauthClientId: 'addon_1', user: 'dave', expiresAt: new Date(Date.now() - 60000) });
  expect(trafficKey(asking(raw))).toBe('addon:addon_1:dave');
  expect(totalPerAddOn.skip(asking(raw))).toBe(true);
  // One that is remembered as good stays that: nothing is taken from it.
  rememberEnded({ tokenHash: ApiToken.hashToken(known), oauthClientId: 'addon_9', user: 'mallory', expiresAt: new Date(0) });
  expect(trafficKey(asking(known))).toBe('addon:addon_1:carol');
  expect(totalPerAddOn.skip(asking(known))).toBe(false);
});

test('a good key is worth its own allowance only where an add-on has something to ask', () => {
  const key = good('dave');
  for (const path of ['/api/add-ons/inventory?page=2', '/api/wines/check', '/api/wines/check-list', '/api/wines/tell', '/api/bottles', '/api/wishlist?x=1', '/api/tokens/self', '/API/Wines/Check']) {
    expect([path, trafficKey(asking(key, path))]).toEqual([path, 'addon:addon_1:dave']);
  }
  for (const path of ['/api/wines', '/api/wines/abc', '/api/wines/checkers', '/api/blog', '/api/bottles/abc', '/api/auth/login', '/api/uploads/x.webp']) {
    expect([path, trafficKey(asking(key, path))]).toEqual([path, ADDRESS]);
  }
});

test('what is remembered has a bound: the key heard of longest ago goes first', () => {
  const [oldest, used] = [good('first'), good('second')];
  for (let i = 0; i < 19999; i += 1) {
    if (i === 100) rememberKey({ tokenHash: ApiToken.hashToken(used), oauthClientId: 'addon_1', user: 'second', expiresAt: new Date(Date.now() + 3600000) }, ON_A_SERVER);
    rememberKey({ tokenHash: `hash-${i}`, oauthClientId: 'addon_1', user: 'many', expiresAt: new Date(Date.now() + 3600000) }, ON_A_SERVER);
  }
  expect(trafficKey(asking(oldest))).toBe(ADDRESS);
  expect(trafficKey(asking(used))).toBe('addon:addon_1:second');
});

test('all members of an add-on together are held to its total; another add-on, our own app and everybody else are not', async () => {
  // On its members' phones it has more: nobody but they can use it up.
  const LATER = new Date(Date.now() + 3600000);
  expect([ON_A_SERVER, ON_A_PHONE].map((client) => totalPerAddOn.max(asking(good('dave', 'addon_x', LATER, client)))))
    .toEqual([ADDON_LIMITS.requestsPerWindow, ADDON_LIMITS.requestsPerWindowOnDevices]);
  const app = express();
  app.use(rateLimit({ ...totalPerAddOn, max: 3 }), (req, res) => res.sendStatus(200));
  const server = http.createServer(app).listen(0);
  const ask = async (credential) => (await fetch(`http://127.0.0.1:${server.address().port}/api/add-ons/me`, { headers: credential ? { Authorization: `Bearer ${credential}` } : {} })).status;
  try {
    const answers = [];
    for (const member of ['dave', 'carol', 'bob', 'erin']) answers.push(await ask(good(member, 'addon_busy')));
    expect(answers).toEqual([200, 200, 200, 429]);
    const ours = good('dave', DEJA_BU.clientId);
    for (const credential of [good('dave', 'addon_quiet'), ours, ours, ours, ours, null, null, null, null]) expect(await ask(credential)).toBe(200);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
