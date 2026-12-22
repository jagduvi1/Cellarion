/**
 * The 1–5 structure levels in a curator's profile write.
 *
 * WHY THIS TEST EXISTS:
 * A level is stored beside the word it refines, and the readers that still
 * read the word must never get one that disagrees with it. The write keeps
 * them in step: a level sets its word, a word written alone drops a level
 * that reads as another word, and a patch naming both must agree. A level
 * that reads as the stored word only says where on that word's scale the wine
 * sits, so on its own it leaves the provenance and a hold alone. A level that
 * changes the word corrects the profile as surely as writing the word would,
 * and counts the same.
 */
jest.mock('../models/Grape', () => ({ findOne: jest.fn() }));

const {
  EDITABLE_FIELDS, VERDICT_FIELDS,
  validateProfilePatch, patchIsVerdict, applyProfilePatch, snapshotProfile, restoreProfile,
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

test('the four levels are editable, and none of them is a verdict field in itself', () => {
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

describe('a level that reads as the stored word only refines it', () => {
  // The profile says full, high, medium, dry: these three levels read as the same words.
  const refine = { bodyLevel: 5, acidityLevel: 4, sweetnessLevel: 1 };

  test('it is no verdict, and leaves an AI profile AI: no curator stamp, no review stamp', () => {
    const wine = fakeWine(published());
    expect(patchIsVerdict(wine, clean(refine))).toBe(false);
    applyProfilePatch(wine, clean(refine), 'u1');
    expect(wine.aiProfile).toMatchObject({ body: 'full', bodyLevel: 5, acidity: 'medium', acidityLevel: 4, sweetness: 'dry', sweetnessLevel: 1 });
    expect(wine.aiProfile.source).toBe('ai');
    expect(wine.aiProfile.verifiedBy).toBeUndefined();
    expect(wine.aiProfile.verifiedAt).toBeUndefined();
    expect(wine.profileReviewedAt).toBeNull();
  });

  test('it leaves a curator profile with the curator who verified it', () => {
    const verifiedAt = new Date('2026-09-01T08:00:00Z');
    const wine = fakeWine(published({ source: 'curator', verifiedBy: 'somm-1', verifiedAt }), verifiedAt);
    applyProfilePatch(wine, clean({ tanninLevel: 5 }), 'somm-2', { now: new Date('2026-12-01T08:00:00Z') });
    expect(wine.aiProfile).toMatchObject({ source: 'curator', verifiedBy: 'somm-1', verifiedAt, tanninLevel: 5 });
    expect(wine.profileReviewedAt).toBe(verifiedAt);
  });

  test('it does not end a hold, and neither does clearing a level', () => {
    const heldAt = new Date('2026-08-18T09:00:00Z');
    const wine = fakeWine(published({ heldAt, heldReason: 'low_confidence' }));
    applyProfilePatch(wine, clean({ bodyLevel: 5 }), 'u1');
    applyProfilePatch(wine, clean({ tanninLevel: null }), 'u1');
    expect(wine.aiProfile.heldAt).toBe(heldAt);
    expect(patchIsVerdict(wine, clean({ tanninLevel: null }))).toBe(false);
  });
});

describe('a level that changes the word is a correction, like writing the word', () => {
  const now = new Date('2026-12-01T08:00:00Z');

  test('high to medium(+): the profile is curator-verified from then on', () => {
    const wine = fakeWine(published());
    expect(patchIsVerdict(wine, clean({ tanninLevel: 4 }))).toBe(true);
    applyProfilePatch(wine, clean({ tanninLevel: 4 }), 'u1', { now });
    expect(wine.aiProfile).toMatchObject({ tannin: 'medium', tanninLevel: 4, source: 'curator', verifiedBy: 'u1', verifiedAt: now });
    expect(wine.profileReviewedAt).toBe(now);
  });

  test('one changed word among refined ones is enough', () => {
    const wine = fakeWine(published());
    const patch = clean({ bodyLevel: 5, tanninLevel: 1, acidityLevel: 3 });
    expect(patchIsVerdict(wine, patch)).toBe(true);
    applyProfilePatch(wine, patch, 'u1', { now });
    expect(wine.aiProfile).toMatchObject({ source: 'curator', tannin: 'low', tanninLevel: 1 });
  });

  test('a level on an axis with no word sets the word: on a wine with no profile that is a curator\'s structure', () => {
    const wine = fakeWine({});
    expect(patchIsVerdict(wine, clean({ bodyLevel: 5 }))).toBe(true);
    applyProfilePatch(wine, clean({ bodyLevel: 5 }), 'u1', { now });
    expect(wine.aiProfile).toMatchObject({ body: 'full', bodyLevel: 5, source: 'curator', verifiedBy: 'u1' });
    // A wine with no aiProfile at all behaves the same.
    expect(patchIsVerdict({ markModified: jest.fn() }, clean({ bodyLevel: 5 }))).toBe(true);
  });

  test('it ends a hold, as the word would', () => {
    const wine = fakeWine({ heldAt: new Date('2026-08-18T09:00:00Z'), heldReason: 'low_confidence', source: 'ai', generatedAt: new Date() });
    applyProfilePatch(wine, clean({ bodyLevel: 3 }), 'u1', { now });
    expect(wine.aiProfile).toMatchObject({ body: 'medium', bodyLevel: 3, heldAt: null, source: 'curator' });
  });

  test('cleared prose beside it is not a pure clear: the correction keeps the profile from being regenerated', () => {
    const wine = fakeWine(published());
    applyProfilePatch(wine, clean({ description: null, flavors: [], foodPairings: [], tanninLevel: 4 }), 'u1', { now });
    expect(wine.aiProfile).toMatchObject({ description: null, tannin: 'medium', tanninLevel: 4, source: 'curator' });
  });
});

describe('patchIsVerdict: what a patch says about the profile', () => {
  test('a word, the prose, the lists, also when cleared, are a verdict', () => {
    const wine = fakeWine(published());
    for (const patch of [{ tannin: 'high' }, { description: 'New.' }, { description: null }, { flavors: [] }, { foodPairings: ['lamb'] }]) {
      expect(patchIsVerdict(wine, clean(patch))).toBe(true);
    }
  });

  test('the serving trait, a type correction and a cleared level are not', () => {
    const wine = fakeWine(published({ tanninLevel: 5 }));
    for (const patch of [{ servingTempMin: 16, servingTempMax: 18 }, { needsAir: 'long' }, { type: 'red' }, { tanninLevel: null }]) {
      expect(patchIsVerdict(wine, clean(patch))).toBe(false);
    }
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
