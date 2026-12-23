/**
 * Which scopes a stored key may hold (models/ApiToken): an add-on right only
 * on a key marked for the REST API, and nothing else on such a key. And the
 * record of what a member allowed an add-on, which the key keeps as it is.
 *
 * WHY THIS TEST EXISTS:
 * The routes choose the scopes, but the model is what keeps the two sets apart
 * whichever route writes the row: a key that can put wines on a wishlist must
 * never read a cellar as well. The same check runs again on every row that is
 * revoked, because save() validates all of it, so a rule that refuses a stored
 * row would leave a member with a key they cannot end.
 * Validation only; nothing here touches a database.
 */
const mongoose = require('mongoose');
const ApiToken = require('./ApiToken');
const { ADDON_SCOPES } = require('../config/addOnRights');

const oid = () => new mongoose.Types.ObjectId();
const fields = (over) => ({ user: oid(), name: 'A key', tokenHash: 'a'.repeat(64), ...over });
// A key about to be created, and one read back from the database.
const build = (over) => new ApiToken(fields(over));
const load = (over) => ApiToken.hydrate({ _id: oid(), ...fields(over) });

/** What validation says about a key, as { path: message }; {} for a valid one. */
const problems = (doc) => Object.fromEntries(
  Object.entries(doc.validateSync()?.errors || {}).map(([path, error]) => [path, error.message])
);
const MIXED = { scopes: 'Add-on rights belong to an add-on key, and an add-on key carries nothing else' };

const AI_CONNECTION = { origin: 'oauth', oauthClientId: 'assistant-1' };
const ADD_ON = { origin: 'oauth', oauthClientId: 'add-on-1', audience: 'api' };
const OTHER_SCOPES = ['read', 'consume', 'write', 'climate', 'lights'];

describe('the scopes a key may hold', () => {
  test.each(ADDON_SCOPES)('an add-on right needs the API audience: %s', (right) => {
    expect(problems(build({ ...ADD_ON, scopes: [right] }))).toEqual({});

    expect(problems(build({ scopes: [right] }))).toEqual(MIXED);
    expect(problems(build({ scopes: ['read', right] }))).toEqual(MIXED);
    // Granted on the consent screen, but to an assistant.
    expect(problems(build({ ...AI_CONNECTION, scopes: [right] }))).toEqual(MIXED);
  });

  test.each(OTHER_SCOPES)('an add-on key carries none of read, consume, write, climate, lights: %s', (scope) => {
    expect(problems(build({ ...ADD_ON, scopes: [scope] }))).toEqual(MIXED);
    expect(problems(build({ ...ADD_ON, scopes: ['identity', scope] }))).toEqual(MIXED);
  });

  test.each(OTHER_SCOPES)('every personal and device scope is still valid alone: %s', (scope) => {
    expect(problems(build({ scopes: [scope] }))).toEqual({});
  });

  test('an AI connection still carries read, consume and write', () => {
    expect(problems(build({ ...AI_CONNECTION, scopes: ['read', 'consume', 'write'] }))).toEqual({});
  });
});

describe('the audience of a key', () => {
  // Absent is what makes a key anything but an add-on's, so nothing may fill it in.
  test.each([
    ['personal token', {}],
    ['AI connection', AI_CONNECTION],
  ])('a new %s has no audience key', (_name, kind) => {
    expect(Object.keys(build({ ...kind, scopes: ['read'] }).toObject())).not.toContain('audience');
  });

  test('the audience cannot be changed on a loaded row, nor set on one without it', () => {
    const addOn = load({ ...ADD_ON, scopes: ['identity'] });
    for (const other of [undefined, null, 'mcp']) {
      addOn.audience = other;
      expect(addOn.audience).toBe('api');
    }
    // So it cannot become a key for the member's whole cellar either.
    addOn.scopes = ['read'];
    expect(problems(addOn)).toEqual(MIXED);

    const personal = load({ scopes: ['read'] });
    personal.set({ audience: 'api', scopes: ['identity'] });
    expect(personal.audience).toBeUndefined();
    expect(problems(personal)).toEqual(MIXED);
  });
});

const CONSENT = {
  at: new Date('2026-05-01T10:00:00Z'), rights: ['identity', 'wine_match'], name: 'Cellar Planner', operator: 'Vine Ltd',
  website: 'https://planner.example/', privacyUrl: 'https://planner.example/privacy', cost: 'Free', checked: false,
};

describe('the record of a consent', () => {
  test('a new add-on key keeps every field of it, and nothing else', () => {
    const key = build({ ...ADD_ON, scopes: ['identity'], consent: { ...CONSENT, contactEmail: 'builder@planner.example' } });
    expect(key.toObject().consent).toEqual(CONSENT);
  });

  test.each([
    ['personal token', {}],
    ['AI connection', AI_CONNECTION],
  ])('a new %s has none, not even an empty one', (_name, kind) => {
    expect(Object.keys(build({ ...kind, scopes: ['read'] }).toObject())).not.toContain('consent');
  });

  test('it cannot be replaced on a loaded row, nor put on one without it', () => {
    const key = load({ ...ADD_ON, scopes: ['identity'], consent: CONSENT });
    key.consent = { ...CONSENT, operator: 'Somebody else' };
    expect(key.toObject().consent).toEqual(CONSENT);

    const earlier = load({ ...ADD_ON, scopes: ['identity'] });
    earlier.consent = CONSENT;
    expect(earlier.consent).toBeUndefined();
  });
});

describe('ending a key', () => {
  // The names are written out: stored keys hold them, so a right that is
  // renamed in config/addOnRights without a migration must fail here.
  test.each([
    ['a personal token', { scopes: ['read', 'consume', 'write'] }],
    ['an AI connection', { ...AI_CONNECTION, scopes: ['read', 'consume', 'write'] }],
    ['an add-on key', { ...ADD_ON, scopes: ['identity', 'wishlist_add', 'bottles_add', 'wine_match', 'cellar_read'], consent: CONSENT }],
    // The record says what was allowed then, whatever rights there are today.
    ['an add-on key whose record names a right there is no more', { ...ADD_ON, scopes: ['identity'], consent: { rights: ['identity', 'old_right'] } }],
  ])('a loaded row of either kind can still be revoked: %s', (_name, row) => {
    const key = load(row);
    key.revokedAt = new Date();

    expect(problems(key)).toEqual({});
    expect(key.modifiedPaths()).toEqual(['revokedAt']);
  });
});
