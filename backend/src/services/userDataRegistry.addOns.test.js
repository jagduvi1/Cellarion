/**
 * The add-ons a member registered, in the data export and at the erasure of the
 * account (the AddOn entry in services/userData/credentialsAndUsage.js).
 *
 * WHY THIS TEST EXISTS:
 * What the member wrote sits on two rows, and only one of them names the
 * member: the export has to bring the rights and the return addresses from the
 * other one, and never the hash of the secret that sits beside them. At the
 * erasure, an add-on whose owner is gone may not go on holding other members'
 * keys: nobody could end it any more.
 */

// services/search.js eagerly requires the ESM-only `meilisearch` package,
// which Jest can't parse — mock it (same pattern as userDataRegistry.test.js).
jest.mock('./search', () => ({ indexDiscussion: jest.fn() }));

const mongoose = require('mongoose');
const { REGISTRY, EXPORT_MAX } = require('./userDataRegistry');
const AddOn = require('../models/AddOn');
const ApiToken = require('../models/ApiToken');
const OAuthClient = require('../models/OAuthClient');

const entry = REGISTRY.find((e) => e.model === AddOn);
const OWNER = 'u1';

/** A query stand-in that hands out only the fields that were selected. */
function chain(rows) {
  let fields = null;
  const c = {
    select: jest.fn((names) => { fields = names.split(' '); return c; }),
    limit: jest.fn(() => c),
    lean: jest.fn(async () => (fields ? rows.map((r) => Object.fromEntries(fields.map((f) => [f, r[f]]))) : rows)),
  };
  return c;
}

const addOn = (n, over = {}) => ({
  _id: `a${n}`, owner: OWNER, name: `Add-on ${n}`, nameKey: `key${n}`, purpose: 'Adds notes to a wine.', operator: 'Anna Example', website: 'https://a.example/',
  privacyUrl: 'https://a.example/privacy', contactEmail: 'anna@a.example', cost: 'Free', clientId: `addon_${n}`,
  rulesVersion: '2026-12', rulesAcceptedAt: new Date(0), createdAt: new Date(1), updatedAt: new Date(2), ...over,
});
const client = (n) => ({
  clientId: `addon_${n}`, clientName: `Add-on ${n}`, clientSecretHash: 'the hash', tokenEndpointAuthMethod: 'client_secret_basic',
  scopes: ['wine_match'], redirectUris: [`https://a.example/cb${n}`], audience: 'api',
});

afterEach(() => jest.restoreAllMocks());

describe('the export', () => {
  test('holds what the member wrote with the rights and return addresses, and never the hash of the secret', async () => {
    const find = jest.spyOn(AddOn, 'find').mockReturnValue(chain([addOn(1), addOn(2)]));
    // The rows come back in an order of their own; the second add-on has lost its row.
    const findClients = jest.spyOn(OAuthClient, 'find').mockReturnValue(chain([client(1)]));
    const ctx = { userId: OWNER, truncated: {} };

    const { addOns } = await entry.exportFragment(ctx);

    expect(find).toHaveBeenCalledWith({ owner: OWNER });
    expect(findClients).toHaveBeenCalledWith({ clientId: { $in: ['addon_1', 'addon_2'] } });
    expect(addOns).toEqual([
      expect.objectContaining({
        clientId: 'addon_1', name: 'Add-on 1', purpose: 'Adds notes to a wine.', operator: 'Anna Example', website: 'https://a.example/',
        privacyUrl: 'https://a.example/privacy', contactEmail: 'anna@a.example', cost: 'Free', runsOn: 'server',
        rights: ['identity', 'wine_match'], redirectUris: ['https://a.example/cb1'], rulesVersion: '2026-12', rulesAcceptedAt: new Date(0),
      }),
      expect.objectContaining({ clientId: 'addon_2', name: 'Add-on 2', rights: ['identity'], redirectUris: [], incomplete: true }),
    ]);
    expect(JSON.stringify(addOns)).not.toContain('the hash');
    expect(ctx.truncated).toEqual({});
  });

  test('is flagged when the list reaches the cap', async () => {
    const query = chain(Array.from({ length: EXPORT_MAX }, () => addOn(1)));
    jest.spyOn(AddOn, 'find').mockReturnValue(query);
    jest.spyOn(OAuthClient, 'find').mockReturnValue(chain([]));
    const ctx = { userId: OWNER, truncated: {} };
    await entry.exportFragment(ctx);
    expect(query.limit).toHaveBeenCalledWith(EXPORT_MAX);
    expect(ctx.truncated).toEqual({ addOns: EXPORT_MAX });
  });
});

describe('the erasure', () => {
  let ended;
  beforeEach(() => {
    ended = { clients: [], keys: [], addOns: [] };
    jest.spyOn(AddOn, 'find').mockReturnValue(chain([addOn(1), addOn(2)]));
    jest.spyOn(OAuthClient, 'deleteOne').mockImplementation(async ({ clientId }) => { ended.clients.push(clientId); return {}; });
    jest.spyOn(ApiToken, 'find').mockImplementation(() => chain([{ _id: new mongoose.Types.ObjectId() }]));
    jest.spyOn(ApiToken, 'updateMany').mockImplementation(async ({ oauthClientId, user }, { $set }) => { ended.keys.push([oauthClientId, user, $set.revokedAt instanceof Date]); return {}; });
    jest.spyOn(AddOn, 'deleteOne').mockImplementation(async ({ _id }) => { ended.addOns.push(_id); return {}; });
  });

  test('ends each add-on of the account: its client, the keys of every member, its row', async () => {
    await entry.purge({ userId: OWNER });
    expect(AddOn.find).toHaveBeenCalledWith({ owner: OWNER });
    expect(ended).toEqual({
      clients: ['addon_1', 'addon_2'],
      // No user in the filter: these are other members' keys.
      keys: [['addon_1', undefined, true], ['addon_2', undefined, true]],
      addOns: ['a1', 'a2'],
    });
  });

  // The erasure keeps the account and runs again when a step fails; an add-on
  // skipped in silence would never be ended.
  test('fails when an add-on cannot be ended', async () => {
    OAuthClient.deleteOne.mockRejectedValue(new Error('no database'));
    await expect(entry.purge({ userId: OWNER })).rejects.toThrow('no database');
    expect(ended.addOns).toEqual([]);
  });
});
