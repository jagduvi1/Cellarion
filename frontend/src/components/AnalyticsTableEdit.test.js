import { useState } from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { parseCellInput, columnsForEditing, useTableEdits, EditableCell, EditStatus } from './AnalyticsTableEdit';

// The analytics table's edit mode: what a cell accepts, how the keys move,
// and that saving goes out in batches (POST /api/bottles/bulk-edit), never
// one request per cell.

vi.mock('../api/bottles', () => ({ bulkEditBottles: vi.fn() }));
const { bulkEditBottles } = await import('../api/bottles');

const t = (key, fb, opts) => {
  const s = typeof fb === 'string' ? fb : key;
  return opts ? s.replace(/\{\{(\w+)\}\}/g, (_, k) => (opts[k] ?? '')) : s;
};
const jsonRes = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });

const ROWS = [
  { id: 'b1', values: { 'bottle.vintage': '2013', 'purchase.price': null, 'purchase.currency': 'SEK' } },
  { id: 'b2', values: { 'bottle.vintage': '2013', 'purchase.price': 299, 'purchase.currency': 'SEK' } },
  { id: 'b3', values: { 'bottle.vintage': '2019', 'purchase.price': null, 'purchase.currency': null } },
];
const COLS = ['bottle.vintage', 'purchase.price'];

function Harness({ onFinished }) {
  const edit = useTableEdits({ apiFetch: vi.fn(), t, preferredCurrency: 'EUR' });
  const [done, setDone] = useState(null);
  return (
    <>
      <EditStatus summary={edit.summary} hasEditableColumn t={t} />
      <table>
        <tbody>
          {ROWS.map((r, rowIndex) => (
            <tr key={r.id}>
              {COLS.map((c, colIndex) => (
                <td key={c}>
                  <EditableCell edit={edit} row={r} col={c} rowIndex={rowIndex} colIndex={colIndex} label={c} t={t} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <button onClick={async () => { const ok = await edit.finish(); setDone(ok); onFinished?.(ok); }}>finish</button>
      {done !== null && <span>finished:{String(done)}</span>}
    </>
  );
}

const cell = (col, row) => screen.getByLabelText(`${col}, row ${row}`);
const type = (el, text) => { fireEvent.focus(el); fireEvent.change(el, { target: { value: text } }); };

beforeEach(() => {
  vi.clearAllMocks();
  bulkEditBottles.mockImplementation(async (_api, edits) => jsonRes({
    saved: edits.map((e) => ({ id: e.id, vintage: e.fields.vintage ?? '2013', price: e.fields.price ?? null, currency: e.fields.currency ?? 'SEK' })),
    skipped: [],
  }));
});
afterEach(() => { vi.useRealTimers(); });

describe('parseCellInput', () => {
  test.each([
    ['249', 249], ['249,50', 249.5], ['1 299', 1299], ['0', 0], ['', null],
  ])('a price typed as %p is stored as %p', (text, value) => {
    expect(parseCellInput('purchase.price', text, t)).toEqual({ ok: true, value });
  });
  test.each(['abc', '-5', '12,5,0', '€12'])('a price typed as %p is refused', (text) => {
    expect(parseCellInput('purchase.price', text, t).ok).toBe(false);
  });
  test.each([
    ['2014', '2014'], ['nv', 'NV'], ['', 'NV'], ['unknown', 'Unknown'],
  ])('a vintage typed as %p is stored as %p', (text, value) => {
    expect(parseCellInput('bottle.vintage', text, t)).toEqual({ ok: true, value });
  });
  test.each(['20x3', '13', '1850'])('a vintage typed as %p is refused', (text) => {
    expect(parseCellInput('bottle.vintage', text, t).ok).toBe(false);
  });
});

test('a price cell needs its bottle currency, so editing asks for that column too', () => {
  expect(columnsForEditing(['wine.name', 'purchase.price'])).toEqual(['wine.name', 'purchase.price', 'purchase.currency']);
  expect(columnsForEditing(['wine.name', 'bottle.vintage'])).toEqual(['wine.name', 'bottle.vintage']);
});

test('Enter and the arrow keys move down and up a column', () => {
  render(<Harness />);
  const first = cell('purchase.price', 1);
  first.focus();
  fireEvent.keyDown(first, { key: 'Enter' });
  expect(document.activeElement).toBe(cell('purchase.price', 2));
  fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' });
  expect(document.activeElement).toBe(cell('purchase.price', 3));
  fireEvent.keyDown(document.activeElement, { key: 'Enter', shiftKey: true });
  expect(document.activeElement).toBe(cell('purchase.price', 2));
  fireEvent.keyDown(document.activeElement, { key: 'ArrowUp' });
  expect(document.activeElement).toBe(cell('purchase.price', 1));
});

test('changes from several cells go out in ONE request once typing pauses', async () => {
  vi.useFakeTimers();
  render(<Harness />);
  type(cell('purchase.price', 1), '180');
  fireEvent.blur(cell('purchase.price', 1));
  type(cell('bottle.vintage', 2), '2014');
  fireEvent.blur(cell('bottle.vintage', 2));
  type(cell('purchase.price', 2), '299'); // unchanged: nothing to send
  fireEvent.blur(cell('purchase.price', 2));
  expect(bulkEditBottles).not.toHaveBeenCalled();
  expect(screen.getByText('2 changes waiting to be saved…')).toBeInTheDocument();

  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(bulkEditBottles).toHaveBeenCalledTimes(1);
  expect(bulkEditBottles.mock.calls[0][1]).toEqual([
    { id: 'b1', fields: { price: 180 } },
    { id: 'b2', fields: { vintage: '2014' } },
  ]);
  expect(screen.getByText('All changes saved.')).toBeInTheDocument();
});

test('a price on a bottle with no currency goes out in the member currency the cell showed', async () => {
  render(<Harness />);
  expect(screen.getAllByText('EUR')).toHaveLength(1); // b3's suffix; b1 and b2 show SEK
  type(cell('purchase.price', 3), '25');
  fireEvent.blur(cell('purchase.price', 3));
  fireEvent.click(screen.getByText('finish'));
  await screen.findByText('finished:true');
  expect(bulkEditBottles.mock.calls[0][1]).toEqual([{ id: 'b3', fields: { currency: 'EUR', price: 25 } }]);
});

test('a value typed wrong is marked on the cell, never sent, and Escape takes it back', async () => {
  render(<Harness />);
  const price = cell('purchase.price', 2);
  type(price, '12,5,0');
  fireEvent.blur(price);
  expect(price).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByRole('alert')).toHaveTextContent('Type a price');
  fireEvent.keyDown(price, { key: 'Escape' });
  expect(price).toHaveValue('299');
  expect(price).not.toHaveAttribute('aria-invalid');
  fireEvent.click(screen.getByText('finish'));
  await screen.findByText('finished:true');
  expect(bulkEditBottles).not.toHaveBeenCalled();
});

test('a value the server refuses stays on its cell with the reason; the others are saved', async () => {
  bulkEditBottles.mockResolvedValue(jsonRes({
    saved: [{ id: 'b2', vintage: '2014', price: 299, currency: 'SEK' }],
    skipped: [{ id: 'b1', reason: 'not_found' }],
  }));
  vi.spyOn(window, 'confirm').mockReturnValue(false);
  render(<Harness />);
  type(cell('bottle.vintage', 1), '2015');
  fireEvent.blur(cell('bottle.vintage', 1));
  type(cell('bottle.vintage', 2), '2014');
  fireEvent.blur(cell('bottle.vintage', 2));
  fireEvent.click(screen.getByText('finish'));
  // The member is asked before the refused change is dropped; "no" keeps editing.
  await screen.findByText('finished:false');
  expect(window.confirm).toHaveBeenCalled();
  expect(cell('bottle.vintage', 1)).toHaveValue('2015');
  expect(cell('bottle.vintage', 1)).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByRole('alert')).toHaveTextContent("You can't change this bottle");
  expect(cell('bottle.vintage', 2)).toHaveValue('2014');
});

test('when the server cannot take the save (429), the changes are kept and edit mode stays on', async () => {
  bulkEditBottles.mockResolvedValue(jsonRes({ error: 'Too many write requests, please try again later' }, 429));
  render(<Harness />);
  type(cell('purchase.price', 1), '180');
  fireEvent.blur(cell('purchase.price', 1));
  fireEvent.click(screen.getByText('finish'));
  await screen.findByText('finished:false');
  expect(screen.getByText(/Your changes are kept/)).toBeInTheDocument();
  expect(cell('purchase.price', 1)).toHaveValue('180');

  // The next attempt carries the same change.
  bulkEditBottles.mockResolvedValue(jsonRes({ saved: [{ id: 'b1', vintage: '2013', price: 180, currency: 'SEK' }], skipped: [] }));
  fireEvent.click(screen.getByText('finish'));
  await waitFor(() => expect(screen.getByText('finished:true')).toBeInTheDocument());
  expect(bulkEditBottles.mock.calls[1][1]).toEqual([{ id: 'b1', fields: { price: 180 } }]);
});
