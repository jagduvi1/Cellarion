import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { useState } from 'react';

// "Show on lights" on the Racks page (cellar lights, early access). While on,
// the lights show the rack view's "Color by": the whole cellar, or the bottles
// the search found in every rack. Changes are sent after a pause; an answer a
// newer request overtook is dropped; turning it off or leaving the page ends
// the rack view on the lights; after its five minutes the switch is off again
// and nothing is sent by itself. Without the flag, or without a rack that can
// light, nothing renders.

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

const answer = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const LIT = { layer: 'base', scene: 'lens', secondsLeft: 300, lit: 3, notShown: {}, notShownBottles: [] };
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

let scenes;
let sceneAnswer;
function serve(read = READY) {
  scenes = [];
  sceneAnswer = () => answer(200, LIT);
  auth = {
    apiFetch: vi.fn(async (url, opts) => {
      if (url === '/api/cellars/c1/lights') return answer(200, read);
      scenes.push({ body: JSON.parse(opts.body), keepalive: !!opts.keepalive });
      return sceneAnswer(JSON.parse(opts.body));
    }),
  };
}

// The toolbar's part, with a lens and a search box to drive it.
function Toolbar({ racks = RACKS }) {
  const [lens, setLens] = useState('type');
  const [search, setSearch] = useState('');
  const lights = useLightsLens({ cellarId: 'c1', racks, lens, rackSearch: search, searchActive: search.trim().length > 0 });
  return (
    <>
      <input aria-label="search" value={search} onChange={(e) => setSearch(e.target.value)} />
      <button type="button" onClick={() => setLens('maturity')}>Drink window</button>
      <LightsLensSwitch lights={lights} />
      <LightsLensNote lights={lights} />
    </>
  );
}
function Page() {
  const [shown, setShown] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setShown(false)}>Leave</button>
      {shown && <Toolbar />}
    </>
  );
}

const pause = async (ms = LIGHTS_DEBOUNCE_MS) => { await act(async () => { vi.advanceTimersByTime(ms); }); };

beforeEach(() => {
  lightsOn = true;
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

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
  expect(scenes.at(-1).body).toEqual({ scene: 'lens', lens: 'type', bottles: [] });
});

test('a new "Color by" is sent too', async () => {
  serve();
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  await pause();
  fireEvent.click(screen.getByRole('button', { name: 'Drink window' }));
  await pause();
  expect(scenes.at(-1).body).toEqual({ scene: 'lens', lens: 'maturity' });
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
  expect(scenes.slice(1)).toEqual([{ body: { scene: 'off', layer: 'base' }, keepalive: true }]);
});

test('leaving the page ends it too', async () => {
  serve();
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  await pause();
  fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
  await waitFor(() => expect(scenes.at(-1)).toEqual({ body: { scene: 'off', layer: 'base' }, keepalive: true }));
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

test('after its five minutes the switch is off again, and nothing more is sent', async () => {
  serve();
  render(<Page />);
  const toggle = await screen.findByRole('switch', { name: 'Show on lights' });
  fireEvent.click(toggle);
  await pause();
  await pause(300_000);
  expect(toggle).toHaveAttribute('aria-checked', 'false');
  await pause(600_000);
  expect(scenes).toHaveLength(1);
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
