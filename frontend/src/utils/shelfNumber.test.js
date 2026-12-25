import { shelfNumber, shelfOneAtOf, hasNumberedShelves } from './shelfNumber';
import caseFile from '../../../backend/src/utils/shelfNumber.cases.json';

// The backend says the same numbers to an assistant (utils/rackGeometry
// shownShelf); both sides run these cases.
test.each(caseFile.cases)('shelf index $index of $shelves, shelf 1 at the $shelfOneAt: number $number', ({ index, shelves, shelfOneAt, number }) => {
  expect(shelfNumber(index, shelves, shelfOneAt)).toBe(number);
});

test('a stored rack without the setting counts from the bottom', () => {
  expect(shelfOneAtOf({ type: 'cabinet' })).toBe('bottom');
  expect(shelfOneAtOf({ type: 'cabinet', shelfOneAt: 'bottom' })).toBe('bottom');
  expect(shelfOneAtOf({ type: 'cabinet', shelfOneAt: 'top' })).toBe('top');
});

test('only an open shelf and a wine cabinet have numbered shelves, never a modular rack', () => {
  expect(['grid', 'x-rack', 'hex', 'triangle', 'stack', 'cube', 'shelf', 'cabinet', 'wall'].filter((type) => hasNumberedShelves({ type }))).toEqual(['shelf', 'cabinet']);
  expect(hasNumberedShelves({ type: 'shelf', isModular: true })).toBe(false);
  expect(hasNumberedShelves(null)).toBe(false);
});
