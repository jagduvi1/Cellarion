import { render, screen, within, fireEvent, waitFor, act } from '@testing-library/react';
import en from '../locales/en/translation.json';

// Settings → Connected add-ons: what a member allowed on the approve screen,
// and where they take it back.

vi.mock('react-i18next', async () => {
  // The words come from the English file and not from the inline fallbacks, so a
  // key that is missing there fails the test that reads it.
  const { default: words } = await import('../locales/en/translation.json');
  const t = (key, a, b) => {
    const opts = (a && typeof a === 'object' ? a : b) || {};
    const text = key.split('.').reduce((node, part) => node?.[part], words) ?? opts.defaultValue ?? key;
    return text.replace(/\{\{(\w+)\}\}/g, (m, name) => opts.replace?.[name] ?? opts[name] ?? m);
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { __setFeatureFlagsForTest } = await import('../utils/featureFlags');
const { formatDate } = await import('../utils/appLocale');
const ConnectedAddOnsSection = (await import('./ConnectedAddOnsSection')).default;

const LIST = 'GET /api/add-ons/connected';
const REMOVE = 'DELETE /api/add-ons/connected/addon_1';
const TITLE = 'Connected add-ons';
const answer = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const listOf = (...connected) => answer(200, { connected });
const connection = (over = {}) => ({
  clientId: 'addon_1', name: 'Label printer', operator: 'Anna Andersson',
  website: 'https://labels.example/about', privacyUrl: 'https://labels.example/privacy',
  rights: ['identity', 'bottles_add'], connectedAt: '2026-11-03T12:00:00.000Z', lastUsedAt: null, gone: false, ...over,
});

// The flag is off throughout: the card may not depend on it.
beforeEach(() => __setFeatureFlagsForTest([]));

function renderWith(routes) {
  const apiFetch = vi.fn(async (url, opts = {}) => {
    const handler = routes[`${opts.method || 'GET'} ${url}`];
    if (!handler) throw new Error(`unexpected request: ${opts.method || 'GET'} ${url}`);
    return handler(opts);
  });
  auth = { user: { id: 'u1' }, apiFetch };
  return { apiFetch, ...render(<ConnectedAddOnsSection />) };
}
const count = (apiFetch, name) => apiFetch.mock.calls.filter(([url, opts = {}]) => `${opts.method || 'GET'} ${url}` === name).length;
const settle = () => act(async () => {});
const row = async (name) => (await screen.findByText(name)).closest('li');
const press = (where, name) => act(async () => { fireEvent.click(within(where).getByRole('button', { name })); });
const openDialog = async (name = 'Label printer') => {
  await press(await row(name), 'Remove');
  return screen.getByRole('dialog', { name: 'Remove add-on' });
};

test('one that Cellarion has stopped says why, and can still be removed', async () => {
  renderWith({ [LIST]: () => listOf(connection({ stopped: 'It sells what it reads.' })) });
  const stopped = await row('Label printer');
  expect(stopped).toHaveTextContent('Cellarion has stopped this add-on. It cannot reach your account now. The reason: It sells what it reads.');
  expect(within(stopped).getByRole('button', { name: 'Remove' })).toBeEnabled();
});

test('with the feature off and one connection the card and Remove are there', async () => {
  renderWith({ [LIST]: () => listOf(connection()) });
  expect(within(await row('Label printer')).getByRole('button', { name: 'Remove' })).toBeEnabled();
  expect(screen.getByRole('heading', { name: TITLE })).toBeInTheDocument();
});

test('each shows who runs it, where, what it may do in words, when it was connected and when it was last used', async () => {
  renderWith({ [LIST]: () => listOf(
    connection(),
    connection({ clientId: 'addon_2', name: 'Cellar map', website: 'https://maps.example:8443/', rights: ['identity'], lastUsedAt: '2026-12-20T12:00:00.000Z' }),
  ) });
  const first = await row('Label printer');
  expect(first).toHaveTextContent('Who runs it: Anna Andersson · labels.example');
  expect(within(first).getByRole('link', { name: 'labels.example' })).toHaveAttribute('href', 'https://labels.example/about');
  expect(first).toHaveTextContent(`What it may do: ${en.addOns.rights.identity.label} · ${en.addOns.rights.bottles_add.label}`);
  expect(first).toHaveTextContent(`Connected ${formatDate('2026-11-03T12:00:00.000Z')} · Never used`);

  const second = await row('Cellar map');
  expect(second).toHaveTextContent('maps.example:8443');
  expect(second).not.toHaveTextContent(en.addOns.rights.bottles_add.label);
  expect(second).toHaveTextContent(`Last used ${formatDate('2026-12-20T12:00:00.000Z')}`);
  // The latest connected first, as the server sends them.
  expect(screen.getAllByRole('listitem')).toEqual([first, second]);
});

test('one that is gone, of which only the name is left, is listed and can be removed', async () => {
  renderWith({ [LIST]: () => listOf(connection({ operator: null, website: null, privacyUrl: null, rights: ['identity'], gone: true })) });
  const gone = await row('Label printer');
  expect(gone).not.toHaveTextContent('Who runs it');
  expect(within(gone).queryByRole('link')).toBeNull();
  expect(await openDialog()).toHaveTextContent('What it has received stays with whoever runs it: ask them to delete it.');
});

test.each([
  ['the member has connected none', () => listOf()],
  ['the first read fails', () => answer(500, { error: 'x' })],
  ['there is no connection', () => { throw new TypeError('Failed to fetch'); }],
])('nothing is shown when %s', async (_, list) => {
  const { apiFetch, container } = renderWith({ [LIST]: list });
  await settle();
  expect(apiFetch).toHaveBeenCalledTimes(1);
  expect(container).toBeEmptyDOMElement();
});

test('Remove asks first and says what stays, then ends the one connection and reads the list again', async () => {
  const lists = [listOf(connection(), connection({ clientId: 'addon_2', name: 'Cellar map' })), listOf(connection({ clientId: 'addon_2', name: 'Cellar map' }))];
  const { apiFetch } = renderWith({ [LIST]: () => lists.shift(), [REMOVE]: () => answer(200, { message: 'ok' }) });
  const dialog = await openDialog();
  // Whose data it is to ask about stands in the dialog, on lines of its own.
  expect(within(dialog).getByText('Label printer').tagName).toBe('STRONG');
  expect(dialog).toHaveTextContent('Who runs it: Anna Andersson · labels.example');
  expect(within(dialog).getByText('Remove this add-on? It loses access to your account at once. What it has added stays.')).toBeInTheDocument();
  expect(dialog).toHaveTextContent('What it has received stays with whoever runs it: ask them to delete it.');
  expect(count(apiFetch, REMOVE)).toBe(0);

  await press(dialog, 'Remove');
  expect(count(apiFetch, REMOVE)).toBe(1);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(count(apiFetch, LIST)).toBe(2);
  expect(screen.queryByText('Label printer')).toBeNull();
  expect(screen.getByText('Cellar map')).toBeInTheDocument();
});

test('one that had ended already, a 404, counts as removed: the list is read again and the empty card goes', async () => {
  const lists = [listOf(connection()), listOf()];
  const { apiFetch, container } = renderWith({
    [LIST]: () => lists.shift(),
    [REMOVE]: () => answer(404, { error: 'This add-on is not connected to your account.', code: 'addon_not_connected' }),
  });
  await press(await openDialog(), 'Remove');
  expect(count(apiFetch, LIST)).toBe(2);
  expect(container).toBeEmptyDOMElement();
});

test('what was removed is gone from the card also when the list cannot be read again', async () => {
  const lists = [listOf(connection()), answer(500, null)];
  const { container } = renderWith({ [LIST]: () => lists.shift(), [REMOVE]: () => answer(200, { message: 'ok' }) });
  await press(await openDialog(), 'Remove');
  expect(container).toBeEmptyDOMElement();
});

test.each([
  ['the server refuses', () => answer(500, null), en.errors.serverUnavailable],
  ['there is no answer', () => { throw new TypeError('Failed to fetch'); }, en.errors.network],
])('when %s the dialog stays with the reason, and the connection stays on the card', async (_, reply, reason) => {
  const { apiFetch } = renderWith({ [LIST]: () => listOf(connection()), [REMOVE]: reply });
  const dialog = await openDialog();
  await press(dialog, 'Remove');
  const alert = within(dialog).getByRole('alert');
  expect(alert).toHaveTextContent(reason);
  expect(alert).toHaveFocus();
  expect(screen.getByRole('listitem')).toHaveTextContent('Label printer');

  await press(dialog, 'Cancel');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(count(apiFetch, REMOVE)).toBe(1);
});

test('while the server works the dialog cannot be closed or sent again', async () => {
  let finish;
  const { apiFetch } = renderWith({ [LIST]: () => listOf(connection()), [REMOVE]: () => new Promise((resolve) => { finish = resolve; }) });
  const dialog = await openDialog();
  await press(dialog, 'Remove');
  expect(within(dialog).getAllByRole('button').every((button) => button.disabled)).toBe(true);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Removing…' }));
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(count(apiFetch, REMOVE)).toBe(1);
  await act(async () => { finish(answer(200, {})); });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('an older list that arrives after a newer one does not bring back what was removed', async () => {
  const slow = [];
  const { apiFetch } = renderWith({
    [LIST]: () => (count(auth.apiFetch, LIST) === 1
      ? listOf(connection(), connection({ clientId: 'addon_2', name: 'Cellar map' }), connection({ clientId: 'addon_3', name: 'Wine diary' }))
      : new Promise((resolve) => { slow.push(resolve); })),
    [REMOVE]: () => answer(200, {}),
    'DELETE /api/add-ons/connected/addon_2': () => answer(200, {}),
  });
  await press(await openDialog('Label printer'), 'Remove');
  await press(await openDialog('Cellar map'), 'Remove');
  expect(count(apiFetch, LIST)).toBe(3);
  await act(async () => { slow[1](listOf(connection({ clientId: 'addon_3', name: 'Wine diary' }))); });
  await act(async () => { slow[0](listOf(connection({ clientId: 'addon_2', name: 'Cellar map' }), connection({ clientId: 'addon_3', name: 'Wine diary' }))); });
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(screen.getByText('Wine diary')).toBeInTheDocument();
});
