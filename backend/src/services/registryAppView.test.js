/**
 * services/registryAppView — what an app key on the Registry API is shown.
 *
 * WHY THIS TEST EXISTS:
 * Only a member's own photo may be handed on. A picture with a credit belongs
 * to someone else and is shown on cellarion.app with permission; a link to
 * another site or an inline picture is not ours to hand out either. And the
 * open layer never grows by accident: an app sees the description prose, not
 * the structured profile.
 */
const { shareablePhotoUrl, wantsImages, appIdentity, appWine, licenceBlock, ATTRIBUTION } = require('./registryAppView');

describe('shareablePhotoUrl', () => {
  test('a member photo held here is handed on as an absolute link', () => {
    expect(shareablePhotoUrl({ image: '/api/uploads/processed/x.webp', imageCredit: null })).toMatch(/^https?:\/\/.+\/api\/uploads\/processed\/x\.webp$/);
    expect(shareablePhotoUrl({ image: 'x.webp' })).toMatch(/\/api\/uploads\/x\.webp$/);
  });

  test('a credited picture, a link elsewhere, an inline picture and none are not', () => {
    expect(shareablePhotoUrl({ image: '/api/uploads/processed/x.webp', imageCredit: 'Estate' })).toBeNull();
    expect(shareablePhotoUrl({ image: 'https://producer.example/x.jpg' })).toBeNull();
    expect(shareablePhotoUrl({ image: 'data:image/png;base64,AAAA' })).toBeNull();
    expect(shareablePhotoUrl({ image: null })).toBeNull();
    expect(shareablePhotoUrl({ image: '   ' })).toBeNull();
  });

  test('a blank credit is no credit', () => {
    expect(shareablePhotoUrl({ image: '/api/uploads/x.webp', imageCredit: '  ' })).not.toBeNull();
  });
});

describe('wantsImages', () => {
  test('include=image, alone or in a list; anything else is no', () => {
    expect(wantsImages({ query: { include: 'image' } })).toBe(true);
    expect(wantsImages({ query: { include: 'values, image' } })).toBe(true);
    expect(wantsImages({ query: { include: 'images' } })).toBe(false);
    expect(wantsImages({ query: { include: ['image'] } })).toBe(false);
    expect(wantsImages({ query: {} })).toBe(false);
  });
});

describe('appIdentity and appWine', () => {
  const ident = { id: 'w1', slug: 's', url: 'https://cellarion.app/wines/s', name: 'N', image: 'https://api/x', imageCredit: 'Estate' };
  const wine = { image: '/api/uploads/x.webp', imageCredit: null, lwin: null, updatedAt: null,
    aiProfile: { description: 'Ripe plum.', body: 'full', flavors: ['plum'], foodPairings: ['lamb'], source: 'ai' } };

  test('the picture fields go; the photo comes back only when asked', () => {
    expect(appIdentity(ident, wine)).toEqual({ id: 'w1', slug: 's', url: 'https://cellarion.app/wines/s', name: 'N' });
    expect(appIdentity(ident, wine, { images: true }).image).toMatch(/\/api\/uploads\/x\.webp$/);
  });

  test('a wine carries the description prose and never the structured profile', () => {
    const out = appWine(ident, wine, []);
    expect(out.profile).toEqual({ description: 'Ripe plum.', style: expect.any(String), source: 'ai' });
    expect(JSON.stringify(out)).not.toMatch(/flavors|foodPairings|plum"\]|lamb/);
  });
});

describe('licenceBlock', () => {
  test('names the ODbL with the attribution the terms ask for, LWIN under CC BY, and the photo credit', () => {
    const l = licenceBlock();
    expect(l.data).toMatchObject({ name: 'ODbL-1.0', contents: 'DbCL-1.0', attribution: ATTRIBUTION });
    expect(ATTRIBUTION).toBe('Wine data from the Cellarion registry (cellarion.app), ODbL');
    expect(l.lwin.name).toBe('CC-BY-4.0');
    expect(l.photos.credit).toBe('Photo: Cellarion registry');
    expect(l.terms).toMatch(/\/terms$/);
  });
});
