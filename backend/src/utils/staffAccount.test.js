/**
 * utils/staffAccount — which accounts are staff, which sign in with a
 * provider only, and what an account without a password is told. Real User
 * documents, no database.
 */
const User = require('../models/User');
const {
  superAdminEmail, isStaffAccount, signsInWithProviderOnly, isProviderOnlyStaff, noPasswordError,
} = require('./staffAccount');

const ISSUER = 'https://id.example.com';
const GOOGLE = { provider: 'google', providerId: 'g-1' };
const OIDC = { provider: 'oidc', providerId: 's-1', issuer: ISSUER };
const account = (fields) => new User({ username: 'anna', email: 'anna@example.com', ...fields });

// The settings that make an install offer Google and OIDC sign-in.
const SSO_SETTINGS = {
  GOOGLE_CLIENT_ID: 'google-id',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  OIDC_CLIENT_ID: 'oidc-id',
  OIDC_CLIENT_SECRET: 'oidc-secret',
  OIDC_ISSUER: ISSUER,
  OIDC_AUTHORIZATION_URL: `${ISSUER}/authorize`,
  OIDC_TOKEN_URL: `${ISSUER}/token`,
  OIDC_USERINFO_URL: `${ISSUER}/userinfo`,
};

const savedEnv = {};
beforeAll(() => {
  for (const key of ['SUPER_ADMIN_EMAIL', ...Object.keys(SSO_SETTINGS)]) savedEnv[key] = process.env[key];
});
beforeEach(() => {
  delete process.env.SUPER_ADMIN_EMAIL;
  Object.assign(process.env, SSO_SETTINGS);
});
afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('isStaffAccount', () => {
  test('every role the User model knows beyond the member\'s makes an account staff', () => {
    const roles = User.schema.path('roles').options.enum;
    expect([...roles].sort()).toEqual(['admin', 'moderator', 'somm', 'user']);
    for (const role of roles.filter((r) => r !== 'user')) {
      expect(isStaffAccount(account({ roles: [role] }))).toBe(true);
      expect(isStaffAccount(account({ roles: ['user', role] }))).toBe(true);
    }
  });

  test('a plain member is not staff', () => {
    expect(isStaffAccount(account({ roles: ['user'] }))).toBe(false);
    expect(isStaffAccount(account({}))).toBe(false);
    expect(isStaffAccount({ email: 'anna@example.com' })).toBe(false);
    expect(isStaffAccount(null)).toBe(false);
  });

  test('the super admin\'s address makes an account staff whatever roles it holds', () => {
    process.env.SUPER_ADMIN_EMAIL = ' Anna@Example.com ';
    expect(superAdminEmail()).toBe('anna@example.com');
    expect(isStaffAccount(account({ roles: ['user'] }))).toBe(true);
    expect(isStaffAccount(account({ roles: ['user'], email: 'mia@example.com' }))).toBe(false);
  });

  test('without a super admin address nobody is staff by address', () => {
    process.env.SUPER_ADMIN_EMAIL = '  ';
    expect(superAdminEmail()).toBe('');
    expect(isStaffAccount(account({ roles: ['user'] }))).toBe(false);
    expect(isStaffAccount({ roles: ['user'], email: '' })).toBe(false);
  });
});

describe('signsInWithProviderOnly', () => {
  test('no password of its own and at least one linked sign-in the install offers', () => {
    expect(signsInWithProviderOnly(account({ authProviders: [GOOGLE] }))).toBe(true);
    expect(signsInWithProviderOnly(account({ authProviders: [OIDC] }))).toBe(true);
    expect(signsInWithProviderOnly(account({ authProviders: [GOOGLE, OIDC] }))).toBe(true);
  });

  test('an account with a password is not, with or without a provider', () => {
    expect(signsInWithProviderOnly(account({ password: 'Str0ng-Password!x' }))).toBe(false);
    expect(signsInWithProviderOnly(account({ password: 'Str0ng-Password!x', authProviders: [GOOGLE] }))).toBe(false);
  });

  test('an account with neither is not', () => {
    expect(signsInWithProviderOnly(account({}))).toBe(false);
    expect(signsInWithProviderOnly(null)).toBe(false);
  });

  test('a Google sign-in counts only while the install offers Google', () => {
    delete process.env.GOOGLE_CLIENT_SECRET;
    expect(signsInWithProviderOnly(account({ authProviders: [GOOGLE] }))).toBe(false);
    expect(signsInWithProviderOnly(account({ authProviders: [GOOGLE, OIDC] }))).toBe(true);
  });

  test.each(Object.keys(SSO_SETTINGS).filter((key) => key.startsWith('OIDC_')))(
    'an OIDC sign-in does not count without %s',
    (setting) => {
      delete process.env[setting];
      expect(signsInWithProviderOnly(account({ authProviders: [OIDC] }))).toBe(false);
    },
  );

  test('an OIDC sign-in counts only for the issuer the install is set to', () => {
    const otherIssuer = { ...OIDC, issuer: 'https://old.example.com' };
    const noIssuer = { provider: 'oidc', providerId: 's-1' };
    expect(signsInWithProviderOnly(account({ authProviders: [otherIssuer] }))).toBe(false);
    expect(signsInWithProviderOnly(account({ authProviders: [noIssuer] }))).toBe(false);
    expect(signsInWithProviderOnly(account({ authProviders: [otherIssuer, OIDC] }))).toBe(true);
  });

  test('plain data, as a narrow read returns it, is judged like a document', () => {
    expect(signsInWithProviderOnly({ authProviders: [{ ...GOOGLE }] })).toBe(true);
    expect(signsInWithProviderOnly({ password: 'a-stored-hash', authProviders: [{ ...GOOGLE }] })).toBe(false);
    expect(signsInWithProviderOnly({ authProviders: [] })).toBe(false);
  });
});

describe('isProviderOnlyStaff', () => {
  test('staff without a password and with a sign-in the install offers', () => {
    expect(isProviderOnlyStaff(account({ roles: ['admin'], authProviders: [GOOGLE] }))).toBe(true);
    process.env.SUPER_ADMIN_EMAIL = 'anna@example.com';
    expect(isProviderOnlyStaff(account({ roles: ['user'], authProviders: [OIDC] }))).toBe(true);
  });

  test('not a member, not staff with a password, not staff whose sign-in the install no longer offers', () => {
    expect(isProviderOnlyStaff(account({ roles: ['user'], authProviders: [GOOGLE] }))).toBe(false);
    expect(isProviderOnlyStaff(account({ roles: ['admin'], password: 'Str0ng-Password!x', authProviders: [GOOGLE] }))).toBe(false);
    delete process.env.GOOGLE_CLIENT_ID;
    expect(isProviderOnlyStaff(account({ roles: ['admin'], authProviders: [GOOGLE] }))).toBe(false);
  });
});

describe('noPasswordError', () => {
  const SET_ONE_FIRST = 'Set one first (Settings → Set a password), then create the token.';

  test('an account that can set a password is given the sentence that says how', () => {
    expect(noPasswordError(account({ roles: ['user'], authProviders: [GOOGLE] }), SET_ONE_FIRST)).toBe(SET_ONE_FIRST);
  });

  test('staff that signs in with a provider only is told that no password can be added', () => {
    const told = noPasswordError(account({ roles: ['somm'], authProviders: [GOOGLE] }), SET_ONE_FIRST);
    expect(told).toMatch(/no password can be added/i);
    expect(told).not.toMatch(/set a password|set one first/i);
  });
});

describe('the account\'s own JSON', () => {
  test('canSetPassword is false only for staff that signs in with a provider only', () => {
    expect(account({ roles: ['admin'], authProviders: [GOOGLE] }).toJSON().canSetPassword).toBe(false);
    expect(account({ roles: ['user'], authProviders: [GOOGLE] }).toJSON().canSetPassword).toBe(true);
    expect(account({ roles: ['admin'], password: 'Str0ng-Password!x' }).toJSON().canSetPassword).toBe(true);
    delete process.env.GOOGLE_CLIENT_ID;
    expect(account({ roles: ['admin'], authProviders: [GOOGLE] }).toJSON().canSetPassword).toBe(true);
  });

  test('the super admin\'s account says so too, though no role names it', () => {
    process.env.SUPER_ADMIN_EMAIL = 'anna@example.com';
    const json = account({ roles: ['user'], authProviders: [GOOGLE] }).toJSON();
    expect([json.hasPassword, json.canSetPassword]).toEqual([false, false]);
  });
});
