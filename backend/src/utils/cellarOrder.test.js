const { orderCellars } = require('./cellarOrder');

const cellars = ['d', 'c', 'b', 'a'].map((id) => ({ _id: id }));
const ids = (list) => list.map((c) => c._id).join('');

describe('orderCellars', () => {
  test('without a star or an order the list stays as it came', () => {
    expect(ids(orderCellars(cellars, {}))).toBe('dcba');
    expect(ids(orderCellars(cellars, null))).toBe('dcba');
    expect(ids(orderCellars(cellars, { defaultCellarId: null, cellarOrder: [] }))).toBe('dcba');
  });

  test("the member's own order, the starred cellar always first", () => {
    expect(ids(orderCellars(cellars, { cellarOrder: ['a', 'c', 'b', 'd'] }))).toBe('acbd');
    expect(ids(orderCellars(cellars, { cellarOrder: ['a', 'c', 'b', 'd'], defaultCellarId: 'b' }))).toBe('bacd');
  });

  test('a cellar that has no place yet comes after the star and before the placed ones, newest first', () => {
    expect(ids(orderCellars(cellars, { cellarOrder: ['a', 'b'], defaultCellarId: 'b' }))).toBe('bdca');
  });

  test('an id that is no longer in the list is ignored, and the input is left alone', () => {
    expect(ids(orderCellars(cellars, { cellarOrder: ['gone', 'a', 'b', 'c', 'd'], defaultCellarId: 'gone' }))).toBe('abcd');
    expect(ids(cellars)).toBe('dcba');
  });
});
