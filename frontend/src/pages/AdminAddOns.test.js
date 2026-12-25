import { render, screen, within, fireEvent, waitFor, act } from '@testing-library/react';

// Admin → Add-ons: whose each add-on is, how much it is used, and the switch that
// stops one. The reason goes to its builder and its members, so it cannot be left out.

vi.mock('react-i18next', async () => {
  // The words come from the English file and not from the inline fallbacks, so a
  // key that is missing there fails the test that reads it.
  const { default: words } = await import('../locales/en/translation.json');
  const t = (key, a, b) => {
    const opts = (a && typeof a === 'object' ? a : b) || {};
    const find = (path) => path.split('.').reduce((node, part) => node?.[part], words);
    const text = (opts.count !== undefined && find(`${key}_${opts.count === 1 ? 'one' : 'other'}`)) || find(key) || key;
    return text.replace(/\{\{(\w+)\}\}/g, (m, name) => opts[name] ?? m);
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
const AdminAddOns = (await import('./AdminAddOns')).default;

const REASON = 'It keeps what members remove.';
const LIST = 'GET /api/admin/add-ons?days=30';
const answer = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const addOn = (over = {}) => ({
  clientId: 'addon_1', name: 'Label printer', purpose: 'Prints a label for each new bottle.', operator: 'Anna Andersson',
  website: 'https://labels.example/', privacyUrl: 'https://labels.example/privacy', contactEmail: 'help@labels.example', cost: 'Free',
  runsOn: 'server', rights: ['identity', 'bottles_add'], owner: { username: 'anna', email: 'anna@labels.example' }, builtIn: false,
  members: 12, lastUsedAt: null, usage: { checks: 1200, adds: 3, newWines: 1 }, mostWinesInADay: 45, stopped: null, incomplete: false, ...over,
});
const OURS = addOn({ clientId: 'addon_deja_bu', name: 'Déjà Bu', owner: null, builtIn: true, mostWinesInADay: null });
const STOPPED = { at: '2026-12-20T09:00:00.000Z', reason: REASON };

function renderWith(routes) {
  const apiFetch = vi.fn(async (url, opts = {}) => {
    const handler = routes[`${opts.method || 'GET'} ${url}`];
    if (!handler) throw new Error(`unexpected request: ${opts.method || 'GET'} ${url}`);
    return handler(opts);
  });
  auth = { apiFetch };
  render(<AdminAddOns />);
  return apiFetch;
}
const row = async (name) => (await screen.findByText(name)).closest('tr');
const names = (where) => within(where).queryAllByRole('button').map((b) => b.textContent);
const press = (where, name) => act(async () => { fireEvent.click(within(where).getByRole('button', { name })); });

test('each add-on says whose it is, what it may do, how much it is used and whether it works', async () => {
  renderWith({ [LIST]: () => answer(200, { addOns: [OURS, addOn(), addOn({ clientId: 'addon_2', name: 'Cork Counter', stopped: STOPPED }), addOn({ clientId: 'addon_3', name: 'Half gone', incomplete: true })] }) });
  const printer = await row('Label printer');
  for (const text of ['anna', 'anna@labels.example', 'help@labels.example', 'labels.example', '12', 'Works', /1.?200 questions, 3 added, 1 new wines/, 'At most 45 different wines in a day']) {
    expect(within(printer).getByText(text)).toBeInTheDocument();
  }
  expect(names(printer)).toEqual(['Stop']);
  expect(within(await row('Cork Counter')).getByText(REASON)).toBeInTheDocument();
  expect(names(await row('Cork Counter'))).toEqual(['Start again', 'Remove for good']);
  expect(names(await row('Half gone'))).toEqual(['Remove for good']);
  expect(within(await row('Déjà Bu')).getByText('Our own app')).toBeInTheDocument();
  expect(names(await row('Déjà Bu'))).toEqual(['Stop']);
});

test('stopping one takes a reason, sends it, and shows the list again', async () => {
  let stopped = null;
  const sent = vi.fn();
  renderWith({
    [LIST]: () => answer(200, { addOns: [addOn({ stopped })] }),
    'POST /api/admin/add-ons/addon_1/stop': ({ body }) => { sent(JSON.parse(body)); stopped = STOPPED; return answer(200, { stopped }); },
  });
  await press(await row('Label printer'), 'Stop');
  const dialog = screen.getByRole('dialog', { name: 'Stop this add-on' });
  const submit = within(dialog).getByRole('button', { name: 'Stop' });
  const type = (value) => fireEvent.change(within(dialog).getByLabelText('The reason they read'), { target: { value } });
  expect(submit).toBeDisabled();
  type('   short   ');
  expect(submit).toBeDisabled();
  type(`  ${REASON} `);
  await press(dialog, 'Stop');
  expect(sent.mock.calls).toEqual([[{ reason: REASON }]]);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await screen.findByText('Stopped')).toBeInTheDocument();
});

test.each([
  ['Start again', 'Start this add-on again', 'POST /api/admin/add-ons/addon_1/start'],
  ['Remove for good', 'Remove this add-on for good', 'DELETE /api/admin/add-ons/addon_1'],
])('%s asks first, and says why when it did not work', async (button, title, route) => {
  const refused = answer(409, { error: 'This add-on is not stopped.', code: 'addon_not_stopped' });
  const apiFetch = renderWith({ [LIST]: () => answer(200, { addOns: [addOn({ stopped: STOPPED })] }), [route]: () => refused });
  await press(await row('Label printer'), button);
  const dialog = screen.getByRole('dialog', { name: title });
  expect(apiFetch).toHaveBeenCalledTimes(1);
  await press(dialog, button);
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('This add-on is not stopped.');
  expect(within(dialog).getByRole('button', { name: button })).toBeEnabled();
});

test('a list that cannot be read says so', async () => {
  renderWith({ [LIST]: () => answer(500, null) });
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.queryByRole('table')).toBeNull();
});
