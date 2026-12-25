/**
 * Which routes each kind of key reaches, through the real authenticateApiToken.
 *
 * WHY THIS TEST EXISTS:
 * A key's reach is more than its scopes: the middleware also asks what the key
 * was issued for, so one careless condition could open the whole REST API to a
 * connected AI, or shut every Home Assistant out. The table is written out by
 * hand on purpose. Derived from SCOPE_ALLOWLIST it would follow any change
 * there and pin nothing.
 *
 * TABLE holds every sampled route, KINDS every kind of key with the routes it
 * reaches; whatever a kind does not list must be refused. A rule added to the
 * middleware needs a route here, in the group of the scope that opens it, and
 * that group in `reaches` of a kind that holds the scope. The key of an add-on
 * is a kind like the others, with other words for the MCP endpoint; what is
 * special about it has its own cases below the table. The switch for add-ons is
 * on, and off where a case says so.
 */

jest.mock('../models/ApiToken', () => {
  const crypto = require('crypto');
  return {
    findOne: jest.fn(),
    updateOne: jest.fn(() => ({ catch: () => {} })),
    hashToken: (raw) => crypto.createHash('sha256').update(raw).digest('hex'),
    TOKEN_PREFIX: 'cel_',
  };
});
jest.mock('../models/OAuthClient', () => ({ findOne: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/apiDeprecationNotices', () => ({ markTokenDeprecatedUse: jest.fn(() => Promise.resolve()) }));
jest.mock('../services/lastActive', () => ({ touchLastActive: jest.fn(() => Promise.resolve()) }));

const ApiToken = require('../models/ApiToken');
const OAuthClient = require('../models/OAuthClient');
const User = require('../models/User');
const featureFlags = require('../config/featureFlags');
const { authenticateApiToken, classifyRequest, SCOPE_ALLOWLIST } = require('./apiTokenAuth');
const { ADDON_SCOPES } = require('../config/addOnRights');
const { DEPRECATED_RULES, SUNSET } = require('../config/apiDeprecations');

// The address this server answers on. Only the first AI connection in KINDS
// names it in `resource`; the others must reach the same routes without.
process.env.FRONTEND_URL = 'https://cellarion.app';

// The deprecated reads are refused by design from the sunset on.
const BEFORE_SUNSET = new Date(SUNSET.getTime() - 24 * 60 * 60 * 1000);
beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: BEFORE_SUNSET });
  setAddOns('everyone');
  theClientRow(ADD_ON_ROW);
});
afterEach(() => jest.useRealTimers());

// ---------------------------------------------------------------------------
// The routes, as 'METHOD /path'
// ---------------------------------------------------------------------------
const OID = 'a'.repeat(24);

const MCP = ['POST /api/mcp', 'GET /api/mcp', 'DELETE /api/mcp'];
const DOCUMENTED_READS = [
  'GET /api/stats/overview',
  'GET /api/cellars',
  'GET /api/bottles',
  `GET /api/bottles/${OID}`,
  'GET /api/notifications',
  'GET /api/notifications/unread-count',
  'GET /api/racks',
  'GET /api/events/stream',
  'GET /api/inventory',
  'GET /api/auth/whoami',
];
// Answered with the Deprecation header. One per deprecated prefix.
const DEPRECATED_READS = [
  'GET /api/stats/value-history',
  `GET /api/cellars/${OID}`,
  `GET /api/bottles/${OID}/lot-history`,
  `GET /api/notifications/${OID}`,
];
const CONSUME = [`POST /api/bottles/${OID}/consume`];
const WRITES = [
  `POST /api/bottles/${OID}/move`,
  'POST /api/bottles',
  'POST /api/bottles/bulk-add',
  `PUT /api/racks/${OID}/slots/12`,
  `DELETE /api/racks/${OID}/slots/12`,
];
const CLIMATE = ['POST /api/climate/ingest'];
const LIGHTS = ['GET /api/lights/stream', 'GET /api/lights/frame', 'POST /api/lights/status'];
// What each right of an add-on opens. POST /api/bottles is among WRITES too: a
// member's own script reaches it with another scope.
const ADDON_CALLS = {
  identity: ['GET /api/add-ons/me'],
  bottles_add: ['GET /api/add-ons/cellars', 'POST /api/bottles'],
  wishlist_add: ['POST /api/wishlist'],
  wine_match: ['POST /api/wines/check', 'POST /api/wines/check-list'],
  wine_similar: [],
  wine_tell: ['POST /api/wines/tell'],
  taste_read: ['GET /api/add-ons/taste'],
  wishlist_read: ['GET /api/add-ons/wishlist'],
  cellar_read: ['GET /api/add-ons/inventory'],
  cellar_details: [],
  bottles_drink: [`POST /api/add-ons/bottles/${OID}/drink`],
  bottles_change: [`PATCH /api/add-ons/bottles/${OID}`, `PUT /api/add-ons/bottles/${OID}/place`],
};
const SELF_REVOKE = ['DELETE /api/tokens/self'];
// Signed-in sessions only. The first four lie under a prefix the deprecated
// reads cover, so nothing but TOKEN_EXCLUSIONS keeps a read token out.
const NOBODY = [
  `GET /api/cellars/${OID}/audit`,
  `GET /api/cellars/${OID}/members`,
  `GET /api/cellars/${OID}/lights`,
  'GET /api/bottles/import/sessions',
  'GET /api/tokens',
  'POST /api/tokens',
  `DELETE /api/tokens/${OID}`,
  'GET /api/users/me/export',
  'DELETE /api/users/me',
  'GET /api/wishlist',
  `PUT /api/wishlist/${OID}`,
  `DELETE /api/wishlist/${OID}`,
  'GET /api/add-ons',
  'POST /api/add-ons',
  'GET /api/add-ons/connected',
  'GET /api/add-ons/consent',
  'POST /api/wines/find-or-create',
  'GET /api/auth/me',
  'POST /api/chat',
  'POST /api/mcp/oauth/approve',
  'GET /api/mcp/activity',
];

// The routes of the table at or under the MCP endpoint.
const UNDER_MCP = [...MCP, 'POST /api/mcp/oauth/approve', 'GET /api/mcp/activity'];

const TABLE = [...new Set([
  ...MCP,
  ...DOCUMENTED_READS,
  ...DEPRECATED_READS,
  ...CONSUME,
  ...WRITES,
  ...CLIMATE,
  ...LIGHTS,
  ...Object.values(ADDON_CALLS).flat(),
  ...SELF_REVOKE,
  ...NOBODY,
])];

// ---------------------------------------------------------------------------
// The kinds of key: the stored row, what it reaches, the words of its refusal
// ---------------------------------------------------------------------------
const SCOPE_REFUSAL = 'API token scope insufficient for this request';
const MCP_ONLY_REFUSAL = 'This token is only valid for the MCP endpoint';
const NOT_FOR_MCP_REFUSAL = 'This token is not valid for the MCP endpoint';

// A personal or device token: the fields of an OAuth connection keep their defaults.
const ownToken = (...scopes) => ({
  scopes, origin: 'personal', expiresAt: null, oauthClientId: null, resource: null,
});
// A key issued on the consent screen, an hour from its expiry.
const oauthKey = (fields) => ({
  origin: 'oauth',
  oauthClientId: 'client-1',
  expiresAt: new Date(BEFORE_SUNSET.getTime() + 60 * 60 * 1000),
  ...fields,
});
const aiConnection = (fields) => ({
  key: oauthKey({ scopes: ['read', 'consume', 'write'], ...fields }),
  reaches: MCP,
  refusal: MCP_ONLY_REFUSAL,
});

// The key of an add-on with every add-on right, and `others` beside them.
const addOnKey = (...others) => oauthKey({
  audience: 'api', resource: 'https://cellarion.app/api', scopes: [...others, ...ADDON_SCOPES],
  name: 'Cellar Planner', consent: { name: 'Cellar Planner' },
});
const ADD_ON = {
  key: addOnKey(),
  reaches: [...Object.values(ADDON_CALLS).flat(), ...SELF_REVOKE],
  refusal: SCOPE_REFUSAL,
  mcpRefusal: NOT_FOR_MCP_REFUSAL,
  // What the request says beside the token's id and scopes. No other kind says anything.
  addOn: { clientId: 'client-1', name: 'Cellar Planner' },
};
/** req.apiToken as the routes behind the middleware see it: these fields and no other. */
const onRequest = ({ addOn }, scopes) => ({ id: 't1', scopes, ...(addOn ? { addOn } : {}) });

const KINDS = [
  ['a personal read token', {
    key: ownToken('read'),
    reaches: [...MCP, ...DOCUMENTED_READS, ...DEPRECATED_READS, ...SELF_REVOKE],
    refusal: SCOPE_REFUSAL,
  }],
  ['a personal consume token', {
    key: ownToken('consume'),
    reaches: [...MCP, ...CONSUME, ...SELF_REVOKE],
    refusal: SCOPE_REFUSAL,
  }],
  ['a personal write token', {
    key: ownToken('write'),
    reaches: [...MCP, ...WRITES, ...SELF_REVOKE],
    refusal: SCOPE_REFUSAL,
  }],
  ['a personal token with read, consume and write', {
    key: ownToken('read', 'consume', 'write'),
    reaches: [...MCP, ...DOCUMENTED_READS, ...DEPRECATED_READS, ...CONSUME, ...WRITES, ...SELF_REVOKE],
    refusal: SCOPE_REFUSAL,
  }],
  ['a climate sensor token', {
    key: ownToken('climate'),
    reaches: [...CLIMATE, ...SELF_REVOKE],
    refusal: SCOPE_REFUSAL,
  }],
  ['a light controller token', {
    key: ownToken('lights'),
    reaches: [...LIGHTS, ...SELF_REVOKE],
    refusal: SCOPE_REFUSAL,
  }],
  // `resource` records what the consent named. It follows FRONTEND_URL, so a
  // connection made under another address, or whose row names none, must keep
  // working, and an address outside the MCP endpoint must open nothing.
  ['an AI connection that names this server\'s MCP endpoint', aiConnection({ resource: 'https://cellarion.app/api/mcp' })],
  ['an AI connection made under another address', aiConnection({ resource: 'http://localhost/api/mcp' })],
  ['an AI connection with a null resource', aiConnection({ resource: null })],
  ['an AI connection without a resource', aiConnection({})],
  ['an AI connection that names the REST API', aiConnection({ resource: 'https://cellarion.app/api' })],
  ['an add-on key with every add-on right', ADD_ON],
];

// ---------------------------------------------------------------------------
// The switch for add-ons, and the add-on's client row
// ---------------------------------------------------------------------------
const setAddOns = (state) => featureFlags.set({ addOns: { state } });

const ADD_ON_ROW = { clientId: 'client-1', audience: 'api', scopes: ADDON_SCOPES.filter((right) => right !== 'identity') };

/** The one row in the collection, or null. Found by the whole filter, as a database would. */
function theClientRow(row) {
  OAuthClient.findOne.mockImplementation((filter) => {
    const matches = row !== null && Object.entries(filter).every(([field, value]) => row[field] === value);
    return { select: () => ({ lean: async () => (matches ? { _id: 'c1', scopes: row.scopes } : null) }) };
  });
}

// ---------------------------------------------------------------------------
// Asking
// ---------------------------------------------------------------------------
const RAW = 'cel_' + 'f'.repeat(64);

/**
 * One request with `key` (the stored row) as its credential. `route` is
 * 'METHOD /path', `roles` are the roles of the account that owns the key.
 * Returns the verdict ('allowed', 'deprecated', or 'STATUS words'), the body of
 * a refusal, and the request as the handler behind the middleware would see it.
 */
async function ask(key, route, { roles = ['user'] } = {}) {
  ApiToken.findOne.mockResolvedValue({ _id: { toString: () => 't1' }, user: 'u1', lastUsedAt: null, ...key });
  User.findById.mockReturnValue({
    select: jest.fn().mockResolvedValue({
      _id: { toString: () => 'u1' }, roles, plan: 'free', planExpiresAt: null, deletionScheduledFor: null,
    }),
  });

  const [method, fullPath] = route.split(' ');
  // Split where Express does: at the mount point of the router.
  const [, baseUrl, rest] = /^(\/api\/[^/]+)(.*)$/i.exec(fullPath);
  const req = { method, baseUrl, path: rest || '/', headers: {} };
  const headers = {};
  const res = {
    status: jest.fn(() => res),
    json: jest.fn(() => res),
    setHeader: jest.fn((name, value) => { headers[name] = value; }),
    on: jest.fn(),
  };
  const next = jest.fn();
  await authenticateApiToken(req, res, next, RAW);

  const passed = next.mock.calls.length === 1;
  // Either it goes on to the route, as the account, or it is answered here.
  expect([route, res.status.mock.calls.length, req.user !== undefined, req.apiToken !== undefined])
    .toEqual([route, passed ? 0 : 1, passed, passed]);

  let verdict;
  if (passed) verdict = headers.Deprecation ? 'deprecated' : 'allowed';
  else verdict = `${res.status.mock.calls[0][0]} ${res.json.mock.calls[0][0].error}`;
  return { verdict, req, body: passed ? null : res.json.mock.calls[0][0] };
}

/** The verdict on every route of the table, as { route: verdict }. */
async function verdictsOf(key) {
  const verdicts = {};
  for (const route of TABLE) verdicts[route] = (await ask(key, route)).verdict;
  return verdicts;
}

/**
 * The verdict the table expects when a key reaches `reaches` and is refused
 * elsewhere. `mcpRefusal` = the words at and under the MCP endpoint, when they
 * are not the same as everywhere else.
 */
function expectedVerdict(route, { reaches, refusal, mcpRefusal = refusal }) {
  if (!reaches.includes(route)) return `403 ${UNDER_MCP.includes(route) ? mcpRefusal : refusal}`;
  return DEPRECATED_READS.includes(route) ? 'deprecated' : 'allowed';
}
const expectedVerdicts = (kind) => Object.fromEntries(TABLE.map((route) => [route, expectedVerdict(route, kind)]));

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------
describe('what each kind of key reaches', () => {
  // A rule counts as sampled when a kind that holds its scope is expected to
  // reach a route it matches, with the verdict the rule gives. The documented
  // GET /api/cellars is therefore no sample of the deprecated rule for its prefix.
  test('every allowlist and deprecated rule has a sample in the table', () => {
    const unsampled = [];
    for (const [rulesByScope, verdict] of [[SCOPE_ALLOWLIST, 'allowed'], [DEPRECATED_RULES, 'deprecated']]) {
      for (const [scope, rules] of Object.entries(rulesByScope)) {
        const kinds = KINDS.map(([, kind]) => kind).filter((kind) => kind.key.scopes.includes(scope));
        for (const rule of rules) {
          const sampled = kinds.some((kind) => TABLE.some((route) => {
            const [method, path] = route.split(' ');
            return rule.method === method && rule.pattern.test(path) && expectedVerdict(route, kind) === verdict;
          }));
          if (!sampled) unsampled.push(`${verdict}: ${scope} ${rule.method} ${rule.pattern}`);
        }
      }
    }
    expect(unsampled).toEqual([]);
  });

  test.each(KINDS)('%s reaches exactly these routes', async (_name, kind) => {
    // A route left out of the table would be expected without being asked for.
    expect(kind.reaches.filter((route) => !TABLE.includes(route))).toEqual([]);

    expect(await verdictsOf(kind.key)).toEqual(expectedVerdicts(kind));

    // The routes behind it (the MCP registry above all) judge by these scopes.
    for (const route of kind.reaches) {
      const { req } = await ask(kind.key, route);
      expect([route, req.apiToken]).toStrictEqual([route, onRequest(kind, kind.key.scopes)]);
    }
  });
});

// ---------------------------------------------------------------------------
// The key of an add-on, and the mark that makes one
// ---------------------------------------------------------------------------
describe('what the key of an add-on reaches', () => {
  // The model refuses such a row, but an update query could write it.
  test('the scopes of all other keys on its row open nothing more', async () => {
    const key = addOnKey('read', 'consume', 'write', 'climate', 'lights');
    expect(await verdictsOf(key)).toEqual(expectedVerdicts(ADD_ON));

    const { req } = await ask(key, 'DELETE /api/tokens/self');
    expect(req.apiToken).toStrictEqual(onRequest(ADD_ON, ADDON_SCOPES));
  });

  // One right at a time, so that none opens more than its own calls.
  test.each(Object.entries(ADDON_CALLS))('the right %s opens exactly its own calls', async (right, calls) => {
    const { mcpRefusal } = ADD_ON;
    const verdicts = await verdictsOf(oauthKey({ audience: 'api', scopes: [right] }));
    const ofOthers = Object.entries(ADDON_CALLS).flatMap(([other, routes]) => routes.map((route) => [route, other])).filter(([route]) => !calls.includes(route));
    expect(verdicts).toEqual({
      ...expectedVerdicts({ reaches: [...calls, ...SELF_REVOKE], refusal: SCOPE_REFUSAL, mcpRefusal }),
      ...Object.fromEntries(ofOthers.map(([route, other]) => [route, `403 The member has not allowed this: ${other}`])),
    });
  });

  describe('a call whose right it does not hold', () => {
    const bare = { error: SCOPE_REFUSAL };
    const none = oauthKey({ audience: 'api', scopes: [] });

    test('it is told which right that is', async () => {
      expect((await ask(none, 'POST /api/wishlist')).body)
        .toEqual({ error: 'The member has not allowed this: wishlist_add', code: 'addon_right_missing', right: 'wishlist_add' });
      expect((await ask(none, 'GET /api/add-ons/cellars/')).body.right).toBe('bottles_add');
    });

    test('not where no right of an add-on would help, and not while add-ons are switched off', async () => {
      for (const route of ['GET /api/wishlist', 'POST /api/bottles/bulk-add', 'GET /api/cellars']) {
        expect([route, (await ask(none, route)).body]).toEqual([route, bare]);
      }
      setAddOns('off');
      expect((await ask(addOnKey(), 'POST /api/wishlist')).body).toEqual(bare);
    });

    test('and no other kind of key hears of the rights of add-ons', async () => {
      expect((await ask(ownToken('read'), 'POST /api/bottles')).body).toEqual(bare);
      expect((await ask(ownToken('write'), 'GET /api/add-ons/me')).body).toEqual(bare);
    });
  });

  // The builder can rename the add-on; its member allowed it under the old name.
  test('the name on the request is the one its member read, and the one on the token when there is no receipt', async () => {
    const nameOf = async (fields) => (await ask({ ...addOnKey(), ...fields }, 'GET /api/add-ons/me')).req.apiToken.addOn.name;
    expect(await nameOf({ name: 'Shop App', consent: { name: 'Cellar Planner' } })).toBe('Cellar Planner');
    expect(await nameOf({ name: 'Shop App', consent: undefined })).toBe('Shop App');
  });

  test('an add-on key is refused on all of /api/mcp, even with a rule for it', async () => {
    const routes = [...UNDER_MCP, 'HEAD /api/mcp', 'POST /api/mcp/', 'POST /API/MCP'];
    const ownRules = SCOPE_ALLOWLIST.identity;
    SCOPE_ALLOWLIST.identity = ['POST', 'GET', 'DELETE'].map((method) => ({ method, pattern: /^/ }));
    try {
      for (const route of routes) {
        // The scopes alone would let it in, so what refuses it is the audience.
        expect([route, classifyRequest(['identity'], ...route.split(' '))]).toEqual([route, 'allowed']);
        expect([route, (await ask(addOnKey(), route)).verdict]).toEqual([route, `403 ${NOT_FOR_MCP_REFUSAL}`]);
      }
    } finally {
      if (ownRules) SCOPE_ALLOWLIST.identity = ownRules;
      else delete SCOPE_ALLOWLIST.identity;
    }
  });

  describe('whose roles it acts with', () => {
    const roles = ['user', 'somm', 'admin'];
    const rolesOf = async (key, route) => (await ask(key, route, { roles })).req.user.roles;

    test('an add-on key of an admin acts as an ordinary member; the admin\'s personal token keeps its roles', async () => {
      expect(await rolesOf(addOnKey(), 'DELETE /api/tokens/self')).toEqual(['user']);
      expect(await rolesOf(ownToken('read'), 'DELETE /api/tokens/self')).toEqual(roles);
    });

    // The MCP endpoint offers a curator's tools by these roles.
    test('an AI connection of an admin keeps the roles too', async () => {
      expect(await rolesOf(aiConnection({}).key, 'POST /api/mcp')).toEqual(roles);
    });
  });

  // Only the one exact mark leaves the rule for AI connections.
  test.each([['mcp'], ['API'], [''], [null], [undefined]])('an audience of %p on an OAuth token means the MCP endpoint only', async (audience) => {
    const kind = aiConnection({ resource: 'https://cellarion.app/api', audience });
    expect(await verdictsOf(kind.key)).toEqual(expectedVerdicts(kind));
  });

  // A rule for the MCP endpoint would never apply, and a deprecated route is on
  // its way out for every key.
  test('no add-on right has a rule for /api/mcp or a deprecated route', () => {
    const opened = ADDON_SCOPES.flatMap((right) => [...UNDER_MCP, ...DEPRECATED_READS]
      .filter((route) => classifyRequest([right], ...route.split(' ')) !== 'denied')
      .map((route) => `${right}: ${route}`));
    expect(opened).toEqual([]);
    expect(ADDON_SCOPES.filter((right) => DEPRECATED_RULES[right])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The client row of an add-on has the last word, at every request
// ---------------------------------------------------------------------------
describe("an add-on's key is judged by the row of its add-on", () => {
  const ROUTE = 'POST /api/wishlist';
  const RIGHT_REFUSAL = 'The member has not allowed this: wishlist_add';
  const scopesOf = async (key) => (await ask(key, 'DELETE /api/tokens/self')).req.apiToken.scopes;

  test('a right that is no longer on the row closes its route, though the key still holds it', async () => {
    theClientRow({ ...ADD_ON_ROW, scopes: ['wishlist_add', 'cellar_read'] });
    const open = await ask(addOnKey(), ROUTE);
    expect(open.verdict).toBe('allowed');
    expect(open.req.apiToken.scopes).toEqual(['identity', 'wishlist_add', 'cellar_read']);

    theClientRow({ ...ADD_ON_ROW, scopes: ['cellar_read'] });
    expect((await ask(addOnKey(), ROUTE)).verdict).toBe(`403 ${RIGHT_REFUSAL}`);
    expect(await scopesOf(addOnKey())).toEqual(['identity', 'cellar_read']);
  });

  test('a right on the row opens nothing for a key whose member did not approve it', async () => {
    const key = oauthKey({ audience: 'api', scopes: ['identity', 'cellar_read'] });
    expect((await ask(key, ROUTE)).verdict).toBe(`403 ${RIGHT_REFUSAL}`);
    expect(await scopesOf(key)).toEqual(['identity', 'cellar_read']);
  });

  test.each([['an empty list', []], ['no list at all', undefined]])('identity stays when the row has %s', async (_label, scopes) => {
    theClientRow({ ...ADD_ON_ROW, scopes });
    expect(await scopesOf(addOnKey())).toEqual(['identity']);
  });

  // The same id is not enough: a row without the mark is an AI connection's.
  test.each([
    ['no row', null],
    ['a row that is not marked as an add-on', { clientId: 'client-1', scopes: ADDON_SCOPES }],
    ['another add-on\'s row', { ...ADD_ON_ROW, clientId: 'client-2' }],
  ])('%s: the key is dead everywhere, also for ending itself', async (_label, row) => {
    theClientRow(row);
    const dead = Object.fromEntries(TABLE.map((route) => [route, UNDER_MCP.includes(route) ? `403 ${NOT_FOR_MCP_REFUSAL}` : '401 Invalid token']));
    expect(await verdictsOf(addOnKey())).toEqual(dead);
  });
});

// ---------------------------------------------------------------------------
// The switch for add-ons
// ---------------------------------------------------------------------------
describe('the switch for add-ons', () => {
  test('off: an add-on key can only end itself, and no client row is read', async () => {
    setAddOns('off');
    expect(await verdictsOf(addOnKey())).toEqual(expectedVerdicts({ ...ADD_ON, reaches: SELF_REVOKE }));
    const { req } = await ask(addOnKey(), 'DELETE /api/tokens/self');
    expect(req.apiToken).toStrictEqual(onRequest(ADD_ON, []));
    expect(OAuthClient.findOne).not.toHaveBeenCalled();
  });

  test('beta and everyone: the same key reaches what its rights open', async () => {
    for (const state of ['beta', 'everyone']) {
      setAddOns(state);
      expect([state, (await ask(addOnKey(), 'POST /api/wishlist')).verdict]).toEqual([state, 'allowed']);
    }
  });

  // The table above holds with the switch on. No other kind of key may notice
  // it, or pay for a second look in the database.
  test.each(KINDS.filter(([, kind]) => kind !== ADD_ON))('%s is the same on and off, and reads no client row', async (_name, kind) => {
    for (const state of ['everyone', 'off']) {
      setAddOns(state);
      expect(await verdictsOf(kind.key)).toEqual(expectedVerdicts(kind));
      const { req } = await ask(kind.key, kind.reaches[0]);
      expect(req.apiToken).toStrictEqual(onRequest(kind, kind.key.scopes));
    }
    expect(OAuthClient.findOne).not.toHaveBeenCalled();
  });
});
