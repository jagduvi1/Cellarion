import { describe, test, expect } from 'vitest';
import {
  MAX_ORDERED_HEADINGS, fieldChoices, fieldLabel, fieldsWithValues, loadOwnKeys, usesOwnFields,
  withHeadingMoved, withLevels, withoutHeadingOrder,
} from './wineListFieldChoices';

const [SHELF, BIN, SPARE] = ['1', '2', '3'].map((n) => `personal.a0000000000000000000000${n}`);
const id = (ref) => ref.slice('personal.'.length);
const ownKeys = new Map([
  [BIN, { _id: id(BIN), name: 'Bin', type: 'integer' }],
  [SHELF, { _id: id(SHELF), name: 'Shelf', type: 'text' }],
  [SPARE, { _id: id(SPARE), name: 'Spare', type: 'text' }],
]);

describe('loadOwnKeys', () => {
  const answer = (body, ok = true) => vi.fn(async () => ({ ok, json: async () => body }));

  test('reads the fields the list can use as reference → key', async () => {
    const apiFetch = answer({ keys: [{ _id: id(SHELF), name: 'Shelf', type: 'text' }] });
    expect([...await loadOwnKeys(apiFetch, 'l1')]).toEqual([[SHELF, { _id: id(SHELF), name: 'Shelf', type: 'text' }]]);
    expect(apiFetch).toHaveBeenCalledWith('/api/wine-lists/l1/own-fields');
  });

  test('throws, and is never empty, when they could not be read', async () => {
    await expect(loadOwnKeys(answer({ error: 'no' }, false), 'l1')).rejects.toThrow('no');
    await expect(loadOwnKeys(vi.fn(async () => { throw new Error('offline'); }), 'l1')).rejects.toThrow('offline');
  });
});

test('a field is called by its name, and with whose it is only when the server says so', () => {
  expect(fieldLabel({ name: 'Bin' })).toBe('Bin');
  expect(fieldLabel({ name: 'Bin', member: 'Edda' })).toBe('Bin (Edda)');
});

test('usesOwnFields sees a field as a level, as the sort and on a wine', () => {
  expect(usesOwnFields({ autoGrouping: { levels: ['type', SHELF] } })).toBe(true);
  expect(usesOwnFields({ autoGrouping: { levels: ['type'], withinGroup: BIN } })).toBe(true);
  expect(usesOwnFields({ layout: { wineFields: [{ field: BIN, place: 'before' }] } })).toBe(true);
  expect(usesOwnFields({ autoGrouping: { levels: ['type'], withinGroup: 'name' }, layout: { wineFields: [] } })).toBe(false);
  expect(usesOwnFields({})).toBe(false);
});

test('a field is offered when a line of the cellar has a value for it; the chosen one always is', () => {
  const offered = fieldsWithValues(ownKeys, [
    { fieldValues: { [id(SHELF)]: [{ value: 'Shelf 2', count: 1 }] } }, {}, { fieldValues: { [id(BIN)]: [{ value: 3, count: 0 }] } },
  ]);
  expect(offered).toEqual([BIN, SHELF]);
  expect(fieldChoices(ownKeys, offered, 'type')).toEqual([BIN, SHELF]);
  expect(fieldChoices(ownKeys, offered, SPARE)).toEqual([BIN, SHELF, SPARE]);
  expect(fieldChoices(ownKeys, offered, SHELF, [SHELF, BIN])).toEqual([SHELF]);
});

describe('withLevels', () => {
  test('writes groupBy for a reader that knows no nesting', () => {
    expect(withLevels({}, ['country', SHELF])).toEqual({ levels: ['country', SHELF], groupBy: 'country' });
    expect(withLevels({}, ['appellation']).groupBy).toBe('region');
    expect(withLevels({}, [SHELF, 'country']).groupBy).toBe('type');
  });

  test('a field that is no level any more loses its heading order', () => {
    const grouping = { levels: [SHELF, SPARE], headingOrder: [{ field: SHELF, values: ['b'] }, { field: SPARE, values: ['c'] }] };
    expect(withLevels(grouping, ['type', SPARE]).headingOrder).toEqual([{ field: SPARE, values: ['c'] }]);
  });
});

describe('moving a heading', () => {
  const grouping = { levels: [SHELF, SPARE], headingOrder: [{ field: SPARE, values: ['x'] }] };
  const orderAfter = (g) => g.headingOrder.find((o) => o.field === SHELF)?.values;

  test('writes the whole order and leaves the other field’s alone', () => {
    const moved = withHeadingMoved(grouping, SHELF, ['a', 'b', 'c'], 2, -1);
    expect(moved.headingOrder).toEqual([{ field: SPARE, values: ['x'] }, { field: SHELF, values: ['a', 'c', 'b'] }]);
    expect(orderAfter(withHeadingMoved(moved, SHELF, ['a', 'c', 'b'], 0, 1))).toEqual(['c', 'a', 'b']);
    expect(grouping.headingOrder).toEqual([{ field: SPARE, values: ['x'] }]);
  });

  test('a step past either end changes nothing', () => {
    expect(withHeadingMoved(grouping, SHELF, ['a', 'b'], 0, -1)).toBe(grouping);
    expect(withHeadingMoved(grouping, SHELF, ['a', 'b'], 1, 1)).toBe(grouping);
  });

  test('a placed heading that has no wine right now keeps its place', () => {
    const placed = { levels: [SHELF], headingOrder: [{ field: SHELF, values: ['c', 'sold out', 'a'] }] };
    expect(orderAfter(withHeadingMoved(placed, SHELF, ['c', 'a', 'b'], 2, -1))).toEqual(['c', 'sold out', 'b', 'a']);
  });

  test('an order never grows past what the server takes', () => {
    const shown = Array.from({ length: MAX_ORDERED_HEADINGS + 5 }, (_, i) => `h${i}`);
    const order = orderAfter(withHeadingMoved({ levels: [SHELF] }, SHELF, shown, 1, -1));
    expect(order).toHaveLength(MAX_ORDERED_HEADINGS);
    expect(order.slice(0, 3)).toEqual(['h1', 'h0', 'h2']);

    const old = { levels: [SHELF], headingOrder: [{ field: SHELF, values: shown.slice(0, MAX_ORDERED_HEADINGS) }] };
    expect(orderAfter(withHeadingMoved(old, SHELF, ['h7', 'new'], 1, -1))).toEqual(['new', 'h7']);
  });

  test('withoutHeadingOrder clears one field’s order', () => {
    expect(withoutHeadingOrder(grouping, SPARE).headingOrder).toEqual([]);
  });
});
