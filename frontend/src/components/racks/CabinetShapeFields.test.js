import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', () => {
  const t = (key, fallback) => (typeof fallback === 'string' ? fallback : key);
  return { useTranslation: () => ({ t }) };
});

const CabinetShapeFields = (await import('./CabinetShapeFields')).default;

// The new-rack form owns the rack being typed; `seen` is what it holds now.
let seen;
function Form({ typeConfig }) {
  const [newRack, setNewRack] = useState({ name: 'Fridge', type: 'cabinet', rows: 3, cols: 5, typeConfig });
  seen = newRack;
  return <CabinetShapeFields newRack={newRack} setNewRack={setNewRack} />;
}
// With the test's `t` a shelf's name is its key.
const shelfBoxes = () => screen.getAllByLabelText('racks.cabinetShelfN two deep');
const cabinetBox = () => screen.getByLabelText('Two deep (neck to neck)');
const headToTail = () => screen.getByLabelText('Bottles lie head to tail');

test('every shelf starts as the cabinet says, and one shelf can be switched on its own', () => {
  render(<Form typeConfig={{ shelfRows: [2, 2, 2], twoDeep: true }} />);
  expect(shelfBoxes().map((b) => b.checked)).toEqual([true, true, true]);
  fireEvent.click(shelfBoxes()[2]);
  expect(shelfBoxes().map((b) => b.checked)).toEqual([true, true, false]);
  expect(seen.typeConfig).toMatchObject({ twoDeep: true, shelfTwoDeep: [true, true, false] });
});

test("the cabinet's own box sets every shelf at once", () => {
  render(<Form typeConfig={{ shelfRows: [2, 2, 2], twoDeep: true, shelfTwoDeep: [true, true, false] }} />);
  fireEvent.click(cabinetBox());
  expect(shelfBoxes().map((b) => b.checked)).toEqual([false, false, false]);
  expect(seen.typeConfig.twoDeep).toBe(false);
  expect(seen.typeConfig.shelfTwoDeep).toBeUndefined();
  fireEvent.click(cabinetBox());
  expect(shelfBoxes().map((b) => b.checked)).toEqual([true, true, true]);
});

test('head to tail is offered as soon as one shelf lies one deep', () => {
  render(<Form typeConfig={{ shelfRows: [2, 2, 2], twoDeep: true }} />);
  expect(headToTail()).toBeDisabled();
  fireEvent.click(shelfBoxes()[0]);
  expect(headToTail()).not.toBeDisabled();
  fireEvent.click(headToTail());
  expect(headToTail()).toBeChecked();
  // The last one-deep shelf goes two deep: the tick no longer shows.
  fireEvent.click(shelfBoxes()[0]);
  expect(headToTail()).not.toBeChecked();
  expect(headToTail()).toBeDisabled();
});

test("shelves switched one by one until they all agree take the cabinet's box with them", () => {
  render(<Form typeConfig={{ shelfRows: [2, 2, 2], twoDeep: true }} />);
  shelfBoxes().forEach((_, i) => fireEvent.click(shelfBoxes()[i]));
  expect(shelfBoxes().map((b) => b.checked)).toEqual([false, false, false]);
  expect(cabinetBox()).not.toBeChecked();
  expect(seen.typeConfig.twoDeep).toBe(false);
  expect(seen.typeConfig.shelfTwoDeep).toBeUndefined();
});
