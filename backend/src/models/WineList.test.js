/**
 * WineList total-entry cap.
 *
 * The public, unauthenticated PDF endpoint renders every entry in the backend
 * process and buffers the whole document in its heap, so an uncapped list is a
 * whole-service DoS. The cap is enforced in a pre('save') hook (so EVERY write
 * path — REST create/update/duplicate + the MCP add_to_list tool — is covered)
 * via the exported entryCapError helper, tested directly here.
 */

const WineList = require('./WineList');
const { MAX_ENTRIES_PER_LIST: MAX, countWineListEntries, entryCapError } = WineList;

const entry = () => ({ wine: '5f'.repeat(12), vintage: '2019', bottleSize: '750ml' });

test('exports a sane cap', () => {
  expect(typeof MAX).toBe('number');
  expect(MAX).toBeGreaterThan(0);
  expect(MAX).toBeLessThanOrEqual(1000);
});

test('counts the TOTAL across autoGroupEntries + every section', () => {
  expect(countWineListEntries({ autoGroupEntries: [entry(), entry()] })).toBe(2);
  expect(countWineListEntries({ sections: [{ entries: [entry()] }, { entries: [entry(), entry()] }] })).toBe(3);
  expect(countWineListEntries({})).toBe(0);
});

test('at/under the cap → no error; over the cap → ValidationError', () => {
  expect(entryCapError({ autoGroupEntries: Array.from({ length: MAX }, entry) })).toBeNull();

  const err = entryCapError({ autoGroupEntries: Array.from({ length: MAX + 1 }, entry) });
  expect(err).toBeTruthy();
  expect(err.name).toBe('ValidationError'); // → REST 400 / MCP invalid_input
  expect(err.message).toMatch(/at most/);
});

test('the cap is enforced across BOTH containers (a mode-flip can\'t double it)', () => {
  const err = entryCapError({
    sections: [{ entries: Array.from({ length: MAX }, entry) }],
    autoGroupEntries: [entry()],
  });
  expect(err).toBeTruthy();
  expect(err.name).toBe('ValidationError');
});

// What the public menu and PDF print beside every price, and the list of
// types they are ordered by, are bounded too: the list is drawn without
// sign-in on the shared process.
describe('layout and grouping text is bounded', () => {
  const list = (over = {}) => new WineList({
    cellar: '5a'.repeat(12), user: '5b'.repeat(12), name: 'Menu', ...over,
  });

  test('ordinary values pass', () => {
    const doc = list({ layout: { currency: 'sek', currencySymbol: 'kr' }, autoGrouping: { typeOrder: ['red', 'white', 'sparkling'] } });
    expect(doc.validateSync()).toBeUndefined();
    expect(doc.layout.currency).toBe('SEK');
  });

  test('a long currency code or symbol is refused', () => {
    const err = list({ layout: { currency: 'X'.repeat(11), currencySymbol: '€'.repeat(6) } }).validateSync();
    expect(Object.keys(err.errors).sort()).toEqual(['layout.currency', 'layout.currencySymbol']);
  });

  test('a long type name or a long type order is refused', () => {
    const longName = list({ autoGrouping: { typeOrder: ['x'.repeat(31)] } }).validateSync();
    expect(Object.keys(longName.errors)).toEqual(['autoGrouping.typeOrder.0']);
    const tooMany = list({ autoGrouping: { typeOrder: Array.from({ length: 21 }, (_, i) => `type${i}`) } }).validateSync();
    expect(Object.keys(tooMany.errors)).toEqual(['autoGrouping.typeOrder']);
  });
});

// The owner's own data fields: only the form of a reference is checked here. A
// field that is gone, or is someone else's, is left out when a list is rendered.
describe('references to the owner\'s own fields', () => {
  const [A, B, C, D] = ['a', 'b', 'c', 'd'].map((x) => `personal.${x.repeat(24)}`);
  const list = (over = {}) => new WineList({ cellar: '5a'.repeat(12), user: '5b'.repeat(12), name: 'Menu', ...over });
  const errorsOf = (over) => Object.keys(list(over).validateSync()?.errors || {});

  test('a level, the sort, a heading order and a field on the wine take one, beside the built-in values', () => {
    expect(errorsOf({
      autoGrouping: { levels: ['type', A, 'country'], withinGroup: B, headingOrder: [{ field: A, values: ['One', 'Two'] }] },
      layout: { wineFields: [{ field: A, place: 'before' }, { field: B, place: 'below' }] },
    })).toEqual([]);
    expect(errorsOf({ autoGrouping: { levels: ['appellation'], withinGroup: 'price-desc' } })).toEqual([]);
  });

  test('anything else is refused, in each of the four places', () => {
    for (const bad of ['personal.', `personal.${'g'.repeat(24)}`, `personal.${'A'.repeat(24)}`, `${A}0`, 'a'.repeat(24), `registry.${'a'.repeat(24)}`, 'colour']) {
      expect(errorsOf({ autoGrouping: { levels: [bad] } })).toEqual(['autoGrouping.levels.0']);
      expect(errorsOf({ autoGrouping: { withinGroup: bad } })).toEqual(['autoGrouping.withinGroup']);
      expect(errorsOf({ autoGrouping: { headingOrder: [{ field: bad }] } })).toContain('autoGrouping.headingOrder.0.field');
      expect(errorsOf({ layout: { wineFields: [{ field: bad, place: 'below' }] } })).toContain('layout.wineFields.0.field');
    }
    // A built-in level has no heading order of its own and is no field to show.
    expect(errorsOf({ autoGrouping: { headingOrder: [{ field: 'country' }] } })).toContain('autoGrouping.headingOrder.0.field');
    expect(errorsOf({ layout: { wineFields: [{ field: 'country', place: 'below' }] } })).toContain('layout.wineFields.0.field');
    expect(errorsOf({ layout: { wineFields: [{ field: A, place: 'above' }] } })).toContain('layout.wineFields.0.place');
  });

  test('at most three of each, no field twice; a heading order is bounded', () => {
    const show = (...fields) => ({ layout: { wineFields: fields.map((field) => ({ field, place: 'below' })) } });
    const order = (...fields) => ({ autoGrouping: { headingOrder: fields.map((field) => ({ field, values: [] })) } });
    expect(errorsOf(show(A, B, C))).toEqual([]);
    expect(errorsOf(show(A, B, C, D))).toEqual(['layout.wineFields']);
    expect(errorsOf(show(A, A))).toEqual(['layout.wineFields']);
    expect(errorsOf(order(A, B, C))).toEqual([]);
    expect(errorsOf(order(A, B, C, D))).toEqual(['autoGrouping.headingOrder']);
    expect(errorsOf(order(A, A))).toEqual(['autoGrouping.headingOrder']);
    expect(errorsOf({ autoGrouping: { levels: [A, A] } })).toEqual(['autoGrouping.levels']);

    const values = (n, text = 'x') => ({ autoGrouping: { headingOrder: [{ field: A, values: Array.from({ length: n }, () => text) }] } });
    expect(errorsOf(values(200, 'x'.repeat(500)))).toEqual([]);
    expect(errorsOf(values(201))).toContain('autoGrouping.headingOrder.0.values');
    expect(errorsOf(values(1, 'x'.repeat(501)))).toContain('autoGrouping.headingOrder.0.values.0');
  });

  test('the order of a field\'s headings goes when the field is no level any more', async () => {
    // Only the hooks of a save are run: there is no database here.
    const saved = async (over) => {
      const doc = list(over);
      await new Promise((resolve, reject) => { WineList.schema.s.hooks.execPre('save', doc, [], (err) => (err ? reject(err) : resolve())); });
      return doc.toObject().autoGrouping.headingOrder.map((o) => o.field);
    };
    const headingOrder = [{ field: A, values: ['One'] }, { field: B, values: [] }];
    expect(await saved({ autoGrouping: { levels: ['type', A, B], headingOrder } })).toEqual([A, B]);
    expect(await saved({ autoGrouping: { levels: ['type', B], headingOrder } })).toEqual([B]);
    expect(await saved({ autoGrouping: { groupBy: 'country', headingOrder } })).toEqual([]);
  });

  test('a list saved without them reads as one that uses none', () => {
    const doc = list({ autoGrouping: { groupBy: 'country' } });
    expect(doc.validateSync()).toBeUndefined();
    expect(doc.toObject()).toMatchObject({ autoGrouping: { headingOrder: [] }, layout: { wineFields: [] } });
  });
});
