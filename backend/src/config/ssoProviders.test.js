/**
 * config/ssoProviders — which sign-in providers the install offers, and
 * whether a sign-in stored on an account can be used here now.
 */
const { googleOffered, oidcOffered, oidcIssuer, offersSignIn } = require('./ssoProviders');

const ISSUER = 'https://id.example.com';
const SETTINGS = {
  GOOGLE_CLIENT_ID: 'google-id',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  OIDC_CLIENT_ID: 'oidc-id',
  OIDC_CLIENT_SECRET: 'oidc-secret',
  OIDC_ISSUER: ISSUER,
  OIDC_AUTHORIZATION_URL: `${ISSUER}/authorize`,
  OIDC_TOKEN_URL: `${ISSUER}/token`,
  OIDC_USERINFO_URL: `${ISSUER}/userinfo`,
};
const GOOGLE_SETTINGS = Object.keys(SETTINGS).filter((key) => key.startsWith('GOOGLE_'));
const OIDC_SETTINGS = Object.keys(SETTINGS).filter((key) => key.startsWith('OIDC_'));

const savedEnv = {};
beforeAll(() => { for (const key of Object.keys(SETTINGS)) savedEnv[key] = process.env[key]; });
beforeEach(() => { Object.assign(process.env, SETTINGS); });
afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test('with every setting present both providers are offered', () => {
  expect([googleOffered(), oidcOffered(), oidcIssuer()]).toEqual([true, true, ISSUER]);
});

test.each(GOOGLE_SETTINGS)('Google is not offered without %s, and OIDC is untouched', (setting) => {
  delete process.env[setting];
  expect([googleOffered(), oidcOffered()]).toEqual([false, true]);
});

test.each(OIDC_SETTINGS)('OIDC is not offered without %s, and Google is untouched', (setting) => {
  delete process.env[setting];
  expect([googleOffered(), oidcOffered()]).toEqual([true, false]);
});

test('an install with no settings offers neither, and has no issuer', () => {
  for (const key of Object.keys(SETTINGS)) delete process.env[key];
  expect([googleOffered(), oidcOffered(), oidcIssuer()]).toEqual([false, false, null]);
});

describe('offersSignIn', () => {
  const google = { provider: 'google', providerId: 'g-1' };
  const oidc = { provider: 'oidc', providerId: 's-1', issuer: ISSUER };

  test('a stored Google or OIDC sign-in can be used while its provider is offered', () => {
    expect([offersSignIn(google), offersSignIn(oidc)]).toEqual([true, true]);
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.OIDC_USERINFO_URL;
    expect([offersSignIn(google), offersSignIn(oidc)]).toEqual([false, false]);
  });

  test('an OIDC sign-in of another issuer, or of none, cannot', () => {
    expect(offersSignIn({ ...oidc, issuer: 'https://old.example.com' })).toBe(false);
    expect(offersSignIn({ provider: 'oidc', providerId: 's-1' })).toBe(false);
  });

  test('anything else cannot', () => {
    expect([offersSignIn(null), offersSignIn({}), offersSignIn({ provider: 'other', providerId: 'x' })]).toEqual([false, false, false]);
  });
});
