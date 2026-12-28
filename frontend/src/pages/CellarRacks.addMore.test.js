import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

// "Add more bottles" on a bottle in the rack: another year of the wine is bought, added
// from the slot it stands beside, and the new bottles get their slots as the last step.

vi.mock('react-i18next', () => {
  const t = (key, a, b) => {
    const vars = b && typeof b === 'object' ? b : (a && typeof a === 'object' ? a : undefined);
    return vars ? `${key}:${JSON.stringify(vars)}` : key;
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en-GB' } }) };
});
vi.mock('../components/CellarNav', () => ({ default: () => null }));
vi.mock('../components/WineImage', () => ({ default: () => null }));
// One button per slot, wired to the page's own handler.
vi.mock('../components/racks/RackRenderer', () => ({
  default: ({ rack, onSlotClick }) => Array.from({ length: rack.rows * rack.cols }, (_, i) => i + 1).map((p) => {
    const slot = rack.slots.find((s) => s.position === p);
    return <button key={p} type="button" onClick={() => onSlotClick(p, slot || null)}>{`slot-${p}`}</button>;
  }),
}));
let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
const { default: CellarRacks } = await import('./CellarRacks');

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const WINE = { _id: 'w1', name: 'Barolo', producer: 'Borgogno', type: 'red' };
const OLD = { _id: 'a'.repeat(24), cellar: 'c1', vintage: '2021', status: 'active', bottleSize: '750ml', currency: 'EUR', price: 40, notes: 'From the fair', wineDefinition: WINE };
const newId = (n) => String(n).repeat(24);

/** The server: a rack of four slots with the old bottle in the first, and what is added and placed. */
function show({ role = 'owner', isDemo = false, bottle = OLD } = {}) {
  let slots = [{ position: 1, bottle }];
  const added = [];
  const rack = () => ({ _id: 'r1', name: 'Left wall', type: 'grid', rows: 1, cols: 4, cellar: 'c1', slots, zones: [], disabledPositions: [] });
  const apiFetch = vi.fn(async (url, { method = 'GET', body } = {}) => {
    if (url === '/api/cellars/c1') return ok({ cellar: { _id: 'c1', name: 'Home', userRole: role } });
    if (url === '/api/racks?cellar=c1') return ok({ racks: [rack()] });
    if (method === 'POST' && url === '/api/bottles') {
      added.push(JSON.parse(body));
      return ok({ bottle: { _id: newId(added.length) } });
    }
    if (method === 'PUT' && url.startsWith('/api/racks/r1/slots/')) {
      slots = [...slots, { position: Number(url.split('/').pop()), bottle: { ...OLD, _id: JSON.parse(body).bottleId } }];
      return ok({ rack: rack() });
    }
    return ok({});
  });
  auth = { apiFetch, user: { id: 'u1', isDemo, preferences: { ratingScale: '5' } } };
  render(
    <MemoryRouter initialEntries={['/cellars/c1/racks']}>
      <Routes><Route path="/cellars/:id/racks" element={<CellarRacks />} /></Routes>
    </MemoryRouter>,
  );
  return { added, placed: () => slots.slice(1).map((s) => [s.position, s.bottle._id]) };
}
const tap = async (position) => fireEvent.click(await screen.findByRole('button', { name: `slot-${position}` }));
const ADD_MORE = 'bottleDetail.addMore.action';

test('another year of a wine in the rack: two are added, and each gets the slot that is tapped', async () => {
  const { added, placed } = show();
  await tap(1);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: ADD_MORE }));
  fireEvent.change(await screen.findByLabelText('bottleDetail.addMore.vintageLabel'), { target: { value: '2023' } });
  fireEvent.change(screen.getByLabelText('bottleDetail.addMore.countLabel'), { target: { value: '2' } });
  expect(screen.getByText('racks.addMoreNote')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'bottleDetail.addMore.submit:{"count":2}' }));

  expect(await screen.findByText(/^racks\.placeQueue\.progress:\{"placed":0,"total":2\}/)).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).toBeNull();
  // Another year is another purchase: the old price and note are not copied.
  const copy = { cellar: 'c1', wineDefinition: 'w1', vintage: '2023', bottleSize: '750ml', currency: 'EUR' };
  expect(added).toEqual([copy, copy]);

  await tap(3);
  expect(await screen.findByText(/^racks\.placeQueue\.progress:\{"placed":1,"total":2\}/)).toBeInTheDocument();
  await tap(2);
  expect(await screen.findByText('racks.placeQueue.allPlaced:{"count":2}')).toBeInTheDocument();
  expect(placed()).toEqual([[3, newId(1)], [2, newId(2)]]);
});

test('more are added while some still wait: all of them are in the line', async () => {
  const { placed } = show();
  for (const total of [1, 2]) {
    await tap(1);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: ADD_MORE }));
    fireEvent.click(await screen.findByRole('button', { name: 'bottleDetail.addMore.submit:{"count":1}' }));
    expect(await screen.findByText(new RegExp(`"placed":0,"total":${total}`))).toBeInTheDocument();
  }
  fireEvent.click(screen.getByRole('button', { name: 'racks.placeQueue.autoPlace:{"count":2}' }));
  await waitFor(() => expect(placed()).toEqual([[2, newId(1)], [3, newId(2)]]));
});

test.each([
  ['a viewer', { role: 'viewer' }],
  ['the demo', { isDemo: true }],
  ['a bottle whose wine is not known yet', { bottle: { ...OLD, wineDefinition: null, pendingWineRequest: { wineName: 'Barolo' } } }],
])('%s is not offered more bottles', async (_who, how) => {
  show(how);
  await tap(1);
  expect(within(screen.getByRole('dialog')).queryByRole('button', { name: ADD_MORE })).toBeNull();
});
