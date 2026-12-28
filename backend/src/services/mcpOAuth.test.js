/**
 * OAuth AS helpers — the security-critical primitives run for REAL (no mocks):
 * the S256 PKCE transform + constant-time verify, scope narrowing, exact
 * redirect-URI matching, and the shape of the discovery documents. A bug in any
 * of these is an auth bypass, so they are pinned against RFC test vectors.
 */
process.env.JWT_SECRET = 'test-secret';

const crypto = require('crypto');
const oauth = require('./mcpOAuth');
const ApiToken = require('../models/ApiToken');
const { ADDON_SCOPES } = require('../config/addOnRights');
const featureFlags = require('../config/featureFlags');

beforeAll(() => { process.env.FRONTEND_URL = 'https://cellarion.app'; });

describe('PKCE (RFC 7636)', () => {
  // The canonical RFC 7636 Appendix B test vector.
  const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

  test('s256 matches the RFC vector', () => {
    expect(oauth.s256(VERIFIER)).toBe(CHALLENGE);
  });

  test('verifyPkce accepts the matching verifier, rejects everything else', () => {
    expect(oauth.verifyPkce(VERIFIER, CHALLENGE)).toBe(true);
    expect(oauth.verifyPkce(VERIFIER + 'x', CHALLENGE)).toBe(false); // wrong verifier
    expect(oauth.verifyPkce(VERIFIER, CHALLENGE.slice(0, -1) + 'X')).toBe(false); // wrong challenge
    expect(oauth.verifyPkce('short', CHALLENGE)).toBe(false); // < 43 chars → rejected
    expect(oauth.verifyPkce('a'.repeat(200), CHALLENGE)).toBe(false); // > 128 chars
    expect(oauth.verifyPkce('bad chars!! not unreserved padding padding padding', CHALLENGE)).toBe(false);
    expect(oauth.verifyPkce(null, CHALLENGE)).toBe(false);
    expect(oauth.verifyPkce(VERIFIER, '')).toBe(false);
    expect(oauth.verifyPkce(VERIFIER, null)).toBe(false);
  });

  test('a freshly generated verifier round-trips', () => {
    const verifier = crypto.randomBytes(32).toString('base64url'); // 43 chars, unreserved
    expect(oauth.verifyPkce(verifier, oauth.s256(verifier))).toBe(true);
  });
});

describe('grantedScopes — narrow only, read floor', () => {
  test('keeps only cel_ scopes, drops unknown + offline_access', () => {
    expect(oauth.grantedScopes('read write')).toEqual(['read', 'write']);
    expect(oauth.grantedScopes('read consume write')).toEqual(['read', 'consume', 'write']);
    expect(oauth.grantedScopes('read offline_access')).toEqual(['read']); // offline_access is not a cel_ scope
    expect(oauth.grantedScopes('bogus admin')).toEqual(['read']); // unknown → floor to read
    expect(oauth.grantedScopes('')).toEqual(['read']);
    expect(oauth.grantedScopes(undefined)).toEqual(['read']);
    expect(oauth.grantedScopes('write write')).toEqual(['write']); // deduped
  });

  test('a client asking only for add-on rights over MCP is offered read, as for any unknown word', () => {
    for (const right of ADDON_SCOPES) expect(oauth.grantedScopes(right)).toEqual(['read']);
    expect(oauth.grantedScopes(ADDON_SCOPES.join(' '))).toEqual(['read']);
    // Beside a scope it may have, an add-on right adds nothing.
    expect(oauth.grantedScopes(`write ${ADDON_SCOPES.join(' ')}`)).toEqual(['write']);
  });
});

describe('clientTerms — the client\'s own row decides what its keys are for', () => {
  const AI_TERMS = {
    consentPath: '/connect-ai/authorize',
    resource: 'https://cellarion.app/api/mcp',
    resourceName: 'the MCP endpoint URL',
    floor: 'read',
    connectionName: 'Claude (AI)',
    connectionsLabel: 'active AI connections',
  };
  // Lists its rights in another order than config/addOnRights does.
  const addOn = (over = {}) => ({ clientName: 'Wine Journal', audience: 'api', scopes: ['cellar_read', 'wishlist_add'], ...over });

  test.each([
    ['without the mark', {}],
    ['with null for a mark', { audience: null }],
    ['with an empty mark', { audience: '' }],
    ['marked "mcp"', { audience: 'mcp' }],
    ['marked "API"', { audience: 'API' }],
    ['with a list of rights but no mark', { scopes: ['wishlist_add', 'cellar_read'] }],
  ])('a client %s gets the terms of an AI connection', (_label, row) => {
    const { offered, ...terms } = oauth.clientTerms({ clientName: 'Claude', ...row });
    // Strict: an `audience` key, even an undefined one, is a difference.
    expect(terms).toStrictEqual(AI_TERMS);
    expect(offered('write consume read')).toEqual(['read', 'consume', 'write']);
    expect(offered('write cellar_read')).toEqual(['write']);
    expect(offered('')).toEqual(['read']);
  });

  test('a client marked "api" gets the terms of an add-on', () => {
    const { offered, ...terms } = oauth.clientTerms(addOn());
    expect(terms).toStrictEqual({
      audience: 'api',
      consentPath: '/add-ons/connect',
      resource: 'https://cellarion.app/api',
      resourceName: 'the API URL',
      floor: 'identity',
      connectionName: 'Wine Journal',
    });
  });

  test.each([
    ['nothing', undefined, ['identity']],
    ['an empty scope', '', ['identity']],
    ['the scopes of an AI connection', 'read consume write', ['identity']],
    ['a right outside its list', 'bottles_add', ['identity']],
    ['rights inside and outside its list', 'wine_match cellar_read bottles_add', ['identity', 'cellar_read']],
    ['all its rights, out of order and one twice', 'cellar_read wishlist_add identity cellar_read', ['identity', 'wishlist_add', 'cellar_read']],
  ])('an add-on is offered identity and what it asks for inside its own list: %s', (_label, asked, offered) => {
    expect(oauth.clientTerms(addOn()).offered(asked)).toEqual(offered);
  });

  test('an add-on\'s list can hold back rights but never add an AI connection\'s scopes', () => {
    const everything = ['read', 'consume', 'write', ...ADDON_SCOPES].join(' ');
    expect(oauth.clientTerms(addOn({ scopes: undefined })).offered(everything)).toEqual(['identity']);
    expect(oauth.clientTerms(addOn({ scopes: ['read', 'write', 'wishlist_add'] })).offered(everything)).toEqual(['identity', 'wishlist_add']);
  });

  test('a client without a name still gives its key one', () => {
    expect(oauth.clientTerms({ clientName: null }).connectionName).toBe('Connected AI');
    expect(oauth.clientTerms(addOn({ clientName: null })).connectionName).toBe('Add-on');
  });

  test('a 200-character client name gives a name of 100, which a token can store', () => {
    const clientName = 'x'.repeat(200); // the most /register keeps
    const ai = oauth.clientTerms({ clientName }).connectionName;
    const addOnName = oauth.clientTerms(addOn({ clientName })).connectionName;
    expect(ai).toBe(`${'x'.repeat(95)} (AI)`);
    expect(addOnName).toBe('x'.repeat(100));
    for (const name of [ai, addOnName]) {
      expect(new ApiToken({ name }).validateSync('name')).toBeUndefined();
    }
  });
});

describe('scopesLeft — what a client still has of what a member approved', () => {
  test('an add-on: only what its row still lists, and identity', () => {
    const row = { audience: 'api', scopes: ['cellar_read', 'bottles_add'] };
    expect(oauth.scopesLeft(row, ['identity', 'wishlist_add', 'cellar_read'])).toEqual(['identity', 'cellar_read']);
    expect(oauth.scopesLeft({ audience: 'api' }, ['identity', 'cellar_read'])).toEqual(['identity']);
  });

  test('an AI connection: the approved list itself, untouched', () => {
    const approved = ['write', 'consume'];
    expect(oauth.scopesLeft({ clientName: 'Claude' }, approved)).toBe(approved);
  });
});

describe('isAddOnClosedTo — the switch reaches add-ons only', () => {
  afterAll(() => featureFlags.set({}));

  // Who the super admin is, and what `superadmin` means for them: services/featureAccess.test.js.
  test.each([['off', true], ['superadmin', true], ['beta', false], ['everyone', false]])('add-ons %s, for nobody in particular', async (state, closed) => {
    featureFlags.set({ addOns: { state } });
    expect(await oauth.isAddOnClosedTo({ audience: 'api' }, null)).toBe(closed);
    const whose = jest.fn();
    // Whose request it is, is looked up wherever add-ons are closed to members, whether that can change the answer or not.
    expect(await oauth.isAddOnClosedTo({ audience: 'api' }, whose)).toBe(closed);
    expect(whose).toHaveBeenCalledTimes(closed ? 1 : 0);
    whose.mockClear();
    for (const client of [{}, { audience: null }, { audience: 'mcp' }]) expect(await oauth.isAddOnClosedTo(client, whose)).toBe(false);
    expect(whose).not.toHaveBeenCalled();
  });
});

describe('isAllowedRedirectUri — https, or http on this machine', () => {
  test.each([
    'https://claude.ai/api/mcp/auth_callback', 'http://localhost/cb', 'http://localhost:3000/cb', 'http://127.0.0.1:1410/cb', 'http://[::1]:8080/cb',
  ])('%s may be registered', (uri) => {
    expect(oauth.isAllowedRedirectUri(uri)).toBe(true);
  });

  test.each([
    'http://evil.example/cb', 'http://localhost.evil.example/cb', 'http://127.0.0.2/cb', 'javascript:alert(1)', 'com.example.app:/cb', '/cb', '', undefined,
  ])('%s may not', (uri) => {
    expect(oauth.isAllowedRedirectUri(uri)).toBe(false);
  });
});

describe('redirectUriRegistered — exact match only', () => {
  const client = { redirectUris: ['https://claude.ai/api/mcp/auth_callback', 'http://127.0.0.1:1410/callback'] };
  test('exact match passes; anything else fails', () => {
    expect(oauth.redirectUriRegistered(client, 'https://claude.ai/api/mcp/auth_callback')).toBe(true);
    expect(oauth.redirectUriRegistered(client, 'https://claude.ai/api/mcp/auth_callback/')).toBe(false); // trailing slash
    expect(oauth.redirectUriRegistered(client, 'https://claude.ai/api/mcp/auth_callback?x=1')).toBe(false);
    expect(oauth.redirectUriRegistered(client, 'https://evil.example/cb')).toBe(false);
    expect(oauth.redirectUriRegistered({ redirectUris: [] }, 'https://claude.ai/api/mcp/auth_callback')).toBe(false);
    expect(oauth.redirectUriRegistered(null, 'x')).toBe(false);
  });
});

describe('discovery documents', () => {
  test('AS metadata advertises exactly the supported grants + S256 PKCE', () => {
    const m = oauth.authServerMetadata();
    expect(m.issuer).toBe('https://cellarion.app');
    expect(m.authorization_endpoint).toBe('https://cellarion.app/api/mcp/oauth/authorize');
    expect(m.token_endpoint).toBe('https://cellarion.app/api/mcp/oauth/token');
    expect(m.registration_endpoint).toBe('https://cellarion.app/api/mcp/oauth/register');
    expect(m.response_types_supported).toEqual(['code']);
    expect(m.grant_types_supported).toEqual(['authorization_code', 'refresh_token']);
    expect(m.code_challenge_methods_supported).toEqual(['S256']); // never 'plain'
    expect(m.token_endpoint_auth_methods_supported).toContain('none'); // public clients
  });

  test('AS metadata lists the three client authentication methods for /token and /revoke', () => {
    const m = oauth.authServerMetadata();
    const methods = ['none', 'client_secret_post', 'client_secret_basic'];
    expect(m.token_endpoint_auth_methods_supported).toEqual(methods);
    // An absent revocation list reads as client_secret_basic only (RFC 8414 §2).
    expect(m.revocation_endpoint_auth_methods_supported).toEqual(methods);
    expect(oauth.CLIENT_AUTH_METHODS).toEqual(methods);
  });

  test('PRM resource is the MCP URL and points at the AS', () => {
    const m = oauth.protectedResourceMetadata();
    expect(m.resource).toBe('https://cellarion.app/api/mcp');
    expect(m.authorization_servers).toEqual(['https://cellarion.app']);
    expect(m.bearer_methods_supported).toEqual(['header']);
  });

  test('both discovery documents advertise read, consume, write and offline_access, nothing else', () => {
    const advertised = ['read', 'consume', 'write', 'offline_access'];
    expect(oauth.authServerMetadata().scopes_supported).toEqual(advertised);
    expect(oauth.protectedResourceMetadata().scopes_supported).toEqual(advertised);
  });
});

describe('parseClientBasicAuth — client credentials in an HTTP Basic header (RFC 6749 §2.3.1)', () => {
  const form = (s) => encodeURIComponent(s).replace(/%20/g, '+');
  const basic = (raw) => `Basic ${Buffer.from(raw, 'utf8').toString('base64')}`;
  const MALFORMED = { malformed: true };

  test('no header, or another scheme, is not a Basic attempt', () => {
    expect(oauth.parseClientBasicAuth(undefined)).toBeNull();
    expect(oauth.parseClientBasicAuth('')).toBeNull();
    expect(oauth.parseClientBasicAuth('Bearer cel_abc')).toBeNull();
    expect(oauth.parseClientBasicAuth('Basicx abc')).toBeNull();
  });

  test('reads the id and secret, the scheme in any case', () => {
    expect(oauth.parseClientBasicAuth(basic('mcpc_abc:s3cret'))).toEqual({ clientId: 'mcpc_abc', clientSecret: 's3cret' });
    expect(oauth.parseClientBasicAuth(basic('mcpc_abc:s3cret').replace('Basic', 'bAsIc'))).toEqual({ clientId: 'mcpc_abc', clientSecret: 's3cret' });
  });

  test('each part is form-urlencoded before joining and decoded after splitting on the FIRST colon', () => {
    const id = 'id:with colon+plus';
    const secret = 'p@ss: w%rd/+=é';
    expect(oauth.parseClientBasicAuth(basic(`${form(id)}:${form(secret)}`))).toEqual({ clientId: id, clientSecret: secret });
    // A secret sent with a raw colon still splits at the first one.
    expect(oauth.parseClientBasicAuth(basic('mcpc_abc:a:b'))).toEqual({ clientId: 'mcpc_abc', clientSecret: 'a:b' });
  });

  test('an empty secret is read as empty (a public client)', () => {
    expect(oauth.parseClientBasicAuth(basic('mcpc_abc:'))).toEqual({ clientId: 'mcpc_abc', clientSecret: '' });
  });

  test.each([
    ['no credentials', 'Basic'],
    ['only spaces after the scheme', 'Basic    '],
    ['not base64', 'Basic !!!not*base64!!!'],
    // 'YTp=' decodes to "a:" (Node drops the stray bits) but is not the
    // base64 of anything: read leniently it would be client "a", no secret.
    ['base64 that does not round-trip', 'Basic YTp='],
    ['no colon', basic('mcpc_abc')],
    ['an empty id', basic(':s3cret')],
    ['broken percent-encoding in the id', basic('%zz:s3cret')],
    ['broken percent-encoding in the secret', basic('mcpc_abc:%E0%A4%A')],
  ])('%s → malformed', (_label, header) => {
    expect(oauth.parseClientBasicAuth(header)).toEqual(MALFORMED);
  });

  test('a header over the bound is malformed without being decoded', () => {
    const fromSpy = jest.spyOn(Buffer, 'from');
    try {
      const header = basic(`mcpc_abc:${'x'.repeat(oauth.MAX_BASIC_AUTH_HEADER_LEN)}`);
      fromSpy.mockClear();
      expect(oauth.parseClientBasicAuth(header)).toEqual(MALFORMED);
      expect(fromSpy).not.toHaveBeenCalled();
    } finally {
      fromSpy.mockRestore();
    }
  });
});

describe('rotateCredentials + tokenResponse', () => {
  const ROW = 'a1'.repeat(12);

  test('a refresh token names its connection, and only one we signed does', () => {
    const { refresh } = oauth.rotateCredentials(ROW).raw;
    expect(oauth.connectionOfRefreshToken(refresh)).toBe(ROW);
    const [, random, mac] = refresh.split('.');
    const forged = [
      `${'b2'.repeat(12)}.${random}.${mac}`,
      `${ROW}.${'0'.repeat(64)}.${mac}`,
      `${ROW}.${random}.${'A'.repeat(43)}`,
      `${ROW}.${random}`,
      random,
      '',
      undefined,
    ];
    expect(forged.map(oauth.connectionOfRefreshToken)).toEqual(forged.map(() => null));
  });

  test('mints a cel_ access token, stores only hashes, ~1h expiry', () => {
    const before = Date.now();
    const cred = oauth.rotateCredentials(ROW);
    expect(cred.raw.access).toMatch(/^cel_[a-f0-9]{64}$/);
    expect(cred.raw.refresh).toMatch(/^[a-f0-9]{24}\.[a-f0-9]{64}\.[\w-]{43}$/); // no cel_ prefix
    // The stored fields are HASHES, never the raw tokens.
    expect(cred.fields.tokenHash).toBe(crypto.createHash('sha256').update(cred.raw.access).digest('hex'));
    expect(cred.fields.refreshTokenHash).toBe(crypto.createHash('sha256').update(cred.raw.refresh).digest('hex'));
    expect(cred.fields.tokenHash).not.toContain(cred.raw.access);
    const ttl = cred.fields.expiresAt.getTime() - before;
    expect(ttl).toBeGreaterThan(59 * 60 * 1000);
    expect(ttl).toBeLessThanOrEqual(60 * 60 * 1000 + 1000);
  });

  test('tokenResponse is the RFC 6749 §5.1 shape', () => {
    const r = oauth.tokenResponse('cel_abc', 'refresh123', ['read', 'write']);
    expect(r).toEqual({
      access_token: 'cel_abc',
      token_type: 'bearer',
      expires_in: oauth.ACCESS_TOKEN_TTL_SEC,
      refresh_token: 'refresh123',
      scope: 'read write',
    });
  });
});
