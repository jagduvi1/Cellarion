import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { useState } from 'react';

// "Show on lights" on a cellar's bottle list (cellar lights, early access).
// The switch is the device's, shared with the Racks page. While it is on, the
// bottles a search or filter found pulse on the cellar's lights; ticked
// bottles take their place while any are ticked; a search cleared ends what
// it lit; turning the switch off ends it; leaving the page leaves it lit for
// its three minutes. The all-cellars view, a cellar without lights and a
// member without the flag get no switch and send nothing.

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

const { useListLights } = await import('./useListLights');
const { LIGHTS_DEBOUNCE_MS, MAX_SCENE_BOTTLES } = await import('../racks/useLightsLens');
const { default: LightsLensSwitch, LightsLensNote } = await import('../racks/LightsLensSwitch');
const { setLightsFollow } = await import('../../utils/lightsFollow');

const answer = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const FOUND = { layer: 'highlight', scene: 'locate', secondsLeft: 180, lit: 2, notShown: {}, notShownBottles: [] };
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
  sceneAnswer = () => answer(200, FOUND);
  auth = {
    apiFetch: vi.fn(async (url, opts) => {
      if (url.endsWith('/lights')) return answer(200, read);
      scenes.push(JSON.parse(opts.body));
      return sceneAnswer(JSON.parse(opts.body));
    }),
  };
}

// The cellar page's part: what the list found (set by "search"), the ticked
// bottles (set by "tick"), and the switch.
function List({ cellarId = 'c1' }) {
  const [found, setFound] = useState(null);
  const [picked, setPicked] = useState(null);
  const lights = useListLights({ cellarId, found, picked });
  return (
    <>
      <button type="button" onClick={() => setFound(['b1', 'b2'])}>Search</button>
      <button type="button" onClick={() => setFound(Array.from({ length: 501 }, (_, i) => `x${i}`))}>Search wide</button>
      <button type="button" onClick={() => setFound(null)}>Clear search</button>
      <button type="button" onClick={() => setPicked(['b3'])}>Tick</button>
      <button type="button" onClick={() => setPicked([])}>Untick</button>
      <button type="button" onClick={() => setPicked(null)}>Done selecting</button>
      <LightsLensSwitch lights={lights} />
      <LightsLensNote lights={lights} />
    </>
  );
}
function Page(props) {
  const [shown, setShown] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setShown(false)}>Leave</button>
      {shown && <List {...props} />}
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
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));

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

test('with the switch on, what a search found pulses after a pause; nothing without a search', async () => {
  serve();
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  await pause();
  expect(scenes).toEqual([]);
  click('Search');
  await pause();
  expect(scenes).toEqual([{ scene: 'locate', bottles: ['b1', 'b2'] }]);
});

test('ticked bottles take the place of what was found while any are ticked', async () => {
  serve();
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  click('Search');
  await pause();
  click('Tick');
  await pause();
  click('Untick');
  await pause();
  click('Done selecting');
  await pause();
  expect(scenes).toEqual([
    { scene: 'locate', bottles: ['b1', 'b2'] },
    { scene: 'locate', bottles: ['b3'] },
    { scene: 'locate', bottles: ['b1', 'b2'] },
  ]);
});

test('a search cleared ends what it lit, once', async () => {
  serve();
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  click('Search');
  await pause();
  click('Clear search');
  await pause();
  click('Done selecting');
  await pause();
  expect(scenes).toEqual([{ scene: 'locate', bottles: ['b1', 'b2'] }, { scene: 'off', layer: 'highlight' }]);
});

test('turning the switch off ends what it lit; with it off nothing is sent', async () => {
  serve();
  render(<Page />);
  const toggle = await screen.findByRole('switch', { name: 'Show on lights' });
  click('Search');
  await pause();
  expect(scenes).toEqual([]);
  fireEvent.click(toggle);
  await pause();
  fireEvent.click(toggle);
  await pause();
  click('Tick');
  await pause();
  expect(scenes).toEqual([{ scene: 'locate', bottles: ['b1', 'b2'] }, { scene: 'off', layer: 'highlight' }]);
});

test('leaving the page leaves them lit, to take the list to the cellar', async () => {
  serve();
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  click('Search');
  await pause();
  click('Leave');
  await pause(2000);
  expect(scenes).toEqual([{ scene: 'locate', bottles: ['b1', 'b2'] }]);
});

test('the switch on the Racks page is the same one: on there, on here', async () => {
  serve();
  setLightsFollow(true);
  render(<Page />);
  expect(await screen.findByRole('switch', { name: 'Show on lights' })).toHaveAttribute('aria-checked', 'true');
});

test('more than the server takes: the first 500 are sent, and the list says so', async () => {
  serve();
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  click('Search wide');
  await pause();
  expect(scenes[0].bottles).toHaveLength(MAX_SCENE_BOTTLES);
  expect(await screen.findByRole('status')).toHaveTextContent(`Only the first ${MAX_SCENE_BOTTLES} found bottles are lit.`);
});

test('what could not be shown is said in one line', async () => {
  serve();
  sceneAnswer = () => answer(200, { ...FOUND, lit: 1, notShown: { not_in_rack: 1 } });
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  click('Search');
  await pause();
  expect(await screen.findByRole('status')).toHaveTextContent('Not shown: not in a rack (1)');
});

test('an answer a newer request overtook is not shown', async () => {
  serve();
  let release;
  sceneAnswer = (body) => (body.bottles?.[0] === 'b1'
    ? new Promise((resolve) => { release = () => resolve(answer(200, { ...FOUND, notShown: { not_in_rack: 2 } })); })
    : answer(200, FOUND));
  render(<Page />);
  fireEvent.click(await screen.findByRole('switch', { name: 'Show on lights' }));
  click('Search');
  await pause();
  click('Tick');
  await pause();
  await act(async () => { release(); });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test.each([
  ['the all-cellars view', { cellarId: null }, READY],
  ['a cellar whose racks have no lights', {}, { ...READY, racks: [] }],
])('no switch in %s', async (_, props, read) => {
  serve(read);
  render(<Page {...props} />);
  await pause();
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
});

test('without the early-access flag nothing is asked or sent', async () => {
  lightsOn = false;
  serve();
  setLightsFollow(true);
  render(<Page />);
  click('Search');
  await pause();
  expect(auth.apiFetch).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole('switch')).not.toBeInTheDocument());
});
