import { render, screen, within, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// The map by region on the Statistics page. A member has to reach every region with a tap or
// a key, know what a dot stands for, and be told what is not on the map.

vi.mock('react-i18next', async () => {
  const { default: words } = await import('../../locales/en/translation.json');
  const find = (path) => path.split('.').reduce((node, part) => node?.[part], words);
  const t = (key, a, b) => {
    const opts = (a && typeof a === 'object' ? a : b) || {};
    const text = (opts.count !== undefined && find(`${key}_${opts.count === 1 ? 'one' : 'other'}`)) || find(key) || key;
    return text.replace(/\{\{(\w+)\}\}/g, (m, name) => opts[name] ?? m);
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
// The shapes of the countries are beside the point here, and there are many.
vi.mock('react-simple-maps', () => ({
  ComposableMap: ({ children }) => <svg>{children}</svg>,
  Geographies: ({ children }) => children({ geographies: [{ id: '380', rsmKey: 'it' }, { id: '250', rsmKey: 'fr' }, { id: '010', rsmKey: 'aq' }] }),
  Geography: ({ geography, className }) => <path data-testid={geography.rsmKey} className={className} />,
}));
let auth = {};
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
const RegionMap = (await import('./RegionMap')).default;

const place = (name, country, code, lat, lng, count) => ({ id: name, name, country, code, lat, lng, count });
const PLACES = [
  place('Bordeaux', 'France', 'FR', 44.84, -0.58, 48), place('Piedmont', 'Italy', 'IT', 44.75, 8.05, 42), place('Tuscany', 'Italy', 'IT', 43.4, 11.2, 36),
  place('Burgundy', 'France', 'FR', 47.05, 4.7, 31), place('Napa Valley', 'United States', 'US', 38.5, -122.35, 19), place('Côte de Nuits', 'France', 'FR', 47.1, 4.8, 1),
];
const show = (regionMap = {}) => {
  const onShow = vi.fn();
  render(<MemoryRouter><RegionMap regionMap={{ places: PLACES, unplaced: [], notOnMap: 15, ...regionMap }} byCountry={[{ name: 'Italy', code: 'IT', count: 78 }]} onShow={onShow} /></MemoryRouter>);
  return onShow;
};
beforeEach(() => { auth = { user: { id: 'u1' }, apiFetch: vi.fn(async () => ({ ok: true, status: 201, json: async () => ({}) })) }; });
const view = (name) => screen.getByRole('button', { name });
const dot = (name) => screen.getByRole('button', { name });
const card = () => screen.getAllByRole('list')[0];

test('it opens where most of the bottles are, with the biggest region named', () => {
  show();
  expect(within(screen.getByRole('group', { name: 'Part of the map' })).getAllByRole('button').map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
    ['World', 'false'], ['Europe', 'true'], ['France', 'false'], ['Italy', 'false'], ['North America', 'false'],
  ]);
  expect(card()).toHaveTextContent('BordeauxFrance · 48 bottles');
  expect(screen.queryByRole('button', { name: /^Napa Valley, / })).toBeNull();
  // The countries there is wine from are marked, and nobody has wine from Antarctica.
  expect([screen.getByTestId('it').getAttribute('class'), screen.getByTestId('fr').getAttribute('class')]).toEqual(['region-map-country is-own', 'region-map-country']);
  expect(screen.queryByTestId('aq')).toBeNull();
});

test('a tap or a key on a dot names the region, and its wines are one tap further', () => {
  const onShow = show();
  fireEvent.click(dot('Piedmont, Italy: 42 bottles'));
  expect(card()).toHaveTextContent('PiedmontItaly · 42 bottles');
  expect(dot('Piedmont, Italy: 42 bottles')).toHaveAttribute('aria-pressed', 'true');
  fireEvent.keyDown(dot('Tuscany, Italy: 36 bottles'), { key: 'Enter' });
  expect(card()).toHaveTextContent('TuscanyItaly · 36 bottles');
  fireEvent.click(within(card()).getByRole('button', { name: /See these wines/ }));
  expect(onShow).toHaveBeenCalledWith(PLACES[2]);
});

test('a dot of several regions goes closer, and where it cannot, all of them are named', () => {
  const onShow = show();
  fireEvent.click(dot('Burgundy, Côte de Nuits: 32 bottles'));
  expect(view('France')).toHaveAttribute('aria-pressed', 'true');
  // France shows them as one still: both are in the list, each with its own wines.
  const rows = within(card()).getAllByRole('listitem');
  expect(rows.map((row) => row.textContent)).toEqual([expect.stringContaining('BurgundyFrance · 31 bottles'), expect.stringContaining('Côte de NuitsFrance · 1 bottle')]);
  fireEvent.click(within(rows[1]).getByRole('button'));
  expect(onShow).toHaveBeenCalledWith(PLACES[5]);
});

test('another part of the map begins with its own biggest region', () => {
  show();
  fireEvent.click(dot('Tuscany, Italy: 36 bottles'));
  fireEvent.click(view('North America'));
  expect(card()).toHaveTextContent('Napa ValleyUnited States · 19 bottles');
  fireEvent.click(view('Italy'));
  expect(card()).toHaveTextContent('PiedmontItaly');
  // Close enough for the names on the map itself.
  expect([...document.querySelectorAll('.region-map-label')].map((label) => label.textContent)).toEqual(['Piedmont', 'Tuscany']);
});

test('in the world, a part of it is named with how much it holds, and not region by region', () => {
  const onShow = show();
  fireEvent.click(view('World'));
  expect(within(card()).getAllByRole('listitem').map((row) => row.textContent)).toEqual([expect.stringContaining('Europe5 regions · 158 bottles')]);
  fireEvent.click(within(card()).getByRole('button', { name: /Come closer/ }));
  expect(view('Europe')).toHaveAttribute('aria-pressed', 'true');
  expect(card()).toHaveTextContent('BordeauxFrance · 48 bottles');
  expect(onShow).not.toHaveBeenCalled();
});

test('a region chosen in the list beside the world is shown where it has its own dot', () => {
  show();
  fireEvent.click(view('World'));
  const row = () => within(screen.getAllByRole('list')[1]).getByRole('button', { name: /^Tuscany/ });
  expect(row()).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(row());
  expect(view('Europe')).toHaveAttribute('aria-pressed', 'true');
  expect(row()).toHaveAttribute('aria-pressed', 'true');
  expect(card()).toHaveTextContent('TuscanyItaly · 36 bottles');
});

const SOUTH_EAST = { id: 'sea', name: 'South Eastern Australia', country: 'Australia', code: 'AU', count: 12 };

test('what is not on the map is said, and which regions that are', () => {
  show({ unplaced: [SOUTH_EAST] });
  const missing = screen.getByText('15 bottles are not on the map: we don\'t know their region, or where it lies.').closest('details');
  expect(within(missing).getAllByRole('listitem', { hidden: true }).map((item) => item.textContent)).toEqual(['South Eastern Australia, Australia: 12 bottles', 'The wine has no region: 3 bottles']);
});

const report = () => fireEvent.click(screen.getByRole('button', { name: 'Something wrong on the map?' }));
const sent = () => { const [[url, { body }]] = auth.apiFetch.mock.calls; return [url, JSON.parse(body)]; };

test('a dot in the wrong place is reported with the region and where it is now', async () => {
  show();
  fireEvent.click(dot('Tuscany, Italy: 36 bottles'));
  report();
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByRole('combobox')).toHaveValue('Tuscany');
  expect(dialog.getByRole('button', { name: 'Send' })).toBeDisabled();
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: ' It is near Siena. ' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Send' }));
  expect(await screen.findByText(/The answer comes like a support reply/)).toBeInTheDocument();
  expect(sent()).toEqual(['/api/support', { category: 'bug', subject: 'Map: Tuscany, Italy', message: 'It is near Siena.\n\n[Tuscany, Italy: on the map at 43.4, 11.2. Region Tuscany]' }]);
});

test('a region without a dot can be reported too, and something that is about none', async () => {
  show({ unplaced: [SOUTH_EAST] });
  report();
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByRole('combobox'), { target: { value: 'sea' } });
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'Put it at Mildura.' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Send' }));
  await screen.findByText(/The answer comes like a support reply/);
  expect(sent()[1].message).toContain('[South Eastern Australia, Australia: not on the map. Region sea]');
  expect(dialog.queryByRole('alert')).toBeNull();
});

test('a report that did not arrive says so and keeps the words', async () => {
  show();
  auth.apiFetch.mockRejectedValue(new TypeError('Failed to fetch'));
  report();
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByRole('combobox'), { target: { value: 'other' } });
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'The sea is wrong.' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Send' }));
  expect(await dialog.findByRole('alert')).toBeInTheDocument();
  expect(dialog.getByRole('textbox')).toHaveValue('The sea is wrong.');
  expect(sent()[1]).toEqual({ category: 'bug', subject: 'Map of the regions', message: 'The sea is wrong.' });
});

test('the demo, whose reports would reach nobody, is not offered one', () => {
  auth.user.isDemo = true;
  show();
  expect(screen.queryByRole('button', { name: 'Something wrong on the map?' })).toBeNull();
});

test('one region alone needs no choice of views', () => {
  show({ places: [PLACES[1]], notOnMap: 0 });
  expect(screen.queryByRole('group')).toBeNull();
  expect(card()).toHaveTextContent('Piedmont');
  expect(screen.queryByText(/not on the map/)).toBeNull();
});
