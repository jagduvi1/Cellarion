import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { useState } from 'react';

// "Show on lights" on the Racks page (cellar lights, early access). The switch
// is remembered on the device and shared with the bottle list. While on, the
// lights show the rack view's "Color by": the whole cellar, or the bottles the
// search found in every rack (with no "Color by" picked, only those, in their
// wine-type colours); a zone picked from a rack's chips takes the
// rack view's place; a bottle tapped in a rack pulses. Changes are sent after
// a pause; an answer a newer request overtook is dropped; turning it off ends
// what it lit; leaving the page ends the rack view only; after its five
// minutes the light ends but the switch stays on, and nothing is sent by
// itself. Without the flag, or without a rack that can light, nothing renders.

vi.mock('react-i18next', () => {
  const t = (key, a, b) => {
    const opts = a && typeof a === 'object' ? a : b;
    const text = typeof a === 'string' ? a : (opts?.defaultValue ?? key);
    return text.replace(/\{\{(\w+)\}\}/g, (m, name) => opts?.[name] ?? m);
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en-GB' } }) };
});
let lightsOn = true;
vi.mock('../../utils/featureFlags', () => ({ useFeature: (key) => key === 'cellarLights' && lightsOn }));
let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { useLightsLens, LIGHTS_DEBOUNCE_MS } = await import('./useLightsLens');
const { default: LightsLensSwitch, LightsLensNote } = await import('./LightsLensSwitch');
const { setLightsFollow, lightsFollowOn } = await import('../../utils/lightsFollow');

const answer = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const LIT = { layer: 'base', scene: 'lens', secondsLeft: 300, lit: 3, notShown: {}, notShownBottles: [] };
const FOUND = { layer: 'highlight', scene: 'locate', secondsLeft: 180, lit: 1, notShown: {}, notShownBottles: [] };
const bottle = (id, name) => ({ _id: id, vintage: '2015', wineDefinition: { name, producer: 'Made-up Estate' } });
const RACKS = [
  { _id: 'r1', slots: [{ position: 1, bottle: bottle('b1', 'Clos Imaginaire') }, { position: 2, bottle: bottle('b2', 'Domaine Fictif') }] },
  { _id: 'r2', slots: [{ position: 1, bottle: bottle('b3', 'Clos du Rêve') }] },
];
const READY = {
  controllers: [{ id: 'lc1', name: 'Rack lights', connected: true }],
  racks: [{ id: 'r1', name: 'Rack A', state: 'usable', controller: 'lc1', connected: true }],
  scene: { base: null, highlight: null },
};

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

let scenes;
let sceneAnswer;
function serve(read = READY) {
  scenes = [];
  sceneAnswer = (body) => answer(200, body.scene === 'locate' ? FOUND : LIT);
  auth = {
    apiFetch: vi.fn(async (url, opts) => {
      if (url === '/api/cellars/c1/lights') return answer(200, read);
      scenes.push({ body: JSON.parse(opts.body), keepalive: !!opts.keepalive });
      return sceneAnswer(JSON.parse(opts.body));
    }),
  };
}

// The toolbar's part, with a lens, a search box, two places to tap and a
// zone chip of rack r1 to drive it.
function Toolbar({ racks = RACKS, initialLens = 'type' }) {
  const [lens, setLens] = useState(initialLens);
  const [search, setSearch] = useState('');
  const lights = useLightsLens({ cellarId: 'c1', racks, lens, rackSearch: search, searchActive: search.trim().length > 0 });
  const zones = lights.zonesFor('r1');
  return (
    <>
      <input aria-label="search" value={search} onChange={(e) => setSearch(e.target.value)} />
      <button type="button" onClick={() => setLens('maturity')}>Drink window</button>
      <button type="button" onClick={() => setLens('none')}>No colours</button>
      <button type="button" onClick={() => lights.tap('r1', racks[0].slots[0])}>Place 1 of rack 1</button>
      <button type="button" onClick={() => lights.tap('r1', racks[0].slots[1])}>Place 2 of rack 1</button>
      <button type="button" onClick={() => lights.tap('r2', racks[1].slots[0])}>Place 1 of rack 2</button>
      {zones && (
        <button type="button" aria-pressed={zones.active === 'Drink soon'} onClick={() => zones.toggle('Drink soon')}>Drink soon</button>
      )}
      <LightsLensSwitch lights={lights} />
      <LightsLensNote lights={lights} />
    </>
  );
}
function Page({ initialLens }) {
  const [shown, setShown] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setShown(false)}>Leave</button>
      {shown && <Toolbar initialLens={initialLens} />}
    </>
  );
}

// The last render's effects run first (React runs them just after the paint;
// a switch found on screen may not have scheduled its send yet), then the
// clock moves on.
const pause = async (ms = LIGHTS_DEBOUNCE_MS) => {
  await act(async () => {});
  await act(async () => { vi.advanceTimersByTime(ms); });
};
const lastBody = () => scenes.at(-1)?.body;

beforeEach(() => {
  lightsOn = true;
  vi.stubGlobal('localStorage', memoryStorage());
  setLightsFollow(false);
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('a switch, off at first; on sends the current view for the whole cellar after a pause', async () => {
  serve();
  render(<Page />);
  const toggle = await screen.findByRole('switch', { name: 'Show on lights' });
  expect(toggle).toHaveAttribute('aria-checked', 'false');
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-checked', 'true');
  expect(scenes).toEqual([]);
  await pause();
  expect(scenes).toEqual([{ body: { scene: 'lens', lens: 'type' }, keepalive: false }]);
});

test('the switch is remembered on this device: a page opened with it on lights at once', async () => {
  serve();
  const first = render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  expect(localStorage.getItem('cellarion.lightsFollow')).toBe('1');
  first.unmount();
  serve();
  render(<Page />);
  expect(await screen.findByRole('switch', { name: 'Show on lights' })).toHaveAttribute('aria-checked', 'true');
  await pause();
  expect(scenes).toEqual([{ body: { scene: 'lens', lens: 'type' }, keepalive: false }]);
});

test('a search limits it to what it found in every rack; typing is sent once, after the pause', async () => {
  serve();
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  await pause();
  const box = screen.getByLabelText('search');
  for (const text of ['c', 'cl', 'clo', 'clos']) {
    fireEvent.change(box, { target: { value: text } });
    await pause(100);
  }
  await pause();
  expect(scenes.map((s) => s.body)).toEqual([
    { scene: 'lens', lens: 'type' },
    { scene: 'lens', lens: 'type', bottles: ['b1', 'b3'] },
  ]);
  fireEvent.change(box, { target: { value: 'nothing like it' } });
  await pause();
  expect(lastBody()).toEqual({ scene: 'lens', lens: 'type', bottles: [] });
});

test('a new "Color by" is sent too', async () => {
  serve();
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  await pause();
  fireEvent.click(screen.getByRole('button', { name: 'Drink window' }));
  await pause();
  expect(lastBody()).toEqual({ scene: 'lens', lens: 'maturity' });
});

test('with no "Color by" picked the rack view leaves the lights; a search still lights what it found, in wine-type colours', async () => {
  serve();
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  await pause();
  fireEvent.click(screen.getByRole('button', { name: 'No colours' }));
  await pause();
  const box = screen.getByLabelText('search');
  fireEvent.change(box, { target: { value: 'clos' } });
  await pause();
  fireEvent.change(box, { target: { value: '' } });
  await pause();
  expect(scenes).toEqual([
    { body: { scene: 'lens', lens: 'type' }, keepalive: false },
    { body: { scene: 'off', layer: 'base' }, keepalive: false },
    { body: { scene: 'lens', lens: 'type', bottles: ['b1', 'b3'] }, keepalive: false },
    { body: { scene: 'off', layer: 'base' }, keepalive: false },
  ]);
  expect(screen.queryByRole('status')).toBeNull();
});

test('on, with no "Color by" picked, it sends nothing by itself; a tapped bottle still pulses', async () => {
  serve();
  render(<Page initialLens="none" />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  await pause();
  expect(scenes).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Place 1 of rack 1' }));
  await waitFor(() => expect(scenes).toHaveLength(1));
  expect(lastBody()).toEqual({ scene: 'locate', bottles: ['b1'] });
});

test('turning it off ends the rack view on the lights, and only once', async () => {
  serve();
  render(<Page />);
  const toggle = await screen.findByRole('switch', { name: 'Show on lights' });
  fireEvent.click(toggle);
  await pause();
  fireEvent.click(toggle);
  await pause();
  expect(toggle).toHaveAttribute('aria-checked', 'false');
  expect(lightsFollowOn()).toBe(false);
  expect(scenes.slice(1)).toEqual([{ body: { scene: 'off', layer: 'base' }, keepalive: true }]);
});

test('leaving the page ends the rack view, and the switch stays on for next time', async () => {
  serve();
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  await pause();
  fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
  await waitFor(() => expect(scenes.at(-1)).toEqual({ body: { scene: 'off', layer: 'base' }, keepalive: true }));
  expect(lightsFollowOn()).toBe(true);
});

test('closing the tab or reloading ends it too, once', async () => {
  serve();
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  await pause();
  act(() => { window.dispatchEvent(new Event('pagehide')); });
  expect(scenes.at(-1)).toEqual({ body: { scene: 'off', layer: 'base' }, keepalive: true });
  fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
  expect(scenes.filter((s) => s.body.scene === 'off')).toHaveLength(1);
});

test('turned off before anything was sent: nothing is sent at all', async () => {
  serve();
  render(<Page />);
  const toggle = await screen.findByRole('switch', { name: 'Show on lights' });
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  await pause(2000);
  expect(scenes).toEqual([]);
});

test('after its five minutes the light ends but the switch stays on; nothing is sent by itself, and the next change lights again', async () => {
  serve();
  render(<Page />);
  const toggle = await screen.findByRole('switch', { name: 'Show on lights' });
  fireEvent.click(toggle);
  await pause();
  await pause(300_000);
  expect(toggle).toHaveAttribute('aria-checked', 'true');
  await pause(600_000);
  expect(scenes).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Drink window' }));
  await pause();
  expect(lastBody()).toEqual({ scene: 'lens', lens: 'maturity' });
});

test('turned off after its five minutes: nothing is left to end, so nothing is sent', async () => {
  serve();
  render(<Page />);
  const toggle = await screen.findByRole('switch', { name: 'Show on lights' });
  fireEvent.click(toggle);
  await pause();
  await pause(300_000);
  fireEvent.click(toggle);
  await pause();
  expect(scenes.map((s) => s.body.scene)).toEqual(['lens']);
});

test('an answer a newer request overtook is not shown', async () => {
  serve();
  let release;
  sceneAnswer = (body) => (body.lens === 'type'
    ? new Promise((resolve) => { release = () => resolve(answer(200, { ...LIT, notShown: { rack_without_lights: 9 } })); })
    : answer(200, LIT));
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  await pause();
  fireEvent.click(screen.getByRole('button', { name: 'Drink window' }));
  await pause();
  await act(async () => { release(); });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('what was left out is said in one line', async () => {
  serve();
  sceneAnswer = () => answer(200, { ...LIT, notShown: { rack_without_lights: 2, controller_away: 1 } });
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  await pause();
  expect(await screen.findByRole('status')).toHaveTextContent('Not shown: in racks without lights (2), light controller not connected (1)');
});

describe('a bottle tapped in a rack', () => {
  test('pulses while the switch is on; the next tap moves the light', async () => {
    serve();
    render(<Page />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 1 of rack 1' }));
    await waitFor(() => expect(lastBody()).toEqual({ scene: 'locate', bottles: ['b1'] }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 2 of rack 1' }));
    await waitFor(() => expect(lastBody()).toEqual({ scene: 'locate', bottles: ['b2'] }));
  });

  test('with the switch off, or in a rack whose lights cannot show it, nothing is sent', async () => {
    serve();
    render(<Page />);
    const toggle = await screen.findByRole('switch', { name: 'Show on lights' });
    fireEvent.click(screen.getByRole('button', { name: 'Place 1 of rack 1' }));
    fireEvent.click(toggle);
    await pause();
    fireEvent.click(screen.getByRole('button', { name: 'Place 1 of rack 2' }));
    await pause();
    expect(scenes.map((s) => s.body.scene)).toEqual(['lens']);
  });

  test('turning the switch off ends it, with the rack view', async () => {
    serve();
    render(<Page />);
    const toggle = await screen.findByRole('switch', { name: 'Show on lights' });
    fireEvent.click(toggle);
    await pause();
    fireEvent.click(screen.getByRole('button', { name: 'Place 1 of rack 1' }));
    await waitFor(() => expect(lastBody()).toEqual({ scene: 'locate', bottles: ['b1'] }));
    fireEvent.click(toggle);
    await pause();
    expect(scenes.filter((s) => s.body.scene === 'off').map((s) => s.body.layer).sort()).toEqual(['base', 'highlight']);
  });

  test('leaving the page leaves it lit, to find the way to the rack', async () => {
    serve();
    render(<Page />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 1 of rack 1' }));
    await waitFor(() => expect(lastBody()).toEqual({ scene: 'locate', bottles: ['b1'] }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    await pause();
    expect(scenes.filter((s) => s.body.layer === 'highlight')).toEqual([]);
  });

  test('a tap that cannot light says why', async () => {
    serve();
    sceneAnswer = (body) => answer(200, body.scene === 'locate'
      ? { ...FOUND, lit: 0, notShownBottles: [{ id: 'b1', reason: 'map_stale' }] }
      : LIT);
    render(<Page />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place 1 of rack 1' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Its rack changed since its lights were set up.');
  });
});

describe('a rack zone', () => {
  test('no zone buttons while the switch is off', async () => {
    serve();
    render(<Page />);
    await screen.findByRole('switch', { name: 'Show on lights' });
    expect(screen.queryByRole('button', { name: 'Drink soon' })).not.toBeInTheDocument();
  });

  test('a zone picked lights instead of the rack view; picked again brings the view back', async () => {
    serve();
    render(<Page />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
    await pause();
    const zone = screen.getByRole('button', { name: 'Drink soon' });
    fireEvent.click(zone);
    expect(zone).toHaveAttribute('aria-pressed', 'true');
    await pause();
    expect(lastBody()).toEqual({ scene: 'zone', rack: 'r1', zone: 'Drink soon' });
    fireEvent.click(zone);
    expect(zone).toHaveAttribute('aria-pressed', 'false');
    await pause();
    expect(lastBody()).toEqual({ scene: 'lens', lens: 'type' });
  });

  test('a new "Color by" or search ends the zone', async () => {
    serve();
    render(<Page />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
    fireEvent.click(screen.getByRole('button', { name: 'Drink soon' }));
    await pause();
    fireEvent.click(screen.getByRole('button', { name: 'Drink window' }));
    await pause();
    expect(screen.getByRole('button', { name: 'Drink soon' })).toHaveAttribute('aria-pressed', 'false');
    expect(lastBody()).toEqual({ scene: 'lens', lens: 'maturity' });
  });
});

test.each([
  ['no rack has lights', { ...READY, racks: [] }],
  ['the controller is not connected', { ...READY, racks: [{ ...READY.racks[0], connected: false }] }],
  ['the map is stale', { ...READY, racks: [{ ...READY.racks[0], state: 'stale' }] }],
])('no switch when %s', async (_, read) => {
  serve(read);
  render(<Page />);
  await waitFor(() => expect(auth.apiFetch).toHaveBeenCalled());
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
});

test('without the early-access flag nothing renders and nothing is asked', async () => {
  lightsOn = false;
  serve();
  render(<Page />);
  await pause();
  expect(auth.apiFetch).not.toHaveBeenCalled();
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
});
