import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

// The Racks page's way into "Set up lights" (cellar lights, early access): an
// entry in a rack's tools (⋮), offered when the flag is on, the person has a
// light controller placed in this cellar, and the rack is one the set-up can
// number. Choosing it opens the set-up for that rack. Without the flag the
// page asks nothing about lights.

vi.mock('react-i18next', () => {
  const t = (key, a) => (typeof a === 'string' ? a : key);
  return { useTranslation: () => ({ t, i18n: { language: 'en-GB' } }) };
});
vi.mock('../components/CellarNav', () => ({ default: () => null }));
vi.mock('../components/WineImage', () => ({ default: () => null }));
vi.mock('../components/racks/RackRenderer', () => ({
  default: ({ rack }) => <div data-testid="drawn-rack">{rack.name}</div>,
}));
vi.mock('../components/racks/RackLightsSetup', () => ({
  default: ({ rack }) => <div role="dialog" aria-label="set-up">{`set up ${rack.name}`}</div>,
}));
let lightsOn = true;
vi.mock('../utils/featureFlags', async (importOriginal) => ({
  ...(await importOriginal()),
  useFeature: (key) => key === 'cellarLights' && lightsOn,
}));
let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const rack = (over = {}) => ({ _id: 'r1', name: 'Rack A', type: 'grid', rows: 7, cols: 7, cellar: 'c1', slots: [], zones: [], disabledPositions: [], ...over });
const controller = (cellarId) => ({ id: 'lc1', name: 'Rack lights', cellar: { id: cellarId, name: 'Home' }, outputs: [], connected: true });

function setUp({ racks = [rack()], controllers = [controller('c1')], lights = null } = {}) {
  const apiFetch = vi.fn(async (url) => {
    if (url === '/api/cellars/c1') return ok({ cellar: { _id: 'c1', name: 'Home', userRole: 'owner' } });
    if (url === '/api/racks?cellar=c1') return ok({ racks });
    if (url === '/api/lights/controllers') return ok({ controllers, maxControllers: 5 });
    if (url === '/api/cellars/c1/lights' && lights) return ok(lights);
    return ok({});
  });
  auth = { apiFetch, user: { id: 'u1', preferences: {} } };
  return apiFetch;
}

const { default: CellarRacks } = await import('./CellarRacks');
async function openTools() {
  render(
    <MemoryRouter initialEntries={['/cellars/c1/racks']}>
      <Routes><Route path="/cellars/:id/racks" element={<CellarRacks />} /></Routes>
    </MemoryRouter>,
  );
  await screen.findByTestId('drawn-rack');
  fireEvent.click(screen.getAllByRole('button', { name: 'Rack tools' })[0]);
  return screen.getByRole('menu');
}

beforeEach(() => { lightsOn = true; });

test('a grid rack, with a controller placed in this cellar: "Set up lights" opens the set-up for the rack', async () => {
  setUp();
  const menu = await openTools();
  const entry = await within(menu).findByRole('menuitem', { name: 'Set up lights…' });
  fireEvent.click(entry);
  expect(await screen.findByRole('dialog', { name: 'set-up' })).toHaveTextContent('set up Rack A');
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

test.each([
  ['no controller of the person\'s is placed in this cellar', { controllers: [controller('c2')] }],
  ['the rack is one the set-up cannot number yet', { racks: [rack({ type: 'hex' })] }],
  ['the rack is modular', { racks: [rack({ isModular: true, modules: [{ type: 'grid', rows: 2, cols: 2 }] })] }],
])('no entry when %s', async (_, setup) => {
  const apiFetch = setUp(setup);
  const menu = await openTools();
  await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/lights/controllers'));
  // Let the answer land before looking for what it would have added.
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });
  expect(within(menu).queryByRole('menuitem', { name: 'Set up lights…' })).not.toBeInTheDocument();
});

test('without the early-access flag no entry, and nothing about lights is asked', async () => {
  lightsOn = false;
  const apiFetch = setUp();
  const menu = await openTools();
  expect(within(menu).queryByRole('menuitem', { name: 'Set up lights…' })).not.toBeInTheDocument();
  expect(apiFetch).not.toHaveBeenCalledWith('/api/lights/controllers');
});

// "Show on lights" in the toolbar: there when a rack of this cellar has its
// lights set up and its controller connected (useLightsLens has the rest).
const READY = {
  controllers: [{ id: 'lc1', name: 'Rack lights', connected: true }],
  racks: [{ id: 'r1', name: 'Rack A', state: 'usable', controller: 'lc1', connected: true }],
  scene: { base: null, highlight: null },
};
const showPage = () => render(
  <MemoryRouter initialEntries={['/cellars/c1/racks']}>
    <Routes><Route path="/cellars/:id/racks" element={<CellarRacks />} /></Routes>
  </MemoryRouter>,
);

test('"Show on lights" sits in the toolbar when a rack can light, and turning it on lights the view', async () => {
  const apiFetch = setUp({ lights: READY });
  showPage();
  const toggle = await screen.findByRole('switch', { name: 'Show on lights' });
  fireEvent.click(toggle);
  await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/cellars/c1/lights/scene', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ scene: 'lens', lens: 'type' }),
  })), { timeout: 3000 });
});

test('no switch when no rack of the cellar can light now', async () => {
  const apiFetch = setUp({ lights: { ...READY, racks: [{ ...READY.racks[0], connected: false }] } });
  showPage();
  await screen.findByTestId('drawn-rack');
  await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/cellars/c1/lights'));
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
});

test('without the early-access flag no switch, and nothing is asked about the lights of the cellar', async () => {
  lightsOn = false;
  const apiFetch = setUp({ lights: READY });
  showPage();
  await screen.findByTestId('drawn-rack');
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  expect(apiFetch).not.toHaveBeenCalledWith('/api/cellars/c1/lights');
});
