/**
 * What the stored row of an add-on holds and refuses (models/AddOn).
 *
 * WHY THIS TEST EXISTS:
 * Who owns an add-on and which client it is decide whose keys a removal ends,
 * so neither may change on a stored row. The name is unique by its key, and
 * nothing but the index can decide that when two are registered at once. The
 * rights live on the client row alone: a second copy here would be one that no
 * request is judged by.
 * Validation only; nothing here touches a database.
 */
const mongoose = require('mongoose');
const AddOn = require('./AddOn');

const oid = () => new mongoose.Types.ObjectId();
const ROW = {
  owner: oid(), name: 'Cellar Planner', nameKey: 'cellarplanner', purpose: 'Plans where bottles go.', operator: 'Example AB', website: 'https://a.example/',
  privacyUrl: 'https://a.example/privacy', contactEmail: 'hello@a.example', cost: 'Free', clientId: 'addon_1', rulesVersion: '2026-12', rulesAcceptedAt: new Date(),
};

test('every field is required', () => {
  expect(new AddOn(ROW).validateSync()).toBeUndefined();
  expect(Object.keys(new AddOn({}).validateSync().errors).sort()).toEqual(Object.keys(ROW).sort());
});

test('the owner and the client of a stored add-on cannot change', () => {
  const stored = AddOn.hydrate({ _id: oid(), ...ROW });
  stored.set({ owner: oid(), clientId: 'addon_2', name: 'Cellar Radio' });
  expect(stored.modifiedPaths()).toEqual(['name']);
  expect([String(stored.owner), stored.clientId]).toEqual([String(ROW.owner), 'addon_1']);
});

test('the name key, the client id and the address of its page are unique, and the rows of one owner are found by an index', () => {
  const indexes = AddOn.schema.indexes().map(([keys, { unique }]) => [Object.keys(keys).join(), !!unique]);
  expect(indexes.sort()).toEqual([['clientId', true], ['nameKey', true], ['owner', false], ['shown.slug', true]]);
});

test('the rights, the return addresses and the secret have no place here', () => {
  const row = new AddOn({ ...ROW, rights: ['cellar_read'], scopes: ['cellar_read'], redirectUris: ['https://a.example/cb'], clientSecretHash: 'x', runsOn: 'server' });
  expect(Object.keys(row.toObject()).sort()).toEqual([...Object.keys(ROW), '_id'].sort());
});
