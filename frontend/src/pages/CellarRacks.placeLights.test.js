import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { resetBackToCloseForTests } from '../utils/useBackToClose';

// The cellar's lights while bottles are placed and moved (cellar lights, the
// `place` scene): with "Show on lights" on, a free slot tapped pulses as the
// place to put a bottle; a bottle placed from the add flow's queue pulses where
// it goes; a bottle moved is shown by the slot it leaves (steady) and the slot it
// goes to (pulsing), which the server colours as one pair. The screen's slot is
// then the physical one. Nothing is sent with the switch off, for a slot that
// cannot hold a bottle, or for a rack whose lights cannot show it.

vi.mock('react-i18next', () => {
  const t = (key, a, b) => {
    const vars = b && typeof b === 'object' ? b : (a && typeof a === 'object' ? a : undefined);
    return vars ? `${key}:${JSON.stringify(vars)}` : key;
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en-GB' } }) };
});
vi.mock('../components/CellarNav', () => ({ default: () => null }));
vi.mock('../components/WineImage', () => ({ default: () => null }));
vi.mock('../components/racks/RackRenderer', () => ({
  default: ({ rack, onSlotClick }) => (
    <div>
      {Array.from({ length: rack.rows * rack.cols }, (_, i) => i + 1).map((p) => {
        const s = rack.slots.find((x) => x.position === p);
        return (
          <button key={p} type="button" onClick={() => onSlotClick(p, s || null)}>
            {`${rack.name}-slot-${p}:${s ? s.bottle._id : 'empty'}`}
          </button>
        );
      })}
    </div>
  ),
}));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const bottle = (id) => ({
  _id: id, vintage: '2015', status: 'active',
  wineDefinition: { _id: `w-${id}`, name: id, producer: id, type: 'red' },
});
const b1 = bottle('b1');
const QUEUED = '64b0000000000000000000b9';
// Slot 2 cannot hold a bottle.
const rackA = () => ({
  _id: 'r1', name: 'A', type: 'grid', rows: 2, cols: 2, cellar: 'c1',
  slots: [{ position: 3, bottle: b1 }], zones: [], disabledPositions: [2],
});
const rackB = () => ({
  _id: 'r2', name: 'B', type: 'grid', rows: 2, cols: 2, cellar: 'c1', slots: [], zones: [], disabledPositions: [],
});
const READY = (racks) => ({
  controllers: [{ id: 'lc1', name: 'Lights', connected: true }],
  racks: racks.map((id) => ({ id, name: id, state: 'usable', controller: 'lc1', connected: true })),
  scene: { base: null, highlight: null },
});

let api;
const setup = ({ lightsRacks = ['r1', 'r2'] } = {}) => {
  api = vi.fn(async (url, opts = {}) => {
    if (url === '/api/cellars/c1') return ok({ cellar: { _id: 'c1', name: 'Home', userRole: 'owner' } });
    if (url === '/api/racks?cellar=c1') return ok({ racks: [rackA(), rackB()] });
    if (url === '/api/cellars/c1/lights') return ok(READY(lightsRacks));
    if (url === '/api/cellars/c1/lights/scene') return ok({ layer: 'highlight', scene: 'place', lit: 1, notShown: {}, notShownBottles: [] });
    if (url === '/api/racks/r1/slots/3/move') {
      return ok({ rack: { ...rackA(), slots: [{ position: 1, bottle: b1 }] } });
    }
    if (url === '/api/racks/r1/slots/1' && opts.method === 'PUT') {
      return ok({ rack: { ...rackA(), slots: [...rackA().slots, { position: 1, bottle: bottle(QUEUED) }] } });
    }
    return ok({});
  });
  auth = { apiFetch: api, user: { id: 'u1', preferences: { ratingScale: '5' } } };
};

const { default: CellarRacks } = await import('./CellarRacks');
const { setLightsFollow } = await import('../utils/lightsFollow');

const renderPage = (state) => render(
  <MemoryRouter initialEntries={[{ pathname: '/cellars/c1/racks', state }]}>
    <Routes><Route path="/cellars/:id/racks" element={<CellarRacks />} /></Routes>
  </MemoryRouter>,
);
const slot = (name) => screen.findByRole('button', { name });
// What the page asked the lights to show as a `place` scene.
const placeScenes = () => api.mock.calls
  .filter(([url, o]) => url === '/api/cellars/c1/lights/scene' && o?.method === 'POST')
  .map(([, o]) => JSON.parse(o.body))
  .filter((b) => b.scene === 'place');
// The lights' answer about what they can do has landed.
const lightsKnown = async () => {
  await waitFor(() => expect(api).toHaveBeenCalledWith('/api/cellars/c1/lights'));
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });
};

beforeEach(() => {
  resetBackToCloseForTests();
  window.history.replaceState(null, '');
  setLightsFollow(true);
});
afterEach(() => setLightsFollow(false));

test('a free slot tapped: its popup opens and the slot pulses as the place to put a bottle', async () => {
  setup();
  renderPage();
  await lightsKnown();
  fireEvent.click(await slot('A-slot-1:empty'));
  await waitFor(() => expect(placeScenes()).toEqual([{ scene: 'place', moves: [{ to: { rack: 'r1', position: 1 } }] }]));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

test('with "Show on lights" off, a free slot lights nothing', async () => {
  setLightsFollow(false);
  setup();
  renderPage();
  await lightsKnown();
  fireEvent.click(await slot('A-slot-1:empty'));
  await screen.findByRole('dialog');
  expect(placeScenes()).toEqual([]);
});

test('a slot that cannot hold a bottle lights nothing', async () => {
  setup();
  renderPage();
  await lightsKnown();
  fireEvent.click(await slot('A-slot-2:empty'));
  await screen.findByRole('dialog');
  expect(placeScenes()).toEqual([]);
});

test('a rack whose lights cannot show it lights nothing', async () => {
  setup({ lightsRacks: ['r2'] });
  renderPage();
  await lightsKnown();
  fireEvent.click(await slot('A-slot-1:empty'));
  await screen.findByRole('dialog');
  expect(placeScenes()).toEqual([]);
});

test('a bottle of the add flow\'s queue placed in a free slot: that slot pulses where it went', async () => {
  setup();
  renderPage({ placeQueue: [QUEUED] });
  await lightsKnown();
  fireEvent.click(await slot('A-slot-1:empty'));
  await waitFor(() => expect(placeScenes()).toEqual([{ scene: 'place', moves: [{ to: { rack: 'r1', position: 1 } }] }]));
  // The placement itself went first, and no popup opened over it.
  const urls = api.mock.calls.map(([u]) => u);
  expect(urls.indexOf('/api/racks/r1/slots/1')).toBeLessThan(urls.lastIndexOf('/api/cellars/c1/lights/scene'));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('a bottle moved: the slot it leaves and the slot it goes to are lit as one pair', async () => {
  setup();
  renderPage();
  await lightsKnown();
  fireEvent.click(await slot('A-slot-3:b1'));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'racks.moveMode.button' }));
  fireEvent.click(await slot('A-slot-1:empty'));
  await waitFor(() => expect(placeScenes()).toEqual([
    { scene: 'place', moves: [{ from: { rack: 'r1', position: 3 }, to: { rack: 'r1', position: 1 } }] },
  ]));
});

test('a refused move lights nothing', async () => {
  setup();
  const original = api.getMockImplementation();
  renderPage();
  await lightsKnown();
  api.mockImplementation(async (url, opts) => (url === '/api/racks/r1/slots/3/move'
    ? { ok: false, status: 400, json: async () => ({ error: 'no' }) }
    : original(url, opts)));
  fireEvent.click(await slot('A-slot-3:b1'));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'racks.moveMode.button' }));
  fireEvent.click(await slot('A-slot-1:empty'));
  await waitFor(() => expect(api.mock.calls.some(([u]) => u === '/api/racks/r1/slots/3/move')).toBe(true));
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });
  expect(placeScenes()).toEqual([]);
});

// Ending the light: the screen knows when the person is done with it.
const offScenes = () => api.mock.calls
  .filter(([url, o]) => url === '/api/cellars/c1/lights/scene' && o?.method === 'POST')
  .map(([, o]) => JSON.parse(o.body))
  .filter((b) => b.scene === 'off');
const HIGHLIGHT_OFF = { scene: 'off', layer: 'highlight' };

test('closing the popup of a free slot puts its light out', async () => {
  setup();
  renderPage();
  await lightsKnown();
  fireEvent.click(await slot('A-slot-1:empty'));
  await waitFor(() => expect(placeScenes()).toHaveLength(1));
  expect(offScenes()).toEqual([]);
  fireEvent.click(document.querySelector('.slot-modal-overlay'));
  await waitFor(() => expect(offScenes()).toEqual([HIGHLIGHT_OFF]));
});

test('a tap on another free slot moves the light and puts none out', async () => {
  setup();
  renderPage();
  await lightsKnown();
  fireEvent.click(await slot('A-slot-1:empty'));
  await waitFor(() => expect(placeScenes()).toHaveLength(1));
  fireEvent.click(await slot('A-slot-4:empty'));
  await waitFor(() => expect(placeScenes()).toHaveLength(2));
  expect(placeScenes()[1]).toEqual({ scene: 'place', moves: [{ to: { rack: 'r1', position: 4 } }] });
  expect(offScenes()).toEqual([]);
});

test('the placing mode\'s Done puts the last placed slot\'s light out', async () => {
  setup();
  renderPage({ placeQueue: [QUEUED] });
  await lightsKnown();
  fireEvent.click(await slot('A-slot-1:empty'));
  await waitFor(() => expect(placeScenes()).toHaveLength(1));
  expect(offScenes()).toEqual([]);
  fireEvent.click(await screen.findByRole('button', { name: 'common.done' }));
  await waitFor(() => expect(offScenes()).toEqual([HIGHLIGHT_OFF]));
});

test('Cancel in the move mode puts the bottle\'s light out', async () => {
  setup();
  renderPage();
  await lightsKnown();
  fireEvent.click(await slot('A-slot-3:b1'));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'racks.moveMode.button' }));
  fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
  await waitFor(() => expect(offScenes()).toEqual([HIGHLIGHT_OFF]));
});

test('a lit move says so until Done, which puts the light out', async () => {
  setup();
  renderPage();
  await lightsKnown();
  fireEvent.click(await slot('A-slot-3:b1'));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'racks.moveMode.button' }));
  fireEvent.click(await slot('A-slot-1:empty'));
  expect(await screen.findByText('racks.shelfLit')).toBeInTheDocument();
  expect(offScenes()).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'common.done' }));
  await waitFor(() => expect(offScenes()).toEqual([HIGHLIGHT_OFF]));
  expect(screen.queryByText('racks.shelfLit')).not.toBeInTheDocument();
});

test('turning to another slot ends the move notice without putting the new light out', async () => {
  setup();
  renderPage();
  await lightsKnown();
  fireEvent.click(await slot('A-slot-3:b1'));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'racks.moveMode.button' }));
  fireEvent.click(await slot('A-slot-1:empty'));
  await screen.findByText('racks.shelfLit');
  fireEvent.click(await slot('A-slot-4:empty'));
  await waitFor(() => expect(screen.queryByText('racks.shelfLit')).not.toBeInTheDocument());
  expect(offScenes()).toEqual([]);
});

test('with the switch off, a move has no notice', async () => {
  setLightsFollow(false);
  setup();
  renderPage();
  await lightsKnown();
  fireEvent.click(await slot('A-slot-3:b1'));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'racks.moveMode.button' }));
  fireEvent.click(await slot('A-slot-1:empty'));
  await screen.findByRole('button', { name: 'A-slot-1:b1' });
  expect(screen.queryByText('racks.shelfLit')).not.toBeInTheDocument();
});

// One bottle picked in the popup: its slot stays lit while the bottle goes to the shelf.
describe('a bottle picked in the popup of a free slot', () => {
  const q1 = () => ({ ...bottle('q1'), wineDefinition: { _id: 'w-one', name: 'Lone wine', producer: 'P', type: 'red' } });
  const mockAssign = (assign) => {
    const original = api.getMockImplementation();
    api.mockImplementation(async (url, opts = {}) => {
      if (url.startsWith('/api/cellars/c1?') && url.includes('excludePlaced')) return ok({ bottles: { items: [q1()] } });
      if (url === '/api/racks/r1/slots/1' && opts.method === 'PUT') return assign();
      return original(url, opts);
    });
  };

  test('its slot stays lit after the popup closes, until Done', async () => {
    setup();
    mockAssign(() => ok({ rack: { ...rackA(), slots: [...rackA().slots, { position: 1, bottle: q1() }] } }));
    renderPage();
    await lightsKnown();
    fireEvent.click(await slot('A-slot-1:empty'));
    fireEvent.click(await screen.findByText('Lone wine'));
    await screen.findByRole('button', { name: 'A-slot-1:q1' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(offScenes()).toEqual([]);
    expect(placeScenes().at(-1)).toEqual({ scene: 'place', moves: [{ to: { rack: 'r1', position: 1 } }] });
    fireEvent.click(await screen.findByRole('button', { name: 'common.done' }));
    await waitFor(() => expect(offScenes()).toEqual([HIGHLIGHT_OFF]));
  });

  test('a refused assignment leaves no notice and puts the light out', async () => {
    setup();
    mockAssign(() => ({ ok: false, status: 409, json: async () => ({ error: 'taken' }) }));
    renderPage();
    await lightsKnown();
    fireEvent.click(await slot('A-slot-1:empty'));
    fireEvent.click(await screen.findByText('Lone wine'));
    await waitFor(() => expect(offScenes()).toEqual([HIGHLIGHT_OFF]));
    expect(screen.queryByRole('button', { name: 'common.done' })).not.toBeInTheDocument();
  });
});

// A case placed from the popup: every slot it filled, up to a full case, until Done.
test('placing several bottles lights each slot they went into, and the popup closing does not put it out', async () => {
  setup();
  const placed = [];
  const original = api.getMockImplementation();
  const q = (id) => ({ ...bottle(id), wineDefinition: { _id: 'w-case', name: 'Case wine', producer: 'P', type: 'red' } });
  api.mockImplementation(async (url, opts = {}) => {
    if (url.startsWith('/api/cellars/c1?') && url.includes('excludePlaced')) return ok({ bottles: { items: [q('q1'), q('q2')] } });
    const put = /^\/api\/racks\/r1\/slots\/(\d+)$/.exec(url);
    if (put && opts.method === 'PUT') {
      placed.push({ position: Number(put[1]), bottle: q(JSON.parse(opts.body).bottleId) });
      return ok({ rack: { ...rackA(), slots: [...rackA().slots, ...placed] } });
    }
    return original(url, opts);
  });
  renderPage();
  await lightsKnown();
  fireEvent.click(await slot('A-slot-1:empty'));
  fireEvent.click(await screen.findByRole('button', { name: 'racks.caseOpenBtn' }));
  fireEvent.click(screen.getByRole('button', { name: /racks\.casePlaceBtn/ }));
  await screen.findByRole('button', { name: 'A-slot-4:q2' });
  await waitFor(() => expect(placeScenes()).toContainEqual({
    scene: 'place',
    moves: [{ to: { rack: 'r1', position: 1 } }, { to: { rack: 'r1', position: 4 } }],
  }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(offScenes()).toEqual([]);
  fireEvent.click(await screen.findByRole('button', { name: 'common.done' }));
  await waitFor(() => expect(offScenes()).toEqual([HIGHLIGHT_OFF]));
});
