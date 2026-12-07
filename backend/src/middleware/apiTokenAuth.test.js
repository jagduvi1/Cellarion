/**
 * Personal API token auth (docs/ha-push-events.md §3).
 *
 * WHY THIS TEST EXISTS:
 * API tokens are scoped, DEFAULT-DENY credentials. The single most important
 * property is that a token is rejected on every route NOT explicitly
 * allowlisted for its scopes — a leaked "read-only" Home Assistant token must
 * not be able to export the account, delete it, or mint more tokens. These
 * tests pin the allowlist semantics and the auth path (revocation, pending
 * deletion, plan downgrade, lastUsedAt throttling).
 */

jest.mock('../models/ApiToken', () => {
  const crypto = require('crypto');
  const mock = {
    findOne: jest.fn(),
    updateOne: jest.fn(() => ({ catch: () => {} })),
    hashToken: (raw) => crypto.createHash('sha256').update(raw).digest('hex'),
    TOKEN_PREFIX: 'cel_',
  };
  return mock;
});
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
// What a marked token leads to is services/apiDeprecationNotices.test.js.
jest.mock('../services/apiDeprecationNotices', () => ({ markTokenDeprecatedUse: jest.fn(() => Promise.resolve()) }));
// The write itself is services/lastActive.test.js.
jest.mock('../services/lastActive', () => ({ touchLastActive: jest.fn(() => Promise.resolve()) }));

const ApiToken = require('../models/ApiToken');
const User = require('../models/User');
const { logAudit } = require('../services/audit');
const { markTokenDeprecatedUse } = require('../services/apiDeprecationNotices');
const { touchLastActive } = require('../services/lastActive');
const {
  isApiTokenCredential,
  authenticateApiToken,
  isRequestAllowed,
  classifyRequest,
  SCOPE_ALLOWLIST,
} = require('./apiTokenAuth');
const { SUNSET } = require('../config/apiDeprecations');

// A test that expects a route to be "deprecated" pins the clock before the
// sunset: from that day on the same route is denied by design, so an
// unpinned test would start failing on that date.
const BEFORE_SUNSET = new Date(SUNSET.getTime() - 24 * 60 * 60 * 1000);
afterEach(() => jest.useRealTimers());

beforeEach(() => jest.clearAllMocks());

// ---------------------------------------------------------------------------
// Credential detection
// ---------------------------------------------------------------------------
describe('isApiTokenCredential', () => {
  test('cel_-prefixed strings are API tokens', () => {
    expect(isApiTokenCredential('cel_' + 'a'.repeat(64))).toBe(true);
  });
  test('JWTs and garbage are not', () => {
    expect(isApiTokenCredential('eyJhbGciOiJIUzI1NiJ9.x.y')).toBe(false);
    expect(isApiTokenCredential('')).toBe(false);
    expect(isApiTokenCredential(undefined)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Default-deny allowlist
// ---------------------------------------------------------------------------
describe('isRequestAllowed (default-deny)', () => {
  const READ = ['read'];
  const CONSUME = ['consume'];
  const BOTH = ['read', 'consume'];
  const oid = 'a'.repeat(24);

  test.each([
    ['GET', '/api/stats/overview'],
    ['GET', '/api/stats'],
    ['GET', '/api/cellars'],
    ['GET', `/api/cellars/${oid}`],
    ['GET', '/api/bottles'],
    ['GET', `/api/bottles/${oid}`],
    ['GET', '/api/notifications'],
    ['GET', '/api/racks'],
    ['GET', '/api/events/stream'],
    ['GET', '/api/inventory'],
    ['GET', '/api/auth/whoami'],
    ['POST', '/api/mcp'],
  ])('read scope allows %s %s', (method, path) => {
    // GET /api/stats and /api/cellars/:id are admitted by a deprecated rule
    // only, so the clock is pinned before the sunset.
    jest.useFakeTimers({ now: BEFORE_SUNSET });
    expect(isRequestAllowed(READ, method, path)).toBe(true);
  });

  test('HEAD is treated as GET, trailing slash is normalized', () => {
    expect(isRequestAllowed(READ, 'HEAD', '/api/stats/overview')).toBe(true);
    expect(isRequestAllowed(READ, 'GET', '/api/cellars/')).toBe(true);
  });

  test.each([
    // Sensitive reads a "read" token must NOT reach
    ['GET', '/api/users/me/export'],
    ['GET', '/api/tokens'],
    ['GET', '/api/admin/users'],
    ['GET', '/api/auth/me'], // /whoami is allowed but /me (full user + PII) is NOT
    // A prefix that merely CONTAINS an allowed prefix
    ['GET', '/api/statsy'],
    ['GET', '/api/cellars-export'],
    // whoami is exact-anchored: no other method, sibling, or sub-path leaks
    ['POST', '/api/auth/whoami'],
    ['GET', '/api/auth/whoami/extra'],
    ['GET', '/api/auth/whoamix'],
    ['GET', '/api/auth/logout'],
    // MCP is exact-anchored: no sibling, no sub-path leaks (GET/DELETE on the
    // exact path are allowed since Phase 4 sessions — pinned separately below)
    ['POST', '/api/mcp/extra'],
    ['POST', '/api/mcpx'],
    ['GET', '/api/mcp/activity'],
    // Racks: the list only — exact-anchored; no sub-route, no write, no NFC lookup
    ['GET', `/api/racks/nfc/${oid}`],
    ['GET', `/api/racks/${oid}`],
    ['GET', '/api/racksx'],
    ['POST', '/api/racks'],
    ['PUT', `/api/racks/${oid}`],
    ['DELETE', `/api/racks/${oid}`],
    ['PUT', `/api/racks/${oid}/slots/3`],
    ['DELETE', `/api/racks/${oid}/slots/3`],
    ['POST', `/api/racks/${oid}/slots/3/move`],
    ['POST', `/api/racks/${oid}/arrange/apply`],
    // Writes are never granted by read
    ['POST', '/api/bottles'],
    ['POST', '/api/bottles/bulk-add'],
    ['DELETE', `/api/cellars/${oid}`],
    ['POST', `/api/bottles/${oid}/consume`],
    ['POST', '/api/tokens'],
    ['DELETE', '/api/users/me'],
  ])('read scope denies %s %s', (method, path) => {
    expect(isRequestAllowed(READ, method, path)).toBe(false);
  });

  // The integrations' inventory (docs/ha-push-events.md §4): the caller's own
  // and shared cellars, database reads only. Exact-anchored to GET; no other
  // scope reaches it, and an OAuth token (MCP audience) never does.
  test('GET /api/inventory: read scope only, exact path, GET/HEAD only', () => {
    expect(isRequestAllowed(READ, 'GET', '/api/inventory')).toBe(true);
    expect(isRequestAllowed(READ, 'GET', '/api/inventory/')).toBe(true);
    expect(isRequestAllowed(READ, 'HEAD', '/api/inventory')).toBe(true);
    for (const p of ['/api/inventory/x', '/api/inventoryx', '/api/inventory/' + oid]) {
      expect(isRequestAllowed(READ, 'GET', p)).toBe(false);
    }
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(isRequestAllowed(READ, m, '/api/inventory')).toBe(false);
    }
    expect(isRequestAllowed(CONSUME, 'GET', '/api/inventory')).toBe(false);
    expect(isRequestAllowed(['write'], 'GET', '/api/inventory')).toBe(false);
    expect(isRequestAllowed(['climate'], 'GET', '/api/inventory')).toBe(false);
    // The offline snapshot it borrows its scope from stays session-only.
    expect(isRequestAllowed(READ, 'GET', '/api/offline/snapshot')).toBe(false);
  });

  test('consume scope allows exactly POST /api/bottles/:id/consume', () => {
    expect(isRequestAllowed(CONSUME, 'POST', `/api/bottles/${oid}/consume`)).toBe(true);
    expect(isRequestAllowed(CONSUME, 'POST', '/api/bottles/notanid/consume')).toBe(false);
    expect(isRequestAllowed(CONSUME, 'POST', `/api/bottles/${oid}/consume/extra`)).toBe(false);
    expect(isRequestAllowed(CONSUME, 'GET', '/api/stats/overview')).toBe(false);
    expect(isRequestAllowed(CONSUME, 'DELETE', `/api/bottles/${oid}`)).toBe(false);
  });

  test.each([
    // PII-bearing / non-wine-data endpoints under the allowed prefixes must be
    // excluded even for a read token (audit log carries collaborator IPs and
    // emails; members carries emails; import is a separate subsystem).
    ['GET', `/api/cellars/${oid}/audit`],
    ['GET', `/api/cellars/${oid}/audit/`],
    ['GET', `/api/cellars/${oid}/members`],
    ['GET', '/api/bottles/import/sessions'],
    ['GET', `/api/bottles/import/sessions/${oid}`],
  ])('read scope denies excluded sub-path %s %s', (method, path) => {
    expect(isRequestAllowed(READ, method, path)).toBe(false);
    expect(isRequestAllowed(BOTH, method, path)).toBe(false);
  });

  test('scopes combine, unknown scopes grant nothing', () => {
    expect(isRequestAllowed(BOTH, 'GET', '/api/stats/overview')).toBe(true);
    expect(isRequestAllowed(BOTH, 'POST', `/api/bottles/${oid}/consume`)).toBe(true);
    expect(isRequestAllowed(['admin'], 'GET', '/api/admin/users')).toBe(false);
    expect(isRequestAllowed([], 'GET', '/api/stats')).toBe(false);
    expect(isRequestAllowed(undefined, 'GET', '/api/stats')).toBe(false);
  });

  test('MCP session verbs: GET/DELETE on the exact path are allowed per scope', () => {
    for (const scopes of [READ, CONSUME, ['write']]) {
      expect(isRequestAllowed(scopes, 'GET', '/api/mcp')).toBe(true);
      expect(isRequestAllowed(scopes, 'DELETE', '/api/mcp')).toBe(true);
    }
    // …but never a sibling or sub-path (activity stays JWT-only).
    expect(isRequestAllowed(READ, 'GET', '/api/mcp/activity')).toBe(false);
    expect(isRequestAllowed(READ, 'DELETE', '/api/mcp/public')).toBe(false);
  });

  test('isMcpEndpoint (OAuth audience): all three session verbs on the exact path, nothing else', () => {
    const { isMcpEndpoint } = require('./apiTokenAuth');
    // The MCP session lifecycle: POST requests, GET SSE stream, DELETE terminate.
    // Confining OAuth tokens to POST alone would let a connector initialize a
    // session it could never stream from or terminate (#719 + #723 coordination).
    for (const method of ['POST', 'GET', 'DELETE']) {
      expect(isMcpEndpoint(method, '/api/mcp')).toBe(true);
      expect(isMcpEndpoint(method, '/api/mcp/')).toBe(true); // trailing slash normalized
    }
    expect(isMcpEndpoint('PUT', '/api/mcp')).toBe(false);
    expect(isMcpEndpoint('GET', '/api/mcp/activity')).toBe(false);
    expect(isMcpEndpoint('POST', '/api/mcp/public')).toBe(false);
    expect(isMcpEndpoint('GET', '/api/stats')).toBe(false);
  });

  test('climate scope allows exactly POST /api/climate/ingest — the device credential', () => {
    const CLIMATE = ['climate'];
    expect(isRequestAllowed(CLIMATE, 'POST', '/api/climate/ingest')).toBe(true);
    expect(isRequestAllowed(CLIMATE, 'POST', '/api/climate/ingest/')).toBe(true);
    // A leaked device token must reach NOTHING else — not device management,
    // not cellar reads, not the wine data the read scope covers.
    expect(isRequestAllowed(CLIMATE, 'GET', '/api/climate/devices')).toBe(false);
    expect(isRequestAllowed(CLIMATE, 'POST', '/api/climate/devices')).toBe(false);
    expect(isRequestAllowed(CLIMATE, 'DELETE', `/api/climate/devices/${oid}`)).toBe(false);
    expect(isRequestAllowed(CLIMATE, 'GET', `/api/climate/cellars/${oid}/current`)).toBe(false);
    expect(isRequestAllowed(CLIMATE, 'PUT', `/api/climate/cellars/${oid}/config`)).toBe(false);
    expect(isRequestAllowed(CLIMATE, 'GET', '/api/stats/overview')).toBe(false);
    expect(isRequestAllowed(CLIMATE, 'GET', '/api/cellars')).toBe(false);
    expect(isRequestAllowed(CLIMATE, 'GET', '/api/users/me/export')).toBe(false);
    // And the other scopes never grant ingest.
    expect(isRequestAllowed(READ, 'POST', '/api/climate/ingest')).toBe(false);
    expect(isRequestAllowed(BOTH, 'POST', '/api/climate/ingest')).toBe(false);
  });

  test('lights scope reaches its controller\'s stream, frame and status report, and nothing else', () => {
    const LIGHTS = ['lights'];
    expect(SCOPE_ALLOWLIST.lights).toHaveLength(3);
    for (const [method, path] of [
      ['GET', '/api/lights/stream'],
      ['GET', '/api/lights/frame'],
      ['POST', '/api/lights/status'],
      ['GET', '/api/lights/Stream/'],
    ]) {
      expect([method, path, isRequestAllowed(LIGHTS, method, path)]).toEqual([method, path, true]);
    }
    for (const [method, path] of [
      ['POST', '/api/lights/stream'],
      ['POST', '/api/lights/frame'],
      ['GET', '/api/lights/status'],
      ['GET', '/api/lights/stream/x'],
      ['GET', '/api/lights/frames'],
      ['POST', `/api/lights/controllers/${oid}/test`],
      ['GET', '/api/lights/controllers'],
      ['POST', '/api/lights/controllers'],
      ['PUT', `/api/lights/controllers/${oid}`],
      ['DELETE', `/api/lights/controllers/${oid}`],
      ['POST', '/api/climate/ingest'],
      ['GET', '/api/stats/overview'],
      ['GET', '/api/cellars'],
      ['GET', '/api/racks'],
      ['GET', '/api/events/stream'],
      ['POST', '/api/mcp'],
      ['GET', '/api/users/me/export'],
    ]) {
      expect([method, path, isRequestAllowed(LIGHTS, method, path)]).toEqual([method, path, false]);
    }
    // And no other scope reaches the controller routes or the device routes.
    for (const scope of ['read', 'consume', 'write', 'climate']) {
      expect(isRequestAllowed([scope], 'GET', '/api/lights/controllers')).toBe(false);
      expect(isRequestAllowed([scope], 'POST', '/api/lights/controllers')).toBe(false);
      expect(isRequestAllowed([scope], 'DELETE', `/api/lights/controllers/${oid}`)).toBe(false);
      expect(isRequestAllowed([scope], 'POST', `/api/lights/controllers/${oid}/test`)).toBe(false);
      expect(isRequestAllowed([scope], 'GET', '/api/lights/stream')).toBe(false);
      expect(isRequestAllowed([scope], 'GET', '/api/lights/frame')).toBe(false);
      expect(isRequestAllowed([scope], 'POST', '/api/lights/status')).toBe(false);
    }
  });

  test('POST /api/mcp is granted by read AND consume — per-tool authz lives inside the MCP registry', () => {
    expect(isRequestAllowed(READ, 'POST', '/api/mcp')).toBe(true);
    expect(isRequestAllowed(BOTH, 'POST', '/api/mcp')).toBe(true); // read+consume
    // consume tokens reach the endpoint since the consume tools shipped; the
    // registry scope filter decides which tools they actually see.
    expect(isRequestAllowed(CONSUME, 'POST', '/api/mcp')).toBe(true);
    // climate (device credential) still reaches NOTHING but ingest.
    expect(isRequestAllowed(['climate'], 'POST', '/api/mcp')).toBe(false);
    // GET/DELETE are granted since stateful sessions (Phase 4): GET opens the
    // session's SSE stream, DELETE terminates it — both no-ops without a live
    // session bound to this exact token. Sub-paths stay exact-anchored-denied.
    expect(isRequestAllowed(READ, 'GET', '/api/mcp')).toBe(true);
    expect(isRequestAllowed(CONSUME, 'GET', '/api/mcp')).toBe(true);
    expect(isRequestAllowed(READ, 'DELETE', '/api/mcp')).toBe(true);
    expect(isRequestAllowed(['climate'], 'GET', '/api/mcp')).toBe(false);
    expect(isRequestAllowed(READ, 'POST', '/api/mcp/tools')).toBe(false);
    expect(isRequestAllowed(READ, 'GET', '/api/mcp/activity')).toBe(false); // timeline stays JWT-only
  });

  test('write scope: the MCP endpoint and the three moves — no other REST route', () => {
    const WRITE = ['write'];
    const ID = 'a'.repeat(24);
    expect(isRequestAllowed(WRITE, 'POST', '/api/mcp')).toBe(true);
    expect(isRequestAllowed(WRITE, 'GET', '/api/mcp')).toBe(true);   // session SSE stream
    expect(isRequestAllowed(WRITE, 'DELETE', '/api/mcp')).toBe(true); // session termination
    // The moves: to another cellar, into a rack slot, out of one.
    expect(isRequestAllowed(WRITE, 'POST', `/api/bottles/${ID}/move`)).toBe(true);
    expect(isRequestAllowed(WRITE, 'PUT', `/api/racks/${ID}/slots/12`)).toBe(true);
    expect(isRequestAllowed(WRITE, 'DELETE', `/api/racks/${ID}/slots/12`)).toBe(true);
    // Their neighbours stay closed: the bulk move, the in-rack swap, disabling
    // a slot, moving a whole rack's bottles, arranging, editing or deleting.
    expect(isRequestAllowed(WRITE, 'POST', '/api/bottles/bulk/move')).toBe(false);
    expect(isRequestAllowed(WRITE, 'POST', `/api/racks/${ID}/slots/12/move`)).toBe(false);
    expect(isRequestAllowed(WRITE, 'POST', `/api/racks/${ID}/slots/12/disable`)).toBe(false);
    expect(isRequestAllowed(WRITE, 'DELETE', `/api/racks/${ID}/slots/12/disable`)).toBe(false);
    expect(isRequestAllowed(WRITE, 'POST', `/api/racks/${ID}/move-bottles`)).toBe(false);
    expect(isRequestAllowed(WRITE, 'POST', `/api/racks/${ID}/arrange/apply`)).toBe(false);
    expect(isRequestAllowed(WRITE, 'PUT', `/api/racks/${ID}`)).toBe(false);
    expect(isRequestAllowed(WRITE, 'DELETE', `/api/racks/${ID}`)).toBe(false);
    expect(isRequestAllowed(WRITE, 'PUT', `/api/racks/${ID}/slots/1x`)).toBe(false);
    // A slot number has at most nine digits: none that a number cannot hold exactly.
    expect(isRequestAllowed(WRITE, 'PUT', `/api/racks/${ID}/slots/999999999`)).toBe(true);
    expect(isRequestAllowed(WRITE, 'PUT', `/api/racks/${ID}/slots/1000000000`)).toBe(false);
    expect(isRequestAllowed(WRITE, 'DELETE', `/api/racks/${ID}/slots/1000000000000000000000`)).toBe(false);
    expect(isRequestAllowed(WRITE, 'PUT', '/api/racks/not-an-id/slots/1')).toBe(false);
    // Adding bottles: the two exact paths only, never the bulk edits or a sub-route.
    expect(isRequestAllowed(WRITE, 'POST', '/api/bottles')).toBe(true);
    expect(isRequestAllowed(WRITE, 'POST', '/api/bottles/')).toBe(true);
    expect(isRequestAllowed(WRITE, 'POST', '/api/bottles/bulk-add')).toBe(true);
    expect(isRequestAllowed(WRITE, 'POST', '/api/bottles/bulk-add/')).toBe(true);
    expect(isRequestAllowed(WRITE, 'POST', '/api/bottles/bulk-add/x')).toBe(false);
    expect(isRequestAllowed(WRITE, 'PUT', '/api/bottles/bulk-add')).toBe(false);
    expect(isRequestAllowed(WRITE, 'POST', '/api/bottles/bulk')).toBe(false);
    expect(isRequestAllowed(WRITE, 'POST', '/api/bottles/bulk/add')).toBe(false);
    expect(isRequestAllowed(WRITE, 'POST', '/api/bottles/import/confirm')).toBe(false);
    expect(isRequestAllowed(WRITE, 'PUT', '/api/bottles')).toBe(false);
    expect(isRequestAllowed(WRITE, 'PUT', `/api/bottles/${ID}`)).toBe(false);
    expect(isRequestAllowed(WRITE, 'DELETE', `/api/bottles/${ID}`)).toBe(false);
    expect(isRequestAllowed(WRITE, 'POST', `/api/bottles/${ID}/consume`)).toBe(false);
    expect(isRequestAllowed(WRITE, 'GET', '/api/cellars')).toBe(false);
    expect(isRequestAllowed(WRITE, 'GET', '/api/mcp/activity')).toBe(false);
  });

  test('the moves and the add need write: read and consume tokens are refused', () => {
    const ID = 'a'.repeat(24);
    for (const scopes of [READ, CONSUME, BOTH, ['climate'], ['lights']]) {
      expect([scopes, isRequestAllowed(scopes, 'POST', '/api/bottles')]).toEqual([scopes, false]);
      expect([scopes, isRequestAllowed(scopes, 'POST', '/api/bottles/bulk-add')]).toEqual([scopes, false]);
      expect([scopes, isRequestAllowed(scopes, 'POST', `/api/bottles/${ID}/move`)]).toEqual([scopes, false]);
      expect([scopes, isRequestAllowed(scopes, 'PUT', `/api/racks/${ID}/slots/12`)]).toEqual([scopes, false]);
      expect([scopes, isRequestAllowed(scopes, 'DELETE', `/api/racks/${ID}/slots/12`)]).toEqual([scopes, false]);
    }
  });

  test('GET /api/auth/whoami is granted ONLY by read (own account id for HA reauth)', () => {
    expect(isRequestAllowed(READ, 'GET', '/api/auth/whoami')).toBe(true);
    expect(isRequestAllowed(BOTH, 'GET', '/api/auth/whoami')).toBe(true); // read+consume
    expect(isRequestAllowed(CONSUME, 'GET', '/api/auth/whoami')).toBe(false);
    expect(isRequestAllowed(['climate'], 'GET', '/api/auth/whoami')).toBe(false);
    // Never the wider /me even for read.
    expect(isRequestAllowed(READ, 'GET', '/api/auth/me')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// authenticateApiToken
// ---------------------------------------------------------------------------
describe('classifyRequest: the documented reads, and the ones on their way out', () => {
  const oid = 'a'.repeat(24);
  const READ = ['read'];

  test.each([
    '/api/stats/overview', '/api/cellars', '/api/bottles', `/api/bottles/${oid}`,
    '/api/notifications', '/api/notifications/unread-count', '/api/racks',
    '/api/inventory', '/api/events/stream', '/api/auth/whoami',
  ])('GET %s is allowed', (path) => {
    expect(classifyRequest(READ, 'GET', path)).toBe('allowed');
  });

  test.each([
    '/api/stats', '/api/stats/value-history', `/api/cellars/${oid}`, `/api/cellars/${oid}/statistics`,
    '/api/cellars/multi/bottles', '/api/bottles/trash', `/api/bottles/${oid}/lot-history`, '/api/bottles/notanid',
  ])('GET %s is deprecated: still answered, until the sunset', (path) => {
    jest.useFakeTimers({ now: BEFORE_SUNSET });
    try {
      expect(classifyRequest(READ, 'GET', path)).toBe('deprecated');
      expect(isRequestAllowed(READ, 'GET', path)).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a path in another letter case is checked as Express routes it (case-insensitively)', () => {
    // Express routes /api/cellars/:id/Members to the members route: the
    // exclusions must see it too, whatever the case.
    expect(classifyRequest(READ, 'GET', `/api/cellars/${oid}/Members`)).toBe('denied');
    expect(classifyRequest(READ, 'GET', `/api/cellars/${oid}/AUDIT/`)).toBe('denied');
    expect(classifyRequest(READ, 'GET', '/api/bottles/IMPORT/sessions')).toBe('denied');
    expect(classifyRequest(['write'], 'GET', '/API/STATS/OVERVIEW')).toBe('denied');
    // Case changes nothing that was allowed or deprecated.
    expect(classifyRequest(READ, 'GET', '/API/Inventory')).toBe('allowed');
    expect(classifyRequest(READ, 'GET', `/api/bottles/${oid.toUpperCase()}`)).toBe('allowed');
    expect(classifyRequest(READ, 'GET', '/api/Stats/Value-History', BEFORE_SUNSET.getTime())).toBe('deprecated');
  });

  test('from the sunset on, a deprecated route is denied', () => {
    const path = '/api/stats/value-history';
    expect(classifyRequest(READ, 'GET', path, SUNSET.getTime() - 1)).toBe('deprecated');
    expect(classifyRequest(READ, 'GET', path, SUNSET.getTime())).toBe('denied');
    // The documented reads are untouched by the date.
    expect(classifyRequest(READ, 'GET', '/api/stats/overview', SUNSET.getTime() + 1)).toBe('allowed');
  });

  test('a cellar\'s lights take a signed-in session only: no token reaches them, also not through the deprecated cellar reads', () => {
    jest.useFakeTimers({ now: BEFORE_SUNSET });
    try {
      const lights = [
        ['GET', `/api/cellars/${oid}/lights`],
        ['GET', `/api/cellars/${oid}/lights/`],
        ['GET', `/api/cellars/${oid}/Lights`],
        ['POST', `/api/cellars/${oid}/lights/scene`],
        ['HEAD', `/api/cellars/${oid}/lights`],
      ];
      for (const scopes of [READ, ['write'], ['consume'], ['read', 'consume', 'write'], ['lights'], ['climate']]) {
        for (const [method, path] of lights) {
          expect([scopes, method, path, classifyRequest(scopes, method, path)]).toEqual([scopes, method, path, 'denied']);
        }
      }
      // The other cellar reads on their way out still answer until the sunset.
      for (const path of [`/api/cellars/${oid}`, `/api/cellars/${oid}/statistics`, `/api/cellars/${oid}/lightsx`]) {
        expect([path, classifyRequest(READ, 'GET', path)]).toEqual([path, 'deprecated']);
      }
      expect(classifyRequest(READ, 'GET', '/api/cellars')).toBe('allowed');
    } finally {
      jest.useRealTimers();
    }
  });

  test('what was never reachable stays denied', () => {
    expect(classifyRequest(READ, 'GET', `/api/cellars/${oid}/members`)).toBe('denied');
    expect(classifyRequest(READ, 'GET', `/api/cellars/${oid}/audit`)).toBe('denied');
    expect(classifyRequest(READ, 'GET', '/api/bottles/import/sessions')).toBe('denied');
    expect(classifyRequest(READ, 'POST', `/api/cellars/${oid}`)).toBe('denied');
    expect(classifyRequest(['consume'], 'GET', `/api/cellars/${oid}`)).toBe('denied');
    expect(classifyRequest(['write'], 'GET', '/api/stats/value-history')).toBe('denied');
  });
});

describe('authenticateApiToken', () => {
  const RAW = 'cel_' + 'f'.repeat(64);
  const userId = { toString: () => 'u1' };
  const tokenId = { toString: () => 't1' };

  const mockReq = (method = 'GET', baseUrl = '/api/stats', path = '/overview') =>
    ({ method, baseUrl, path, headers: {} });
  const mockRes = () => {
    const res = { status: jest.fn(() => res), json: jest.fn(() => res) };
    return res;
  };
  const activeToken = (over = {}) => ({
    _id: tokenId, user: 'u1', scopes: ['read'], lastUsedAt: null, ...over,
  });
  const activeUser = (over = {}) => ({
    _id: userId, roles: ['user'], plan: 'free', planExpiresAt: null, deletionScheduledFor: null, ...over,
  });
  const selectable = (doc) => ({ select: jest.fn().mockResolvedValue(doc) });

  test('valid token on an allowed route attaches req.user + req.apiToken', async () => {
    ApiToken.findOne.mockResolvedValue(activeToken());
    User.findById.mockReturnValue(selectable(activeUser()));
    const req = mockReq(); const res = mockRes(); const next = jest.fn();

    await authenticateApiToken(req, res, next, RAW);

    expect(ApiToken.findOne).toHaveBeenCalledWith({ tokenHash: ApiToken.hashToken(RAW), revokedAt: null });
    expect(next).toHaveBeenCalled();
    expect(req.user).toEqual({ id: 'u1', roles: ['user'], plan: 'free', planExpiresAt: null });
    expect(req.apiToken).toEqual({ id: 't1', scopes: ['read'] });
    expect(res.status).not.toHaveBeenCalled();
  });

  test('a deprecated route is answered with Deprecation, Sunset and Link; a documented one without', async () => {
    jest.useFakeTimers({ now: BEFORE_SUNSET });
    const headersFor = async (baseUrl, path) => {
      ApiToken.findOne.mockResolvedValue(activeToken());
      User.findById.mockReturnValue(selectable(activeUser()));
      const headers = {};
      const res = { ...mockRes(), setHeader: jest.fn((k, val) => { headers[k] = val; }), on: jest.fn() };
      const next = jest.fn();
      await authenticateApiToken(mockReq('GET', baseUrl, path), res, next, RAW);
      expect(next).toHaveBeenCalled();
      return headers;
    };
    const old = await headersFor('/api/stats', '/value-history');
    expect(old.Deprecation).toMatch(/^@\d+$/);
    expect(old.Sunset).toBe(SUNSET.toUTCString());
    expect(old.Link).toMatch(/\/developers>; rel="deprecation"/);
    expect(await headersFor('/api/stats', '/overview')).toEqual({});
    jest.useRealTimers();
  });

  test('a deprecated route, once answered, is marked on the token that called it; a documented one is not', async () => {
    jest.useFakeTimers({ now: BEFORE_SUNSET });
    const run = async (baseUrl, path) => {
      const token = activeToken();
      ApiToken.findOne.mockResolvedValue(token);
      User.findById.mockReturnValue(selectable(activeUser()));
      const handlers = {};
      const res = { ...mockRes(), setHeader: jest.fn(), on: jest.fn((event, fn) => { handlers[event] = fn; }) };
      const req = mockReq('GET', baseUrl, path);
      const next = jest.fn();
      await authenticateApiToken(req, res, next, RAW);
      expect(next).toHaveBeenCalled();
      return { token, req, res, handlers };
    };

    const old = await run('/api/cellars', `/${'a'.repeat(24)}`);
    expect(markTokenDeprecatedUse).not.toHaveBeenCalled(); // not before it is answered
    old.handlers.finish();
    expect(markTokenDeprecatedUse).toHaveBeenCalledWith(old.token, old.req, old.res);

    markTokenDeprecatedUse.mockClear();
    const documented = await run('/api/stats', '/overview');
    expect(documented.handlers.finish).toBeUndefined();
    expect(markTokenDeprecatedUse).not.toHaveBeenCalled();
  });

  test('a cellar\'s lights, as the router mounted at /api/cellars/:id/lights sees them: read and write tokens → 403, nothing reached', async () => {
    jest.useFakeTimers({ now: BEFORE_SUNSET });
    const oid = 'a'.repeat(24);
    for (const [scopes, method, path] of [[['read'], 'GET', '/'], [['write'], 'POST', '/scene'], [['read', 'write'], 'POST', '/scene']]) {
      ApiToken.findOne.mockResolvedValue(activeToken({ scopes }));
      User.findById.mockReturnValue(selectable(activeUser()));
      const res = { ...mockRes(), setHeader: jest.fn(), on: jest.fn() };
      const next = jest.fn();
      await authenticateApiToken(mockReq(method, `/api/cellars/${oid}/lights`, path), res, next, RAW);
      expect([scopes, method, res.status.mock.calls[0]?.[0]]).toEqual([scopes, method, 403]);
      expect(res.json).toHaveBeenCalledWith({ error: 'API token scope insufficient for this request' });
      expect(res.setHeader).not.toHaveBeenCalled(); // refused, not answered as deprecated
      expect(next).not.toHaveBeenCalled();
    }
    jest.useRealTimers();
  });

  test('unknown or revoked token → 401 (findOne filters revokedAt null)', async () => {
    ApiToken.findOne.mockResolvedValue(null);
    const req = mockReq(); const res = mockRes(); const next = jest.fn();

    await authenticateApiToken(req, res, next, RAW);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('token whose user is gone → 401', async () => {
    ApiToken.findOne.mockResolvedValue(activeToken());
    User.findById.mockReturnValue(selectable(null));
    const res = mockRes(); const next = jest.fn();

    await authenticateApiToken(mockReq(), res, next, RAW);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('token whose user has a pending deletion → 401', async () => {
    ApiToken.findOne.mockResolvedValue(activeToken());
    User.findById.mockReturnValue(selectable(activeUser({ deletionScheduledFor: new Date() })));
    const res = mockRes(); const next = jest.fn();

    await authenticateApiToken(mockReq(), res, next, RAW);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  // ── OAuth connections (origin:'oauth') ────────────────────────────────────
  // An OAuth access token is a cel_ token PLUS an expiry and a single audience.
  test('an EXPIRED OAuth access token → 401 (drives the client to refresh)', async () => {
    ApiToken.findOne.mockResolvedValue(activeToken({ origin: 'oauth', expiresAt: new Date(Date.now() - 1000) }));
    User.findById.mockReturnValue(selectable(activeUser()));
    const res = mockRes(); const next = jest.fn();

    await authenticateApiToken(mockReq('POST', '/api/mcp', '/'), res, next, RAW);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('a personal PAT (expiresAt null) never expires', async () => {
    ApiToken.findOne.mockResolvedValue(activeToken({ expiresAt: null }));
    User.findById.mockReturnValue(selectable(activeUser()));
    const next = jest.fn();
    await authenticateApiToken(mockReq(), mockRes(), next, RAW);
    expect(next).toHaveBeenCalled();
  });

  test('an OAuth token is confined to POST /api/mcp — its RFC 8707 audience', async () => {
    ApiToken.findOne.mockResolvedValue(activeToken({ origin: 'oauth', expiresAt: new Date(Date.now() + 60000) }));
    User.findById.mockReturnValue(selectable(activeUser()));
    const next = jest.fn();
    await authenticateApiToken(mockReq('POST', '/api/mcp', '/'), mockRes(), next, RAW);
    expect(next).toHaveBeenCalled(); // its own audience: allowed
  });

  test('an OAuth token CANNOT use the REST routes its read scope would otherwise grant', async () => {
    // The consent screen promised the MCP endpoint — not the whole read surface.
    for (const [method, baseUrl, path] of [
      ['GET', '/api/stats', '/overview'],
      ['GET', '/api/cellars', '/'],
      ['GET', '/api/bottles', '/'],
      ['GET', '/api/auth', '/whoami'],
    ]) {
      ApiToken.findOne.mockResolvedValue(activeToken({ origin: 'oauth', expiresAt: new Date(Date.now() + 60000) }));
      User.findById.mockReturnValue(selectable(activeUser()));
      const res = mockRes(); const next = jest.fn();
      await authenticateApiToken(mockReq(method, baseUrl, path), res, next, RAW);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(next).not.toHaveBeenCalled();
    }
  });

  test('an OAuth token with the write scope CANNOT use the REST writes a personal write token reaches', async () => {
    const ID = 'a'.repeat(24);
    for (const [method, baseUrl, path] of [
      ['POST', '/api/bottles', '/'],
      ['POST', '/api/bottles', '/bulk-add'],
      ['POST', '/api/bottles', `/${ID}/move`],
      ['PUT', '/api/racks', `/${ID}/slots/3`],
      ['DELETE', '/api/racks', `/${ID}/slots/3`],
    ]) {
      ApiToken.findOne.mockResolvedValue(activeToken({ origin: 'oauth', scopes: ['read', 'consume', 'write'], expiresAt: new Date(Date.now() + 60000) }));
      User.findById.mockReturnValue(selectable(activeUser()));
      const res = mockRes(); const next = jest.fn();
      await authenticateApiToken(mockReq(method, baseUrl, path), res, next, RAW);
      expect([method, path, res.status.mock.calls[0]]).toEqual([method, path, [403]]);
      expect(next).not.toHaveBeenCalled();
      // The same request with a personal write token goes through.
      ApiToken.findOne.mockResolvedValue(activeToken({ scopes: ['write'] }));
      User.findById.mockReturnValue(selectable(activeUser()));
      const ok = jest.fn();
      await authenticateApiToken(mockReq(method, baseUrl, path), mockRes(), ok, RAW);
      expect([method, path, ok.mock.calls.length]).toEqual([method, path, 1]);
    }
  });

  test('a personal read PAT still reaches those same REST routes (unaffected)', async () => {
    ApiToken.findOne.mockResolvedValue(activeToken()); // origin defaults to personal
    User.findById.mockReturnValue(selectable(activeUser()));
    const next = jest.fn();
    await authenticateApiToken(mockReq('GET', '/api/stats', '/overview'), mockRes(), next, RAW);
    expect(next).toHaveBeenCalled();
  });

  test('valid token on a NON-allowlisted route → 403, req.user never attached', async () => {
    ApiToken.findOne.mockResolvedValue(activeToken());
    User.findById.mockReturnValue(selectable(activeUser()));
    const req = mockReq('GET', '/api/users', '/me/export');
    const res = mockRes(); const next = jest.fn();

    await authenticateApiToken(req, res, next, RAW);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
    expect(req.user).toBeUndefined();
  });

  test('expired plan is downgraded to free (same as the JWT path)', async () => {
    ApiToken.findOne.mockResolvedValue(activeToken());
    User.findById.mockReturnValue(selectable(activeUser({
      plan: 'patron', planExpiresAt: new Date(Date.now() - 1000),
    })));
    const req = mockReq(); const res = mockRes(); const next = jest.fn();

    await authenticateApiToken(req, res, next, RAW);

    expect(next).toHaveBeenCalled();
    expect(req.user.plan).toBe('free');
  });

  describe('usage bookkeeping: lastUsedAt hourly, token.used once a day', () => {
    // A fixed clock: 2026-09-26 10:00 UTC.
    beforeEach(() => jest.useFakeTimers({ now: new Date('2026-09-26T10:00:00Z') }));
    afterEach(() => jest.useRealTimers());
    const use = async (lastUsedAt) => {
      ApiToken.findOne.mockResolvedValue(activeToken({ lastUsedAt }));
      User.findById.mockReturnValue(selectable(activeUser()));
      await authenticateApiToken(mockReq(), mockRes(), jest.fn(), RAW);
    };

    test('used within the hour: no write, no audit', async () => {
      await use(new Date('2026-09-26T09:30:00Z'));
      expect(ApiToken.updateOne).not.toHaveBeenCalled();
      expect(logAudit).not.toHaveBeenCalled();
    });

    test('stale but already used today: lastUsedAt is written, no second token.used today', async () => {
      await use(new Date('2026-09-26T07:59:00Z'));
      expect(ApiToken.updateOne).toHaveBeenCalledTimes(1);
      expect(logAudit).not.toHaveBeenCalled();
    });

    test('the first use of the day: write + one token.used with the token id, never the token', async () => {
      await use(new Date('2026-09-25T23:30:00Z'));
      expect(ApiToken.updateOne).toHaveBeenCalledTimes(1);
      expect(logAudit).toHaveBeenCalledWith(expect.anything(), 'token.used', { type: 'apiToken', id: tokenId }, {});
      expect(JSON.stringify(logAudit.mock.calls)).not.toContain(RAW);
    });

    test('a token never used before is audited on its first use', async () => {
      await use(null);
      expect(ApiToken.updateOne).toHaveBeenCalledTimes(1);
      expect(logAudit).toHaveBeenCalledTimes(1);
    });

    // Release audit 2026-09-27 (L): the daily entry sat inside the hourly
    // throttle — a token used at 23:50 and again at 00:20, its only use that
    // day, had no token.used for the new day.
    test('a use within the hour but on a new UTC day is still audited, and lastUsedAt written', async () => {
      jest.setSystemTime(new Date('2026-09-26T00:20:00Z'));
      await use(new Date('2026-09-25T23:50:00Z'));
      expect(ApiToken.updateOne).toHaveBeenCalledTimes(1);
      expect(logAudit).toHaveBeenCalledTimes(1);
    });

    test('a token polling all day long writes lastUsedAt every time the hour is up, token.used once', async () => {
      let lastUsedAt = new Date('2026-09-25T23:10:00Z');
      ApiToken.updateOne.mockImplementation((q, u) => { lastUsedAt = u.$set.lastUsedAt; return Promise.resolve({}); });
      let polls = 0;
      for (let t = Date.UTC(2026, 8, 26, 0, 15); t < Date.UTC(2026, 8, 27); t += 65 * 60 * 1000) {
        jest.setSystemTime(new Date(t));
        await use(lastUsedAt);
        polls++;
      }
      expect(polls).toBeGreaterThan(20);
      expect(ApiToken.updateOne).toHaveBeenCalledTimes(polls);
      expect(logAudit).toHaveBeenCalledTimes(1);
      // ...and the owner's active day once, with the day's first use.
      expect(touchLastActive).toHaveBeenCalledTimes(1);
    });

    // An integration at work is the member using Cellarion (User.lastActiveAt).
    test('the first use of the day also records the owner\'s active day; other uses that day do not', async () => {
      await use(new Date('2026-09-25T23:30:00Z'));
      expect(touchLastActive).toHaveBeenCalledWith(userId, new Date('2026-09-26T10:00:00Z'));

      touchLastActive.mockClear();
      await use(new Date('2026-09-26T07:59:00Z'));
      await use(new Date('2026-09-26T09:30:00Z'));
      expect(touchLastActive).not.toHaveBeenCalled();
    });
  });
});

describe('self-revoke (DELETE /api/tokens/self) is reachable by every scope, and nothing else under /api/tokens is', () => {
  // A device token passes this allowlist too; the route itself then refuses
  // it (routes/tokens.js), because a device is retired with its device row.
  test.each([['read'], ['consume'], ['write'], ['climate'], ['lights']])('scope %s may revoke its own token', (scope) => {
    expect(isRequestAllowed([scope], 'DELETE', '/api/tokens/self')).toBe(true);
    expect(isRequestAllowed([scope], 'DELETE', '/api/tokens/self/')).toBe(true);
  });

  test('the token list, another token by id, and creating tokens stay session-only', () => {
    for (const scope of ['read', 'consume', 'write', 'climate', 'lights']) {
      expect(isRequestAllowed([scope], 'GET', '/api/tokens')).toBe(false);
      expect(isRequestAllowed([scope], 'DELETE', `/api/tokens/${'a'.repeat(24)}`)).toBe(false);
      expect(isRequestAllowed([scope], 'DELETE', '/api/tokens/selfish')).toBe(false);
      expect(isRequestAllowed([scope], 'POST', '/api/tokens')).toBe(false);
      expect(isRequestAllowed([scope], 'GET', '/api/tokens/self')).toBe(false);
    }
  });
});

// The real middleware path for the self-revoke route (post-ship audit
// 2026-09-12 L2): the OAuth audience confinement must run BEFORE the
// self-revoke short-circuit, and a personal token must reach the handler
// with a string id.
describe('authenticateApiToken × DELETE /api/tokens/self', () => {
  const RAW = 'cel_' + 'e'.repeat(64);
  const mockRes = () => { const res = { status: jest.fn(() => res), json: jest.fn(() => res) }; return res; };
  const req = () => ({ method: 'DELETE', baseUrl: '/api/tokens', path: '/self', headers: {} });
  const selectable = (doc) => ({ select: jest.fn().mockResolvedValue(doc) });
  const user = { _id: { toString: () => 'u1' }, roles: ['user'], plan: 'free', planExpiresAt: null, deletionScheduledFor: null };

  test('an OAuth-issued token is confined to the MCP endpoint — 403, never the handler', async () => {
    ApiToken.findOne.mockResolvedValue({ _id: { toString: () => 't1' }, user: 'u1', scopes: ['read', 'write'], origin: 'oauth', lastUsedAt: null });
    User.findById.mockReturnValue(selectable(user));
    const r = req(); const res = mockRes(); const next = jest.fn();
    await authenticateApiToken(r, res, next, RAW);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json.mock.calls[0][0].error).toMatch(/MCP endpoint/);
  });

  test('a personal token of ANY scope reaches the handler with a string id', async () => {
    for (const scopes of [['read'], ['consume'], ['climate']]) {
      ApiToken.findOne.mockResolvedValue({ _id: { toString: () => 't1' }, user: 'u1', scopes, lastUsedAt: null });
      User.findById.mockReturnValue(selectable(user));
      const r = req(); const res = mockRes(); const next = jest.fn();
      await authenticateApiToken(r, res, next, RAW);
      expect(next).toHaveBeenCalled();
      expect(r.apiToken).toEqual({ id: 't1', scopes });
    }
  });
});
