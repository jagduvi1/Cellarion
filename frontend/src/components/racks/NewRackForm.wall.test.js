import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import backendWall from '../../../../backend/src/utils/wallGeometry.js';

// The wall is a rack type like the others: what the new-rack form sends for
// it must be a wall the server stores.

vi.mock('react-i18next', () => {
  const t = (key, opts) => {
    const text = typeof opts === 'string' ? opts : (opts?.defaultValue ?? key);
    return text.replace(/\{\{(\w+)\}\}/g, (_, name) => (opts && typeof opts === 'object' && name in opts ? String(opts[name]) : `{{${name}}}`));
  };
  return { useTranslation: () => ({ t }) };
});

const NewRackForm = (await import('./NewRackForm')).default;
const { TYPE_DIMENSIONS } = await import('./RackTypeSelector');
const { defaultTypeConfig, createRackTypeConfig } = await import('../../utils/rackTypeConfig');

// The racks page's part of the form (pages/CellarRacks): the rack being
// typed, the reset when another type is picked, and the request on submit.
function Page({ onCreate }) {
  const [newRack, setNewRack] = useState({ name: 'Cellar wall', type: 'grid', rows: 4, cols: 8, typeConfig: {} });
  return (
    <NewRackForm
      newRack={newRack}
      setNewRack={setNewRack}
      onTypeChange={(type) => setNewRack((prev) => ({
        ...prev, type, rows: TYPE_DIMENSIONS[type].defaultRows, cols: TYPE_DIMENSIONS[type].defaultCols, typeConfig: defaultTypeConfig(type),
      }))}
      onSubmit={(e) => {
        e.preventDefault();
        onCreate({ name: newRack.name, type: newRack.type, rows: newRack.rows, cols: newRack.cols, typeConfig: createRackTypeConfig(newRack) });
      }}
      saving={false}
    />
  );
}
const typeButton = (name) => screen.queryByRole('button', { name });

// The types a cellar is put together from stand first: the grid, the wine
// cabinet and the wall, before the single shapes.
test('the wine cabinet and the wall come right after the grid', () => {
  const { container } = render(<Page onCreate={vi.fn()} />);
  const names = [...container.querySelectorAll('.rack-type-option .rack-type-name')].map((el) => el.textContent.replace('racks.type_', ''));
  expect(names).toEqual(['grid', 'cabinet', 'wall', 'x-rack', 'hex', 'triangle', 'stack', 'cube', 'shelf']);
});

test('the wall is a type like the others, and what the form sends is a wall the server stores', () => {
  const onCreate = vi.fn();
  const { container } = render(<Page onCreate={onCreate} />);
  fireEvent.click(typeButton('racks.type_wall'));

  // The builder replaces the rows and columns inputs; no early-access strip.
  expect(screen.getAllByRole('button', { name: /^Box / })).toHaveLength(4);
  expect(screen.queryByText('racks.rowsLabel')).toBeNull();
  expect(screen.queryByText(/early access/i)).toBeNull();
  expect(container.querySelector('.new-rack-preview-hint').textContent).toContain('96');

  // One box becomes a cupboard, then the wall is created.
  fireEvent.click(screen.getByRole('button', { name: /^Box B2,/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Closed' }));
  fireEvent.submit(container.querySelector('form'));

  const sent = onCreate.mock.calls[0][0];
  expect(sent).toMatchObject({ type: 'wall', rows: 2, cols: 2 });
  expect(sent.typeConfig.boxes.map((b) => b.kind)).toEqual(['x', 'x', 'x', 'closed']);
  expect(sent.typeConfig.boxes[0]).toEqual({ x: 0, y: 0, w: 1, h: 1, kind: 'x', perSection: 6 });
  expect(backendWall.validateWallConfig(sent.typeConfig, sent.type, sent.rows, sent.cols, false)).toBeNull();
});

test('a wall that holds no bottles cannot be created, and the form says why', () => {
  const { container } = render(<Page onCreate={vi.fn()} />);
  fireEvent.click(typeButton('racks.type_wall'));
  for (const label of ['A1', 'B1', 'A2', 'B2']) {
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Box ${label},`) }));
    fireEvent.click(screen.getByRole('button', { name: 'Closed' }));
  }
  expect(container.querySelector('button[type="submit"]').disabled).toBe(true);
  expect(screen.getByText(/Add a box that holds bottles/)).toBeTruthy();
});
