/**
 * The barcode, shop link, reservation and opened state an import file gives a
 * bottle, shared by the bottle import and the cellar import. Forgiving: a
 * value that cannot be kept is dropped, never a reason to lose the bottle.
 */
jest.mock('./barcodeRegistry', () => ({ learnBarcodesSoon: jest.fn() }));

const { learnBarcodesSoon } = require('./barcodeRegistry');
const { applyImportedBottleFields, learnImportedBarcodes } = require('./importedBottleFields');

const EAN = '4006381333931';
const OPENED = '2026-11-30T19:00:00.000Z';

const apply = (item, bottle = {}) => {
  applyImportedBottleFields(bottle, item);
  return bottle;
};

beforeEach(() => jest.clearAllMocks());

describe('applyImportedBottleFields — the barcode', () => {
  test('keeps a public GTIN in its canonical form', () => {
    expect(apply({ barcode: '400-6381-33393-1' }).barcode).toBe(EAN);
    expect(apply({ barcode: '036000291452' }).barcode).toBe('0036000291452');
  });

  test.each([
    ['a wrong check digit', '4006381333932'],
    ['a shop-internal code', '2000000000008'],
    ['text', 'n/a'],
    ['nothing', undefined],
  ])('drops %s', (_label, barcode) => {
    expect(apply({ barcode })).not.toHaveProperty('barcode');
  });
});

describe('applyImportedBottleFields — the opened state', () => {
  test('restores when it was opened, how it is kept and what was poured', () => {
    const bottle = apply({
      openedAt: OPENED,
      preservationMethod: 'inert-gas',
      pours: [{ at: '2026-12-01T20:00:00.000Z', ml: 150.4 }],
    }, { status: 'active' });

    expect(bottle.openedAt).toEqual(new Date(OPENED));
    expect(bottle.preservationMethod).toBe('inert-gas');
    expect(bottle.pours).toEqual([{ at: new Date('2026-12-01T20:00:00.000Z'), ml: 150 }]);
  });

  test('drops an unknown method and impossible pours, keeps the rest', () => {
    const bottle = apply({
      openedAt: OPENED,
      preservationMethod: 'fridge',
      pours: [{ ml: 125 }, { ml: 0 }, { ml: 7000 }, { at: 'soon', ml: 100 }, null],
    });

    expect(bottle.openedAt).toEqual(new Date(OPENED));
    expect(bottle).not.toHaveProperty('preservationMethod');
    expect(bottle.pours).toHaveLength(1);
    expect(bottle.pours[0].ml).toBe(125);
  });

  test('a bottle on order is never open', () => {
    const bottle = apply({ openedAt: OPENED, preservationMethod: 'coravin' }, { status: 'ordered' });
    expect(bottle).not.toHaveProperty('openedAt');
    expect(bottle).not.toHaveProperty('preservationMethod');
  });

  test('a bottle in history keeps its opened state as drinking history', () => {
    expect(apply({ openedAt: OPENED }, { status: 'drank' }).openedAt).toEqual(new Date(OPENED));
  });

  test('an unreadable date leaves the bottle unopened', () => {
    const bottle = apply({ openedAt: 'yesterday', preservationMethod: 'coravin', pours: [{ ml: 125 }] });
    expect(bottle).toEqual({});
  });
});

describe('applyImportedBottleFields — the shop link', () => {
  test('keeps an http(s) address, trimmed', () => {
    expect(apply({ purchaseUrl: ' https://shop.example/wine/42 ' }).purchaseUrl).toBe('https://shop.example/wine/42');
    expect(apply({ purchaseUrl: 'http://shop.example/' }).purchaseUrl).toBe('http://shop.example/');
  });

  test.each([
    ['a script address', 'javascript:alert(1)'],
    ['a data address', 'data:text/html,<b>x</b>'],
    ['text that is no address', 'the shop on the corner'],
    ['an address longer than a bottle keeps', `https://shop.example/${'a'.repeat(2048)}`],
    ['a non-string', { href: 'https://shop.example/' }],
    ['nothing', undefined],
  ])('drops %s', (_label, purchaseUrl) => {
    expect(apply({ purchaseUrl })).not.toHaveProperty('purchaseUrl');
  });
});

describe('applyImportedBottleFields — the reservation', () => {
  test('keeps who it is for and the year, as a number', () => {
    const bottle = apply({ reservedFor: 'Anna\'s 40th', reservedUntil: '2034' });
    expect(bottle.reservedFor).toBe('Anna\'s 40th');
    expect(bottle.reservedUntil).toBe(2034);
  });

  test('strips markup and cuts the note to what a bottle keeps', () => {
    expect(apply({ reservedFor: '<b>Wedding</b>' }).reservedFor).toBe('Wedding');
    expect(apply({ reservedFor: 'x'.repeat(250) }).reservedFor).toHaveLength(200);
  });

  test.each([
    ['a year out of range', { reservedUntil: 1800 }, 'reservedUntil'],
    ['a year that is not whole', { reservedUntil: '2030.5' }, 'reservedUntil'],
    ['a blank note', { reservedFor: '   ' }, 'reservedFor'],
    ['a note that is not text', { reservedFor: ['Anna'] }, 'reservedFor'],
  ])('drops %s, and the bottle still imports', (_label, item, field) => {
    expect(apply(item)).not.toHaveProperty(field);
  });

  test('a bottle on order keeps its reservation', () => {
    expect(apply({ reservedFor: 'Anna', reservedUntil: 2030 }, { status: 'ordered' }))
      .toMatchObject({ reservedFor: 'Anna', reservedUntil: 2030 });
  });
});

describe('learnImportedBarcodes', () => {
  test('hands the canonical codes to the registry, as an import', () => {
    learnImportedBarcodes([{ barcode: '400 6381 33393 1' }, {}, { barcode: 'junk' }, null]);

    expect(learnBarcodesSoon).toHaveBeenCalledWith([EAN, null, null, null], { via: 'import' });
  });
});
