import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

// "Shelf 1 is" from the racks page: what a new rack and an edited one send,
// and that the page shows the new numbers without being loaded again.

vi.mock('react-i18next', () => {
  const t = (key, opts) => (typeof opts === 'string' ? opts : opts?.n !== undefined ? `${key} ${opts.n}` : key);
  return { useTranslation: () => ({ t, i18n: { language: 'en-GB' } }) };
});
vi.mock('../components/CellarNav', () => ({ default: () => null }));
vi.mock('../components/WineImage', () => ({ default: () => null }));
vi.mock('../components/racks/RackRenderer', () => ({
  default: ({ rack, onEdit }) => <button type="button" onClick={onEdit}>{`edit ${rack.name}`}</button>,
}));
let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const FRIDGE = {
  _id: 'r1', name: 'Fridge', type: 'cabinet', rows: 2, cols: 3, cellar: 'c1',
  typeConfig: { shelfRows: [1, 1], twoDeep: false }, slots: [], zones: [], disabledPositions: [],
};

let sent;
// `onServer`: what the stored rack has that the page's copy does not.
const setup = (racks, onServer = {}) => {
  sent = [];
  auth = {
    user: { id: 'u1', preferences: { ratingScale: '5' } },
    apiFetch: vi.fn(async (url, opts = {}) => {
      if (url === '/api/cellars/c1') return ok({ cellar: { _id: 'c1', name: 'Home', userRole: 'owner' } });
      if (url === '/api/racks?cellar=c1') return ok({ racks });
      if (url === '/api/racks' && opts.method === 'POST') {
        const body = JSON.parse(opts.body);
        sent.push(body);
        return ok({ rack: { ...FRIDGE, ...body, _id: `new${sent.length}` } });
      }
      if (url === '/api/racks/r1' && opts.method === 'PUT') {
        const body = JSON.parse(opts.body);
        sent.push(body);
        return ok({ rack: { ...FRIDGE, ...onServer, ...body } });
      }
      return ok({});
    }),
  };
};
const { default: CellarRacks } = await import('./CellarRacks');
const renderPage = () => render(
  <MemoryRouter initialEntries={['/cellars/c1/racks']}>
    <Routes><Route path="/cellars/:id/racks" element={<CellarRacks />} /></Routes>
  </MemoryRouter>,
);

test('an edited rack sends the new setting without a shape, and the page has it at once', async () => {
  setup([FRIDGE]);
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'edit Fridge' }));
  fireEvent.change(await screen.findByLabelText('Shelf 1 is'), { target: { value: 'top' } });
  fireEvent.click(screen.getByRole('button', { name: 'racks.saveRack' }));
  await waitFor(() => expect(sent).toEqual([{ name: 'Fridge', group: '', shelfOneAt: 'top' }]));
  await waitFor(() => expect(screen.queryByLabelText('Shelf 1 is')).toBeNull());

  fireEvent.click(screen.getByRole('tab', { name: 'racks.viewShelf' }));
  const labels = await waitFor(() => {
    const found = [...document.querySelectorAll('.shelf-view-shelf-label')].map((el) => el.textContent);
    expect(found).toHaveLength(2);
    return found;
  });
  expect(labels).toEqual(['racks.cabinetShelfN 1', 'racks.cabinetShelfN 2']);
});

test('a rename shows the setting another editor stored meanwhile, and does not send one', async () => {
  setup([FRIDGE], { shelfOneAt: 'top' });
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'edit Fridge' }));
  expect((await screen.findByLabelText('Shelf 1 is')).value).toBe('bottom');
  fireEvent.change(screen.getByLabelText('racks.nameLabel'), { target: { value: 'Cooler' } });
  fireEvent.click(screen.getByRole('button', { name: 'racks.saveRack' }));

  // The dialog opened again shows it, so "the bottom shelf" can be chosen.
  fireEvent.click(await screen.findByRole('button', { name: 'edit Cooler' }));
  const select = await screen.findByLabelText('Shelf 1 is');
  expect(select.value).toBe('top');
  fireEvent.change(select, { target: { value: 'bottom' } });
  fireEvent.click(screen.getByRole('button', { name: 'racks.saveRack' }));
  await waitFor(() => expect(sent).toEqual([
    { name: 'Cooler', group: '' },
    { name: 'Cooler', group: '', shelfOneAt: 'bottom' },
  ]));
});

// Fills in and sends the new-rack form; answers what was sent.
const create = async (container, type, change) => {
  const before = sent.length;
  fireEvent.click(await screen.findByText('+ racks.newRack'));
  fireEvent.click(screen.getByTitle(`racks.type_${type}`));
  if (change) fireEvent.change(screen.getByLabelText('Shelf 1 is'), { target: { value: change } });
  fireEvent.change(screen.getByPlaceholderText('racks.namePlaceholder'), { target: { value: `A ${type}` } });
  fireEvent.submit(container.querySelector('form.new-rack-form'));
  await waitFor(() => expect(sent).toHaveLength(before + 1));
  await waitFor(() => expect(container.querySelector('form.new-rack-form')).toBeNull());
  return sent[before];
};

test('a new shelf is sent as the form says, and the next new rack starts from the top again', async () => {
  setup([FRIDGE]);
  const { container } = renderPage();
  expect(await create(container, 'shelf', 'bottom')).toMatchObject({ type: 'shelf', shelfOneAt: 'bottom' });
  expect(await create(container, 'shelf')).toMatchObject({ type: 'shelf', shelfOneAt: 'top' });
});

test('a new cabinet is sent counting from the top', async () => {
  setup([FRIDGE]);
  const { container } = renderPage();
  expect(await create(container, 'cabinet')).toMatchObject({ type: 'cabinet', shelfOneAt: 'top' });
});

test('a grid is sent without the setting', async () => {
  setup([FRIDGE]);
  const { container } = renderPage();
  expect(await create(container, 'grid')).not.toHaveProperty('shelfOneAt');
});
