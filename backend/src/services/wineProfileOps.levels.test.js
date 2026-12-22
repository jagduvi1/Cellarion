/**
 * The 1–5 structure levels in a curator's profile write.
 *
 * WHY THIS TEST EXISTS:
 * A level is stored beside the word it refines, and the readers that still
 * read the word must never get one that disagrees with it. The write keeps
 * them in step: a level sets its word, a word written alone drops a level
 * that reads as another word, and a patch naming both must agree. A level
 * says where on the scale a wine sits, not that its prose was checked, so on
 * its own it leaves the provenance and a hold alone, and it needs a published
 * profile to refine.
 */
jest.mock('../models/Grape', () => ({ findOne: jest.fn() }));

const {
  EDITABLE_FIELDS, VERDICT_FIELDS,
  validateProfilePatch, levelsOnlyRefusal, applyProfilePatch, snapshotProfile, restoreProfile,
} = require('./wineProfileOps');

// A stand-in for a mongoose doc: only markModified is behaviour we rely on.
const fakeWine = (aiProfile = {}, profileReviewedAt = null) => ({
  aiProfile: { ...aiProfile },
  profileReviewedAt,
  markModified: jest.fn(),
});
const published = (over = {}) => ({
  body: 'full', tannin: 'high', acidity: 'medium', sweetness: 'dry',
  flavors: ['blackcurrant'], foodPairings: ['lamb'], description: 'Dense and long.',
  source: 'ai', confidence: 0.8, generatedAt: new Date('2026-08-17T10:00:00Z'), heldAt: null,
  ...over,
});
const clean = (patch) => {
  const check = validateProfilePatch(patch);
  expect(check).toMatchObject({ ok: true });
  return check.clean;
};

test('the four levels are editable, and none of them is a verdict on the profile', () => {
  for (const f of ['bodyLevel', 'tanninLevel', 'acidityLevel', 'sweetnessLevel']) {
    expect(EDITABLE_FIELDS).toContain(f);
    expect(VERDICT_FIELDS).not.toContain(f);
  }
  expect(VERDICT_FIELDS).toEqual(['body', 'tannin', 'acidity', 'sweetness', 'flavors', 'foodPairings', 'description']);
});

describe('validateProfilePatch', () => {
  test('a level is a whole number from 1 to 5, or null to clear', () => {
    expect(clean({ tanninLevel: 4 })).toEqual({ tanninLevel: 4 });
    expect(clean({ bodyLevel: 1, sweetnessLevel: 5 })).toEqual({ bodyLevel: 1, sweetnessLevel: 5 });
    expect(clean({ acidityLevel: null })).toEqual({ acidityLevel: null });
  });

  test.each([[0], [6], [2.5], ['4'], [true], [[4]], [{}]])('a level of %p is refused', (value) => {
    const check = validateProfilePatch({ tanninLevel: value });
    expect(check.ok).toBe(false);
    expect(check.error).toBe('tanninLevel must be a whole number from 1 to 5 (or null to clear)');
  });

  test('a word sent with its level must be the word the level reads as', () => {
    expect(clean({ tannin: 'medium', tanninLevel: 4 })).toEqual({ tannin: 'medium', tanninLevel: 4 });
    expect(clean({ sweetness: 'sweet', sweetnessLevel: 4 })).toEqual({ sweetness: 'sweet', sweetnessLevel: 4 });

    const check = validateProfilePatch({ tannin: 'high', tanninLevel: 4 });
    expect(check.ok).toBe(false);
    expect(check.error).toBe('tanninLevel 4 is "medium+", which reads as tannin "medium": leave tannin out, or send "medium"');
  });

  test('a level cannot be set while its word is cleared in the same patch', () => {
    const check = validateProfilePatch({ body: null, bodyLevel: 2 });
    expect(check.ok).toBe(false);
    expect(check.error).toMatch(/bodyLevel 2 is "medium-", which reads as body "medium"/);
  });

  test('a word with its level cleared, and the two axes of one patch, are judged apart', () => {
    expect(clean({ tannin: 'high', tanninLevel: null })).toEqual({ tannin: 'high', tanninLevel: null });
    expect(clean({ tannin: 'high', bodyLevel: 4 })).toEqual({ tannin: 'high', bodyLevel: 4 });
  });
});

describe('applyProfilePatch keeps the word and the level in step', () => {
  test('a level sets its word, also when the word was another or none', () => {
    const wine = fakeWine(published({ tannin: 'high', sweetness: null }));
    applyProfilePatch(wine, clean({ tanninLevel: 4, sweetnessLevel: 1, bodyLevel: 5 }), 'u1');
    expect(wine.aiProfile).toMatchObject({
      tannin: 'medium', tanninLevel: 4,
      sweetness: 'dry', sweetnessLevel: 1,
      body: 'full', bodyLevel: 5,
    });
    expect(wine.markModified).toHaveBeenCalledWith('aiProfile');
  });

  test('a word written alone keeps a level that reads as it', () => {
    const wine = fakeWine(published({ tannin: 'medium', tanninLevel: 4 }));
    applyProfilePatch(wine, clean({ tannin: 'medium', description: 'Rewritten.' }), 'u1');
    expect(wine.aiProfile.tanninLevel).toBe(4);
  });

  test('a word written alone drops a level that reads as another word', () => {
    const wine = fakeWine(published({ tannin: 'medium', tanninLevel: 4, body: 'full', bodyLevel: 5 }));
    applyProfilePatch(wine, clean({ tannin: 'high' }), 'u1');
    expect(wine.aiProfile).toMatchObject({ tannin: 'high', tanninLevel: null, body: 'full', bodyLevel: 5 });
  });

  test('a word cleared drops its level', () => {
    const wine = fakeWine(published({ tannin: 'medium', tanninLevel: 2 }));
    applyProfilePatch(wine, clean({ tannin: null }), 'u1');
    expect(wine.aiProfile).toMatchObject({ tannin: null, tanninLevel: null });
  });

  test('a level cleared keeps its word', () => {
    const wine = fakeWine(published({ tannin: 'medium', tanninLevel: 2 }));
    applyProfilePatch(wine, clean({ tanninLevel: null }), 'u1');
    expect(wine.aiProfile).toMatchObject({ tannin: 'medium', tanninLevel: null });
  });

  test('a word and a new level in one patch are stored as sent', () => {
    const wine = fakeWine(published({ tannin: 'low', tanninLevel: 1 }));
    applyProfilePatch(wine, clean({ tannin: 'high', tanninLevel: 5 }), 'u1');
    expect(wine.aiProfile).toMatchObject({ tannin: 'high', tanninLevel: 5 });
  });
});

describe('levels on their own are not a verdict on the profile', () => {
  test('they leave an AI profile AI: no curator stamp, no review stamp', () => {
    const wine = fakeWine(published());
    applyProfilePatch(wine, clean({ bodyLevel: 5, tanninLevel: 4, acidityLevel: 3, sweetnessLevel: 1 }), 'u1');
    expect(wine.aiProfile.source).toBe('ai');
    expect(wine.aiProfile.verifiedBy).toBeUndefined();
    expect(wine.aiProfile.verifiedAt).toBeUndefined();
    expect(wine.profileReviewedAt).toBeNull();
  });

  test('they leave a curator profile with the curator who verified it', () => {
    const verifiedAt = new Date('2026-09-01T08:00:00Z');
    const wine = fakeWine(published({ source: 'curator', verifiedBy: 'somm-1', verifiedAt }), verifiedAt);
    applyProfilePatch(wine, clean({ tanninLevel: 5 }), 'somm-2', { now: new Date('2026-12-01T08:00:00Z') });
    expect(wine.aiProfile).toMatchObject({ source: 'curator', verifiedBy: 'somm-1', verifiedAt });
    expect(wine.profileReviewedAt).toBe(verifiedAt);
  });

  test('written with a word or the prose they ride along with the curation', () => {
    const now = new Date('2026-12-01T08:00:00Z');
    const wine = fakeWine(published());
    applyProfilePatch(wine, clean({ description: 'Checked against the estate\'s sheet.', tanninLevel: 4 }), 'u1', { now });
    expect(wine.aiProfile).toMatchObject({ source: 'curator', verifiedBy: 'u1', verifiedAt: now, tannin: 'medium', tanninLevel: 4 });
    expect(wine.profileReviewedAt).toBe(now);
  });

  test('they do not end a hold', () => {
    const heldAt = new Date('2026-08-18T09:00:00Z');
    const wine = fakeWine(published({ heldAt, heldReason: 'low_confidence' }));
    applyProfilePatch(wine, clean({ tanninLevel: null }), 'u1');
    expect(wine.aiProfile.heldAt).toBe(heldAt);
  });
});

describe('levelsOnlyRefusal: levels alone need a published profile', () => {
  const levels = { tanninLevel: 4 };

  test('a published profile takes them', () => {
    expect(levelsOnlyRefusal(fakeWine(published()), clean(levels))).toBeNull();
    // A curator's structure without prose is a profile too.
    expect(levelsOnlyRefusal(fakeWine({ body: 'full', source: 'curator' }), clean(levels))).toBeNull();
  });

  test('a wine with no profile refuses them', () => {
    expect(levelsOnlyRefusal(fakeWine({}), clean(levels))).toMatch(/no tasting profile yet/);
    expect(levelsOnlyRefusal({ markModified: jest.fn() }, clean(levels))).toMatch(/no tasting profile yet/);
    // Flavours or tannin alone are not a profile (utils/profileReview).
    expect(levelsOnlyRefusal(fakeWine({ tannin: 'high', flavors: ['plum'] }), clean(levels))).toMatch(/no tasting profile yet/);
  });

  test('a withheld profile refuses them', () => {
    const wine = fakeWine({ heldAt: new Date(), heldReason: 'low_confidence', generatedAt: new Date() });
    expect(levelsOnlyRefusal(wine, clean(levels))).toMatch(/withheld/);
  });

  test('written with the profile they pass on any wine', () => {
    const patch = clean({ description: 'Authored from the estate\'s notes.', body: 'full', bodyLevel: 5 });
    expect(levelsOnlyRefusal(fakeWine({}), patch)).toBeNull();
    expect(levelsOnlyRefusal(fakeWine({ heldAt: new Date() }), patch)).toBeNull();
  });

  test('a clear beside the levels is not the profile: still refused', () => {
    expect(levelsOnlyRefusal(fakeWine({}), clean({ description: null, flavors: [], tanninLevel: 4 }))).toMatch(/no tasting profile yet/);
  });

  test('a patch that sets no level is never refused here', () => {
    expect(levelsOnlyRefusal(fakeWine({}), clean({ tanninLevel: null }))).toBeNull();
    expect(levelsOnlyRefusal(fakeWine({}), clean({ servingTempMin: 16, servingTempMax: 18 }))).toBeNull();
    expect(levelsOnlyRefusal(fakeWine({}), clean({ type: 'red' }))).toBeNull();
  });
});

describe('undo', () => {
  test('a snapshot carries the levels, and restoring it puts word and level back together', () => {
    const wine = fakeWine(published({ tannin: 'high', tanninLevel: 5 }));
    const snap = snapshotProfile(wine);
    expect(snap).toMatchObject({ tannin: 'high', tanninLevel: 5, bodyLevel: null });

    applyProfilePatch(wine, clean({ tanninLevel: 2, bodyLevel: 4 }), 'u1');
    expect(wine.aiProfile).toMatchObject({ tannin: 'medium', tanninLevel: 2, body: 'medium', bodyLevel: 4 });

    restoreProfile(wine, snap);
    expect(wine.aiProfile).toMatchObject({ tannin: 'high', tanninLevel: 5, body: 'full', bodyLevel: null });
  });

  test('a snapshot taken before levels existed restores the words and leaves no level behind', () => {
    const wine = fakeWine(published({ tannin: 'medium', tanninLevel: 4 }));
    const old = { ...snapshotProfile(wine), tannin: 'high' };
    for (const f of ['bodyLevel', 'tanninLevel', 'acidityLevel', 'sweetnessLevel']) delete old[f];
    restoreProfile(wine, old);
    expect(wine.aiProfile).toMatchObject({ tannin: 'high', tanninLevel: null });
  });
});
