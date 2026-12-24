/**
 * The mark that makes a client an add-on (`audience` in models/OAuthClient)
 * cannot be put on a stored row, nor taken off one.
 *
 * WHY THIS TEST EXISTS:
 * /token reads what a key is for from the client's row at the moment it issues
 * the key (routes/mcpOAuth.js). If the mark could change, one client would hold
 * keys for the MCP endpoint and keys for the REST API at the same time, and an
 * assistant that registered itself could become an add-on.
 * Nothing here touches a database.
 */
const mongoose = require('mongoose');
const OAuthClient = require('./OAuthClient');

const load = (over) => OAuthClient.hydrate({
  _id: new mongoose.Types.ObjectId(), clientId: 'mcpc_1', redirectUris: ['https://app.example/callback'], ...over,
});

test('a stored client without the mark never gets it', () => {
  const assistant = load({});
  assistant.audience = 'api';
  expect(assistant.audience).toBeUndefined();
  expect(assistant.isModified('audience')).toBe(false);
});

test.each([[undefined], [null], ['mcp']])('a stored add-on keeps the mark when it is set to %p', (other) => {
  const addOn = load({ audience: 'api', scopes: ['identity', 'wishlist_add'], memberIdSalt: 'a1' });
  addOn.audience = other;
  expect(addOn.audience).toBe('api');
  expect(addOn.validateSync()).toBeUndefined();
});

// Without it GET /api/add-ons/me could not say who the member is, and with
// another one every member would be a stranger to the add-on.
test('an add-on has a salt for its members\' ids, which is random and never changes; an assistant has none', () => {
  expect(load({ audience: 'api' }).validateSync().errors).toHaveProperty('memberIdSalt');
  expect(load({}).validateSync()).toBeUndefined();

  const addOn = load({ audience: 'api', memberIdSalt: 'a1' });
  addOn.memberIdSalt = 'b2';
  expect(addOn.memberIdSalt).toBe('a1');

  const salts = [OAuthClient.generateMemberIdSalt(), OAuthClient.generateMemberIdSalt()];
  for (const salt of salts) expect(salt).toMatch(/^[a-f0-9]{64}$/);
  expect(salts[0]).not.toBe(salts[1]);
  expect(OAuthClient.schema.path('memberIdSalt').options.select).toBe(false);
});

test('the id of an add-on can be told from the id of an assistant', () => {
  const ids = [OAuthClient.generateAddOnClientId(), OAuthClient.generateAddOnClientId()];
  for (const id of ids) expect(id).toMatch(/^addon_[a-f0-9]{48}$/);
  expect(ids[0]).not.toBe(ids[1]);
  expect(OAuthClient.generateClientId()).toMatch(/^mcpc_[a-f0-9]{48}$/);
});
