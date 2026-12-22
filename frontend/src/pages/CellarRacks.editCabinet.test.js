import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

// Changing the shelves of a cabinet from the racks page. The server holds such
// a change to the slot numbering the page read (`expectRenumberedAt`): a shelf
// move sent twice after a lost answer, or made on a copy another tab has
// outdated, must not be applied to shelves that are no longer where the page
// thinks they are. This pins the page's side: it states what it read, adopts
// what the answer says, and on a refusal shows the rack as it is and closes
// the dialog.

vi.mock('react-i18next', () => {
  const t = (key, fallback) => (typeof fallback === 'string' ? fallback : key);
  return { useTranslation: () => ({ t, i18n: { language: 'en-GB' } }) };
});
vi.mock('../components/CellarNav', () => ({ default: () => null }));
vi.mock('../components/WineImage', () => ({ default: () => null }));
vi.mock('../components/racks/RackRenderer', () => ({
  default: ({ rack, onEdit }) => (
    <div>
      <button type="button" onClick={onEdit}>{`edit ${rack.name}`}</button>
      <span>{`${rack.name} shelves ${JSON.stringify(rack.typeConfig?.shelfRows)} bottles at ${rack.slots.map((s) => s.position).join(',')}`}</span>
    </div>
  ),
}));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
// The real functions, with the clearing of an arrange undo watched.
vi.mock('../utils/rackArrange', async (original) => {
  const actual = await original();
  return { ...actual, clearArrangeRecord: vi.fn(actual.clearArrangeRecord) };
});

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const b1 = { _id: 'b1', vintage: '2015', status: 'active', wineDefinition: { _id: 'w1', name: 'Wine', producer: 'House', type: 'red' } };
// One deep, 4 across: shelf 1 holds 1–4, shelf 2 (two rows) 5–12, shelf 3 13–16.
const fridge = (over = {}) => ({
  _id: 'r1', name: 'Fridge', type: 'cabinet', rows: 3, cols: 4, cellar: 'c1',
  typeConfig: { shelfRows: [1, 2, 1], twoDeep: false }, slots: [{ position: 5, bottle: b1 }], zones: [], disabledPositions: [], ...over,
});
// The two-row shelf moved to the bottom, as the server stores it.
const MOVED = fridge({ typeConfig: { shelfRows: [1, 1, 2], twoDeep: false }, slots: [{ position: 9, bottle: b1 }], renumberedAt: '2026-12-22T12:00:00.000Z' });

let api; let stored; let putAnswers; let readGate;
const setup = () => {
  stored = fridge();
  putAnswers = [];
  readGate = null;
  api = vi.fn(async (url, opts = {}) => {
    if (url === '/api/cellars/c1') return ok({ cellar: { _id: 'c1', name: 'Home', userRole: 'owner' } });
    if (url === '/api/racks?cellar=c1') {
      // A test holds the read back to see what the page does meanwhile.
      if (readGate) await readGate;
      return ok({ racks: [stored] });
    }
    if (url === '/api/racks/r1' && opts.method === 'PUT') return putAnswers.shift()();
    return ok({});
  });
  auth = { apiFetch: api, user: { id: 'u1', preferences: { ratingScale: '5' } } };
};
const puts = () => api.mock.calls.filter(([url, o]) => url === '/api/racks/r1' && o?.method === 'PUT').map(([, o]) => JSON.parse(o.body));
const reads = () => api.mock.calls.filter(([url]) => url === '/api/racks?cellar=c1').length;

const { default: CellarRacks } = await import('./CellarRacks');
const { clearArrangeRecord } = await import('../utils/rackArrange');
const refusedAsRenumbered = () => ({
  ok: false,
  status: 409,
  json: async () => ({ error: 'The slots of this rack got new numbers after you read it, so this request changed nothing.', code: 'rack_renumbered_since_read' }),
});

const renderPage = () => render(
  <MemoryRouter initialEntries={['/cellars/c1/racks']}>
    <Routes><Route path="/cellars/:id/racks" element={<CellarRacks />} /></Routes>
  </MemoryRouter>,
);
const openDialog = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'edit Fridge' }));
  await screen.findByText('Cabinet: name, group and shelves');
};
const moveShelfTwoDown = () => fireEvent.click(screen.getAllByRole('button', { name: 'racks.cabinetShelfMoveDown' })[1]);
const save = () => fireEvent.click(screen.getByRole('button', { name: 'racks.saveRack' }));

beforeEach(setup);

test('a shelf move states the numbering the page read, and the page adopts the new one from the answer', async () => {
  putAnswers.push(() => { stored = MOVED; return ok({ rack: MOVED }); });
  renderPage();
  await openDialog();
  moveShelfTwoDown();
  save();
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0]).toMatchObject({ typeConfig: { shelfRows: [1, 1, 2] }, shelfOrigins: [1, 3, 2], expectRenumberedAt: null });
  // The page shows the bottle where the server put it.
  expect(await screen.findByText('Fridge shelves [1,1,2] bottles at 9')).toBeInTheDocument();

  // The next change is made on the new numbering, and says so.
  putAnswers.push(() => ok({ rack: { ...MOVED, typeConfig: { shelfRows: [1, 1, 3], twoDeep: false } } }));
  await openDialog();
  fireEvent.change(screen.getAllByLabelText('racks.cabinetShelfN rows')[2], { target: { value: '3' } });
  save();
  await waitFor(() => expect(puts()).toHaveLength(2));
  expect(puts()[1]).toMatchObject({ typeConfig: { shelfRows: [1, 1, 3] }, expectRenumberedAt: '2026-12-22T12:00:00.000Z' });
  expect(puts()[1]).not.toHaveProperty('shelfOrigins');
});

test('refused because the rack was renumbered meanwhile: the rack is read again, the dialog closes and the reason is shown', async () => {
  // Another tab moved the shelf after this page read the rack.
  putAnswers.push(() => {
    stored = MOVED;
    return refusedAsRenumbered();
  });
  renderPage();
  await openDialog();
  moveShelfTwoDown();
  expect(reads()).toBe(1);
  save();

  await waitFor(() => expect(screen.queryByText('Cabinet: name, group and shelves')).not.toBeInTheDocument());
  expect(reads()).toBe(2);
  expect(await screen.findByText('Fridge shelves [1,1,2] bottles at 9')).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(/new numbers after you read it|errors\.codes\.rack_renumbered_since_read|new slot numbers after you opened it/);
  // Nothing was sent a second time.
  expect(puts()).toHaveLength(1);
});

test('that refusal closes the dialog and says why before the rack has been read again, and forgets the old slot numbers', async () => {
  putAnswers.push(() => { stored = MOVED; return refusedAsRenumbered(); });
  renderPage();
  await openDialog();
  moveShelfTwoDown();
  let release;
  readGate = new Promise((resolve) => { release = resolve; });
  clearArrangeRecord.mockClear();
  save();

  // The read is still out: the dialog is gone all the same, with the reason.
  await waitFor(() => expect(screen.queryByText('Cabinet: name, group and shelves')).not.toBeInTheDocument());
  expect(screen.getByRole('alert')).toHaveTextContent(/new numbers after you read it|errors\.codes\.rack_renumbered_since_read|new slot numbers after you opened it/);
  expect(screen.getByText('Fridge shelves [1,2,1] bottles at 5')).toBeInTheDocument();
  // An arrange undo recorded for this rack names slots of the old numbering.
  expect(clearArrangeRecord).toHaveBeenCalledWith('r1');

  release();
  expect(await screen.findByText('Fridge shelves [1,1,2] bottles at 9')).toBeInTheDocument();
});

test('a rename of a cabinet sends no shelves, so it is held to nothing and moves nothing', async () => {
  putAnswers.push(() => ok({ rack: { ...fridge(), name: 'Kitchen fridge' } }));
  renderPage();
  await openDialog();
  fireEvent.change(screen.getByDisplayValue('Fridge'), { target: { value: 'Kitchen fridge' } });
  save();
  await waitFor(() => expect(puts()).toHaveLength(1));
  expect(puts()[0]).toEqual({ name: 'Kitchen fridge', group: '' });
});
