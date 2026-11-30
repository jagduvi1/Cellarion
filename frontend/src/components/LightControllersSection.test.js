import { render, screen, within, fireEvent, waitFor, act } from '@testing-library/react';

// Settings → Light controllers. The card is early access (flag cellarLights):
// without the flag it renders nothing and asks the server nothing. With it, a
// controller is added with the account password and its token is shown once;
// what the device says about itself is shown as reported, and a connected
// controller can be told to show its test pattern.

vi.mock('react-i18next', () => {
  // Components pass English fallbacks inline (a string, or defaultValue for
  // a plural) — return those so assertions read like the real UI. One `t` for
  // every render, as i18next gives: the card reads its list again whenever
  // `t` changes (a new language), and must not on an ordinary render.
  const t = (key, a, b) => {
    const opts = a && typeof a === 'object' ? a : b;
    const text = typeof a === 'string' ? a : (opts?.defaultValue ?? key);
    return text.replace(/\{\{(\w+)\}\}/g, (m, name) => opts?.[name] ?? m);
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en-GB' } }) };
});
let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
let lightsOn = true;
vi.mock('../utils/featureFlags', () => ({ useFeature: (key) => key === 'cellarLights' && lightsOn }));
vi.mock('./Modal', () => ({ default: ({ title, children }) => <div role="dialog" aria-label={title}>{children}</div> }));
vi.mock('./SetPasswordNotice', () => ({ default: () => <div data-testid="set-password-notice" /> }));

const LightControllersSection = (await import('./LightControllersSection')).default;

const answer = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const controller = (over = {}) => ({
  id: 'lc1', name: 'Cellar rack', cellar: null, firmware: '', outputs: [], budgetMa: null,
  lastSeenAt: null, lastRssi: null, connected: false, createdAt: '2026-01-10T09:00:00.000Z', ...over,
});
const CELLARS = { cellars: [
  { _id: 'c1', name: 'Home cellar', userRole: 'owner' },
  { _id: 'c2', name: 'Shared, editing', userRole: 'editor' },
  { _id: 'c3', name: 'Shared, viewing', userRole: 'viewer' },
] };

// One handler for each "METHOD url" the card may call; anything else fails the test.
function renderWith(routes, { user = { id: 'u1', hasPassword: true } } = {}) {
  const apiFetch = vi.fn(async (url, opts = {}) => {
    const handler = routes[`${opts.method || 'GET'} ${url}`];
    if (!handler) throw new Error(`unexpected request: ${opts.method || 'GET'} ${url}`);
    return handler(opts);
  });
  auth = { user, apiFetch };
  return { apiFetch, ...render(<LightControllersSection />) };
}
const calls = (apiFetch, start) => apiFetch.mock.calls.filter(([url, opts = {}]) => `${opts.method || 'GET'} ${url}`.startsWith(start));

beforeEach(() => { lightsOn = true; });

test('without the flag the card is not there and nothing is fetched', () => {
  lightsOn = false;
  const { apiFetch, container } = renderWith({});
  expect(container).toBeEmptyDOMElement();
  expect(apiFetch).not.toHaveBeenCalled();
});

test('an account without controllers is told so', async () => {
  renderWith({ 'GET /api/lights/controllers': () => answer(200, { controllers: [], maxControllers: 5 }) });
  expect(await screen.findByText('No light controllers yet.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add controller' })).toBeEnabled();
});

test('lists each controller with its cellar and what the device has reported', async () => {
  renderWith({ 'GET /api/lights/controllers': () => answer(200, { maxControllers: 5, controllers: [
    controller({ cellar: { id: 'c1', name: 'Home cellar' }, firmware: '1.0.0', outputs: [{ leds: 100, kind: 'rgb' }, { leds: 45, kind: 'rgb' }], lastSeenAt: '2026-02-01T10:00:00.000Z' }),
    controller({ id: 'lc2', name: 'Hall shelf' }),
    controller({ id: 'lc3', name: 'One light', outputs: [{ leds: 1, kind: 'rgbw' }], lastSeenAt: '2026-02-01T10:00:00.000Z' }),
  ] }) });

  const reported = (await screen.findByText('Cellar rack')).closest('li');
  expect(reported).toHaveTextContent('Home cellar · Last seen ');
  expect(reported).toHaveTextContent('145 LEDs');
  expect(reported).toHaveTextContent('Firmware 1.0.0');

  const fresh = screen.getByText('Hall shelf').closest('li');
  expect(fresh).toHaveTextContent('Not placed in a cellar · Not connected yet');
  expect(fresh).not.toHaveTextContent('LED');

  expect(screen.getByText('One light').closest('li')).toHaveTextContent('1 LED');
  expect(screen.getByText('One light').closest('li')).not.toHaveTextContent('Firmware');
});

test('a list that cannot be read says so', async () => {
  renderWith({ 'GET /api/lights/controllers': () => answer(503, { error: 'Starting up' }) });
  expect(await screen.findByText('Cellarion could not answer just now. Try again in a moment.')).toBeInTheDocument();
});

test('at the cap, adding is off and the card says why', async () => {
  renderWith({ 'GET /api/lights/controllers': () => answer(200, { maxControllers: 2, controllers: [controller(), controller({ id: 'lc2', name: 'Hall shelf' })] }) });
  await screen.findByText('Hall shelf');
  expect(screen.getByRole('button', { name: 'Add controller' })).toBeDisabled();
  expect(screen.getByText('An account can have 2 light controllers. Remove one to add another.')).toBeInTheDocument();
});

describe('adding a controller', () => {
  const created = { controller: controller({ cellar: { id: 'c2', name: 'Shared, editing' } }), token: 'cel_' + 'a'.repeat(64) };

  async function openDialog(routes, options) {
    const view = renderWith({
      'GET /api/lights/controllers': () => answer(200, { controllers: [], maxControllers: 5 }),
      'GET /api/cellars': () => answer(200, CELLARS),
      ...routes,
    }, options);
    await screen.findByText('No light controllers yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Add controller' }));
    return { ...view, dialog: await screen.findByRole('dialog', { name: 'Add light controller' }) };
  }

  test('offers the cellars the person may edit, never one shared for viewing', async () => {
    const { dialog, apiFetch } = await openDialog({});
    await within(dialog).findByRole('option', { name: 'Home cellar' });
    expect(within(dialog).getAllByRole('option').map((o) => o.textContent)).toEqual(['Not placed in a cellar', 'Home cellar', 'Shared, editing']);
    // The cellar list is read when the dialog opens, not with the card.
    expect(calls(apiFetch, 'GET /api/cellars')).toHaveLength(1);
  });

  test('sends name, cellar and password; shows the token once; the list is read again', async () => {
    const { dialog, apiFetch } = await openDialog({ 'POST /api/lights/controllers': () => answer(201, created) });
    await within(dialog).findByRole('option', { name: 'Shared, editing' });

    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: '  Cellar rack ' } });
    fireEvent.change(within(dialog).getByLabelText('Cellar'), { target: { value: 'c2' } });
    fireEvent.change(within(dialog).getByLabelText('Confirm with your password'), { target: { value: 'pw' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add controller' }));

    expect(await within(dialog).findByText(created.token)).toBeInTheDocument();
    const [, opts] = calls(apiFetch, 'POST /api/lights/controllers')[0];
    expect(JSON.parse(opts.body)).toEqual({ name: 'Cellar rack', cellarId: 'c2', password: 'pw' });
    expect(calls(apiFetch, 'GET /api/lights/controllers')).toHaveLength(2);
    expect(within(dialog).queryByLabelText('Confirm with your password')).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(created.token)).toBeNull();
  });

  test('the token can be copied', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { dialog } = await openDialog({ 'POST /api/lights/controllers': () => answer(201, created) });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Cellar rack' } });
    fireEvent.change(within(dialog).getByLabelText('Confirm with your password'), { target: { value: 'pw' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add controller' }));
    await within(dialog).findByText(created.token);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy' }));
    expect(await within(dialog).findByRole('button', { name: 'Copied!' })).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(created.token);
  });

  test('a refusal is shown in the dialog and nothing is listed', async () => {
    const { dialog, apiFetch } = await openDialog({
      'POST /api/lights/controllers': () => answer(403, { error: 'Password is incorrect', code: 'password_incorrect' }),
    });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Cellar rack' } });
    fireEvent.change(within(dialog).getByLabelText('Confirm with your password'), { target: { value: 'wrong' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add controller' }));

    expect(await within(dialog).findByText('Password is incorrect')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Cellar rack');
    expect(calls(apiFetch, 'GET /api/lights/controllers')).toHaveLength(1);
  });

  test('an account without a password is offered to set one, not a field it cannot fill in', async () => {
    const { dialog } = await openDialog({}, { user: { id: 'u1', hasPassword: false } });
    expect(within(dialog).getByTestId('set-password-notice')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Confirm with your password')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Add controller' })).toBeDisabled();
  });
});

test('editing renames a controller and takes it out of its cellar', async () => {
  const { apiFetch } = renderWith({
    'GET /api/lights/controllers': () => answer(200, { maxControllers: 5, controllers: [controller({ cellar: { id: 'c1', name: 'Home cellar' } })] }),
    'GET /api/cellars': () => answer(200, CELLARS),
    'PUT /api/lights/controllers/lc1': () => answer(200, { controller: controller({ name: 'Hall rack' }) }),
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  const dialog = await screen.findByRole('dialog', { name: 'Edit light controller' });
  await within(dialog).findByRole('option', { name: 'Home cellar' });
  expect(within(dialog).getByLabelText('Name')).toHaveValue('Cellar rack');
  expect(within(dialog).getByLabelText('Cellar')).toHaveValue('c1');

  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Hall rack' } });
  fireEvent.change(within(dialog).getByLabelText('Cellar'), { target: { value: '' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(JSON.parse(calls(apiFetch, 'PUT /api/lights/controllers/lc1')[0][1].body)).toEqual({ name: 'Hall rack', cellarId: null });
  expect(calls(apiFetch, 'GET /api/lights/controllers')).toHaveLength(2);
});

test('removing asks first, then removes and reads the list again', async () => {
  let listed = [controller()];
  const { apiFetch } = renderWith({
    'GET /api/lights/controllers': () => answer(200, { maxControllers: 5, controllers: listed }),
    'DELETE /api/lights/controllers/lc1': () => { listed = []; return answer(200, { message: 'Light controller removed' }); },
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
  const dialog = await screen.findByRole('dialog', { name: 'Remove light controller' });
  expect(dialog).toHaveTextContent('Remove "Cellar rack"? Its token stops working at once.');
  expect(calls(apiFetch, 'DELETE')).toHaveLength(0);

  fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));

  expect(await screen.findByText('No light controllers yet.')).toBeInTheDocument();
  expect(calls(apiFetch, 'DELETE /api/lights/controllers/lc1')).toHaveLength(1);
});

test('a removal the server refuses leaves the controller listed, with the reason', async () => {
  renderWith({
    'GET /api/lights/controllers': () => answer(200, { maxControllers: 5, controllers: [controller()] }),
    'DELETE /api/lights/controllers/lc1': () => answer(404, { error: 'Light controller not found', code: 'lights_controller_not_found' }),
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }));

  expect(await screen.findByText('Light controller not found')).toBeInTheDocument();
  expect(screen.getByText('Cellar rack')).toBeInTheDocument();
});

test('a list answer that arrives after the card is gone is dropped', async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { unmount } = renderWith({ 'GET /api/lights/controllers': () => held });

  unmount();
  await act(async () => { release(answer(200, { controllers: [controller()], maxControllers: 5 })); await held; });

  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

describe('connected, and the test pattern', () => {
  const live = controller({
    cellar: { id: 'c1', name: 'Home cellar' }, connected: true, firmware: '1.0.0', budgetMa: 500,
    outputs: [{ leds: 100, kind: 'rgb' }, { leds: 45, kind: 'rgbw' }], lastSeenAt: '2026-02-01T10:00:00.000Z',
  });
  const away = controller({ id: 'lc2', name: 'Hall shelf', outputs: [{ leds: 60, kind: 'rgb' }], lastSeenAt: '2026-02-01T10:00:00.000Z' });
  const testButton = (name) => within(screen.getByText(name).closest('li')).getByRole('button', { name: 'Test lights' });

  test('a connected controller says so, with its strips, firmware and power budget; one that is not says when it was last seen', async () => {
    renderWith({ 'GET /api/lights/controllers': () => answer(200, { maxControllers: 5, controllers: [live, away, controller({ id: 'lc3', name: 'New one' })] }) });

    const row = (await screen.findByText('Cellar rack')).closest('li');
    expect(row).toHaveTextContent('Home cellar · Connected · 145 LEDs on 2 strips · Firmware 1.0.0 · Power budget 500 mA');
    expect(screen.getByText('Hall shelf').closest('li')).toHaveTextContent('Not placed in a cellar · Last seen ');
    expect(screen.getByText('Hall shelf').closest('li')).toHaveTextContent('60 LEDs');
    expect(screen.getByText('Hall shelf').closest('li')).not.toHaveTextContent('Power budget');
    expect(screen.getByText('New one').closest('li')).toHaveTextContent('Not connected yet');

    // Test lights only while connected.
    expect(testButton('Cellar rack')).toBeEnabled();
    expect(testButton('Hall shelf')).toBeDisabled();
    expect(testButton('Hall shelf')).toHaveAttribute('title', 'The controller must be connected to test its lights.');
    expect(testButton('New one')).toBeDisabled();
  });

  test('Test lights asks the server for the pattern and says what to look for', async () => {
    const { apiFetch } = renderWith({
      'GET /api/lights/controllers': () => answer(200, { maxControllers: 5, controllers: [live] }),
      'POST /api/lights/controllers/lc1/test': () => answer(200, { frame: { rev: 1, ttl: 30, layers: [] } }),
    });
    await screen.findByText('Cellar rack');
    fireEvent.click(testButton('Cellar rack'));

    expect(await screen.findByRole('status')).toHaveTextContent('The first three LEDs of each strip on "Cellar rack" pulse green for 30 seconds.');
    expect(calls(apiFetch, 'POST /api/lights/controllers/lc1/test')).toHaveLength(1);
    expect(testButton('Cellar rack')).toBeEnabled();
  });

  test('a controller that went away since the list was read: the reason is shown and the list read again', async () => {
    let listed = [live];
    const { apiFetch } = renderWith({
      'GET /api/lights/controllers': () => answer(200, { maxControllers: 5, controllers: listed }),
      'POST /api/lights/controllers/lc1/test': () => {
        listed = [{ ...live, connected: false }];
        return answer(409, { error: 'The light controller is not connected right now.', code: 'lights_controller_not_connected' });
      },
    });
    await screen.findByText('Cellar rack');
    fireEvent.click(testButton('Cellar rack'));

    expect(await screen.findByText('The light controller is not connected right now.')).toBeInTheDocument();
    await waitFor(() => expect(testButton('Cellar rack')).toBeDisabled());
    expect(calls(apiFetch, 'GET /api/lights/controllers')).toHaveLength(2);
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('coming back to the page reads the list again, so a controller that just connected shows', async () => {
    let listed = [controller()];
    const { apiFetch } = renderWith({ 'GET /api/lights/controllers': () => answer(200, { maxControllers: 5, controllers: listed }) });
    expect(await screen.findByText('Cellar rack')).toBeInTheDocument();
    expect(testButton('Cellar rack')).toBeDisabled();

    listed = [controller({ connected: true, lastSeenAt: '2026-02-01T10:00:00.000Z' })];
    let shown = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => shown });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });

    await waitFor(() => expect(testButton('Cellar rack')).toBeEnabled());
    expect(screen.getByText('Cellar rack').closest('li')).toHaveTextContent('Connected');
    expect(calls(apiFetch, 'GET /api/lights/controllers')).toHaveLength(2);

    // Hidden again: nothing is read.
    shown = 'hidden';
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(calls(apiFetch, 'GET /api/lights/controllers')).toHaveLength(2);
    delete document.visibilityState;
  });

  test('a card that is gone neither listens for the page coming back nor shows a late test answer', async () => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { apiFetch, unmount } = renderWith({
      'GET /api/lights/controllers': () => answer(200, { maxControllers: 5, controllers: [live] }),
      'POST /api/lights/controllers/lc1/test': () => held,
    });
    await screen.findByText('Cellar rack');
    fireEvent.click(testButton('Cellar rack'));
    unmount();

    await act(async () => { release(answer(200, { frame: {} })); await held; });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });

    expect(calls(apiFetch, 'GET /api/lights/controllers')).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
