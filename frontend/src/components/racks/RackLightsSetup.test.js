import { render, screen, within, fireEvent, waitFor, act } from '@testing-library/react';

// "Set up lights" for a rack (cellar lights, early access). The steps:
// choose the controller, move one lit LED to the first and the last bottle of
// rows 1, 2 and 7, let the server guess the rest, walk through the places
// (each lit by the server from the draft), nudge one, save.
// The browser never works out a place or an LED: every step sends the draft.
// Probes go one at a time, newest wins. A controller that is not connected,
// a stale map, a rack that is not supported and another member's map are each
// said plainly.

vi.mock('react-i18next', () => {
  // Components pass English fallbacks inline (a string, or defaultValue for
  // a plural): return those so assertions read like the real UI. One `t` for
  // every render, as i18next gives.
  const t = (key, a, b) => {
    const opts = a && typeof a === 'object' ? a : b;
    const text = typeof a === 'string' ? a : (opts?.defaultValue ?? key);
    return text.replace(/\{\{(\w+)\}\}/g, (m, name) => opts?.[name] ?? m);
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en-GB' } }) };
});
let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../Modal', () => ({ default: ({ title, children }) => <div role="dialog" aria-label={title}>{children}</div> }));

const RackLightsSetup = (await import('./RackLightsSetup')).default;

const answer = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const RACK = { _id: 'r1', name: 'Rack A', cellar: 'c1', type: 'grid', rows: 7, cols: 7 };
const LAYOUT = {
  rows: Array.from({ length: 7 }, (_, r) => ({ row: r + 1, places: Array.from({ length: 7 }, (__, c) => r * 7 + c + 1) })),
  left: [],
};
const info = (over = {}) => ({
  rack: { id: 'r1', name: 'Rack A', type: 'grid', rows: 7, cols: 7 },
  supported: true,
  layout: LAYOUT,
  bottles: [
    { place: 1, id: 'b1', name: 'Clos Imaginaire', producer: 'Made-up Estate', vintage: '2015' },
    { place: 8, id: 'b2', name: 'Domaine Fictif', producer: 'Made-up Estate', vintage: '2019' },
  ],
  disabled: [9],
  map: null,
  stale: false,
  usable: false,
  ...over,
});
const controller = (over = {}) => ({
  id: 'lc1', name: 'Rack lights', cellar: { id: 'c1', name: 'Home' }, outputs: [{ leds: 145, kind: 'rgb' }], connected: true, ...over,
});
const savedMap = (over = {}) => ({
  controller: { id: 'lc1', name: 'Rack lights', connected: true, mine: true, here: true },
  output: 0,
  ledsPerPlace: 1,
  rows: [{ row: 1, ledFirst: 125, ledLast: 143 }, { row: 2, ledFirst: 122, ledLast: 104 }],
  nudges: [],
  ...over,
});

// One handler for each "METHOD url"; anything else fails the test.
function renderWith(routes) {
  const apiFetch = vi.fn(async (url, opts = {}) => {
    const handler = routes[`${opts.method || 'GET'} ${url}`];
    if (!handler) throw new Error(`unexpected request: ${opts.method || 'GET'} ${url}`);
    return handler(opts.body ? JSON.parse(opts.body) : undefined, opts);
  });
  auth = { apiFetch, user: { id: 'u1' } };
  const onClose = vi.fn();
  return { apiFetch, onClose, ...render(<RackLightsSetup rack={RACK} onClose={onClose} />) };
}
const bodies = (apiFetch, key) => apiFetch.mock.calls
  .filter(([url, opts = {}]) => `${opts.method || 'GET'} ${url}` === key)
  .map(([, opts]) => JSON.parse(opts.body));
const rowItem = (row) => screen.getByText(`Row ${row}`).closest('li');
const typeLed = (row, end, value) => fireEvent.change(
  within(rowItem(row)).getByLabelText(`Row ${row}: LED behind the ${end} place`), { target: { value: String(value) } },
);

const BASE = {
  'GET /api/racks/r1/light-map': () => answer(200, info()),
  'GET /api/lights/controllers': () => answer(200, { controllers: [controller(), controller({ id: 'lc2', name: 'Hall lights', cellar: { id: 'c2', name: 'Other' } })], maxControllers: 5 }),
};

test('the set-up of a 7 × 7 rack whose strip snakes up: mark three rows, guess, walk, nudge, save', async () => {
  const probe = vi.fn((body) => {
    if (!body.draft) return answer(200, { frame: { rev: 1, ttl: 60, layers: [] } });
    const nudge = body.draft.nudges.find((n) => n.place === body.place);
    return answer(200, { frame: { rev: 2, ttl: 60, layers: [] }, leds: { output: 0, first: 122 + (nudge ? nudge.by : 0), count: 1 } });
  });
  const { apiFetch } = renderWith({
    ...BASE,
    'POST /api/racks/r1/light-map/probe': probe,
    'POST /api/racks/r1/light-map/suggest': () => answer(200, {
      alternates: true,
      warnings: [],
      rows: [
        { row: 1, ledFirst: 125, ledLast: 143, marked: true }, { row: 2, ledFirst: 122, ledLast: 104, marked: true },
        { row: 3, ledFirst: 83, ledLast: 101, marked: false }, { row: 4, ledFirst: 81, ledLast: 63, marked: false },
        { row: 5, ledFirst: 42, ledLast: 60, marked: false }, { row: 6, ledFirst: 40, ledLast: 22, marked: false },
        { row: 7, ledFirst: 1, ledLast: 19, marked: true },
      ],
    }),
    'PUT /api/racks/r1/light-map': (draft) => answer(200, info({ map: savedMap({ rows: draft.rows, nudges: draft.nudges }), usable: true })),
  });

  const dialog = await screen.findByRole('dialog', { name: 'Lights for Rack A' });
  // Only the controllers placed in this rack's cellar are offered.
  expect(within(dialog).getAllByRole('option').map((o) => o.textContent)).toEqual(['Rack lights', '1', '2', '3', '4']);
  expect(screen.getByLabelText('LEDs for each bottle')).toHaveValue('1');

  // 1. The slider lights one LED, shown by its number.
  const slider = screen.getByRole('slider', { name: 'LED to light' });
  fireEvent.change(slider, { target: { value: '125' } });
  expect(screen.getByText('LED 125')).toBeInTheDocument();
  await waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
  expect(bodies(apiFetch, 'POST /api/racks/r1/light-map/probe')[0]).toEqual({ controllerId: 'lc1', output: 0, led: 125 });

  // 2. First and Last take the slider's LED; the numbers can be typed too.
  fireEvent.click(within(rowItem(1)).getByRole('button', { name: 'First' }));
  fireEvent.change(slider, { target: { value: '143' } });
  await waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
  fireEvent.click(within(rowItem(1)).getByRole('button', { name: 'Last' }));
  expect(within(rowItem(1)).getByLabelText('Row 1: LED behind the first place')).toHaveValue(125);
  expect(within(rowItem(1)).getByLabelText('Row 1: LED behind the last place')).toHaveValue(143);
  expect(rowItem(1)).toHaveTextContent('→');
  typeLed(2, 'first', 122);
  typeLed(2, 'last', 104);
  expect(rowItem(2)).toHaveTextContent('←');
  typeLed(7, 'first', 1);
  typeLed(7, 'last', 19);

  // 3. The server guesses the other rows from the marked ones.
  fireEvent.click(screen.getByRole('button', { name: 'Guess the other rows' }));
  expect(await screen.findByText('The strip snakes: it turns at the end of each row.')).toBeInTheDocument();
  expect(bodies(apiFetch, 'POST /api/racks/r1/light-map/suggest')).toEqual([{
    controllerId: 'lc1', output: 0,
    marked: [{ row: 1, ledFirst: 125, ledLast: 143 }, { row: 2, ledFirst: 122, ledLast: 104 }, { row: 7, ledFirst: 1, ledLast: 19 }],
  }]);
  expect(within(rowItem(3)).getByLabelText('Row 3: LED behind the first place')).toHaveValue(83);
  expect(rowItem(3)).toHaveTextContent('guessed');
  expect(rowItem(1)).not.toHaveTextContent('guessed');

  // 4. The walk-through: the rack as Cellarion numbers it, with its bottles.
  const grid = screen.getByRole('group', { name: 'Places of the rack' });
  expect(within(grid).getAllByRole('button')).toHaveLength(49);
  expect(within(grid).getAllByRole('button')[0]).toHaveAccessibleName('Place 1: Clos Imaginaire 2015');
  fireEvent.click(within(grid).getByRole('button', { name: 'Place 8: Domaine Fictif 2019' }));
  expect(await screen.findByText('Place 8: Domaine Fictif 2019 · LED 122')).toBeInTheDocument();
  const draftRows = [
    { row: 1, ledFirst: 125, ledLast: 143 }, { row: 2, ledFirst: 122, ledLast: 104 }, { row: 3, ledFirst: 83, ledLast: 101 },
    { row: 4, ledFirst: 81, ledLast: 63 }, { row: 5, ledFirst: 42, ledLast: 60 }, { row: 6, ledFirst: 40, ledLast: 22 },
    { row: 7, ledFirst: 1, ledLast: 19 },
  ];
  expect(bodies(apiFetch, 'POST /api/racks/r1/light-map/probe')[2]).toEqual({
    draft: { controllerId: 'lc1', output: 0, ledsPerPlace: 1, rows: draftRows, nudges: [] }, place: 8,
  });

  // 5. A nudge lights the place again from the changed draft.
  fireEvent.click(screen.getByRole('button', { name: 'Nudge +1' }));
  expect(await screen.findByText('Place 8: Domaine Fictif 2019 · LED 123 · nudged +1')).toBeInTheDocument();
  expect(bodies(apiFetch, 'POST /api/racks/r1/light-map/probe')[3].draft.nudges).toEqual([{ place: 8, by: 1 }]);
  expect(within(grid).getByRole('button', { name: 'Place 8: Domaine Fictif 2019' })).toHaveTextContent('8*');

  // 5b. Wider adds a size to the nudge; narrower takes it away again.
  fireEvent.click(screen.getByRole('button', { name: 'Wider +1 LED' }));
  expect(await screen.findByText('Place 8: Domaine Fictif 2019 · LED 123 · nudged +1 · widened +1')).toBeInTheDocument();
  expect(bodies(apiFetch, 'POST /api/racks/r1/light-map/probe')[4].draft.nudges).toEqual([{ place: 8, by: 1, size: 1 }]);
  fireEvent.click(screen.getByRole('button', { name: 'Narrower −1 LED' }));
  expect(await screen.findByText('Place 8: Domaine Fictif 2019 · LED 123 · nudged +1')).toBeInTheDocument();
  expect(bodies(apiFetch, 'POST /api/racks/r1/light-map/probe')[5].draft.nudges).toEqual([{ place: 8, by: 1 }]);

  // 6. Save sends the draft; the server builds the places.
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Saved. These lights are set up for this rack.')).toBeInTheDocument();
  expect(bodies(apiFetch, 'PUT /api/racks/r1/light-map')).toEqual([
    { controllerId: 'lc1', output: 0, ledsPerPlace: 1, rows: draftRows, nudges: [{ place: 8, by: 1 }] },
  ]);
});

test('probes never overtake each other: one at a time, and only the newest step waits', async () => {
  let release;
  const probe = vi.fn()
    .mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(answer(200, { frame: {} })); }))
    .mockImplementation(() => answer(200, { frame: {} }));
  const { apiFetch } = renderWith({ ...BASE, 'POST /api/racks/r1/light-map/probe': probe });
  const slider = await screen.findByRole('slider', { name: 'LED to light' });

  fireEvent.change(slider, { target: { value: '10' } });
  fireEvent.change(slider, { target: { value: '11' } });
  fireEvent.change(slider, { target: { value: '12' } });
  expect(probe).toHaveBeenCalledTimes(1);

  await act(async () => { release(); });
  await waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
  expect(bodies(apiFetch, 'POST /api/racks/r1/light-map/probe').map((b) => b.led)).toEqual([10, 12]);
});

test('a controller that is not connected: said plainly, the slider and the walk-through wait, Check again reads it again', async () => {
  let online = false;
  const { apiFetch } = renderWith({
    ...BASE,
    'GET /api/lights/controllers': () => answer(200, { controllers: [controller({ connected: online })] }),
    'POST /api/racks/r1/light-map/probe': () => answer(200, { frame: {} }),
  });
  expect(await screen.findByText(/"Rack lights" is not connected/)).toHaveTextContent('Test lights shows whether Cellarion reaches it');
  expect(screen.getByRole('option', { name: 'Rack lights (not connected)' })).toBeInTheDocument();
  expect(screen.getByRole('slider', { name: 'LED to light' })).toBeDisabled();

  // A place still says what is in it; nothing is lit.
  fireEvent.click(screen.getByRole('button', { name: 'Place 1: Clos Imaginaire 2015' }));
  expect(screen.getByText('Place 1: Clos Imaginaire 2015', { selector: '.rack-lights-place' })).toBeInTheDocument();
  expect(bodies(apiFetch, 'POST /api/racks/r1/light-map/probe')).toEqual([]);

  online = true;
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  await waitFor(() => expect(screen.getByRole('slider', { name: 'LED to light' })).toBeEnabled());
  expect(screen.queryByText(/is not connected/)).not.toBeInTheDocument();
});

test('a probe told the controller is not connected says so and stops lighting', async () => {
  renderWith({
    ...BASE,
    'POST /api/racks/r1/light-map/probe': () => answer(409, { error: 'The light controller is not connected right now.', code: 'lights_controller_not_connected' }),
  });
  const slider = await screen.findByRole('slider', { name: 'LED to light' });
  fireEvent.change(slider, { target: { value: '5' } });
  expect(await screen.findByText('The light controller is not connected right now.')).toBeInTheDocument();
  expect(screen.getByText(/"Rack lights" is not connected/)).toBeInTheDocument();
  expect(slider).toBeDisabled();
});

test('a saved map fills the rows again; a stale one says the rack changed', async () => {
  renderWith({
    ...BASE,
    'GET /api/racks/r1/light-map': () => answer(200, info({ map: savedMap({ ledsPerPlace: 2, nudges: [{ place: 3, by: -1 }] }), stale: true })),
  });
  expect(await screen.findByText('This rack changed since its lights were set up: check and save again.')).toBeInTheDocument();
  expect(within(rowItem(2)).getByLabelText('Row 2: LED behind the first place')).toHaveValue(122);
  expect(screen.getByLabelText('LEDs for each bottle')).toHaveValue('2');
  expect(screen.getByRole('button', { name: 'Place 3: empty' })).toHaveTextContent('3*');
});

test('a rack the set-up cannot number yet is said plainly; nothing to save', async () => {
  renderWith({ ...BASE, 'GET /api/racks/r1/light-map': () => answer(200, info({ supported: false, layout: null })) });
  expect(await screen.findByText(/Lights cannot be set up for this kind of rack yet/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  expect(screen.queryByRole('slider')).not.toBeInTheDocument();
});

test('another member\'s lights on this rack are theirs: said, and nothing can be changed', async () => {
  renderWith({
    ...BASE,
    'GET /api/racks/r1/light-map': () => answer(200, info({
      map: savedMap({ controller: { id: 'lc9', name: 'Hall lights', connected: true, mine: false, here: true } }), usable: true,
    })),
  });
  expect(await screen.findByText(/Another member set up the lights of this rack with their own light controller \(Hall lights\)/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(screen.getByRole('slider', { name: 'LED to light' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Remove the light map' })).not.toBeInTheDocument();
});

test('a map whose controller left the cellar is said to light nothing, without naming the device, and may be removed', async () => {
  // The server names a map's controller only while it is placed in the cellar.
  renderWith({
    ...BASE,
    'GET /api/racks/r1/light-map': () => answer(200, info({
      map: savedMap({ controller: { id: 'lc9', mine: false, here: false } }), usable: false,
    })),
  });
  expect(await screen.findByText('The light controller of this map is no longer placed in this cellar, so the map lights nothing. Save a new one, or remove it.')).toBeInTheDocument();
  expect(screen.queryByText(/undefined|\{\{name\}\}/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Another member set up the lights/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Remove the light map' })).toBeInTheDocument();
});

test('a refusal from the server is shown in its words', async () => {
  renderWith({
    ...BASE,
    'GET /api/racks/r1/light-map': () => answer(200, info({ map: savedMap(), usable: true })),
    'PUT /api/racks/r1/light-map': () => answer(400, { error: 'Rows 1 and 2 use the same LEDs.', code: 'lights_map_rows_overlap', row: 1, otherRow: 2 }),
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Rows 1 and 2 use the same LEDs.')).toBeInTheDocument();
});

test('removing the map asks first, then removes it', async () => {
  let removed = false;
  const { apiFetch } = renderWith({
    ...BASE,
    'GET /api/racks/r1/light-map': () => answer(200, removed ? info() : info({ map: savedMap(), usable: true })),
    'DELETE /api/racks/r1/light-map': () => { removed = true; return answer(200, { message: 'Light map removed' }); },
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Remove the light map' }));
  expect(screen.getByText(/Remove these lights\?/)).toBeInTheDocument();
  expect(apiFetch).not.toHaveBeenCalledWith('/api/racks/r1/light-map', { method: 'DELETE' });

  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  expect(await screen.findByText('The light map of this rack is removed.')).toBeInTheDocument();
  expect(apiFetch).toHaveBeenCalledWith('/api/racks/r1/light-map', { method: 'DELETE' });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove the light map' })).not.toBeInTheDocument());
  expect(within(rowItem(1)).getByLabelText('Row 1: LED behind the first place')).toHaveValue(null);
});

test('without a controller placed in this cellar, it says where to place one', async () => {
  renderWith({ ...BASE, 'GET /api/lights/controllers': () => answer(200, { controllers: [] }) });
  expect(await screen.findByText('Place one of your light controllers in this cellar first: Settings → Light controllers.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
});
