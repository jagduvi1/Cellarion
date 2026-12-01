import { render, screen, within, fireEvent, waitFor, act } from '@testing-library/react';

// "Show in cellar" on the bottle page (cellar lights, early access): offered
// on both action surfaces only for a bottle in a rack whose lights are set up
// and connected; it sends `locate` for that bottle, says what happened (lit
// for three minutes, or why not), turns the light off on request, and the
// notice goes when the light does. Without the flag nothing renders and
// nothing is asked.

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

const { default: ShowInCellarButton, ShowInCellarNotice, useShowInCellar } = await import('./ShowInCellar');

const answer = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const RACK_INFO = { rackId: 'r1', rackName: 'Rack A', position: 1 };
const lights = (over = {}) => ({
  controllers: [{ id: 'lc1', name: 'Rack lights', connected: true }],
  racks: [{ id: 'r1', name: 'Rack A', state: 'usable', controller: 'lc1', connected: true }],
  scene: { base: null, highlight: null },
  ...over,
});

// The surfaces and the notice, as the bottle page places them: the header,
// the phone's ⋮ menu (an editor's bar is full) and the phone's bar (a viewer
// has no other action there).
const closeMenu = vi.fn();
function Page({ rackInfo = RACK_INFO }) {
  const state = useShowInCellar('c1', 'b1', rackInfo);
  return (
    <>
      <div data-testid="header"><ShowInCellarButton state={state} variant="header" /></div>
      <div data-testid="menu" role="menu"><ShowInCellarButton state={state} variant="menu" onPick={closeMenu} /></div>
      <div data-testid="bar"><ShowInCellarButton state={state} variant="mobile" /></div>
      <ShowInCellarNotice state={state} />
    </>
  );
}

let scenes;
function serve({ read = answer(200, lights()), scene = () => answer(200, { layer: 'highlight', scene: 'locate', secondsLeft: 180, lit: 1, notShown: {}, notShownBottles: [] }) } = {}) {
  scenes = [];
  auth = {
    apiFetch: vi.fn(async (url, opts) => {
      if (url === '/api/cellars/c1/lights') return read;
      scenes.push(JSON.parse(opts.body));
      return scene(JSON.parse(opts.body));
    }),
  };
}

beforeEach(() => { lightsOn = true; });

test('offered on every surface for a bottle in a rack with connected lights', async () => {
  serve();
  render(<Page />);
  expect(await within(screen.getByTestId('header')).findByRole('button', { name: 'Show in cellar' })).toBeInTheDocument();
  expect(within(screen.getByTestId('menu')).getByRole('menuitem', { name: /Show in cellar/ })).toBeInTheDocument();
  expect(within(screen.getByTestId('bar')).getByRole('button', { name: 'Show in cellar' })).toBeInTheDocument();
  expect(auth.apiFetch).toHaveBeenCalledWith('/api/cellars/c1/lights');
});

test('the phone menu item closes the menu and lights the place', async () => {
  serve();
  render(<Page />);
  fireEvent.click(await screen.findByRole('menuitem', { name: /Show in cellar/ }));
  expect(closeMenu).toHaveBeenCalled();
  expect(await screen.findByRole('status')).toHaveTextContent('is lit');
  expect(scenes).toEqual([{ scene: 'locate', bottles: ['b1'] }]);
});

test('a press lights the bottle\'s place: locate for this bottle, and the notice says for how long', async () => {
  serve();
  render(<Page />);
  fireEvent.click(await within(screen.getByTestId('bar')).findByRole('button', { name: 'Show in cellar' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Its place in Rack A is lit. It goes dark by itself in 3 min.');
  expect(scenes).toEqual([{ scene: 'locate', bottles: ['b1'] }]);
});

test('Turn off ends the found bottle\'s light, and the notice goes', async () => {
  serve({ scene: (body) => (body.scene === 'off' ? answer(200, { off: ['highlight'] }) : answer(200, { secondsLeft: 180, lit: 1, notShown: {}, notShownBottles: [] })) });
  render(<Page />);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Show in cellar' }))[0]);
  fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
  await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  expect(scenes[1]).toEqual({ scene: 'off', layer: 'highlight' });
});

test('the notice goes when the light does', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    serve({ scene: () => answer(200, { secondsLeft: 60, lit: 1, notShown: {}, notShownBottles: [] }) });
    render(<Page />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Show in cellar' }))[0]);
    expect(await screen.findByRole('status')).toHaveTextContent('in 1 min');
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  ['controller_away', 'The light controller of its rack is not connected right now.'],
  ['map_stale', 'Its rack changed since its lights were set up.'],
  ['not_in_rack', 'This bottle is not in a rack.'],
])('a bottle that could not be shown (%s) is said plainly, with no Turn off', async (reason, text) => {
  serve({ scene: () => answer(200, { secondsLeft: 180, lit: 0, notShown: { [reason]: 1 }, notShownBottles: [{ id: 'b1', reason }] }) });
  render(<Page />);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Show in cellar' }))[0]);
  expect(await screen.findByRole('status')).toHaveTextContent(text);
  expect(screen.queryByRole('button', { name: 'Turn off' })).not.toBeInTheDocument();
});

test('a refusal from the server is shown in words, not crashed on', async () => {
  serve({ scene: () => answer(404, { error: 'Cellar not found', code: 'cellar_not_found' }) });
  render(<Page />);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Show in cellar' }))[0]);
  expect(await screen.findByRole('status')).toHaveTextContent(/Cellar not found|no longer there/);
});

test.each([
  ['its rack has no lights', lights({ racks: [] })],
  ['its rack\'s map is stale', lights({ racks: [{ id: 'r1', name: 'Rack A', state: 'stale', controller: 'lc1', connected: true }] })],
  ['its controller is not connected', lights({ racks: [{ id: 'r1', name: 'Rack A', state: 'usable', controller: 'lc1', connected: false }] })],
  ['only another rack has lights', lights({ racks: [{ id: 'r2', name: 'Rack B', state: 'usable', controller: 'lc1', connected: true }] })],
])('not offered when %s', async (_, read) => {
  serve({ read: answer(200, read) });
  render(<Page />);
  await waitFor(() => expect(auth.apiFetch).toHaveBeenCalled());
  expect(screen.queryByRole('button', { name: 'Show in cellar' })).not.toBeInTheDocument();
});

test('a bottle in no rack asks nothing and offers nothing', () => {
  serve();
  render(<Page rackInfo={null} />);
  expect(auth.apiFetch).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Show in cellar' })).not.toBeInTheDocument();
});

test('without the early-access flag nothing renders and nothing is asked', () => {
  lightsOn = false;
  serve();
  render(<Page />);
  expect(auth.apiFetch).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Show in cellar' })).not.toBeInTheDocument();
});
