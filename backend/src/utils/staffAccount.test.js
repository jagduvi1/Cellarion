/**
 * utils/staffAccount — which accounts are staff, and which sign in with a
 * provider only. Real User documents, no database.
 */
const User = require('../models/User');
const { isStaffAccount, signsInWithProviderOnly } = require('./staffAccount');

const GOOGLE = { provider: 'google', providerId: 'g-1' };
const account = (fields) => new User({ username: 'anna', email: 'anna@example.com', ...fields });

let savedSuperAdmin;
beforeEach(() => {
  savedSuperAdmin = process.env.SUPER_ADMIN_EMAIL;
  delete process.env.SUPER_ADMIN_EMAIL;
});
afterEach(() => {
  if (savedSuperAdmin === undefined) delete process.env.SUPER_ADMIN_EMAIL;
  else process.env.SUPER_ADMIN_EMAIL = savedSuperAdmin;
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
    expect(isStaffAccount(account({ roles: ['user'] }))).toBe(true);
    expect(isStaffAccount(account({ roles: ['user'], email: 'mia@example.com' }))).toBe(false);
  });

  test('without a super admin address nobody is staff by address', () => {
    process.env.SUPER_ADMIN_EMAIL = '  ';
    expect(isStaffAccount(account({ roles: ['user'] }))).toBe(false);
    expect(isStaffAccount({ roles: ['user'], email: '' })).toBe(false);
  });
});

describe('signsInWithProviderOnly', () => {
  test('no password of its own and at least one linked provider', () => {
    expect(signsInWithProviderOnly(account({ authProviders: [GOOGLE] }))).toBe(true);
    expect(signsInWithProviderOnly(account({ authProviders: [GOOGLE, { provider: 'oidc', providerId: 's-1', issuer: 'https://id.example.com' }] }))).toBe(true);
  });

  test('an account with a password is not, with or without a provider', () => {
    expect(signsInWithProviderOnly(account({ password: 'Str0ng-Password!x' }))).toBe(false);
    expect(signsInWithProviderOnly(account({ password: 'Str0ng-Password!x', authProviders: [GOOGLE] }))).toBe(false);
  });

  test('an account with neither is not', () => {
    expect(signsInWithProviderOnly(account({}))).toBe(false);
    expect(signsInWithProviderOnly(null)).toBe(false);
  });
});
