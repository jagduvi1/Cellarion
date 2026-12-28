import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, screen, within, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Add-ons → Build your own. Registering, editing, a new secret and removing
// each ask for the password in a dialog that stays open with the reason when the
// server refuses. The secret is shown once.

vi.mock('react-i18next', async () => {
  // The words come from the English file and not from the inline fallbacks, so a
  // key that is missing there fails the test that reads it. One `t` for every
  // render, as i18next gives: the card reads its list again when `t` changes.
  const { default: en } = await import('../locales/en/translation.json');
  const t = (key, a, b) => {
    const opts = (a && typeof a === 'object' ? a : b) || {};
    const text = key.split('.').reduce((node, part) => node?.[part], en) ?? opts.defaultValue ?? key;
    return text.replace(/\{\{(\w+)\}\}/g, (m, name) => opts.replace?.[name] ?? opts[name] ?? m);
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('./SetPasswordNotice', () => ({ default: () => <div data-testid="set-password-notice" /> }));

const { __setFeatureFlagsForTest } = await import('../utils/featureFlags');
const BuildAddOnSection = (await import('./BuildAddOnSection')).default;

const CLIENT_ID = `addon_${'0a'.repeat(24)}`;
const SECRET = 'secret-shown-once';
const answer = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const addOn = (over = {}) => ({
  id: 'a1', clientId: CLIENT_ID, name: 'Label printer', purpose: 'Prints a label for each new bottle.',
  operator: 'Anna Andersson', website: 'https://labels.example/', privacyUrl: 'https://labels.example/privacy',
  contactEmail: 'anna@labels.example', cost: 'Free', runsOn: 'server', rights: ['identity', 'bottles_add'], needs: [],
  redirectUris: ['https://labels.example/callback', 'http://localhost:8080/callback'],
  rulesVersion: '2026-12', rulesAcceptedAt: '2026-01-10T09:00:00.000Z',
  createdAt: '2026-01-10T09:00:00.000Z', updatedAt: '2026-01-10T09:00:00.000Z', incomplete: false,
  members: { taken: 3, max: 25 }, check: { state: 'none', isChecked: false, checkedAt: null, refused: null }, slug: null, ...over,
});
const listOf = (...addOns) => answer(200, { addOns, max: 5, rules: { version: '2026-12' } });
const wrongPassword = () => answer(403, { error: 'Password is incorrect', code: 'password_incorrect' });
const WRONG_PASSWORD = 'That password is not right. Check it and try again.';

beforeEach(() => __setFeatureFlagsForTest([{ key: 'addOns', state: 'everyone' }]));

// One handler for each "METHOD url" the card may call; anything else fails the test.
function renderWith(routes, { user = { id: 'u1', hasPassword: true } } = {}) {
  const apiFetch = vi.fn(async (url, opts = {}) => {
    const handler = routes[`${opts.method || 'GET'} ${url}`];
    if (!handler) throw new Error(`unexpected request: ${opts.method || 'GET'} ${url}`);
    return handler(opts);
  });
  auth = { user, apiFetch };
  return { apiFetch, ...render(<MemoryRouter><BuildAddOnSection /></MemoryRouter>) };
}
const calls = (apiFetch, start) => apiFetch.mock.calls.filter(([url, opts = {}]) => `${opts.method || 'GET'} ${url}`.startsWith(start));
const bodyOf = (apiFetch, start) => JSON.parse(calls(apiFetch, start)[0][1].body);
const row = async (name) => (await screen.findByText(name)).closest('li');
const button = (where, name) => within(where).getByRole('button', { name });
const fill = (dialog, label, value) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
const PASSWORD = 'Confirm with your password';

async function openRegister(routes, options) {
  const view = renderWith({ 'GET /api/add-ons': () => listOf(), ...routes }, options);
  await screen.findByText('You have no add-ons yet.');
  fireEvent.click(screen.getByRole('button', { name: 'Register add-on' }));
  return { ...view, dialog: screen.getByRole('dialog', { name: 'Register add-on' }) };
}
// `where` is the label of one of the two "Where it runs" choices.
function fillForm(dialog, where = 'On a server') {
  fill(dialog, 'Name', ' Label printer ');
  fill(dialog, 'What it adds', 'Prints a label\nfor each new bottle.');
  fill(dialog, 'Who runs it', 'Anna Andersson');
  fill(dialog, 'Website', 'https://labels.example/');
  fill(dialog, 'Privacy policy', 'https://labels.example/privacy');
  fill(dialog, 'Contact email', 'anna@labels.example');
  fill(dialog, 'What it costs', 'Free');
  fireEvent.click(within(dialog).getByRole('radio', { name: where }));
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /add bottles to the one you choose/ }));
  fill(dialog, 'Return addresses', 'https://labels.example/callback\n\n  http://localhost:8080/callback  \n');
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'I accept the add-on rules' }));
  fill(dialog, PASSWORD, 'pw');
}

// jsdom has no layout, so the dialog would find nothing on screen to move between.
const pressTab = (shiftKey) => {
  const layout = vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue(document.body);
  fireEvent.keyDown(document.activeElement, { key: 'Tab', shiftKey });
  layout.mockRestore();
};

describe('the gate', () => {
  test.each([
    ['off', []],
    ['in early access, for a member who did not turn that on', [{ key: 'addOns', state: 'beta' }]],
  ])('while the feature is %s, nothing is shown and nothing is fetched', async (_, flags) => {
    __setFeatureFlagsForTest(flags);
    const { apiFetch, container } = renderWith({});
    await act(async () => {});
    expect(container).toBeEmptyDOMElement();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

test('the card leads to the chapter for builders, in a tab beside the form', async () => {
  renderWith({ 'GET /api/add-ons': () => listOf() });
  await screen.findByText('You have no add-ons yet.');
  const link = screen.getByRole('link', { name: 'Read how to build an add-on' });
  expect(link).toHaveAttribute('target', '_blank');
  const [page, anchor] = link.getAttribute('href').split('#section/');
  expect(page).toBe('/developers');
  // The viewer names a section after its heading, with a - for each space.
  const guide = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../backend/src/openapi/guide.js'), 'utf8');
  expect(guide.match(/^## .+$/gm).map((heading) => heading.slice(3).replaceAll(' ', '-'))).toContain(anchor);
});

describe('the list', () => {
  test('a member without add-ons is told so, and can register one', async () => {
    renderWith({ 'GET /api/add-ons': () => listOf() });
    expect(screen.getByRole('button', { name: 'Register add-on' })).toBeDisabled(); // the list is not here yet
    expect(await screen.findByText('You have no add-ons yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Register add-on' })).toBeEnabled();
  });

  test('each add-on shows what it adds, its rights in words and its id; only one on a server can get a new secret', async () => {
    renderWith({ 'GET /api/add-ons': () => listOf(addOn(), addOn({ id: 'a2', name: 'Phone app', runsOn: 'device', rights: ['identity'] })) });

    const server = await row('Label printer');
    expect(server).toHaveTextContent('Prints a label for each new bottle.');
    expect(server).toHaveTextContent('What it may doSee your user name, language, currency and rating scale · See the names of your cellars, also shared ones you may change, and add bottles to the one you choose');
    expect(server).toHaveTextContent(`Client id${CLIENT_ID}`);
    expect(within(server).getAllByRole('button').map((b) => b.textContent)).toEqual(['Copy', 'Edit', 'New secret', 'Remove']);

    const device = await row('Phone app');
    expect(device).not.toHaveTextContent('add bottles');
    expect(within(device).getAllByRole('button').map((b) => b.textContent)).toEqual(['Copy', 'Edit', 'Remove']);
  });

  test('the id can be copied', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderWith({ 'GET /api/add-ons': () => listOf(addOn()) });
    const copy = button(await row('Label printer'), 'Copy Client id');
    fireEvent.click(copy);
    await waitFor(() => expect(copy).toHaveTextContent('Copied!'));
    expect(writeText).toHaveBeenCalledWith(CLIENT_ID);
  });

  test('one that was not removed completely says so and can only be removed', async () => {
    renderWith({ 'GET /api/add-ons': () => listOf(addOn({ incomplete: true, runsOn: null, rights: ['identity'], redirectUris: [] })) });
    const half = await row('Label printer');
    expect(half).toHaveTextContent('This add-on was not removed completely. Remove it again.');
    expect(half).not.toHaveTextContent(CLIENT_ID);
    expect(within(half).getAllByRole('button').map((b) => b.textContent)).toEqual(['Remove']);
  });

  test('at the limit, registering is off and the card says why', async () => {
    renderWith({ 'GET /api/add-ons': () => answer(200, { addOns: [addOn(), addOn({ id: 'a2', name: 'Phone app' })], max: 2, rules: { version: '2026-12' } }) });
    await row('Label printer');
    expect(screen.getByRole('button', { name: 'Register add-on' })).toBeDisabled();
    expect(screen.getByText('An account can have 2 add-ons. Remove one to add another.')).toBeInTheDocument();
  });

  test('a list that cannot be read says so, does not claim there are no add-ons, and can be read again', async () => {
    let list = answer(503, { error: 'Starting up' });
    renderWith({ 'GET /api/add-ons': () => list });
    expect(await screen.findByText('Cellarion could not answer just now. Try again in a moment.')).toBeInTheDocument();
    expect(screen.queryByText('You have no add-ons yet.')).toBeNull();

    list = listOf(addOn());
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await row('Label printer');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Register add-on' })).toBeEnabled();
  });

  test('an answer that arrives after a newer one is dropped', async () => {
    let releaseOld;
    const old = new Promise((resolve) => { releaseOld = resolve; });
    const { rerender } = renderWith({ 'GET /api/add-ons': () => old });
    // Signing in again gives a new apiFetch, and the card reads its list again.
    auth = { ...auth, apiFetch: vi.fn(async () => listOf(addOn({ name: 'The newer list' }))) };
    rerender(<MemoryRouter><BuildAddOnSection /></MemoryRouter>);
    await row('The newer list');

    await act(async () => { releaseOld(listOf(addOn({ name: 'The older list' }))); await old; });
    expect(screen.getByText('The newer list')).toBeInTheDocument();
    expect(screen.queryByText('The older list')).toBeNull();
  });
});

describe('registering', () => {
  test('one for a server: sends the form, shows id and secret once, and only Done closes', async () => {
    let listed = [];
    const { apiFetch, dialog } = await openRegister({
      'GET /api/add-ons': () => listOf(...listed),
      'POST /api/add-ons': () => { listed = [addOn()]; return answer(201, { addOn: addOn(), clientSecret: SECRET }); },
    });
    fillForm(dialog);
    fireEvent.click(button(dialog, 'Register add-on'));

    expect(await within(dialog).findByText(SECRET)).toBeInTheDocument();
    expect(within(dialog).getByText(CLIENT_ID)).toBeInTheDocument();
    expect(dialog).toHaveTextContent('Copy the secret now. It is not shown again.');
    expect(bodyOf(apiFetch, 'POST /api/add-ons')).toEqual({
      name: 'Label printer', purpose: 'Prints a label for each new bottle.', operator: 'Anna Andersson',
      website: 'https://labels.example/', privacyUrl: 'https://labels.example/privacy', contactEmail: 'anna@labels.example',
      cost: 'Free', runsOn: 'server', rights: ['identity', 'bottles_add'], needs: ['bottles_add'],
      redirectUris: ['https://labels.example/callback', 'http://localhost:8080/callback'],
      acceptRules: true, password: 'pw',
    });
    await row('Label printer'); // the list was read again

    // Escape, a click beside the box and the corner button all leave the secret on screen.
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(dialog.parentElement);
    expect(within(dialog).queryByRole('button', { name: 'Close' })).toBeNull();
    expect(within(dialog).getByText(SECRET)).toBeInTheDocument();

    fireEvent.click(button(dialog, 'Done'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(SECRET)).toBeNull();
  });

  test('the form is empty the next time, and the secret is gone', async () => {
    const { dialog } = await openRegister({ 'POST /api/add-ons': () => answer(201, { addOn: addOn(), clientSecret: SECRET }) });
    fillForm(dialog);
    fireEvent.click(button(dialog, 'Register add-on'));
    await within(dialog).findByText(SECRET);
    fireEvent.click(button(dialog, 'Done'));

    fireEvent.click(screen.getByRole('button', { name: 'Register add-on' }));
    const next = screen.getByRole('dialog');
    expect(within(next).queryByText(SECRET)).toBeNull();
    for (const field of within(next).getAllByRole('textbox')) expect(field).toHaveValue('');
    expect(within(next).getByLabelText(PASSWORD)).toHaveValue('');
    expect(within(next).getAllByRole('radio').filter((r) => r.checked)).toEqual([]);
    expect(within(next).getAllByRole('checkbox', { checked: true }).map((c) => c.disabled)).toEqual([true]); // identity alone
  });

  test('one for a phone or desktop app gets an id and no word about a secret', async () => {
    const { apiFetch, dialog } = await openRegister({ 'POST /api/add-ons': () => answer(201, { addOn: addOn({ runsOn: 'device' }) }) });
    fillForm(dialog, 'In a phone or desktop app, with no server of its own');
    fireEvent.click(button(dialog, 'Register add-on'));

    expect(await within(dialog).findByText(CLIENT_ID)).toBeInTheDocument();
    expect(dialog).toHaveTextContent('Your add-on is registered.');
    expect(dialog).not.toHaveTextContent(/secret/i);
    expect(bodyOf(apiFetch, 'POST /api/add-ons').runsOn).toBe('device');
  });

  test('id and secret each have their own Copy button', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { dialog } = await openRegister({ 'POST /api/add-ons': () => answer(201, { addOn: addOn(), clientSecret: SECRET }) });
    fillForm(dialog);
    fireEvent.click(button(dialog, 'Register add-on'));
    await within(dialog).findByText(SECRET);

    fireEvent.click(button(dialog, 'Copy Client secret'));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(SECRET));
    fireEvent.click(button(dialog, 'Copy Client id'));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(CLIENT_ID));
  });

  test('closed by accident, the form is kept but the password is not', async () => {
    const { dialog } = await openRegister({});
    fillForm(dialog);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Register add-on' }));
    const again = screen.getByRole('dialog');
    expect(within(again).getByLabelText('Who runs it')).toHaveValue('Anna Andersson');
    expect(within(again).getByLabelText('Return addresses')).toHaveValue('https://labels.example/callback\n\n  http://localhost:8080/callback  \n');
    expect(within(again).getByRole('radio', { name: 'On a server' })).toBeChecked();
    expect(within(again).getByLabelText(PASSWORD)).toHaveValue('');
  });

  test('says who sees what, shows the rules with their version, and never fills in the account\'s address', async () => {
    const { dialog } = await openRegister({}, { user: { id: 'u1', hasPassword: true, email: 'anna@account.example' } });
    expect(dialog).toHaveTextContent('Members can see what you fill in here, except the contact email.');
    expect(within(dialog).getByRole('heading', { name: 'Add-on rules' }).parentElement).toHaveAttribute('lang', 'en');
    expect(dialog).toHaveTextContent('Version 2026-12');
    expect(within(dialog).getByLabelText('Contact email')).toHaveValue('');
    expect(within(dialog).getByLabelText('Contact email')).toHaveAttribute('autocomplete', 'off');
    // A browser fills the account's address into the text field before the
    // password, unless one there is marked as the user name.
    const userName = within(dialog).getByLabelText(PASSWORD).closest('.form-group').previousElementSibling;
    expect(userName).toHaveAttribute('autocomplete', 'username');
    expect(userName).toHaveValue('anna@account.example');
    expect(userName).not.toBeVisible();
  });

  // Closed or sent twice while it waits, the secret would be lost.
  test('while the server works the dialog cannot be closed or sent again, and then shows the secret with the focus on it', async () => {
    let release;
    const { apiFetch, dialog } = await openRegister({ 'POST /api/add-ons': () => new Promise((resolve) => { release = resolve; }) });
    fillForm(dialog);
    fireEvent.click(button(dialog, 'Register add-on'));

    expect(await within(dialog).findByRole('button', { name: 'Registering…' })).toBeDisabled();
    expect(button(dialog, 'Cancel')).toBeDisabled();
    expect(within(dialog).queryByRole('button', { name: 'Close' })).toBeNull();
    fireEvent.click(button(dialog, 'Registering…'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBe(dialog);

    await act(async () => { release(answer(201, { addOn: addOn(), clientSecret: SECRET })); });
    expect(within(dialog).getByText(SECRET)).toBeInTheDocument();
    expect(calls(apiFetch, 'POST /api/add-ons')).toHaveLength(1);
    // On the secret and not on the box around it.
    expect(document.activeElement).not.toBe(dialog);
    expect(document.activeElement).toContainElement(within(dialog).getByText(SECRET));
    pressTab(true);
    expect(button(dialog, 'Done')).toHaveFocus();
  });

  test('when the answer is lost the list is read again, because the add-on may be registered', async () => {
    let listed = [];
    const { dialog } = await openRegister({
      'GET /api/add-ons': () => listOf(...listed),
      'POST /api/add-ons': () => { listed = [addOn()]; throw new TypeError('Failed to fetch'); },
    });
    fillForm(dialog);
    fireEvent.click(button(dialog, 'Register add-on'));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Cellarion could not be reached.');
    expect(await row('Label printer')).toHaveTextContent(CLIENT_ID);
  });

  test('a name that is taken is said in the dialog, and the list is read again', async () => {
    const { apiFetch, dialog } = await openRegister({
      'POST /api/add-ons': () => answer(409, { error: 'Another add-on already has this name, or one that looks the same.', code: 'addon_name_taken' }),
    });
    fillForm(dialog);
    fireEvent.click(button(dialog, 'Register add-on'));
    expect(await within(dialog).findByText('Another add-on already has this name, or one that looks the same.')).toBeInTheDocument();
    await waitFor(() => expect(calls(apiFetch, 'GET /api/add-ons')).toHaveLength(2));
    expect(within(dialog).getByLabelText('Name')).toHaveValue(' Label printer ');
  });

  test('a refused field is named by its label on the form', async () => {
    const { dialog } = await openRegister({
      'POST /api/add-ons': () => answer(400, { error: 'A field is empty, too short, too long, or has a hidden character (some emoji have one): purpose', code: 'addon_field_invalid', field: 'purpose' }),
    });
    fillForm(dialog);
    fireEvent.click(button(dialog, 'Register add-on'));
    expect(await within(dialog).findByText('A field is empty, too short, too long, or has a hidden character (some emoji have one): What it adds')).toBeInTheDocument();
  });
});

describe('editing', () => {
  test('starts from the add-on, without where it runs or the rules, and sends every field', async () => {
    let listed = addOn();
    const { apiFetch } = renderWith({
      'GET /api/add-ons': () => listOf(listed),
      'PATCH /api/add-ons/a1': () => { listed = addOn({ name: 'Label maker', rights: ['identity', 'wine_match'] }); return answer(200, { addOn: listed }); },
    });
    fireEvent.click(button(await row('Label printer'), 'Edit'));
    const dialog = screen.getByRole('dialog', { name: 'Edit add-on' });
    expect(within(dialog).queryByRole('radio')).toBeNull();
    expect(within(dialog).queryByRole('checkbox', { name: 'I accept the add-on rules' })).toBeNull();
    expect(within(dialog).getByLabelText('Return addresses')).toHaveValue('https://labels.example/callback\nhttp://localhost:8080/callback');
    // Who the member is comes with every add-on.
    expect(within(dialog).getByRole('checkbox', { name: /See your user name/ })).toBeDisabled();

    fill(dialog, 'Name', 'Label maker');
    // Each right it has can be made optional, and that goes with the right.
    const optional = () => within(dialog).queryAllByRole('checkbox', { name: 'Optional: a member can leave this out' });
    expect(optional()).toHaveLength(1);
    expect(optional()[0]).toHaveAccessibleDescription(/^bottles_add · /);
    expect(optional()[0]).toBeChecked();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /add bottles to the one you choose/ }));
    expect(optional()).toEqual([]);
    // The name the builder's code has to write stands beside the words a member reads.
    expect(within(dialog).getByRole('checkbox', { name: /Ask about wines, one or a whole list/ })).toHaveAccessibleDescription(/^wine_match · /);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Ask about wines, one or a whole list/ }));
    // A right that is ticked now cannot be left out, unless the builder says so.
    expect(optional()[0]).not.toBeChecked();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Add wines to your wishlist/ }));
    fireEvent.click(optional()[0]);
    fill(dialog, PASSWORD, 'pw');
    fireEvent.click(button(dialog, 'Save'));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await row('Label maker');
    expect(bodyOf(apiFetch, 'PATCH /api/add-ons/a1')).toEqual({
      name: 'Label maker', purpose: 'Prints a label for each new bottle.', operator: 'Anna Andersson',
      website: 'https://labels.example/', privacyUrl: 'https://labels.example/privacy', contactEmail: 'anna@labels.example',
      cost: 'Free', rights: ['identity', 'wine_match', 'wishlist_add'], needs: ['wine_match'],
      redirectUris: ['https://labels.example/callback', 'http://localhost:8080/callback'], password: 'pw',
    });
  });
});

test('a new secret is shown once, after the password', async () => {
  const { apiFetch } = renderWith({
    'GET /api/add-ons': () => listOf(addOn()),
    'POST /api/add-ons/a1/secret': () => answer(200, { addOn: addOn(), clientSecret: SECRET }),
  });
  fireEvent.click(button(await row('Label printer'), 'New secret'));
  const dialog = screen.getByRole('dialog', { name: 'New secret' });
  expect(dialog).toHaveTextContent('Make a new secret for "Label printer"? The old one stops working at once');
  fill(dialog, PASSWORD, 'pw');
  fireEvent.click(button(dialog, 'New secret'));

  expect(await within(dialog).findByText(SECRET)).toBeInTheDocument();
  expect(bodyOf(apiFetch, 'POST /api/add-ons/a1/secret')).toEqual({ password: 'pw' });
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(within(dialog).getByText(SECRET)).toBeInTheDocument();
  fireEvent.click(button(dialog, 'Done'));
  expect(screen.queryByText(SECRET)).toBeNull();
});

test('removing says who loses the connection, asks for the password, and reads the list again', async () => {
  let listed = [addOn()];
  const { apiFetch } = renderWith({
    'GET /api/add-ons': () => listOf(...listed),
    'DELETE /api/add-ons/a1': () => { listed = []; return answer(200, { message: 'Add-on removed' }); },
  });
  fireEvent.click(button(await row('Label printer'), 'Remove'));
  const dialog = screen.getByRole('dialog', { name: 'Remove add-on' });
  expect(dialog).toHaveTextContent('Remove "Label printer"? Everyone who connected it loses the connection at once. This cannot be undone.');
  fireEvent.click(button(dialog, 'Remove'));
  expect(calls(apiFetch, 'DELETE')).toHaveLength(0); // no password, no request

  fill(dialog, PASSWORD, 'pw');
  fireEvent.click(button(dialog, 'Remove'));
  expect(await screen.findByText('You have no add-ons yet.')).toBeInTheDocument();
  expect(bodyOf(apiFetch, 'DELETE /api/add-ons/a1')).toEqual({ password: 'pw' });
});

test('one that was removed in another tab leaves the card as well', async () => {
  let listed = [addOn()];
  renderWith({
    'GET /api/add-ons': () => listOf(...listed),
    'DELETE /api/add-ons/a1': () => { listed = []; return answer(404, { error: 'Add-on not found', code: 'addon_not_found' }); },
  });
  fireEvent.click(button(await row('Label printer'), 'Remove'));
  const dialog = screen.getByRole('dialog');
  fill(dialog, PASSWORD, 'pw');
  fireEvent.click(button(dialog, 'Remove'));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Add-on not found');
  expect(await screen.findByText('You have no add-ons yet.')).toBeInTheDocument();
});

test('one that Cellarion has stopped says why, and can still be edited', async () => {
  renderWith({ 'GET /api/add-ons': () => listOf(addOn({ stopped: { at: '2026-12-20T09:00:00.000Z', reason: 'It sells what it reads.' } })) });
  const listed = await row('Label printer');
  expect(within(listed).getByRole('note')).toHaveTextContent('Cellarion has stopped this add-on. The reason: It sells what it reads. Put it right, and write to us on the support page.');
  expect(button(listed, 'Edit')).toBeEnabled();
});

describe('a refusal is shown inside the dialog, which stays open', () => {
  const cases = [
    ['registering', null, 'Register add-on', 'POST /api/add-ons'],
    ['editing', 'Edit', 'Save', 'PATCH /api/add-ons/a1'],
    ['a new secret', 'New secret', 'New secret', 'POST /api/add-ons/a1/secret'],
    ['removing', 'Remove', 'Remove', 'DELETE /api/add-ons/a1'],
  ];

  test.each(cases)('%s', async (_, opener, submit, route) => {
    renderWith({ 'GET /api/add-ons': () => listOf(addOn()), [route]: wrongPassword });
    const listed = await row('Label printer');
    fireEvent.click(opener ? button(listed, opener) : screen.getByRole('button', { name: 'Register add-on' }));
    const dialog = screen.getByRole('dialog');
    if (!opener) fillForm(dialog);
    fill(dialog, PASSWORD, 'wrong');
    fireEvent.click(button(dialog, submit));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(WRONG_PASSWORD);
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveFocus());
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(button(dialog, submit)).toBeEnabled();
    expect(screen.getAllByText(WRONG_PASSWORD)).toHaveLength(1); // not on the card as well
  });

  test.each(cases)('%s, for an account without a password: the offer to set one, and nothing to fill in', async (_, opener) => {
    renderWith({ 'GET /api/add-ons': () => listOf(addOn()) }, { user: { id: 'u1', hasPassword: false } });
    const listed = await row('Label printer');
    fireEvent.click(opener ? button(listed, opener) : screen.getByRole('button', { name: 'Register add-on' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByTestId('set-password-notice')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(PASSWORD)).toBeNull();
    fireEvent.click(button(dialog, 'Cancel'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('no answer at all is said there too', async () => {
    renderWith({
      'GET /api/add-ons': () => listOf(addOn()),
      'DELETE /api/add-ons/a1': () => { throw new TypeError('Failed to fetch'); },
    });
    fireEvent.click(button(await row('Label printer'), 'Remove'));
    const dialog = screen.getByRole('dialog');
    fill(dialog, PASSWORD, 'pw');
    fireEvent.click(button(dialog, 'Remove'));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Cellarion could not be reached.');
  });
});
