/**
 * Rows added to and taken out of a rack in use, in the edit dialog: a row with
 * bottles cannot go and the dialog says why, and a rename sends no rows.
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-i18next', () => {
  const t = (key, fallback) => {
    if (typeof fallback === 'string') return fallback;
    return fallback?.defaultValue ? fallback.defaultValue.replace('{{count}}', fallback.count) : key;
  };
  return { useTranslation: () => ({ t }) };
});

const EditRackModal = (await import('./EditRackModal')).default;

const rack = (over = {}) => ({
  _id: 'r1', name: 'Left', type: 'shelf', rows: 4, cols: 3, typeConfig: {},
  slots: [4, 6, 7].map((position) => ({ position, bottle: { _id: `b${position}` } })), ...over,
});
const button = (name) => screen.getByRole('button', { name });
const open = (over) => {
  const onSave = vi.fn(async () => ({ ok: true }));
  render(<EditRackModal rack={rack(over)} onSave={onSave} onClose={vi.fn()} />);
  return async () => {
    fireEvent.click(button('racks.saveRack'));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    return onSave.mock.calls[0][0];
  };
};

test('the empty top row goes, and the next one stays because it holds bottles', async () => {
  const sent = open();
  expect(screen.getByRole('status')).toHaveTextContent('4');
  fireEvent.click(button('Remove the top row'));
  expect(screen.getByRole('status')).toHaveTextContent('3');
  expect(button('Remove the top row')).toBeDisabled();
  expect(screen.getByText('This row holds 2 bottles. Move them first to remove the row.')).toBeInTheDocument();
  expect(await sent()).toEqual({ name: 'Left', group: '', rows: 3, cols: 3, shelfOrigins: [2, 3, 4], expectRenumberedAt: null });
});

test('a row added at the bottom is a new one', async () => {
  const sent = open({ type: 'grid' });
  fireEvent.click(button('Add a row at the bottom'));
  expect(await sent()).toMatchObject({ rows: 5, shelfOrigins: [1, 2, 3, 4, null] });
});

test('a rename sends no rows, also when a row was added and removed again', async () => {
  const sent = open();
  fireEvent.click(button('Add a row at the top'));
  fireEvent.click(button('Remove the top row'));
  fireEvent.change(screen.getByDisplayValue('Left'), { target: { value: 'Right' } });
  expect(await sent()).toEqual({ name: 'Right', group: '' });
});

test('a rack without plain rows has no such fields', () => {
  open({ type: 'triangle' });
  expect(screen.queryByText('Add a row')).toBeNull();
  expect(screen.getByText('Rack name and group')).toBeInTheDocument();
});
