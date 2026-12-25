/**
 * The limiters of the REAL app, for an add-on that runs on a server, against a REAL
 * MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * All members of such an add-on come from one address. Counted by it, the 25 of them
 * share the allowance of one person, and one busy member locks out the others. What
 * decides is the key, and a key may only decide when it is a good one. All of them
 * together have one more allowance, and no member may use that up for the others.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_add_on_limits`, dropped before and after. Skipped without it,
 * except in CI, where a missing address is an error.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'add-on-limits-suite-'.repeat(3);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'add-on-limits-meili-key-0123456789';
process.env.MEILI_URL = 'http://127.0.0.1:1';
process.env.FRONTEND_URL = 'http://127.0.0.1:9';

// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));

// What all members of an add-on may ask together: little enough to be reached here.
jest.mock('../config/addOnRights', () => {
  const real = jest.requireActual('../config/addOnRights');
  return { ...real, ADDON_LIMITS: { ...real.ADDON_LIMITS, requestsPerWindow: 30 } };
});

const http = require('http');
const mongoose = require('mongoose');
const featureFlags = require('../config/featureFlags');
const rateLimitsConfig = require('../config/rateLimits');
const { seedContractData, seedAddOn, assertContractDb } = require('../openapi/contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_add_on_limits'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) {
  if (process.env.CI) throw new Error('CI must set CONTRACT_MONGO_URI: the add-on limits test needs a MongoDB');
  console.warn('routes/addOnLimits.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
}
jest.setTimeout(60000);

describeWithMongo('how the requests of an add-on are counted (real MongoDB)', () => {
  let world; let server; let base; let ApiToken;
  const LIMIT = 5;

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    ApiToken = require('../models/ApiToken');
    world = await seedContractData();
    await seedAddOn(world);
    featureFlags.set({ addOns: { state: 'everyone' } });
    rateLimitsConfig.set({ ...rateLimitsConfig.defaults, api: { max: LIMIT }, write: { max: 2 } });
    server = http.createServer(require('../app')).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  }, 180000);
  afterAll(async () => {
    featureFlags.set({});
    rateLimitsConfig.set(rateLimitsConfig.defaults);
    if (server) await new Promise((r) => server.close(r));
    if (mongoose.connection.readyState === 1) {
      assertContractDb();
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  let addresses = 0;
  /** A server somewhere: everything it asks comes from its one address. */
  const newServer = () => {
    addresses += 1;
    const address = `10.11.0.${addresses}`;
    return async (key, method = 'GET', path = '/api/add-ons/me', json) => {
      const res = await fetch(base + path, {
        method,
        headers: { 'X-Forwarded-For': address, ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}) },
        body: json ? JSON.stringify(json) : undefined,
      });
      return { status: res.status, left: res.headers.get('ratelimit-remaining') };
    };
  };
  const keyFor = async (user) => {
    const raw = ApiToken.generateToken();
    const rights = ['identity', 'wishlist_add'];
    await ApiToken.create({
      user: user._id, name: 'Shelf Planner', tokenHash: ApiToken.hashToken(raw), scopes: rights, origin: 'oauth', audience: 'api',
      oauthClientId: world.addOn.clientId, expiresAt: new Date(Date.now() + 3600000), consent: { at: new Date(), rights, name: 'Shelf Planner' },
    });
    return raw;
  };
  const times = async (n, ask) => { const seen = []; for (let i = 0; i < n; i += 1) seen.push((await ask()).status); return seen; };

  test('each member has an allowance of their own, from one address; it is theirs with any key and from any address', async () => {
    const ask = newServer();
    const [dave, carol] = [await keyFor(world.users.dave), await keyFor(world.users.carol)];
    // The first call of a key counts by the address, and makes the key known.
    expect((await ask(dave)).status).toBe(200);
    expect(await times(LIMIT + 1, () => ask(dave))).toEqual([...Array(LIMIT).fill(200), 429]);
    expect(await times(LIMIT + 1, () => ask(carol))).toEqual([...Array(LIMIT + 1).fill(200)]);
    expect((await ask(carol)).status).toBe(429);
    // Not by another key, nor from another server.
    const second = await keyFor(world.users.dave);
    const elsewhere = newServer();
    expect((await elsewhere(second)).status).toBe(200);
    expect((await elsewhere(second)).status).toBe(429);
  });

  test('what a member writes through it is counted for that member as well', async () => {
    const ask = newServer();
    const [bob, erin] = [await keyFor(world.users.bob), await keyFor(world.users.erin)];
    for (const key of [bob, erin]) await ask(key);
    const wish = (key) => () => ask(key, 'POST', '/api/wishlist', {});
    expect(await times(3, wish(bob))).toEqual([400, 400, 429]);
    expect(await times(2, wish(erin))).toEqual([400, 400]);
  });

  test('a member who is refused uses up nothing of what all members share', async () => {
    const ask = newServer();
    const [alice, erin] = [await keyFor(world.users.alice), await keyFor(world.users.erin)];
    for (const key of [alice, erin]) await ask(key);
    expect((await times(40, () => ask(alice))).filter((status) => status === 200)).toHaveLength(LIMIT);
    expect((await ask(erin)).status).toBe(200);
  });

  test('made-up keys share the allowance of their address', async () => {
    const ask = newServer();
    expect(await times(LIMIT + 1, () => ask(ApiToken.generateToken()))).toEqual([...Array(LIMIT).fill(401), 429]);
  });
});
