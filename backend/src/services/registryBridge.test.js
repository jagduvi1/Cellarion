/**
 * Registry Bridge — self-hosted domain logic (docs/registry-bridge.md).
 *
 * WHY THIS TEST EXISTS:
 * Adoption is where a registry wine becomes a local one, and every detail of
 * that copy decides whether the install stays coherent: the dedup key must
 * be COMPUTED so a later local add finds the copy instead of minting a twin;
 * a local twin typed earlier is linked, not duplicated, and a locally curated
 * profile survives; windows and published values arrive as reviewed /
 * published rows; the refresh marks removed wines and keeps local identity
 * edits; contributions are forwarded only for adopted wines; and every path
 * degrades to local-only when the bridge is off or unreachable.
 */
jest.mock('../models/WineDefinition', () => {
  const M = jest.fn(function (doc) {
    Object.assign(this, doc);
    this._id = this._id || 'new1';
    this.save = jest.fn().mockResolvedValue(this);
    this.populate = jest.fn().mockResolvedValue(this);
  });
  M.findOne = jest.fn(); M.find = jest.fn(); M.findById = jest.fn(); M.countDocuments = jest.fn(); M.updateOne = jest.fn();
  return M;
});
jest.mock('../models/WineVintageProfile', () => ({ findOneAndUpdate: jest.fn().mockResolvedValue({}), findOne: jest.fn() }));
jest.mock('../models/RegistryDataKey', () => ({ findOne: jest.fn(), create: jest.fn(), findById: jest.fn() }));
jest.mock('../models/RegistryDataValue', () => ({ findOneAndUpdate: jest.fn().mockResolvedValue({}), findOne: jest.fn() }));
jest.mock('../models/SiteConfig', () => ({ findOne: jest.fn(), findOneAndUpdate: jest.fn().mockResolvedValue({}) }));
jest.mock('./registryBridgeClient', () => ({
  isEnabled: jest.fn(() => true),
  fetchWine: jest.fn(), search: jest.fn(), changes: jest.fn(), me: jest.fn(),
  forwardCorrection: jest.fn().mockResolvedValue({ ok: true }), forwardValue: jest.fn().mockResolvedValue({ ok: true }), forwardRequest: jest.fn().mockResolvedValue({ ok: true }),
  transportState: jest.fn(() => ({ enabled: true, reason: null, url: 'https://cellarion.app', keyPrefix: 'cbr_12345678', blocked: null, lastError: null })),
}));
jest.mock('./findOrCreateWine', () => ({
  findOrCreateCountry: jest.fn(async (name) => ({ _id: `country:${name}` })),
  findOrCreateRegion: jest.fn(async (name) => ({ _id: `region:${name}` })),
  regionForAppellation: jest.fn(async () => null),
  findOrCreateGrapes: jest.fn(async (names) => names.map((n) => `grape:${n}`)),
}));
jest.mock('./search', () => ({ indexWine: jest.fn().mockResolvedValue(undefined) }));
jest.mock('./registryDataOps', () => ({ invalidateVocabCache: jest.fn() }));

const WineDefinition = require('../models/WineDefinition');
const WineVintageProfile = require('../models/WineVintageProfile');
const RegistryDataKey = require('../models/RegistryDataKey');
const RegistryDataValue = require('../models/RegistryDataValue');
const SiteConfig = require('../models/SiteConfig');
const client = require('./registryBridgeClient');
const { findOrCreateCountry } = require('./findOrCreateWine');
const { generateWineKey } = require('../utils/normalize');
const bridge = require('./registryBridge');

const RID = 'a'.repeat(24);
const USER = 'u1';
const registryWine = (over = {}) => ({
  id: RID, slug: 'torres-salmos', producer: 'Torres', name: 'Salmos', type: 'red', appellation: 'Priorat', classification: 'DOQ',
  region: 'Catalonia', country: 'Spain', grapes: ['Cariñena', 'Syrah'], image: 'https://cellarion.app/api/uploads/processed/x.png', imageCredit: 'Estate', lwin: null,
  profile: { body: 'full', tannin: 'high', acidity: 'medium', sweetness: 'dry', flavors: ['plum'], foodPairings: ['lamb'], description: 'A dense Priorat.', source: 'curator', generatedAt: '2026-09-01T00:00:00.000Z' },
  windows: [{ vintage: '2019', relative: false, early: { from: 2022, until: 2023 }, peak: { from: 2024, until: 2030 }, late: { from: 2031, until: 2034 } }],
  values: [{ key: { name: 'ABV', type: 'decimal', unit: '%' }, value: 14.5, wineValue: 14.5, overrides: [{ vintage: '2020', value: 14 }] }],
  ...over,
});
// findOne is awaited directly in one place and chained with populate in another.
const lookup = (doc) => ({ populate: jest.fn().mockResolvedValue(doc), then: (res, rej) => Promise.resolve(doc).then(res, rej) });

beforeEach(() => {
  jest.clearAllMocks();
  bridge._reset();
  client.isEnabled.mockReturnValue(true);
  WineDefinition.findOne.mockReturnValue(lookup(null));
  RegistryDataKey.findOne.mockResolvedValue(null);
  RegistryDataKey.create.mockImplementation(async (doc) => ({ _id: 'key1', ...doc }));
  WineVintageProfile.findOne.mockResolvedValue(null);
  RegistryDataValue.findOne.mockResolvedValue(null);
  SiteConfig.findOne.mockReturnValue({ lean: () => Promise.resolve(null) });
  delete process.env.REGISTRY_BRIDGE_REFRESH;
});

describe('adoptWine — registry keys this install only knows as a proposal', () => {
  const { invalidateVocabCache } = require('./registryDataOps');
  const LIVE = { nameKey: 'abv', status: { $in: ['proposed', 'accepted'] } };
  const keyDoc = (over) => ({ _id: 'keyP', name: 'ABV', nameKey: 'abv', type: 'decimal', unit: '%', status: 'proposed', rationale: 'Proposed by a member.', save: jest.fn().mockResolvedValue(undefined), ...over });
  const publishedKeys = () => RegistryDataValue.findOneAndUpdate.mock.calls.map((c) => c[0].key);

  test('a locally PROPOSED key of the same name is promoted to accepted and used — no second key, no E11000', async () => {
    const proposed = keyDoc();
    RegistryDataKey.findOne.mockResolvedValue(proposed);
    client.fetchWine.mockResolvedValue(registryWine());

    const r = await bridge.adoptWine(RID, USER);

    expect(r.ok).toBe(true);
    expect(RegistryDataKey.findOne).toHaveBeenCalledWith(LIVE);
    expect(RegistryDataKey.create).not.toHaveBeenCalled();
    expect(proposed).toMatchObject({ status: 'accepted', decidedBy: USER });
    expect(proposed.decidedAt).toBeInstanceOf(Date);
    expect(proposed.save).toHaveBeenCalled();
    expect(publishedKeys()).toEqual(['keyP', 'keyP']);
    expect(invalidateVocabCache).toHaveBeenCalled();
  });

  test('a promoted key keeps the local type and unit when they differ, and says so in the log', async () => {
    const proposed = keyDoc({ type: 'text', unit: null });
    RegistryDataKey.findOne.mockResolvedValue(proposed);
    client.fetchWine.mockResolvedValue(registryWine());
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await bridge.adoptWine(RID, USER);

    expect(proposed).toMatchObject({ status: 'accepted', type: 'text', unit: null });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ABV'));
    warn.mockRestore();
  });

  // Proposals allow a 1000-character rationale, and
  // appending the registry note past that failed validation on save — after the
  // wine was already saved, so the adoption answered 500 and its values never
  // landed.
  test('a rationale near the 1000-character limit stays as written and the promotion still saves', async () => {
    const long = 'x'.repeat(990);
    const proposed = keyDoc({ rationale: long });
    RegistryDataKey.findOne.mockResolvedValue(proposed);
    client.fetchWine.mockResolvedValue(registryWine());

    const r = await bridge.adoptWine(RID, USER);

    expect(r.ok).toBe(true);
    expect(proposed.status).toBe('accepted');
    expect(proposed.rationale.length).toBeLessThanOrEqual(1000);
    expect(proposed.rationale).toBe(long);
    expect(proposed.save).toHaveBeenCalled();
  });

  test('a create that loses the race (E11000) re-reads the key and still publishes the values', async () => {
    RegistryDataKey.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(keyDoc({ _id: 'keyR', status: 'accepted' }));
    RegistryDataKey.create.mockRejectedValueOnce(Object.assign(new Error('dup key'), { code: 11000 }));
    client.fetchWine.mockResolvedValue(registryWine());

    const r = await bridge.adoptWine(RID, USER);

    expect(r.ok).toBe(true);
    expect(publishedKeys()).toEqual(['keyR', 'keyR']);
  });

  test('a key minted here clears the vocabulary cache at once', async () => {
    client.fetchWine.mockResolvedValue(registryWine());
    await bridge.adoptWine(RID, USER);
    expect(RegistryDataKey.create).toHaveBeenCalled();
    expect(invalidateVocabCache).toHaveBeenCalled();
  });

  test('an already ACCEPTED key is used as is: nothing saved, the cache left alone', async () => {
    const accepted = keyDoc({ status: 'accepted' });
    RegistryDataKey.findOne.mockResolvedValue(accepted);
    client.fetchWine.mockResolvedValue(registryWine());
    await bridge.adoptWine(RID, USER);
    expect(accepted.save).not.toHaveBeenCalled();
    expect(invalidateVocabCache).not.toHaveBeenCalled();
  });
});

describe('adoptWine', () => {
  // A sparkling rosé arrives as one.
  test('carries the colour the registry sends; an older registry that sends no colour key clears nothing', async () => {
    client.fetchWine.mockResolvedValue(registryWine({ type: 'sparkling', colour: 'rosé' }));
    await bridge.adoptWine(RID, USER);
    expect(WineDefinition.mock.calls[0][0]).toMatchObject({ type: 'sparkling', colour: 'rosé' });

    WineDefinition.mockClear();
    client.fetchWine.mockResolvedValue(registryWine());
    await bridge.adoptWine(RID, USER);
    expect(WineDefinition.mock.calls[0][0]).not.toHaveProperty('colour');
  });

  // A translated copy of the prose (utils/profileLanguage) is never sent by
  // the registry; if one ever arrived it must not land here either — the
  // copied profile is the registry's English fields only.
  test('a translated copy in a registry answer is not copied', async () => {
    const english = registryWine().profile;
    client.fetchWine.mockResolvedValue(registryWine({
      profile: { ...english, localized: { lang: 'de', description: 'Ein dichter Priorat.', flavors: ['Pflaume'], foodPairings: ['Lamm'], generatedAt: english.generatedAt } },
    }));
    await bridge.adoptWine(RID, USER);
    const { aiProfile } = WineDefinition.mock.calls[0][0];
    expect(aiProfile).not.toHaveProperty('localized');
    expect(aiProfile.description).toBe('A dense Priorat.');
  });

  // The structure on five steps (config/profileLevels) travels beside the words.
  test('the registry\'s levels are copied where each fits the word beside it, and no other', async () => {
    const english = registryWine().profile; // body full, tannin high, acidity medium, sweetness dry
    client.fetchWine.mockResolvedValue(registryWine({
      profile: { ...english, bodyLevel: 4, tanninLevel: 3, acidityLevel: 2, sweetnessLevel: 9 },
    }));
    await bridge.adoptWine(RID, USER);
    const { aiProfile } = WineDefinition.mock.calls[0][0];
    // medium+ stands beside "full": the step the two words share.
    expect(aiProfile).toMatchObject({ body: 'full', bodyLevel: 4, acidity: 'medium', acidityLevel: 2 });
    expect(aiProfile).not.toHaveProperty('tanninLevel'); // 3 is medium, the word is high
    expect(aiProfile).not.toHaveProperty('sweetnessLevel'); // off the scale
  });

  test('copies a registry wine as a local wine: computed dedup key, bridge provenance, profile, windows, values, local index', async () => {
    client.fetchWine.mockResolvedValue(registryWine());
    const r = await bridge.adoptWine(RID, USER);
    expect(r.ok).toBe(true);
    expect(r.created).toBe(true);
    const doc = WineDefinition.mock.calls[0][0];
    expect(doc).toMatchObject({
      name: 'Salmos', producer: 'Torres', appellation: 'Priorat', classification: 'DOQ', type: 'red',
      country: 'country:Spain', region: 'region:Catalonia', grapes: ['grape:Cariñena', 'grape:Syrah'],
      image: 'https://cellarion.app/api/uploads/processed/x.png', imageCredit: 'Estate',
      normalizedKey: generateWineKey('Salmos', 'Torres', 'Priorat'), createdBy: USER, createdVia: 'bridge', registryId: RID,
      aiProfile: expect.objectContaining({ body: 'full', description: 'A dense Priorat.', source: 'curator' }),
    });
    expect(doc.registrySyncedAt).toBeInstanceOf(Date);
    expect(doc).not.toHaveProperty('slug'); // hook-assigned, never copied
    // The registry's own address, for the canonical link on the copy's page.
    expect(doc.registrySlug).toBe('torres-salmos');
    expect(r.wine.save).toHaveBeenCalled();
    expect(WineVintageProfile.findOneAndUpdate).toHaveBeenCalledWith(
      { wineDefinition: 'new1', vintage: '2019' },
      { $set: expect.objectContaining({ relative: false, earlyFrom: 2022, peakFrom: 2024, peakUntil: 2030, lateUntil: 2034, status: 'reviewed', setBy: USER }), $unset: { deferral: '' } },
      expect.objectContaining({ upsert: true })
    );
    expect(RegistryDataKey.create).toHaveBeenCalledWith(expect.objectContaining({ name: 'ABV', type: 'decimal', unit: '%', status: 'accepted', proposedBy: USER }));
    const published = RegistryDataValue.findOneAndUpdate.mock.calls.map((c) => [c[0].vintage, c[1].$set.value]);
    expect(published).toEqual([[null, 14.5], ['2020', 14]]);
    expect(require('./search').indexWine).toHaveBeenCalledWith('new1');
  });

  test('a picture sent inline, or as anything but an http(s) link, is left out: a wine record never stores one', async () => {
    client.fetchWine.mockResolvedValue(registryWine({ image: 'data:image/png;base64,iVBORw0KGgo=', imageCredit: 'Estate' }));
    await bridge.adoptWine(RID, USER);
    expect(WineDefinition.mock.calls[0][0]).toMatchObject({ image: null, imageCredit: null });

    WineDefinition.mockClear();
    client.fetchWine.mockResolvedValue(registryWine({ image: '/api/uploads/processed/x.png' }));
    await bridge.adoptWine(RID, USER);
    expect(WineDefinition.mock.calls[0][0]).toMatchObject({ image: null });
  });

  test('a wine this install already holds is returned as is, without a fetch', async () => {
    const held = { _id: 'local9', registryId: RID };
    WineDefinition.findOne.mockReturnValueOnce(lookup(held));
    const r = await bridge.adoptWine(RID, USER);
    expect(r).toEqual({ ok: true, wine: held, created: false });
    expect(client.fetchWine).not.toHaveBeenCalled();
  });

  test('a local twin with the same dedup key is linked, not duplicated, and its curated profile stays', async () => {
    client.fetchWine.mockResolvedValue(registryWine());
    const twin = { _id: 'twin1', image: null, aiProfile: { source: 'curator', description: 'My own note.' }, save: jest.fn().mockResolvedValue(undefined), populate: jest.fn().mockResolvedValue(undefined) };
    WineDefinition.findOne.mockReturnValueOnce(lookup(null)).mockReturnValueOnce(lookup(twin));
    const r = await bridge.adoptWine(RID, USER);
    expect(r.ok).toBe(true);
    expect(WineDefinition).not.toHaveBeenCalled(); // no new document
    expect(twin.registryId).toBe(RID);
    expect(twin.registrySlug).toBe('torres-salmos');
    expect(twin.image).toBe('https://cellarion.app/api/uploads/processed/x.png');
    expect(twin.aiProfile.description).toBe('My own note.');
    expect(twin.save).toHaveBeenCalled();
  });

  test('keeps the registry\'s slug only in the shape the registry makes it; anything else is null', async () => {
    for (const slug of ['../admin', 'Torres Salmos', 'torres--salmos', '-torres', 'tôrres-salmos', 'x'.repeat(201), 42, null, undefined]) {
      WineDefinition.mockClear();
      client.fetchWine.mockResolvedValue(registryWine({ slug }));
      await bridge.adoptWine(RID, USER);
      expect([slug, WineDefinition.mock.calls[0][0].registrySlug]).toEqual([slug, null]);
    }
    WineDefinition.mockClear();
    client.fetchWine.mockResolvedValue(registryWine({ slug: 'torres-salmos-2' }));
    await bridge.adoptWine(RID, USER);
    expect(WineDefinition.mock.calls[0][0].registrySlug).toBe('torres-salmos-2');
  });

  test('an unresolvable country does not stop the copy, and an unknown type is left absent', async () => {
    findOrCreateCountry.mockRejectedValueOnce(new Error('unrecognised country'));
    client.fetchWine.mockResolvedValue(registryWine({ country: 'Atlantis', region: null, type: 'orange' }));
    const r = await bridge.adoptWine(RID, USER);
    expect(r.ok).toBe(true);
    const doc = WineDefinition.mock.calls[0][0];
    expect(doc).not.toHaveProperty('country');
    expect(doc).not.toHaveProperty('type');
    expect(doc.region).toBeNull();
  });

  test('off, invalid, gone and unreachable are codes, never throws', async () => {
    client.isEnabled.mockReturnValue(false);
    expect(await bridge.adoptWine(RID, USER)).toEqual({ ok: false, code: 'disabled' });
    client.isEnabled.mockReturnValue(true);
    expect(await bridge.adoptWine('nope', USER)).toEqual({ ok: false, code: 'invalid' });
    client.fetchWine.mockResolvedValueOnce({ removed: true });
    expect(await bridge.adoptWine(RID, USER)).toEqual({ ok: false, code: 'not_found' });
    client.fetchWine.mockResolvedValueOnce(null);
    expect(await bridge.adoptWine(RID, USER)).toEqual({ ok: false, code: 'unavailable' });
  });
});

describe('registrySearch', () => {
  test('returns registry identities minus the ones already held, marked as registry rows', async () => {
    client.search.mockResolvedValue([{ id: RID, name: 'Salmos' }, { id: 'b'.repeat(24), name: 'Salmos Reserva' }]);
    WineDefinition.find.mockReturnValue({ select: () => ({ lean: () => Promise.resolve([{ registryId: RID }]) }) });
    const rows = await bridge.registrySearch('salmos');
    expect(rows).toEqual([{ id: 'b'.repeat(24), name: 'Salmos Reserva', registryId: 'b'.repeat(24), source: 'registry' }]);
    client.isEnabled.mockReturnValue(false);
    expect(await bridge.registrySearch('salmos')).toEqual([]);
  });
});

// A label scan (and MCP resolve_wine) on a self-hosted install offers the
// shared registry's wines only when nothing here that is a registry copy
// matched the label, so a scan spends at most one bridge search.
describe('registryAlternatives', () => {
  beforeEach(() => {
    client.isEnabled.mockReturnValue(true);
    client.search.mockReset();
    WineDefinition.find.mockReturnValue({ select: () => ({ lean: () => Promise.resolve([]) }) });
  });

  test('no local match: one search on producer + name, registry rows back', async () => {
    client.search.mockResolvedValue([{ id: RID, name: 'Salmos', producer: 'Torres' }]);
    const rows = await bridge.registryAlternatives({ name: 'Salmos', producer: 'Torres' }, null);
    expect(client.search).toHaveBeenCalledTimes(1);
    expect(client.search).toHaveBeenCalledWith('Torres Salmos', { timeoutMs: 3000 });
    expect(rows).toEqual([{ id: RID, name: 'Salmos', producer: 'Torres', registryId: RID, source: 'registry' }]);
  });

  test('a local match that is not a registry copy still gets the registry offer', async () => {
    client.search.mockResolvedValue([{ id: RID, name: 'Salmos' }]);
    const rows = await bridge.registryAlternatives({ name: 'Salmos', producer: 'Torres' }, { _id: 'w1', registryId: null });
    expect(rows).toHaveLength(1);
  });

  test('a local registry copy matched, the bridge off, or nothing readable: no search at all', async () => {
    expect(await bridge.registryAlternatives({ name: 'Salmos', producer: 'Torres' }, { _id: 'w1', registryId: RID })).toEqual([]);
    expect(await bridge.registryAlternatives({ name: '', producer: ' ' }, null)).toEqual([]);
    client.isEnabled.mockReturnValue(false);
    expect(await bridge.registryAlternatives({ name: 'Salmos', producer: 'Torres' }, null)).toEqual([]);
    expect(client.search).not.toHaveBeenCalled();
  });

  test('a half-read label (name only) is still searched; a failing search answers []', async () => {
    client.search.mockResolvedValue([{ id: RID, name: 'Salmos' }]);
    await bridge.registryAlternatives({ name: 'Salmos' }, null);
    expect(client.search).toHaveBeenCalledWith('Salmos', { timeoutMs: 3000 });
    client.search.mockRejectedValue(new Error('boom'));
    expect(await bridge.registryAlternatives({ name: 'Salmos', producer: 'Torres' }, null)).toEqual([]);
  });
});

describe('refreshHeld', () => {
  test('one change check for the held ids, changed copies re-fetched, removed ones marked', async () => {
    const held = [
      { _id: 'l1', registryId: RID, registrySyncedAt: new Date('2026-09-01'), updatedAt: new Date('2026-09-01'), createdBy: USER },
      { _id: 'l2', registryId: 'b'.repeat(24), registrySyncedAt: new Date('2026-09-02'), updatedAt: new Date('2026-09-02'), createdBy: USER },
    ];
    WineDefinition.find.mockReturnValue({ select: () => ({ lean: () => Promise.resolve(held) }) });
    client.changes.mockResolvedValue({ changed: [{ id: RID, updatedAt: 'x' }], removed: ['b'.repeat(24)], checked: 2, failed: false });
    client.fetchWine.mockResolvedValue(registryWine({ name: 'Salmos Priorat' }));
    const local = { _id: 'l1', createdBy: USER, registrySyncedAt: new Date('2026-09-01'), updatedAt: new Date('2026-09-01'), aiProfile: { source: 'ai' }, save: jest.fn().mockResolvedValue(undefined) };
    WineDefinition.findById.mockResolvedValue(local);
    const r = await bridge.refreshHeld({ now: new Date('2026-09-08') });
    // `since` is the install's own watermark from site config, not the oldest
    // per-wine sync date: derived per wine it never advanced, so the same
    // wines came back every week until the quota ran out.
    expect(client.changes).toHaveBeenCalledWith([RID, 'b'.repeat(24)], new Date(0));
    expect(local.name).toBe('Salmos Priorat'); // untouched locally → identity follows the registry
    expect(local.aiProfile).toMatchObject({ description: 'A dense Priorat.' });
    expect(local.save).toHaveBeenCalled();
    expect(WineDefinition.updateOne).toHaveBeenCalledWith({ _id: 'l2' }, { $set: { registryRemovedAt: new Date('2026-09-08') } });
    expect(r).toMatchObject({ checked: 2, changed: 1, updated: 1, removed: 1, failed: false });
  });

  test('a copy edited locally since the last sync keeps its identity but still takes the profile and windows', async () => {
    WineDefinition.find.mockReturnValue({ select: () => ({ lean: () => Promise.resolve([{ _id: 'l1', registryId: RID, registrySyncedAt: new Date('2026-09-01'), createdBy: USER }]) }) });
    client.changes.mockResolvedValue({ changed: [{ id: RID }], removed: [], checked: 1, failed: false });
    client.fetchWine.mockResolvedValue(registryWine({ name: 'Renamed Upstream' }));
    const local = { _id: 'l1', name: 'My Local Name', createdBy: USER, registrySyncedAt: new Date('2026-09-01'), updatedAt: new Date('2026-09-05'), image: null, aiProfile: { source: 'ai' }, save: jest.fn().mockResolvedValue(undefined) };
    WineDefinition.findById.mockResolvedValue(local);
    await bridge.refreshHeld({ now: new Date('2026-09-08') });
    expect(local.name).toBe('My Local Name');
    expect(local.aiProfile.description).toBe('A dense Priorat.');
    expect(WineVintageProfile.findOneAndUpdate).toHaveBeenCalled();
  });

  test('the registry\'s new address after a rename arrives, even on a copy edited here', async () => {
    WineDefinition.find.mockReturnValue({ select: () => ({ lean: () => Promise.resolve([{ _id: 'l1', registryId: RID, registrySyncedAt: new Date('2026-09-01'), createdBy: USER }]) }) });
    client.changes.mockResolvedValue({ changed: [{ id: RID }], removed: [], checked: 1, failed: false });
    client.fetchWine.mockResolvedValue(registryWine({ name: 'Salmos Priorat', slug: 'torres-salmos-priorat' }));
    const local = { _id: 'l1', name: 'My Local Name', registrySlug: 'torres-salmos', createdBy: USER, registrySyncedAt: new Date('2026-09-01'), updatedAt: new Date('2026-09-05'), image: null, aiProfile: { source: 'ai' }, save: jest.fn().mockResolvedValue(undefined) };
    WineDefinition.findById.mockResolvedValue(local);
    await bridge.refreshHeld({ now: new Date('2026-09-08') });
    expect(local.name).toBe('My Local Name'); // the identity edited here stays
    expect(local.registrySlug).toBe('torres-salmos-priorat'); // the registry's address follows the registry
    expect(local.save).toHaveBeenCalled();
  });

  test('looks only at copies the registry has not removed', async () => {
    WineDefinition.find.mockReturnValue({ select: () => ({ lean: () => Promise.resolve([]) }) });
    await bridge.refreshHeld();
    expect(WineDefinition.find).toHaveBeenCalledWith({ registryId: { $exists: true, $ne: null }, registryRemovedAt: null });
  });

  test('is a no-op when off or when nothing is held', async () => {
    client.isEnabled.mockReturnValue(false);
    expect(await bridge.refreshHeld()).toMatchObject({ skipped: 'disabled' });
    client.isEnabled.mockReturnValue(true);
    WineDefinition.find.mockReturnValue({ select: () => ({ lean: () => Promise.resolve([]) }) });
    expect(await bridge.refreshHeld()).toMatchObject({ checked: 0 });
    expect(client.changes).not.toHaveBeenCalled();
  });
});

describe('forwarding', () => {
  test('a correction is forwarded only for an adopted wine, with the registry id', async () => {
    await bridge.forwardCorrection({ _id: 'l1', registryId: RID }, { fields: { producer: 'Familia Torres' }, reason: 'label', evidenceUrl: 'https://torres.es' });
    expect(client.forwardCorrection).toHaveBeenCalledWith({ wineId: RID, fields: { producer: 'Familia Torres' }, reason: 'label', evidenceUrl: 'https://torres.es' });
    expect(await bridge.forwardCorrection({ _id: 'l2' }, { fields: {}, reason: 'x' })).toBeNull();
  });

  test('a value is forwarded by key NAME, resolved from the local key id when needed', async () => {
    WineDefinition.findOne.mockReturnValue({ select: () => ({ lean: () => Promise.resolve({ registryId: RID }) }) });
    RegistryDataKey.findOne.mockReturnValue({ select: () => ({ lean: () => Promise.resolve({ name: 'ABV' }) }) });
    await bridge.forwardValueFor('c'.repeat(24), { keyId: 'd'.repeat(24), value: 14.5, reason: 'label', vintage: '2019' });
    expect(client.forwardValue).toHaveBeenCalledWith(expect.objectContaining({ wineId: RID, keyName: 'ABV', value: 14.5, vintage: '2019' }));
    WineDefinition.findOne.mockReturnValue({ select: () => ({ lean: () => Promise.resolve({ registryId: null }) }) });
    expect(await bridge.forwardValueFor('c'.repeat(24), { keyName: 'ABV', value: 1 })).toBeNull();
  });

  test('a wine request is forwarded with its photo: a link, or an inline label photo within the cap', async () => {
    await bridge.forwardRequest({ wineName: 'Y', sourceUrl: 'https://y.example', image: 'https://y.example/label.jpg' });
    expect(client.forwardRequest).toHaveBeenLastCalledWith({ wineName: 'Y', sourceUrl: 'https://y.example', image: 'https://y.example/label.jpg' });
    // Over the cap the registry would refuse it anyway: the request goes without.
    await bridge.forwardRequest({ wineName: 'Z', sourceUrl: 'https://z.example', image: `data:image/png;base64,${'A'.repeat(500001)}` });
    expect(client.forwardRequest).toHaveBeenLastCalledWith({ wineName: 'Z', sourceUrl: 'https://z.example' });
    // Not decodable as an image: the request goes without too.
    await bridge.forwardRequest({ wineName: 'W', sourceUrl: 'https://w.example', image: 'data:image/webp;base64,AAAA' });
    expect(client.forwardRequest).toHaveBeenLastCalledWith({ wineName: 'W', sourceUrl: 'https://w.example' });
  });

  test('a request this install tracks says it follows it (follow: true), so cellarion.app does not notify the key owner too', async () => {
    await bridge.forwardAndTrackRequest({ _id: 'local-1', wineName: 'Y', sourceUrl: 'https://y.example' });
    expect(client.forwardRequest).toHaveBeenLastCalledWith({ wineName: 'Y', sourceUrl: 'https://y.example', follow: true });
  });

  test('an inline photo leaves re-encoded: WebP, transparency kept, camera metadata (EXIF, GPS) dropped', async () => {
    const sharp = require('sharp');
    const png = await sharp({ create: { width: 8, height: 12, channels: 4, background: { r: 200, g: 20, b: 40, alpha: 0.5 } } })
      .withExif({ IFD0: { Make: 'TestCam', Copyright: 'someone' } })
      .png().toBuffer();
    expect((await sharp(png).metadata()).exif).toBeTruthy(); // the input really carries EXIF
    await bridge.forwardRequest({ wineName: 'X', sourceUrl: 'https://x.example', image: `data:image/png;base64,${png.toString('base64')}` });
    const sent = client.forwardRequest.mock.calls.at(-1)[0];
    expect(sent.image.startsWith('data:image/webp;base64,')).toBe(true);
    const meta = await sharp(Buffer.from(sent.image.split(',')[1], 'base64')).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.hasAlpha).toBe(true);
    expect(meta.exif).toBeUndefined();
  });

  test('a registry that refuses the body as too large still gets the request, without the photo', async () => {
    const sharp = require('sharp');
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#808080' } }).png().toBuffer();
    client.forwardRequest
      .mockResolvedValueOnce({ ok: false, status: 413, code: 'too_large' })
      .mockResolvedValueOnce({ ok: true, status: 201, body: { request: { id: 'e'.repeat(24) } } });
    const r = await bridge.forwardRequest({ wineName: 'X', sourceUrl: 'https://x.example', image: `data:image/png;base64,${png.toString('base64')}` });
    expect(client.forwardRequest.mock.calls.at(-2)[0].image).toMatch(/^data:image\/webp;base64,/);
    expect(client.forwardRequest).toHaveBeenLastCalledWith({ wineName: 'X', sourceUrl: 'https://x.example' });
    expect(r.ok).toBe(true);
  });
});

describe('status', () => {
  test('reports transport, held and removed counts, the last refresh and the key\'s own /me', async () => {
    WineDefinition.countDocuments.mockResolvedValueOnce(12).mockResolvedValueOnce(1);
    client.me.mockResolvedValue({ usage: { used: { fetches: 3 } } });
    const s = await bridge.status();
    expect(s).toMatchObject({ enabled: true, url: 'https://cellarion.app', keyPrefix: 'cbr_12345678', held: 12, removed: 1, lastRefresh: null, me: { usage: { used: { fetches: 3 } } } });
  });
});

// ── Local changes win, and the refresh switch ────────────────────────────────
// The weekly refresh must never undo what someone on this install did to a
// copy. Rows the bridge wrote carry REGISTRY_NOTE and the sync time; anything
// else — or anything touched after the last sync — is local and stays. And an
// install that wants no refresh at all can say so in .env or on the card.

describe('local changes win', () => {
  const PREV_SYNC = new Date('2026-09-01');
  const NOW = new Date('2026-09-08');
  const REGISTRY_NOTE = bridge.REGISTRY_NOTE;

  function setupRefresh(localOver = {}) {
    WineDefinition.find.mockReturnValue({ select: () => ({ lean: () => Promise.resolve([{ _id: 'l1', registryId: RID, registrySyncedAt: PREV_SYNC, updatedAt: PREV_SYNC, createdBy: USER }]) }) });
    client.changes.mockResolvedValue({ changed: [{ id: RID }], removed: [], checked: 1, failed: false });
    client.fetchWine.mockResolvedValue(registryWine());
    const local = { _id: 'l1', name: 'Salmos', createdBy: USER, registrySyncedAt: PREV_SYNC, updatedAt: PREV_SYNC, aiProfile: { source: 'ai' }, save: jest.fn().mockResolvedValue(undefined), ...localOver };
    WineDefinition.findById.mockResolvedValue(local);
    return local;
  }

  test('a window set by someone on this install is kept; a placeholder row is still filled', async () => {
    setupRefresh();
    // Vintage 2019 in the registry payload; the local row for it was set by a person (no bridge note, real dates).
    WineVintageProfile.findOne.mockResolvedValueOnce({ vintage: '2019', sommNotes: 'Our sommelier, from the bottle', status: 'reviewed', peakFrom: 2026, peakUntil: 2028, setAt: new Date('2026-08-20') });
    await bridge.refreshHeld({ now: NOW });
    expect(WineVintageProfile.findOne).toHaveBeenCalledWith({ wineDefinition: 'l1', vintage: '2019' });
    expect(WineVintageProfile.findOneAndUpdate).not.toHaveBeenCalled();

    jest.clearAllMocks();
    setupRefresh();
    // A seeded placeholder: no note, no dates, not reviewed → the registry fills it.
    WineVintageProfile.findOne.mockResolvedValueOnce({ vintage: '2019', sommNotes: null, status: 'pending', peakFrom: null, peakUntil: null });
    await bridge.refreshHeld({ now: NOW });
    expect(WineVintageProfile.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  test('a bridge-written window is refreshed only while nobody touched it since the last sync', async () => {
    setupRefresh();
    WineVintageProfile.findOne.mockResolvedValueOnce({ vintage: '2019', sommNotes: REGISTRY_NOTE, setAt: PREV_SYNC });
    await bridge.refreshHeld({ now: NOW });
    expect(WineVintageProfile.findOneAndUpdate).toHaveBeenCalledTimes(1);

    jest.clearAllMocks();
    setupRefresh();
    // Same bridge row, but edited on 2026-09-05 (dates changed, note kept) → theirs now.
    WineVintageProfile.findOne.mockResolvedValueOnce({ vintage: '2019', sommNotes: REGISTRY_NOTE, setAt: new Date('2026-09-05') });
    await bridge.refreshHeld({ now: NOW });
    expect(WineVintageProfile.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('a public value set on this install is kept; a bridge-written one is refreshed', async () => {
    setupRefresh();
    RegistryDataKey.findOne.mockResolvedValue({ _id: 'key1', name: 'ABV' });
    // Wine-wide value (vintage null) is local; the 2020 override is the bridge's own.
    RegistryDataValue.findOne
      .mockResolvedValueOnce({ value: 14.2, reason: 'Read from our label', decidedAt: new Date('2026-08-30') })
      .mockResolvedValueOnce({ value: 14, reason: REGISTRY_NOTE, decidedAt: PREV_SYNC });
    await bridge.refreshHeld({ now: NOW });
    const writes = RegistryDataValue.findOneAndUpdate.mock.calls.map((c) => c[0].vintage);
    expect(writes).toEqual(['2020']);
  });

  test('a profile curated on this install after the last sync is kept; the registry profile replaces an AI one', async () => {
    const local = setupRefresh({ aiProfile: { source: 'curator', description: 'Our note', verifiedAt: new Date('2026-09-06') } });
    await bridge.refreshHeld({ now: NOW });
    expect(local.aiProfile.description).toBe('Our note');

    jest.clearAllMocks();
    const local2 = setupRefresh({ aiProfile: { source: 'curator', description: 'Registry curated', verifiedAt: new Date('2026-08-01') } });
    await bridge.refreshHeld({ now: NOW });
    expect(local2.aiProfile.description).toBe('A dense Priorat.');
  });

  test('adopting onto a local twin keeps the window its owner set', async () => {
    client.fetchWine.mockResolvedValue(registryWine());
    const twin = { _id: 'l9', name: 'Salmos', producer: 'Torres', aiProfile: null, image: null, save: jest.fn().mockResolvedValue(undefined), populate: jest.fn().mockResolvedValue(undefined) };
    WineDefinition.findOne
      .mockReturnValueOnce(lookup(null))   // not held by registry id
      .mockReturnValueOnce(lookup(twin));  // twin by dedup key
    WineVintageProfile.findOne.mockResolvedValueOnce({ vintage: '2019', sommNotes: null, status: 'reviewed', peakFrom: 2027, peakUntil: 2031 });
    const r = await bridge.adoptWine(RID, USER);
    expect(r.ok).toBe(true);
    expect(WineVintageProfile.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('refresh switch', () => {
  test('REGISTRY_BRIDGE_REFRESH=off in .env stops the weekly run before any request', async () => {
    process.env.REGISTRY_BRIDGE_REFRESH = 'off';
    expect(await bridge.refreshHeld()).toMatchObject({ skipped: 'refresh_off', source: 'env' });
    expect(client.changes).not.toHaveBeenCalled();
    expect(await bridge.refreshMode()).toEqual({ mode: 'off', source: 'env' });
    // …and the admin toggle is refused while the env decides. (The skipped run
    // above does persist its own record, so clear the write log first and
    // assert only that the toggle wrote nothing.)
    SiteConfig.findOneAndUpdate.mockClear();
    expect(await bridge.setRefreshMode('weekly', USER)).toEqual({ ok: false, code: 'env_override', mode: 'off', source: 'env' });
    expect(SiteConfig.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('the Settings toggle is stored in site config and read at each run; unset means weekly', async () => {
    expect(await bridge.refreshMode()).toEqual({ mode: 'weekly', source: 'default' });
    expect(await bridge.setRefreshMode('off', USER)).toEqual({ ok: true, mode: 'off', source: 'settings' });
    expect(SiteConfig.findOneAndUpdate).toHaveBeenCalledWith(
      { key: 'registryBridge' },
      { $set: expect.objectContaining({ value: expect.objectContaining({ refresh: 'off' }), updatedBy: USER }) },
      expect.objectContaining({ upsert: true })
    );
    SiteConfig.findOne.mockReturnValue({ lean: () => Promise.resolve({ key: 'registryBridge', value: { refresh: 'off' } }) });
    expect(await bridge.refreshHeld()).toMatchObject({ skipped: 'refresh_off', source: 'settings' });
    expect(await bridge.setRefreshMode('sometimes', USER)).toEqual({ ok: false, code: 'invalid' });
  });

  test('a failing site-config read falls back to weekly, and status reports the mode', async () => {
    SiteConfig.findOne.mockReturnValue({ lean: () => Promise.reject(new Error('down')) });
    WineDefinition.countDocuments.mockResolvedValue(0);
    client.me.mockResolvedValue(null);
    const s = await bridge.status();
    expect(s.refresh).toEqual({ mode: 'weekly', source: 'default' });
  });
});

// ── Audit 2026-09-08 regressions ─────────────────────────────────────────────
// Four High findings, all in the "local changes win" machinery shipped in
// v1.209.0. Each test below fails on the code as released.

describe('audit 2026-09-08 — refresh keeps its promises', () => {
  const NOTE = bridge.REGISTRY_NOTE;

  /** A held copy plus the change answer that names it. */
  function heldWine(over = {}) {
    WineDefinition.find.mockReturnValue({ select: () => ({ lean: () => Promise.resolve([
      { _id: 'l1', registryId: RID, registrySyncedAt: new Date('2026-09-01'), updatedAt: new Date('2026-09-01'), createdBy: USER },
    ]) }) });
    client.changes.mockResolvedValue({ changed: [{ id: RID }], removed: [], checked: 1, failed: false, checkedAt: new Date('2026-09-08T06:30:00Z') });
    client.fetchWine.mockResolvedValue(registryWine());
    const local = {
      _id: 'l1', name: 'Salmos', createdBy: USER,
      registrySyncedAt: new Date('2026-09-01'), updatedAt: new Date('2026-09-01'),
      image: null, aiProfile: { source: 'ai' },
      // Faithful to models/WineDefinition.js: the pre-save hook stamps
      // updatedAt with the REAL instant of the save, while the run passes a
      // logical `now`. That gap is what froze copies, so
      // the mock has to reproduce it rather than echo the run's clock.
      save: jest.fn(async function save() { this.updatedAt = new Date(); }),
      ...over,
    };
    WineDefinition.findById.mockResolvedValue(local);
    return local;
  }

  test('a local edit survives EVERY refresh, not just the next one', async () => {
    heldWine();
    // A somm fixed the peak years and left the bridge note on the row, so the
    // only thing separating it from a bridge row is its stamp.
    WineVintageProfile.findOne.mockResolvedValue({ vintage: '2019', sommNotes: NOTE, status: 'reviewed', setAt: new Date('2026-09-05') });

    await bridge.refreshHeld({ now: new Date('2026-09-08') });
    await bridge.refreshHeld({ now: new Date('2026-09-15') });
    await bridge.refreshHeld({ now: new Date('2026-09-22') });

    // Before the fix the second run reverted it: the wine's sync stamp had
    // advanced past the edit, so the one-sided "touched after sync" test flipped.
    expect(WineVintageProfile.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('a wine saved late in a run is not misread as locally edited next week', async () => {
    const local = heldWine();
    await bridge.refreshHeld({ now: new Date('2026-09-08') });
    // The save stamped updatedAt 1.2 s after registrySyncedAt. With the run's
    // start time as the sync stamp, every wine past the first seconds of a run
    // looked edited from then on and never took an identity change again.
    client.fetchWine.mockResolvedValue(registryWine({ name: 'Renamed Upstream' }));
    await bridge.refreshHeld({ now: new Date('2026-09-15') });
    expect(local.name).toBe('Renamed Upstream');
  });

  test('a bridge row left unstamped by an account erasure is the bridge\'s again', async () => {
    heldWine();
    // GDPR erasure unsets setBy/setAt on the profiles a departing user "set" —
    // which, for a one-admin install, is every copied window.
    WineVintageProfile.findOne.mockResolvedValue({ vintage: '2019', sommNotes: NOTE, status: 'reviewed', setAt: null });
    await bridge.refreshHeld({ now: new Date('2026-09-08') });
    expect(WineVintageProfile.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  test('the change watermark comes from site config and advances only after a clean run', async () => {
    SiteConfig.findOne.mockReturnValue({ lean: () => Promise.resolve({ key: 'registryBridge', value: { checkedAt: new Date('2026-09-07T06:30:00Z') } }) });
    heldWine();
    await bridge.refreshHeld({ now: new Date('2026-09-08') });
    expect(client.changes).toHaveBeenCalledWith([RID], new Date('2026-09-07T06:30:00Z'));
    const saved = SiteConfig.findOneAndUpdate.mock.calls.at(-1)[1].$set.value;
    expect(saved.checkedAt).toEqual(new Date('2026-09-08T06:30:00Z'));

    // A run that could not fetch everything must ask from the same point again,
    // or the wines it skipped are never updated.
    jest.clearAllMocks();
    SiteConfig.findOne.mockReturnValue({ lean: () => Promise.resolve({ key: 'registryBridge', value: { checkedAt: new Date('2026-09-08T06:30:00Z') } }) });
    heldWine();
    client.fetchWine.mockResolvedValue(null);   // quota, backoff or a timeout
    const r = await bridge.refreshHeld({ now: new Date('2026-09-15') });
    expect(r).toMatchObject({ updated: 0, failures: 1, failed: true });
    const savedAgain = SiteConfig.findOneAndUpdate.mock.calls.at(-1)[1].$set.value;
    expect(savedAgain.checkedAt).toEqual(new Date('2026-09-08T06:30:00Z'));
  });

  test('a wine already at the registry\'s version is not re-fetched, and one bad wine does not end the run', async () => {
    WineDefinition.find.mockReturnValue({ select: () => ({ lean: () => Promise.resolve([
      { _id: 'l1', registryId: RID, registrySyncedAt: new Date('2026-09-10'), updatedAt: new Date('2026-09-10'), createdBy: USER },
      { _id: 'l2', registryId: 'b'.repeat(24), registrySyncedAt: new Date('2026-09-01'), updatedAt: new Date('2026-09-01'), createdBy: USER },
      { _id: 'l3', registryId: 'c'.repeat(24), registrySyncedAt: new Date('2026-09-01'), updatedAt: new Date('2026-09-01'), createdBy: USER },
    ]) }) });
    client.changes.mockResolvedValue({
      changed: [
        { id: RID, updatedAt: new Date('2026-09-05') },          // older than our copy
        { id: 'b'.repeat(24), updatedAt: new Date('2026-09-07') },
        { id: 'c'.repeat(24), updatedAt: new Date('2026-09-07') },
      ],
      removed: [], checked: 3, failed: false,
    });
    client.fetchWine.mockResolvedValue(registryWine());
    let call = 0;
    WineDefinition.findById.mockImplementation(async () => {
      call += 1;
      if (call === 1) throw new Error('taxonomy exploded');   // the first wine fetched
      return { _id: 'l3', createdBy: USER, registrySyncedAt: new Date('2026-09-01'), updatedAt: new Date('2026-09-01'), aiProfile: { source: 'ai' }, save: jest.fn().mockResolvedValue(undefined) };
    });

    const r = await bridge.refreshHeld({ now: new Date('2026-09-15') });
    // One skipped as current, one thrown and counted, one applied — the run
    // used to stop at the throw, at the same wine every week.
    expect(r).toMatchObject({ skipped: 1, failures: 1, updated: 1 });
    expect(client.fetchWine).toHaveBeenCalledTimes(2);
  });

  test('an unrecognised REGISTRY_BRIDGE_REFRESH is ignored, not read as "on"', async () => {
    process.env.REGISTRY_BRIDGE_REFRESH = 'disabled';
    // It used to mean weekly AND lock the Settings toggle with env_override.
    expect(await bridge.refreshMode()).toEqual({ mode: 'weekly', source: 'default' });
    expect(await bridge.setRefreshMode('off', USER)).toMatchObject({ ok: true, source: 'settings' });
  });

  test('a wine the registry has no picture for keeps the one this install shows', async () => {
    const local = heldWine({ image: '/api/uploads/processed/local.png', imageCredit: 'A member' });
    client.fetchWine.mockResolvedValue(registryWine({ image: null, imageCredit: null }));
    await bridge.refreshHeld({ now: new Date('2026-09-08') });
    expect(local.image).toBe('/api/uploads/processed/local.png');
  });
});

describe('forwarding — links and the back label (#1460)', () => {
  test('the extra links and the back label travel with the request; a single link rides as sourceUrl only', async () => {
    await bridge.forwardRequest({ wineName: 'Y', sourceUrl: 'https://y.example', sourceUrls: ['https://y.example'], image: null, backImage: 'https://y.example/back.jpg' });
    expect(client.forwardRequest).toHaveBeenLastCalledWith({ wineName: 'Y', sourceUrl: 'https://y.example', backImage: 'https://y.example/back.jpg' });
    await bridge.forwardRequest({ wineName: 'Y', sourceUrl: 'https://y.example', sourceUrls: ['https://y.example', 'https://review.example/y'] });
    expect(client.forwardRequest).toHaveBeenLastCalledWith({ wineName: 'Y', sourceUrl: 'https://y.example', sourceUrls: ['https://y.example', 'https://review.example/y'] });
  });

  test('an inline back label leaves re-encoded like the front; one over the cap stays home', async () => {
    const sharp = require('sharp');
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#808080' } }).png().toBuffer();
    await bridge.forwardRequest({ wineName: 'X', sourceUrl: 'https://x.example', backImage: `data:image/png;base64,${png.toString('base64')}` });
    expect(client.forwardRequest.mock.calls.at(-1)[0].backImage).toMatch(/^data:image\/webp;base64,/);
    await bridge.forwardRequest({ wineName: 'X', sourceUrl: 'https://x.example', backImage: `data:image/png;base64,${'A'.repeat(500001)}` });
    expect(client.forwardRequest).toHaveBeenLastCalledWith({ wineName: 'X', sourceUrl: 'https://x.example' });
  });

  test('a registry that refuses the body drops the back label first, then the front photo', async () => {
    client.forwardRequest
      .mockResolvedValueOnce({ ok: false, status: 413, code: 'too_large' })
      .mockResolvedValueOnce({ ok: false, status: 413, code: 'too_large' })
      .mockResolvedValueOnce({ ok: true, status: 201, body: { request: { id: 'e'.repeat(24) } } });
    const r = await bridge.forwardRequest({ wineName: 'X', sourceUrl: 'https://x.example', image: 'https://x.example/front.jpg', backImage: 'https://x.example/back.jpg' });
    const sent = client.forwardRequest.mock.calls.slice(-3).map((c) => c[0]);
    expect(sent[0]).toEqual({ wineName: 'X', sourceUrl: 'https://x.example', image: 'https://x.example/front.jpg', backImage: 'https://x.example/back.jpg' });
    expect(sent[1]).toEqual({ wineName: 'X', sourceUrl: 'https://x.example', image: 'https://x.example/front.jpg' });
    expect(sent[2]).toEqual({ wineName: 'X', sourceUrl: 'https://x.example' });
    expect(r.ok).toBe(true);
  });
});
