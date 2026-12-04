/**
 * services/registryAppView — what an app key on the Registry API is shown.
 *
 * WHY THIS TEST EXISTS:
 * Only a member's own photo of their bottle may be handed on. A picture with a
 * credit belongs to someone else and is shown on cellarion.app with
 * permission; one attached straight to the wine by an admin or a curator may
 * come from a producer's site without a credit; a link to another site or an
 * inline picture is not ours to hand out either. And the open layer never
 * grows by accident: an app sees the description prose, not the structured
 * profile.
 */
jest.mock('../models/BottleImage', () => ({ find: jest.fn() }));
const BottleImage = require('../models/BottleImage');
const { shareablePhotoUrl, memberPhotoPaths, wantsImages, appIdentity, appWine, licenceBlock, ATTRIBUTION } = require('./registryAppView');

const rowsFound = (rows) => BottleImage.find.mockReturnValue({ select: () => ({ lean: () => Promise.resolve(rows) }) });
beforeEach(() => BottleImage.find.mockReset());

describe('memberPhotoPaths', () => {
  test('a photo whose upload came from a member\'s bottle is found; one attached straight to the wine is not', async () => {
    rowsFound([{ processedUrl: '/api/uploads/processed/own.webp', originalUrl: null }]);
    const found = await memberPhotoPaths([
      { image: '/api/uploads/processed/own.webp' },
      { image: '/api/uploads/processed/attached.webp' },
    ]);
    expect([...found]).toEqual(['/api/uploads/processed/own.webp']);
    const [query] = BottleImage.find.mock.calls[0];
    expect(query.bottle).toEqual({ $ne: null });
    expect(query.$or).toEqual([
      { processedUrl: { $in: ['/api/uploads/processed/own.webp', '/api/uploads/processed/attached.webp'] } },
      { originalUrl: { $in: ['/api/uploads/processed/own.webp', '/api/uploads/processed/attached.webp'] } },
    ]);
  });

  test('credited, linked, inline and missing pictures are never even looked up', async () => {
    const found = await memberPhotoPaths([
      { image: '/api/uploads/processed/x.webp', imageCredit: 'Estate' },
      { image: 'https://producer.example/x.jpg' },
      { image: 'data:image/png;base64,AAAA' },
      { image: null },
      { image: '   ' },
    ]);
    expect(found.size).toBe(0);
    expect(BottleImage.find).not.toHaveBeenCalled();
  });
});

describe('shareablePhotoUrl', () => {
  const own = new Set(['/api/uploads/processed/x.webp', '/api/uploads/x.webp']);

  test('a member photo held here is handed on as an absolute link', () => {
    expect(shareablePhotoUrl({ image: '/api/uploads/processed/x.webp', imageCredit: null }, own)).toMatch(/^https?:\/\/.+\/api\/uploads\/processed\/x\.webp$/);
  });

  test('a photo that is not among the member photos found is not', () => {
    expect(shareablePhotoUrl({ image: '/api/uploads/processed/other.webp' }, own)).toBeNull();
    expect(shareablePhotoUrl({ image: '/api/uploads/processed/x.webp' }, null)).toBeNull();
  });

  test('a credited picture is not, even when a member uploaded it', () => {
    expect(shareablePhotoUrl({ image: '/api/uploads/processed/x.webp', imageCredit: 'Estate' }, own)).toBeNull();
  });

  test('a blank credit is no credit', () => {
    expect(shareablePhotoUrl({ image: '/api/uploads/x.webp', imageCredit: '  ' }, own)).not.toBeNull();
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
    expect(appIdentity(ident, wine, { photos: new Set(['/api/uploads/x.webp']) }).image).toMatch(/\/api\/uploads\/x\.webp$/);
    expect(appIdentity(ident, wine, { photos: new Set() }).image).toBeNull();
  });

  test('a wine carries the description prose and never the structured profile', () => {
    const out = appWine(ident, wine, []);
    expect(out.profile).toEqual({ description: 'Ripe plum.', source: 'ai' });
    expect(JSON.stringify(out)).not.toMatch(/flavors|foodPairings|plum"\]|lamb/);
  });

  test('nor the style sentence, which is the structure in words', () => {
    const out = appWine(ident, { ...wine, aiProfile: { ...wine.aiProfile, tannin: 'firm', acidity: 'high', sweetness: 'dry' } }, []);
    expect(out.profile).not.toHaveProperty('style');
    expect(JSON.stringify(out)).not.toMatch(/bodied|tannin|acidity|"dry"/);
  });

  test('no description, no profile', () => {
    expect(appWine(ident, { ...wine, aiProfile: { body: 'full' } }, []).profile).toBeNull();
  });
});

describe('licenceBlock', () => {
  test('names the ODbL with the attribution the terms ask for, and the photo credit', () => {
    const l = licenceBlock();
    expect(l.data).toMatchObject({ name: 'ODbL-1.0', contents: 'DbCL-1.0', attribution: ATTRIBUTION });
    expect(ATTRIBUTION).toBe('Wine data from the Cellarion registry (cellarion.app), ODbL');
    expect(l).not.toHaveProperty('lwin');
    expect(l.photos.credit).toBe('Photo: Cellarion registry');
    expect(l.terms).toMatch(/\/terms$/);
  });
});
