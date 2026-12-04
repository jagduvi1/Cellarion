/**
 * services/registryCopy — which wines on a self-hosted install are copies of
 * shared-registry wines, and where the registry's page for one is.
 *
 * WHY THIS TEST EXISTS:
 * A copy's public page names the registry's page as canonical and the sitemap
 * leaves copies out. Both rest on these two answers: a wine made on the install
 * or a copy the registry removed must keep its own page, and the registry
 * address must come from the install's Bridge settings and stay a safe URL.
 */
const { registryCopyFilter, isRegistryCopy, registryPageUrl } = require('./registryCopy');

const RID = 'a'.repeat(24);

afterEach(() => {
  delete process.env.REGISTRY_BRIDGE_URL;
});

describe('registryCopyFilter', () => {
  test('a wine with a registry id that the registry has not removed', () => {
    expect(registryCopyFilter()).toEqual({ registryId: { $exists: true, $ne: null }, registryRemovedAt: null });
  });

  test('a fresh object each call, so no caller can change another one\'s filter', () => {
    const a = registryCopyFilter();
    a.registryRemovedAt = 'changed';
    expect(registryCopyFilter().registryRemovedAt).toBeNull();
  });
});

describe('isRegistryCopy', () => {
  test('a copy is one; a wine made here, a removed copy and nothing are not', () => {
    expect(isRegistryCopy({ registryId: RID, registryRemovedAt: null })).toBe(true);
    expect(isRegistryCopy({ registryId: RID })).toBe(true);
    expect(isRegistryCopy({ name: 'Made here' })).toBe(false);
    expect(isRegistryCopy({ registryId: null })).toBe(false);
    expect(isRegistryCopy({ registryId: RID, registryRemovedAt: new Date('2026-11-01') })).toBe(false);
    expect(isRegistryCopy(null)).toBe(false);
  });
});

describe('registryPageUrl', () => {
  test('the registry page by the slug the registry sent', () => {
    expect(registryPageUrl({ registryId: RID, registrySlug: 'torres-salmos' })).toBe('https://cellarion.app/wines/torres-salmos');
  });

  test('by the registry id when no slug was sent', () => {
    expect(registryPageUrl({ registryId: RID, registrySlug: null })).toBe(`https://cellarion.app/wines/${RID}`);
    expect(registryPageUrl({ registryId: RID })).toBe(`https://cellarion.app/wines/${RID}`);
  });

  test('on the registry the install is connected to, without a doubled slash', () => {
    process.env.REGISTRY_BRIDGE_URL = 'https://registry.example/';
    expect(registryPageUrl({ registryId: RID, registrySlug: 'torres-salmos' })).toBe('https://registry.example/wines/torres-salmos');
  });

  test('a path segment, never a path: anything unusual is percent-encoded', () => {
    expect(registryPageUrl({ registryId: RID, registrySlug: '../admin?x=1' })).toBe('https://cellarion.app/wines/..%2Fadmin%3Fx%3D1');
  });

  test('null for a wine that is not a copy', () => {
    expect(registryPageUrl({ name: 'Made here', slug: 'made-here' })).toBeNull();
    expect(registryPageUrl({ registryId: RID, registrySlug: 'torres-salmos', registryRemovedAt: new Date('2026-11-01') })).toBeNull();
  });
});
