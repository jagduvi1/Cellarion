/**
 * Import a cellar restores the wine fields its own export writes: the
 * classification, the colour of a sparkling/dessert/fortified wine, and the
 * Other category (a drink that is not wine).
 *
 * findOrCreateWine and the audit writer are mocked: what is asserted is what
 * the import HANDS the registry, which is the round-trip contract.
 */
jest.mock('./search', () => ({
  getIsAvailable: () => false,
  search: async () => ({ ids: [] }),
  indexWine: () => {},
}));
jest.mock('./findOrCreateWine', () => ({ findOrCreateWine: jest.fn() }));
jest.mock('./audit', () => ({
  logAudit: jest.fn(),
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
  onCellarChange: jest.fn(),
}));

const { findOrCreateWine } = require('./findOrCreateWine');
const { logAudit } = require('./audit');
const { mapBottlesForExport } = require('./cellarExport');
const { exportBottleToItem, resolveWine } = require('./cellarImport');

const oid = (s) => ({ toString: () => s });
const freshResult = () => ({ winesCreated: 0 });
const USER = '507f1f77bcf86cd799439011';

beforeEach(() => jest.clearAllMocks());

function roundTrip(wineDefinition) {
  const [exported] = mapBottlesForExport([{ _id: oid('b1'), vintage: '2018', wineDefinition }], []);
  return { exported, item: exportBottleToItem(exported) };
}

describe('export → Import a cellar keeps the wine fields', () => {
  test('classification and colour are exported and handed to the registry', async () => {
    const { exported, item } = roundTrip({
      name: 'Brut Rosé', producer: 'P', type: 'sparkling', colour: 'rosé', classification: 'Grand Cru',
    });
    expect(exported).toMatchObject({ classification: 'Grand Cru', colour: 'rosé', category: 'wine' });

    findOrCreateWine.mockResolvedValue({ wine: { _id: 'w1' }, created: true });
    await resolveWine(item, USER, new Map(), freshResult());

    const [wineData, , opts] = findOrCreateWine.mock.calls[0];
    expect(wineData).toMatchObject({ type: 'sparkling', colour: 'rosé', classification: 'Grand Cru' });
    expect(opts.nonWine).toBeUndefined();
  });

  test('a wine without a classification or colour exports neither field', () => {
    const { exported, item } = roundTrip({ name: 'W', producer: 'P', type: 'red' });
    expect(exported).not.toHaveProperty('classification');
    expect(exported).not.toHaveProperty('colour');
    expect(item.classification).toBeUndefined();
    expect(item.colour).toBeUndefined();
    expect(item.nonWine).toBe(false);
  });

  test('a drink in the Other category is minted with the non-wine flag, audited', async () => {
    const { exported, item } = roundTrip({ name: 'Cidre Bouché', producer: 'P', nonWine: true });
    expect(exported.category).toBe('other');

    findOrCreateWine.mockResolvedValue({ wine: { _id: 'w2', name: 'Cidre Bouché', producer: 'P' }, created: true });
    const result = freshResult();
    await resolveWine(item, USER, new Map(), result);

    expect(findOrCreateWine.mock.calls[0][2]).toMatchObject({ nonWine: true, createdVia: 'import' });
    expect(result.winesCreated).toBe(1);
    expect(logAudit).toHaveBeenCalledWith(
      expect.anything(), 'wine.nonWine', { type: 'wine', id: 'w2' },
      expect.objectContaining({ via: 'import', value: true }),
    );
  });

  test('an Other row that MATCHES an existing wine is left to a curator: no flag audit', async () => {
    const { item } = roundTrip({ name: 'Cidre Bouché', producer: 'P', nonWine: true });
    findOrCreateWine.mockResolvedValue({ wine: { _id: 'w3' }, created: false });
    await resolveWine(item, USER, new Map(), freshResult());
    expect(logAudit).not.toHaveBeenCalledWith(expect.anything(), 'wine.nonWine', expect.anything(), expect.anything());
  });

  test('the category is read whatever its case', () => {
    expect(exportBottleToItem({ wineName: 'W', category: ' Other ' }).nonWine).toBe(true);
    expect(exportBottleToItem({ wineName: 'W', category: 'wine' }).nonWine).toBe(false);
    expect(exportBottleToItem({ wineName: 'W' }).nonWine).toBe(false);
  });
});
