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
  return <CabinetShapeFields newRack={newRack} setNewRack={setNewRack} shelfOneAt="top" />;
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

// ── The edit dialog: the shelves of a stored cabinet ────────────────────────
const { cabinetFormFromRack, cabinetEditUsage } = await import('../../utils/cabinetEdit');

function EditForm({ rack }) {
  const [form, setForm] = useState(() => cabinetFormFromRack(rack));
  seen = form;
  return <CabinetShapeFields newRack={form} setNewRack={setForm} usage={cabinetEditUsage(rack, form)} shelfOneAt="top" shelvesBefore={rack.rows} />;
}
// Three shelves of 5 across: 1 row, 2 rows, 3 rows (positions 1–5, 6–15, 16–30).
const stored = (positions = []) => ({
  type: 'cabinet', rows: 3, cols: 5, typeConfig: { shelfRows: [1, 2, 3], twoDeep: true },
  slots: positions.map((position) => ({ position, bottle: { _id: `b${position}` } })),
});
const rowsInputs = () => screen.getAllByLabelText('racks.cabinetShelfN rows');
const buttons = (key) => screen.getAllByRole('button', { name: key });

test('a stored cabinet has no preset to start from, and a shelf moves with its settings', () => {
  render(<EditForm rack={stored()} />);
  expect(screen.queryByText('Start from')).toBeNull();
  expect(rowsInputs().map((i) => i.value)).toEqual(['1', '2', '3']);
  expect(buttons('racks.cabinetShelfMoveUp')[0]).toBeDisabled();
  expect(buttons('racks.cabinetShelfMoveDown')[2]).toBeDisabled();
  fireEvent.click(buttons('racks.cabinetShelfMoveDown')[0]);
  expect(rowsInputs().map((i) => i.value)).toEqual(['2', '1', '3']);
  expect(seen.origins).toEqual([1, 0, 2]);
  expect(screen.getAllByText(/racks\.cabinetShelfWas/)).toHaveLength(2);
});

test('a shelf that holds bottles cannot be removed; an empty one can, and a new one is added at the bottom', () => {
  render(<EditForm rack={stored([7])} />);
  const remove = () => buttons('racks.cabinetShelfRemove');
  expect(remove().map((b) => b.disabled)).toEqual([false, true, false]);
  fireEvent.click(remove()[0]);
  expect(rowsInputs().map((i) => i.value)).toEqual(['2', '3']);
  expect(seen.origins).toEqual([1, 2]);
  fireEvent.click(screen.getByRole('button', { name: 'Add a shelf' }));
  expect(rowsInputs().map((i) => i.value)).toEqual(['2', '3', '1']);
  expect(seen.origins).toEqual([1, 2, null]);
  expect(screen.getByText('· new')).toBeInTheDocument();
});

test('the last shelf of a cabinet cannot be removed', () => {
  render(<EditForm rack={{ type: 'cabinet', rows: 1, cols: 4, typeConfig: { shelfRows: [2] }, slots: [] }} />);
  expect(buttons('racks.cabinetShelfRemove')[0]).toBeDisabled();
});

test('a change that would leave a bottle without a place says so under that shelf, and no longer once it is undone', () => {
  // A bottle in the second row of the middle shelf (position 11).
  render(<EditForm rack={stored([11])} />);
  expect(screen.queryByRole('status')).toBeNull();
  fireEvent.change(rowsInputs()[1], { target: { value: '1' } });
  expect(screen.getByRole('status')).toHaveTextContent('racks.cabinetShelfLost');
  fireEvent.change(rowsInputs()[1], { target: { value: '2' } });
  expect(screen.queryByRole('status')).toBeNull();
});
