/**
 * What keeps a registry wine from being removed as unused
 * (services/registryGc asks firstMemberReference before it deletes).
 */
const mongoose = require('mongoose');
const { REFERENCES } = require('./wineReferences');

const id = new mongoose.Types.ObjectId();
const filterOf = (model) => REFERENCES.filter(([name]) => name === model).map(([, filterFor]) => filterFor(id));

test('a curator\'s active question holds the wine it asks about, and the wine it sends the bottles to', () => {
  // A wine named as where owners should move their bottles has no bottle of
  // theirs yet: removed as unused, the question would point at nothing.
  expect(filterOf('WineOwnerInquiry')).toEqual([
    { $or: [{ wineDefinition: id }, { moveTo: id }], status: { $in: ['open', 'answered'] } },
  ]);
});

test('each kind of reference is asked for once, with a filter on the wine', () => {
  const names = REFERENCES.map(([name]) => name);
  expect(new Set(names).size).toBe(names.length);
  for (const [, filterFor] of REFERENCES) expect(JSON.stringify(filterFor(id))).toContain(String(id));
});

test('the first model that holds a reference is named; none is null', async () => {
  const asked = [];
  const models = Object.fromEntries(REFERENCES.map(([name]) => [name, { exists: jest.fn(async () => { asked.push(name); return name === 'WineOwnerInquiry' ? { _id: 1 } : null; }) }]));
  for (const [name, model] of Object.entries(models)) jest.doMock(`../models/${name}`, () => model, { virtual: false });
  jest.resetModules();
  const fresh = require('./wineReferences');
  expect(await fresh.firstMemberReference(String(id))).toBe('WineOwnerInquiry');
  // It stops at the first one found.
  expect(asked).not.toContain('Discussion');
  for (const model of Object.values(models)) model.exists.mockResolvedValue(null);
  expect(await fresh.firstMemberReference(String(id))).toBeNull();
});
