import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-i18next', () => {
  const t = (key, fallback) => (typeof fallback === 'string' ? fallback : key);
  return { useTranslation: () => ({ t }) };
});

const EditRackModal = (await import('./EditRackModal')).default;

const cabinet = (typeConfig) => ({ _id: 'r1', name: 'Fridge', type: 'cabinet', rows: 3, cols: 5, typeConfig, slots: [] });
const twoDeepBox = () => screen.getByLabelText('Two deep (neck to neck)');

// On a stacked one-deep shelf with a bottle across
// the front, two deep decides how many bottles the levels above hold — the
// box stays as created, like on a shelf whose rows alternate.
test('Two deep is locked where a stacked shelf has a bottle across the front, and says why', () => {
  render(<EditRackModal rack={cabinet({ shelfRows: [2, 1, 1], twoDeep: false, shelfSideways: ['front', '', ''] })} onSave={vi.fn()} onClose={vi.fn()} />);
  expect(twoDeepBox()).toBeDisabled();
  expect(screen.getByText(/On a stacked shelf with a bottle lying across the front, two deep is part of the shape/)).toBeInTheDocument();
});

test('a bottle across a one-row shelf leaves Two deep free', () => {
  render(<EditRackModal rack={cabinet({ shelfRows: [1, 1, 1], twoDeep: false, shelfSideways: ['front', '', ''] })} onSave={vi.fn()} onClose={vi.fn()} />);
  expect(twoDeepBox()).not.toBeDisabled();
  expect(screen.queryByText(/On a stacked shelf with a bottle lying across the front, two deep is part of the shape/)).toBeNull();
});

// Two deep shelf by shelf. With the test's `t` a shelf's name is its key.
const shelfBoxes = () => screen.getAllByLabelText('racks.cabinetShelfN two deep');
const save = () => fireEvent.click(screen.getByRole('button', { name: 'racks.saveRack' }));

test('two deep per shelf: a shelf whose rows alternate stays as created, the others switch, and the list is sent', async () => {
  const onSave = vi.fn(async () => ({ ok: true }));
  render(<EditRackModal rack={cabinet({ shelfRows: [2, 2, 2], twoDeep: true, shelfAlternate: [false, false, true] })} onSave={onSave} onClose={vi.fn()} />);
  expect(shelfBoxes().map((b) => b.checked)).toEqual([true, true, true]);
  expect(shelfBoxes()[2]).toBeDisabled();
  expect(shelfBoxes()[0]).not.toBeDisabled();
  // The cabinet's own box would have to move the locked shelf too.
  expect(twoDeepBox()).toBeDisabled();
  fireEvent.click(shelfBoxes()[1]);
  save();
  await waitFor(() => expect(onSave).toHaveBeenCalled());
  expect(onSave.mock.calls[0][0].typeConfig).toMatchObject({ twoDeep: true, shelfTwoDeep: [true, false, true], shelfAlternate: [false, false, true] });
});

test("the cabinet's Two deep box sets every shelf, and shelves that all agree with it send no list", async () => {
  const onSave = vi.fn(async () => ({ ok: true }));
  render(<EditRackModal rack={cabinet({ shelfRows: [2, 2, 2], twoDeep: true, shelfTwoDeep: [true, false, true] })} onSave={onSave} onClose={vi.fn()} />);
  expect(shelfBoxes().map((b) => b.checked)).toEqual([true, false, true]);
  fireEvent.click(twoDeepBox());
  expect(shelfBoxes().map((b) => b.checked)).toEqual([false, false, false]);
  save();
  await waitFor(() => expect(onSave).toHaveBeenCalled());
  const sent = onSave.mock.calls[0][0].typeConfig;
  expect(sent.twoDeep).toBe(false);
  expect(sent.shelfTwoDeep).toBeUndefined();
});

test('head to tail follows the shelves: offered while one lies one deep, off when none does', async () => {
  const onSave = vi.fn(async () => ({ ok: true }));
  render(<EditRackModal rack={cabinet({ shelfRows: [1, 1, 1], twoDeep: true, shelfTwoDeep: [true, true, false], headToTail: true })} onSave={onSave} onClose={vi.fn()} />);
  const headToTail = () => screen.getByLabelText('Bottles lie head to tail');
  expect(headToTail()).toBeChecked();
  expect(headToTail()).not.toBeDisabled();
  fireEvent.click(shelfBoxes()[2]);
  expect(headToTail()).not.toBeChecked();
  expect(headToTail()).toBeDisabled();
  save();
  await waitFor(() => expect(onSave).toHaveBeenCalled());
  expect(onSave.mock.calls[0][0].typeConfig).toMatchObject({ twoDeep: true, headToTail: false });
  expect(onSave.mock.calls[0][0].typeConfig.shelfTwoDeep).toBeUndefined();
});

test("shelves switched one by one until they all agree take the cabinet's box with them", async () => {
  const onSave = vi.fn(async () => ({ ok: true }));
  render(<EditRackModal rack={cabinet({ shelfRows: [2, 2, 2], twoDeep: true })} onSave={onSave} onClose={vi.fn()} />);
  fireEvent.click(shelfBoxes()[0]);
  fireEvent.click(shelfBoxes()[1]);
  expect(twoDeepBox()).toBeChecked();
  fireEvent.click(shelfBoxes()[2]);
  expect(twoDeepBox()).not.toBeChecked();
  save();
  await waitFor(() => expect(onSave).toHaveBeenCalled());
  const sent = onSave.mock.calls[0][0].typeConfig;
  expect(sent.twoDeep).toBe(false);
  expect(sent.shelfTwoDeep).toBeUndefined();
});

test('a stored list in which every shelf agrees shows as the cabinet setting', () => {
  render(<EditRackModal rack={cabinet({ shelfRows: [2, 2, 2], twoDeep: true, shelfTwoDeep: [false, false, false] })} onSave={vi.fn()} onClose={vi.fn()} />);
  expect(twoDeepBox()).not.toBeChecked();
  expect(shelfBoxes().map((b) => b.checked)).toEqual([false, false, false]);
});
