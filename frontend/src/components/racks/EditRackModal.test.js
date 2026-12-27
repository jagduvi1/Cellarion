import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-i18next', () => {
  const t = (key, fallback) => (typeof fallback === 'string' ? fallback : key);
  return { useTranslation: () => ({ t }) };
});

const EditRackModal = (await import('./EditRackModal')).default;

// Three shelves of 5 across, two rows each (positions 1–10, 11–20, 21–30).
const cabinet = (typeConfig, positions = []) => ({
  _id: 'r1', name: 'Fridge', type: 'cabinet', rows: 3, cols: 5, typeConfig,
  slots: positions.map((position) => ({ position, bottle: { _id: `b${position}` } })),
});
// With the test's `t` a shelf's name is its key.
const shelfBoxes = (what) => screen.getAllByLabelText(`racks.cabinetShelfN ${what}`);
const rowsInputs = () => screen.getAllByLabelText('racks.cabinetShelfN rows');
const twoDeepBox = () => screen.getByLabelText('Two deep (neck to neck)');
const save = () => fireEvent.click(screen.getByRole('button', { name: 'racks.saveRack' }));
const sentBy = async (onSave) => {
  save();
  await waitFor(() => expect(onSave).toHaveBeenCalled());
  return onSave.mock.calls[0][0];
};

// The page may hold an old copy of the rack. A rename that re-sent the shelves
// from it would undo a change made elsewhere, and move bottles with it.
test('a rename sends the name and the group only: no shelves, whatever the stored shape looks like', async () => {
  for (const typeConfig of [{ shelfRows: [2, 2, 2], twoDeep: true }, { shelfRows: [2, 2, 2] }, { shelfRows: [2, 2, 2], twoDeep: true, shelfTwoDeep: [false, false, false], hexFlip: false }]) {
    const onSave = vi.fn(async () => ({ ok: true }));
    const onClose = vi.fn();
    const { unmount } = render(<EditRackModal rack={cabinet(typeConfig, [1, 12])} onSave={onSave} onClose={onClose} />);
    expect(screen.getByText('Cabinet: name, group and shelves')).toBeInTheDocument();
    fireEvent.change(screen.getByDisplayValue('Fridge'), { target: { value: 'Kitchen fridge' } });
    expect(await sentBy(onSave)).toEqual({ name: 'Kitchen fridge', group: '' });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    unmount();
  }
});

test('a change that is undone again is no change: no shelves are sent', async () => {
  const onSave = vi.fn(async () => ({ ok: true }));
  render(<EditRackModal rack={cabinet({ shelfRows: [2, 2, 2], twoDeep: true })} onSave={onSave} onClose={vi.fn()} />);
  fireEvent.change(rowsInputs()[0], { target: { value: '3' } });
  fireEvent.click(shelfBoxes('two deep')[1]);
  fireEvent.change(rowsInputs()[0], { target: { value: '2' } });
  fireEvent.click(shelfBoxes('two deep')[1]);
  expect(await sentBy(onSave)).toEqual({ name: 'Fridge', group: '' });
});

// The server holds a change of the shelves to what the page read: sent twice
// (a retry after a lost answer), a shelf move would otherwise be made twice.
test('changed shelves are sent with the renumberedAt the page holds, null when the rack has none', async () => {
  const onSave = vi.fn(async () => ({ ok: true }));
  const { unmount } = render(<EditRackModal rack={cabinet({ shelfRows: [2, 2, 2], twoDeep: true })} onSave={onSave} onClose={vi.fn()} />);
  fireEvent.change(rowsInputs()[2], { target: { value: '3' } });
  expect(await sentBy(onSave)).toMatchObject({ rows: 3, cols: 5, typeConfig: { shelfRows: [2, 2, 3] }, expectRenumberedAt: null });
  unmount();

  const again = vi.fn(async () => ({ ok: true }));
  render(<EditRackModal rack={{ ...cabinet({ shelfRows: [2, 2, 2], twoDeep: true }), renumberedAt: '2026-12-20T10:00:00.000Z' }} onSave={again} onClose={vi.fn()} />);
  fireEvent.click(screen.getAllByRole('button', { name: 'racks.cabinetShelfMoveDown' })[0]);
  expect(await sentBy(again)).toMatchObject({ shelfOrigins: [2, 1, 3], expectRenumberedAt: '2026-12-20T10:00:00.000Z' });
});

// An answer from the server can hand the dialog a newer copy of the rack while
// it is open. The form still shows the copy it was built from, so that copy is
// what the change is made on and what it says it read: the server then refuses
// it, where the old shelves with the new stamp would have been taken.
test('a newer copy of the rack arriving while the dialog is open changes neither what is sent nor what it says it read', async () => {
  const onSave = vi.fn(async () => ({ ok: true }));
  const { rerender } = render(<EditRackModal rack={cabinet({ shelfRows: [1, 2, 3], twoDeep: true })} onSave={onSave} onClose={vi.fn()} />);
  fireEvent.change(rowsInputs()[2], { target: { value: '4' } });
  // Somebody else moved the top shelf down meanwhile.
  rerender(<EditRackModal rack={{ ...cabinet({ shelfRows: [2, 1, 3], twoDeep: true }), renumberedAt: '2026-12-22T12:00:00.000Z' }} onSave={onSave} onClose={vi.fn()} />);
  const sent = await sentBy(onSave);
  expect(sent).toMatchObject({ typeConfig: { shelfRows: [1, 2, 4] }, expectRenumberedAt: null });
  expect(sent).not.toHaveProperty('shelfOrigins');
});

test('when the page closes the dialog itself (the rack changed underneath it), the dialog adds no error and does not close twice', async () => {
  const onSave = vi.fn(async () => ({ ok: false, closed: true }));
  const onClose = vi.fn();
  render(<EditRackModal rack={cabinet({ shelfRows: [2, 2, 2], twoDeep: true })} onSave={onSave} onClose={onClose} />);
  fireEvent.change(rowsInputs()[2], { target: { value: '3' } });
  await sentBy(onSave);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});

test('the shelves of a cabinet in use can be changed: rows, alternating rows and two deep, shelf by shelf', async () => {
  const onSave = vi.fn(async () => ({ ok: true }));
  render(<EditRackModal rack={cabinet({ shelfRows: [2, 2, 2], twoDeep: true }, [1, 12])} onSave={onSave} onClose={vi.fn()} />);
  for (const box of [...shelfBoxes('two deep'), ...shelfBoxes('6 / 5 alternating'), ...rowsInputs()]) expect(box).not.toBeDisabled();
  fireEvent.change(rowsInputs()[2], { target: { value: '3' } });
  fireEvent.click(shelfBoxes('6 / 5 alternating')[2]);
  fireEvent.click(shelfBoxes('two deep')[2]);
  const sent = await sentBy(onSave);
  expect(sent.typeConfig).toMatchObject({
    shelfRows: [2, 2, 3], twoDeep: true, shelfTwoDeep: [true, true, false], shelfAlternate: [false, false, true],
  });
  expect(sent).not.toHaveProperty('shelfOrigins');
});

test('a narrower or wider cabinet is sent with its bottles across', async () => {
  const onSave = vi.fn(async () => ({ ok: true }));
  render(<EditRackModal rack={cabinet({ shelfRows: [2, 2, 2], twoDeep: true })} onSave={onSave} onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('Bottles across'), { target: { value: '6' } });
  const sent = await sentBy(onSave);
  expect(sent).toMatchObject({ rows: 3, cols: 6, expectRenumberedAt: null });
  expect(sent.typeConfig.shelfCols).toBeUndefined();
});

test('shelves moved, added and taken out are sent with the shelf each one was', async () => {
  const onSave = vi.fn(async () => ({ ok: true }));
  render(<EditRackModal rack={cabinet({ shelfRows: [1, 2, 3], twoDeep: true }, [1])} onSave={onSave} onClose={vi.fn()} />);
  // The bottom bay goes to the top, the middle shelf is taken out, a new one is added.
  fireEvent.click(screen.getAllByRole('button', { name: 'racks.cabinetShelfMoveUp' })[2]);
  fireEvent.click(screen.getAllByRole('button', { name: 'racks.cabinetShelfMoveUp' })[1]);
  fireEvent.click(screen.getAllByRole('button', { name: 'racks.cabinetShelfRemove' })[2]);
  fireEvent.click(screen.getByRole('button', { name: 'Add a shelf' }));
  const sent = await sentBy(onSave);
  expect(sent).toMatchObject({ rows: 3, cols: 5, shelfOrigins: [3, 1, null], expectRenumberedAt: null, typeConfig: { shelfRows: [3, 1, 1] } });
});

test('a change that would leave a bottle without a place is named at its shelf; the save is tried and the answer shown', async () => {
  const refusal = 'This change would leave a bottle without a place, on shelf 2.';
  const onSave = vi.fn(async () => ({ ok: false, error: refusal }));
  const onClose = vi.fn();
  // A bottle in the second row of the middle shelf (position 16).
  render(<EditRackModal rack={cabinet({ shelfRows: [2, 2, 2], twoDeep: true }, [16])} onSave={onSave} onClose={onClose} />);
  expect(screen.queryByRole('status')).toBeNull();
  fireEvent.change(rowsInputs()[1], { target: { value: '1' } });
  expect(screen.getByRole('status')).toHaveTextContent('racks.cabinetShelfLost');
  await sentBy(onSave);
  expect(await screen.findByRole('alert')).toHaveTextContent(refusal);
  expect(onClose).not.toHaveBeenCalled();
});

test("the cabinet's Two deep box sets every shelf, and shelves that all agree with it send no list", async () => {
  const onSave = vi.fn(async () => ({ ok: true }));
  render(<EditRackModal rack={cabinet({ shelfRows: [2, 2, 2], twoDeep: true, shelfTwoDeep: [true, false, true] })} onSave={onSave} onClose={vi.fn()} />);
  expect(shelfBoxes('two deep').map((b) => b.checked)).toEqual([true, false, true]);
  fireEvent.click(twoDeepBox());
  expect(shelfBoxes('two deep').map((b) => b.checked)).toEqual([false, false, false]);
  const sent = (await sentBy(onSave)).typeConfig;
  expect(sent.twoDeep).toBe(false);
  expect(sent.shelfTwoDeep).toBeUndefined();
});

test('head to tail follows the shelves: offered while one lies one deep, off when none does', async () => {
  const onSave = vi.fn(async () => ({ ok: true }));
  render(<EditRackModal rack={cabinet({ shelfRows: [1, 1, 1], twoDeep: true, shelfTwoDeep: [true, true, false], headToTail: true })} onSave={onSave} onClose={vi.fn()} />);
  const headToTail = () => screen.getByLabelText('Bottles lie head to tail');
  expect(headToTail()).toBeChecked();
  expect(headToTail()).not.toBeDisabled();
  fireEvent.click(shelfBoxes('two deep')[2]);
  expect(headToTail()).not.toBeChecked();
  expect(headToTail()).toBeDisabled();
  const sent = (await sentBy(onSave)).typeConfig;
  expect(sent.twoDeep).toBe(true);
  expect(sent.headToTail).toBeUndefined();
  expect(sent.shelfTwoDeep).toBeUndefined();
});

test('a stored list in which every shelf agrees shows as the cabinet setting', () => {
  render(<EditRackModal rack={cabinet({ shelfRows: [2, 2, 2], twoDeep: true, shelfTwoDeep: [false, false, false] })} onSave={vi.fn()} onClose={vi.fn()} />);
  expect(twoDeepBox()).not.toBeChecked();
  expect(shelfBoxes('two deep').map((b) => b.checked)).toEqual([false, false, false]);
});

test('a rack without shelves or plain rows keeps its name and group only', async () => {
  const onSave = vi.fn(async () => ({ ok: true }));
  render(<EditRackModal rack={{ _id: 'g1', name: 'Cube', type: 'cube', rows: 4, cols: 6, slots: [] }} onSave={onSave} onClose={vi.fn()} />);
  expect(screen.getByText('Rack name and group')).toBeInTheDocument();
  expect(screen.queryByText('The shelves')).toBeNull();
  expect(await sentBy(onSave)).toEqual({ name: 'Cube', group: '' });
});
