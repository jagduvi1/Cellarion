import { render, screen, within, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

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
    return text.replace(/\{\{(\w+)\}\}/g, (m, name) => (opts.replace || opts)[name] ?? m);
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
const AdminAddOns = (await import('./AdminAddOns')).default;

const REASON = 'It keeps what members remove.';
const LIST = 'GET /api/admin/add-ons?days=30';
const NEVER = { state: 'none', isChecked: false, askedAt: null, checkedAt: null, refused: null };
const answer = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const addOn = (over = {}) => ({
  clientId: 'addon_1', name: 'Label printer', purpose: 'Prints a label for each new bottle.', operator: 'Anna Andersson',
  website: 'https://labels.example/', privacyUrl: 'https://labels.example/privacy', contactEmail: 'help@labels.example', cost: 'Free',
  runsOn: 'server', rights: ['identity', 'bottles_add'], owner: { username: 'anna', email: 'anna@labels.example' }, builtIn: false,
  members: 12, lastUsedAt: null, usage: { checks: 1200, adds: 3, newWines: 1, drinks: 2, changes: 4 }, mostWinesInADay: 45, stopped: null, incomplete: false,
  version: 'a1b2c3', updatedAt: '2026-12-20T08:00:00.000Z', redirectUris: ['https://labels.example/callback'], check: NEVER,
  page: { about: 'It prints a label for each bottle you add.', texts: [], languages: ['en'], platforms: ['web'], isFree: true, getUrl: 'https://labels.example/', logoUrl: null, pictures: [] }, ...over,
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
  render(<MemoryRouter><AdminAddOns /></MemoryRouter>);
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

const WAITING = { ...NEVER, state: 'waiting', askedAt: '2026-12-20T08:00:00.000Z' };
const CHECKED = { ...NEVER, state: 'checked', isChecked: true, checkedAt: '2026-12-10T09:00:00.000Z' };
const bodyOf = (apiFetch, method, url) => JSON.parse(apiFetch.mock.calls.find(([u, o = {}]) => u === url && o.method === method)[1].body);

test('one that waits for the check is on top; a yes is for the version that was read', async () => {
  const YES = '/api/admin/add-ons/addon_2/check';
  const apiFetch = renderWith({
    [LIST]: () => answer(200, { addOns: [OURS, addOn(), addOn({ clientId: 'addon_2', name: 'Cork Counter', cost: '2 € a month', check: WAITING, page: { ...addOn().page, texts: [{ language: 'fr', purpose: 'Compte vos bouchons.', about: 'Chaque bouchon est compté.' }] } })] }),
    [`POST ${YES}`]: () => answer(200, { check: CHECKED, slug: 'cork-counter' }),
  });
  const cork = await row('Cork Counter');
  expect(screen.getAllByRole('row')[1]).toBe(cork);
  expect(within(cork).getByText('Waits for the check')).toBeInTheDocument();
  await press(cork, 'Look at it');
  const dialog = screen.getByRole('dialog', { name: 'Check this add-on' });
  // What everybody would see, and what only an admin has to look at.
  const free = 'Shown as "Free". Its builder says that it costs: 2 € a month';
  // Its words in every language, whatever the admin's own is.
  for (const text of ['It prints a label for each bottle you add.', 'French', 'Compte vos bouchons.', 'Chaque bouchon est compté.', 'https://labels.example/callback', 'help@labels.example', free]) {
    expect(within(dialog).getByText(text)).toBeInTheDocument();
  }
  expect(within(dialog).getByRole('button', { name: 'No, with this reason' })).toBeDisabled();
  await press(dialog, 'Yes, show it to everybody');
  expect(bodyOf(apiFetch, 'POST', YES)).toEqual({ version: 'a1b2c3' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('a no has a reason, and a refused yes stays on the screen with its words', async () => {
  const apiFetch = renderWith({
    [LIST]: () => answer(200, { addOns: [addOn({ check: WAITING })] }),
    'POST /api/admin/add-ons/addon_1/check': () => answer(409, { error: 'It changed.', code: 'addon_changed' }),
    'POST /api/admin/add-ons/addon_1/refuse': () => answer(200, { check: NEVER }),
  });
  await press(await row('Label printer'), 'Look at it');
  const dialog = screen.getByRole('dialog', { name: 'Check this add-on' });
  await press(dialog, 'Yes, show it to everybody');
  expect(within(dialog).getByRole('alert')).toBeInTheDocument();
  fireEvent.change(within(dialog).getByLabelText('For a no: the reason the builder reads'), { target: { value: ` ${REASON} ` } });
  await press(dialog, 'No, with this reason');
  expect(bodyOf(apiFetch, 'POST', '/api/admin/add-ons/addon_1/refuse')).toEqual({ reason: REASON });
});

test('the mark says since when, and is taken back only with a reason', async () => {
  const apiFetch = renderWith({
    [LIST]: () => answer(200, { addOns: [addOn({ check: CHECKED }), addOn({ clientId: 'addon_2', name: 'Cork Counter', check: { ...CHECKED, state: 'changed', isChecked: false } })] }),
    'DELETE /api/admin/add-ons/addon_1/check': () => answer(200, { check: NEVER }),
  });
  const printer = await row('Label printer');
  expect(within(printer).getByText(/^Works with Cellarion, checked .*2026$/)).toBeInTheDocument();
  expect(within(await row('Cork Counter')).getByText('Changed since the check, so it is not shown')).toBeInTheDocument();
  await press(printer, 'Take the mark back');
  const dialog = screen.getByRole('dialog', { name: 'Take the mark back' });
  expect(within(dialog).getByRole('button', { name: 'Take the mark back' })).toBeDisabled();
  fireEvent.change(within(dialog).getByLabelText('The reason they read'), { target: { value: REASON } });
  await press(dialog, 'Take the mark back');
  expect(bodyOf(apiFetch, 'DELETE', '/api/admin/add-ons/addon_1/check')).toEqual({ reason: REASON });
});

test('one that is coming soon is read, not tried, and is taken off the list with a reason', async () => {
  const COMING = { ...NEVER, state: 'coming', isShown: true, checkedAt: '2026-12-20T09:00:00.000Z' };
  const page = { ...addOn().page, comingSoon: true };
  const apiFetch = renderWith({
    [LIST]: () => answer(200, { addOns: [addOn({ page, check: COMING }), addOn({ clientId: 'addon_2', name: 'Cork Counter', page, check: WAITING })] }),
    'DELETE /api/admin/add-ons/addon_1/check': () => answer(200, { check: NEVER }),
  });
  const printer = await row('Label printer');
  expect(within(printer).getByText('Shown as coming soon')).toBeInTheDocument();
  expect(names(printer)).toEqual(['Take it off the list', 'Stop']);
  await press(await row('Cork Counter'), 'Look at it');
  expect(within(screen.getByRole('dialog', { name: 'Check this add-on' })).getByText(/^It is not out yet, so there is nothing you have to try/)).toBeInTheDocument();
  await press(screen.getByRole('dialog', { name: 'Check this add-on' }), 'Close');
  await press(await row('Label printer'), 'Take it off the list');
  const dialog = screen.getByRole('dialog', { name: 'Take this add-on off the list' });
  expect(within(dialog).getByRole('button', { name: 'Take it off the list' })).toBeDisabled();
  fireEvent.change(within(dialog).getByLabelText('The reason they read'), { target: { value: REASON } });
  await press(dialog, 'Take it off the list');
  expect(bodyOf(apiFetch, 'DELETE', '/api/admin/add-ons/addon_1/check')).toEqual({ reason: REASON });
});
