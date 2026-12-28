import { StrictMode } from 'react';
import { render, screen, within, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
// The app's own i18next and not a stand-in: what a builder wrote goes through
// its interpolation, and a change of language replaces t.
import i18n from '../i18n';
import en from '../locales/en/translation.json';
import ProtectedRoute from '../components/ProtectedRoute';
import ConnectAddOn from './ConnectAddOn';

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const words = en.addOns.consent;
const LINK_INVALID = en.errors.codes.addon_link_invalid;
const FAILED = en.oauthConsent.failed;
const CONSENT = 'GET /api/add-ons/consent';
const APPROVE = 'POST /api/mcp/oauth/approve';
const SERVER_ADDRESS = 'https://labels.example/callback?code=c1&state=s1';

const REQUEST = {
  client_id: 'addon_1',
  redirect_uri: 'https://labels.example/callback',
  code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  code_challenge_method: 'S256',
  scope: 'identity wishlist_add bottles_add',
  state: 's1',
  nonce: 'a word of the sign-in library',
  resource: 'https://cellarion.app/api',
};
const address = (over = {}) => `/add-ons/connect?${new URLSearchParams({ ...REQUEST, ...over })}`;
const without = (name) => {
  const params = new URLSearchParams(REQUEST);
  params.delete(name);
  return `/add-ons/connect?${params}`;
};
const consentOf = ({ addOn, ...over } = {}) => ({
  addOn: {
    name: 'Label printer', purpose: 'Prints a label for each new bottle.', operator: 'Anna Andersson',
    website: 'https://labels.example/about', privacyUrl: 'https://privacy.labels.example/text', cost: '3 EUR a month', checked: false, ...addOn,
  },
  version: '2026-12-01T10:00:00.000Z',
  rights: ['identity', 'wishlist_add', 'bottles_add'],
  needs: [],
  held: [],
  returnTo: { host: 'labels.example', thisDevice: false },
  blocked: null,
  ...over,
});

const answer = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const refusal = (status, code, fields) => answer(status, { error: `English for ${code}`, code, ...fields });
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

/** Where the browser is, and a button that goes to the address `next`. */
function Router({ next }) {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return <button type="button" data-testid="at" onClick={() => navigate(next)}>{pathname + search}</button>;
}
function LoginStandIn() {
  return <p data-testid="from">{useLocation().state?.from}</p>;
}
const page = ({ next } = {}) => (
  <HelmetProvider>
    <Router next={next} />
    <Routes>
      <Route path="/login" element={<LoginStandIn />} />
      <Route path="/add-ons/connect" element={<ProtectedRoute><ConnectAddOn /></ProtectedRoute>} />
    </Routes>
  </HelmetProvider>
);

// One handler for each "METHOD path" the page may call; anything else fails the test.
function renderAt(at, routes = {}, { user = { id: 'u1', username: 'anna', isDemo: false }, next, wrap = (ui) => ui } = {}) {
  const apiFetch = vi.fn(async (url, opts = {}) => {
    const name = `${opts.method || 'GET'} ${url.split('?')[0]}`;
    if (!routes[name]) throw new Error(`unexpected request: ${name}`);
    return routes[name](url, opts);
  });
  auth = { user, loading: false, apiFetch };
  const ui = () => wrap(<MemoryRouter initialEntries={[at]}>{page({ next })}</MemoryRouter>);
  const view = render(ui());
  return { ...view, apiFetch, renderAgain: () => view.rerender(ui()) };
}
const calls = (apiFetch, name) => apiFetch.mock.calls.filter(([url, opts = {}]) => `${opts.method || 'GET'} ${url.split('?')[0]}` === name);
const sent = (apiFetch) => calls(apiFetch, APPROVE).map(([, opts]) => JSON.parse(opts.body));

const open = async (consent, routes, options) => {
  const view = renderAt(address(), { [CONSENT]: () => answer(200, consent), ...routes }, options);
  await screen.findByRole('button', { name: 'Cancel' });
  return view;
};
const press = (name) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const box = (name) => screen.getByRole('checkbox', { name });
const boxes = () => Object.fromEntries(screen.getAllByRole('checkbox').map((input) => [
  input.getAttribute('aria-labelledby') ? document.getElementById(input.getAttribute('aria-labelledby')).textContent : input.closest('label').textContent.trim(),
  `${input.checked ? 'ticked' : 'open'}${input.disabled ? ', fixed' : ''}`,
]));
const IDENTITY = en.addOns.rights.identity.label;
const WISHLIST = en.addOns.rights.wishlist_add.label;
const BOTTLES = en.addOns.rights.bottles_add.label;

let realLocation;
beforeEach(() => {
  realLocation = Object.getOwnPropertyDescriptor(window, 'location');
  // `href` set or assign() called would throw nothing in jsdom, so both are watched.
  const watched = { origin: 'http://localhost', pathname: '/', search: '', replace: vi.fn(), assign: vi.fn(), setHref: vi.fn() };
  Object.defineProperty(watched, 'href', { get: () => 'http://localhost/', set: watched.setHref });
  Object.defineProperty(window, 'location', { configurable: true, value: watched });
});
afterEach(async () => {
  Object.defineProperty(window, 'location', realLocation);
  await act(async () => { await i18n.changeLanguage('en'); });
});
const leftFor = () => {
  expect(window.location.assign).not.toHaveBeenCalled();
  expect(window.location.setHref).not.toHaveBeenCalled();
  return window.location.replace.mock.calls;
};

test('a member who is not signed in goes to the login page with the whole address, a state of 1,000 characters included', () => {
  const at = address({ state: 'a+/='.repeat(250) });
  const { apiFetch } = renderAt(at, {}, { user: null });
  expect(screen.getByTestId('from').textContent).toBe(at);
  expect(new URLSearchParams(at.split('?')[1]).get('state')).toHaveLength(1000);
  expect(apiFetch).not.toHaveBeenCalled();
});

describe('what the member reads', () => {
  test('whose account it is, the warning, the builder\'s words in their frame, the rights, who is responsible, and where they are sent', async () => {
    const { apiFetch } = await open(consentOf());

    const main = screen.getByRole('main');
    expect(main).toHaveTextContent('Signed in as anna');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(words.title);
    expect(within(main).getByText(words.notChecked)).toHaveClass('alert-warning');

    const frame = screen.getByRole('region', { name: 'What its builder says' });
    const said = within(frame).getAllByRole('term').map((term) => [term.textContent, term.nextElementSibling.textContent]);
    expect(said).toEqual([
      ['Name', 'Label printer'],
      ['What it adds', 'Prints a label for each new bottle.'],
      ['Who runs it', 'Anna Andersson'],
      ['Website', 'labels.example'],
      ['Privacy policy', 'privacy.labels.example'],
      ['What it costs', '3 EUR a month'],
    ]);
    const links = within(frame).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['https://labels.example/about', 'https://privacy.labels.example/text']);
    for (const link of links) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }

    const rights = screen.getByRole('group', { name: 'What it may do' });
    expect(rights).toHaveAccessibleDescription(`${words.tick} ${words.nothingMore}`);
    expect(within(rights).getByText(en.addOns.rights.bottles_add.hint)).toBeInTheDocument();
    expect(box(BOTTLES)).toHaveAccessibleDescription(en.addOns.rights.bottles_add.hint);

    // The parts stand in this order.
    const order = [
      'Signed in as', words.title, words.notChecked, words.builderSays, 'What it may do', words.tick, words.selectAll, IDENTITY,
      words.responsible, words.payment, 'Afterwards you are sent to labels.example.', 'Cancel', 'Allow',
    ].map((text) => main.textContent.indexOf(text));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));

    // Asked once, with the values of the address.
    expect(calls(apiFetch, CONSENT)).toHaveLength(1);
    const asked = new URL(calls(apiFetch, CONSENT)[0][0], 'http://localhost').searchParams;
    expect(Object.fromEntries(asked)).toEqual({ client_id: REQUEST.client_id, redirect_uri: REQUEST.redirect_uri, scope: REQUEST.scope });
  });

  test('the tab says our words and not the add-on\'s, and search engines leave the page out', async () => {
    await open(consentOf());
    await waitFor(() => expect(document.title).toBe('Connect an add-on | Cellarion'));
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
  });

  test('what a builder writes stays text: tags, a sentence\'s own marks, quotes, keys, and 200 characters without a space', async () => {
    const nasty = (what) => `</1><1>${what}</1> <b>bold</b><br/> "quoted" 'too' $t(common.cancel) {{max}} &amp; ${'x'.repeat(200)}`;
    const addOn = { name: nasty('name'), purpose: nasty('purpose'), operator: nasty('operator'), cost: nasty('cost') };
    const { container } = await open(consentOf({ addOn }));

    const frame = screen.getByRole('region', { name: 'What its builder says' });
    const said = within(frame).getAllByRole('term').map((term) => term.nextElementSibling);
    expect([said[0], said[1], said[2], said[5]].map((dd) => dd.textContent)).toEqual([addOn.name, addOn.purpose, addOn.operator, addOn.cost]);
    for (const dd of said) expect(dd.querySelectorAll(':not(a)')).toHaveLength(0);

    expect(container.querySelector('br, b, script')).toBeNull();
    // Outside the frame the page is all ours.
    expect(screen.getByRole('main').textContent.split('"quoted"')).toHaveLength(5);
  });

  test('the sentence is in the member\'s own language when its builder wrote it in that', async () => {
    await open(consentOf({ addOn: { texts: [{ language: 'fr', purpose: 'Imprime une étiquette.' }, { language: 'sv', purpose: 'Skriver ut en etikett.' }] } }));
    expect(screen.getByText('Prints a label for each new bottle.')).toBeInTheDocument();
    await act(async () => { await i18n.changeLanguage('sv'); });
    expect(await screen.findByText('Skriver ut en etikett.')).toBeInTheDocument();
    expect(screen.queryByText('Prints a label for each new bottle.')).toBeNull();
  });

  test('our own app: who makes and runs it is said in place of the warning, and nothing of a payment that is not with us', async () => {
    await open(consentOf({ addOn: { name: 'Déjà Bu', operator: 'Cellarion', cost: 'Free', checked: true, builtIn: true } }));
    const said = screen.getByText(words.builtIn);
    expect(said).toHaveClass('alert-info');
    expect(said).toHaveTextContent('cellarion.app');
    // Its id is public, so any program can send a member here in its name.
    expect(said).toHaveTextContent(/Allow it only if you just pressed Connect in the app\.$/);
    for (const text of [words.notChecked, words.payment]) expect(screen.queryByText(text)).toBeNull();
    expect(screen.getByText(words.responsible)).toBeInTheDocument();
    expect(screen.getByText('Déjà Bu')).toBeInTheDocument();
  });

  test('one that Cellarion has checked gets no warning, and is not called ours', async () => {
    await open(consentOf({ addOn: { checked: true } }));
    expect(screen.queryByText(words.notChecked)).toBeNull();
    expect(screen.queryByText(words.builtIn)).toBeNull();
    expect(screen.getByText(words.payment)).toBeInTheDocument();
  });

  test('a program on the member\'s own device is said in words, and never as an address', async () => {
    await open(consentOf({ returnTo: { host: 'localhost:4321', thisDevice: true } }));
    expect(screen.getByText(words.sentToDevice)).toBeInTheDocument();
    expect(screen.getByRole('main')).not.toHaveTextContent('localhost');
  });
});

describe('the ticks', () => {
  test('at first only identity is ticked, and it cannot be unticked', async () => {
    const { apiFetch } = await open(consentOf(), { [APPROVE]: () => answer(200, { redirect: SERVER_ADDRESS }) });
    expect(boxes()).toEqual({ 'Select all': 'open', [IDENTITY]: 'ticked, fixed', [WISHLIST]: 'open', [BOTTLES]: 'open' });
    expect(screen.queryByText(words.before)).toBeNull();
    await press('Allow');
    expect(sent(apiFetch)[0].scopes).toEqual(['identity']);
  });

  test('connected before: the page says so and what the add-on may do already is ticked; unticked, it is left out of the answer', async () => {
    const { apiFetch } = await open(consentOf({ held: ['identity', 'bottles_add'] }), { [APPROVE]: () => answer(200, { redirect: SERVER_ADDRESS }) });
    expect(screen.getByText(`${words.before} ${words.untick}`)).toBeInTheDocument();
    expect(boxes()).toEqual({ 'Select all': 'open', [IDENTITY]: 'ticked, fixed', [WISHLIST]: 'open', [BOTTLES]: 'ticked' });
    fireEvent.click(box(BOTTLES));
    fireEvent.click(box(WISHLIST));
    await press('Allow');
    expect(sent(apiFetch)[0].scopes).toEqual(['identity', 'wishlist_add']);
  });

  test('a right it has already but did not ask for this time is shown, fixed, and not in the answer, which the server would refuse', async () => {
    const { apiFetch } = await open(
      consentOf({ rights: ['identity', 'wishlist_add'], held: ['identity', 'bottles_add'] }),
      { [APPROVE]: () => answer(200, { redirect: SERVER_ADDRESS }) },
    );
    expect(boxes()).toEqual({ [IDENTITY]: 'ticked, fixed', [WISHLIST]: 'open', [BOTTLES]: 'ticked, fixed' });
    // Nothing that is ticked can be unticked here, so the page does not say so.
    expect(screen.getByText(words.before)).toBeInTheDocument();
    await press('Allow');
    expect(sent(apiFetch)[0].scopes).toEqual(['identity']);
  });

  test('Select all ticks every right it has words for and unticks them again; one it does not know shows its bare name and is ticked by hand only', async () => {
    const { apiFetch } = await open(
      consentOf({ rights: ['identity', 'wishlist_add', 'bottles_add', 'a_later_right'] }),
      { [APPROVE]: () => answer(200, { redirect: SERVER_ADDRESS }) },
    );
    fireEvent.click(box('Select all'));
    expect(boxes()).toEqual({ 'Select all': 'ticked', [IDENTITY]: 'ticked, fixed', [WISHLIST]: 'ticked', [BOTTLES]: 'ticked', a_later_right: 'open' });

    fireEvent.click(box('a_later_right'));
    fireEvent.click(box('Select all'));
    expect(boxes()).toEqual({ 'Select all': 'open', [IDENTITY]: 'ticked, fixed', [WISHLIST]: 'open', [BOTTLES]: 'open', a_later_right: 'ticked' });
    await press('Allow');
    expect(sent(apiFetch)[0].scopes).toEqual(['identity', 'a_later_right']);
  });

  test('what the add-on requires stands first and is marked, and nothing of it is ticked until the member presses the button for it', async () => {
    const { apiFetch } = await open(consentOf({ needs: ['bottles_add'] }), { [APPROVE]: () => answer(200, { redirect: SERVER_ADDRESS }) });
    expect(boxes()).toEqual({ [words.selectAll]: 'open', [IDENTITY]: 'ticked, fixed', [BOTTLES]: 'open', [WISHLIST]: 'open' });
    expect(Object.keys(boxes())).toEqual([words.selectAll, IDENTITY, BOTTLES, WISHLIST]);
    expect(box(BOTTLES)).toHaveAccessibleDescription(`${words.needed} ${en.addOns.rights.bottles_add.hint}`);
    expect(box(WISHLIST)).toHaveAccessibleDescription(en.addOns.rights.wishlist_add.hint);
    expect(screen.getAllByText(words.needed)).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent(words.needsLeftOut);

    await press(words.tickNeeded);
    expect(boxes()).toEqual({ [words.selectAll]: 'open', [IDENTITY]: 'ticked, fixed', [BOTTLES]: 'ticked', [WISHLIST]: 'open' });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    await press(words.allow);
    expect(sent(apiFetch)[0].scopes).toEqual(['identity', 'bottles_add']);
  });

  test('the button for what is required keeps the other ticks, and a member may still allow less', async () => {
    const { apiFetch } = await open(consentOf({ needs: ['bottles_add'] }), { [APPROVE]: () => answer(200, { redirect: SERVER_ADDRESS }) });
    fireEvent.click(box(WISHLIST));
    await press(words.tickNeeded);
    expect(boxes()).toMatchObject({ [BOTTLES]: 'ticked', [WISHLIST]: 'ticked' });
    fireEvent.click(box(BOTTLES));
    expect(screen.getByRole('status')).toHaveTextContent(words.needsLeftOut);
    await press(words.allow);
    expect(sent(apiFetch)[0].scopes).toEqual(['identity', 'wishlist_add']);
  });

  test('the page says that there is nothing more to give, but not of an add-on that has more already than it asks for now', async () => {
    const first = await open(consentOf());
    expect(screen.getByText(`${words.tick} ${words.nothingMore}`)).toBeInTheDocument();
    first.unmount();
    await open(consentOf({ held: ['identity', 'wine_match'] }));
    expect(screen.getByText(words.tick)).toBeInTheDocument();
  });

  test('that something is required is called the builder\'s word unless Cellarion has checked the add-on; without it there is no such sentence and no button', async () => {
    const first = await open(consentOf({ needs: ['bottles_add'] }));
    expect(screen.getByText(words.needsSays)).toBeInTheDocument();
    expect(screen.queryByText(words.needs)).toBeNull();
    first.unmount();
    const second = await open(consentOf({ needs: ['bottles_add'], addOn: { checked: true, checkedAt: '2026-12-25T00:00:00.000Z' } }));
    expect(screen.getByText(words.needs)).toBeInTheDocument();
    expect(screen.queryByText(words.needsSays)).toBeNull();
    second.unmount();
    await open(consentOf());
    expect(screen.queryByRole('button', { name: words.tickNeeded })).toBeNull();
    expect(screen.queryByText(words.needed)).toBeNull();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  test('an add-on that asks for identity alone leaves nothing to tick', async () => {
    await open(consentOf({ rights: ['identity'] }));
    expect(boxes()).toEqual({ [IDENTITY]: 'ticked, fixed' });
    expect(screen.queryByText(words.tick)).toBeNull();
  });

  test('accepting a new privacy policy or changing the language reads nothing again and keeps the ticks', async () => {
    const { apiFetch, renderAgain } = await open(consentOf());
    fireEvent.click(box(WISHLIST));

    auth = { ...auth, user: { ...auth.user, requiresPolicyReconsent: false } };
    renderAgain();
    await act(async () => { await i18n.changeLanguage('sv'); });
    // Cancel has a Swedish word: once it is gone the page is in the new language.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull());

    expect(screen.getAllByRole('checkbox').filter((input) => input.checked && !input.disabled)).toHaveLength(1);
    expect(calls(apiFetch, CONSENT)).toHaveLength(1);
  });
});

describe('the answer', () => {
  test('Allow sends the request, the ticked rights and the version that was read, once, and goes to the address the server gives', async () => {
    const reply = deferred();
    const { apiFetch } = await open(consentOf(), { [APPROVE]: () => reply.promise });
    fireEvent.click(box(BOTTLES));
    await press('Allow');

    // While the server works nothing can be pressed or ticked.
    for (const control of [...screen.getAllByRole('checkbox'), screen.getByRole('button', { name: 'Cancel' }), screen.getByRole('button', { name: 'Working…' })]) {
      expect(control).toBeDisabled();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Working…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(leftFor()).toEqual([]);

    await act(async () => { reply.resolve(answer(200, { redirect: SERVER_ADDRESS })); });
    expect(leftFor()).toEqual([[SERVER_ADDRESS]]);
    // And not after it either, while the browser is on its way.
    fireEvent.click(screen.getByRole('button', { name: 'Working…' }));
    expect(sent(apiFetch)).toEqual([
      { ...REQUEST, approved: true, scopes: ['identity', 'bottles_add'], version: '2026-12-01T10:00:00.000Z' },
    ]);
  });

  test('whoever goes back before the answer has come is not taken to the add-on after all', async () => {
    const reply = deferred();
    const { unmount } = await open(consentOf(), { [APPROVE]: () => reply.promise });
    await press('Allow');
    unmount();
    await act(async () => { reply.resolve(answer(200, { redirect: SERVER_ADDRESS })); });
    expect(leftFor()).toEqual([]);
  });

  test('while a no is on its way the page does not say that it works on a yes', async () => {
    const reply = deferred();
    await open(consentOf(), { [APPROVE]: () => reply.promise });
    await press('Cancel');
    expect(screen.getByRole('button', { name: 'Allow' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  test('Cancel sends the request and a no, without rights or version, and goes to the address the server gives', async () => {
    const back = 'https://labels.example/callback?error=access_denied&state=s1';
    const { apiFetch } = await open(consentOf(), { [APPROVE]: () => answer(200, { redirect: back }) });
    fireEvent.click(box(BOTTLES));
    await press('Cancel');
    expect(sent(apiFetch)).toEqual([{ ...REQUEST, approved: false }]);
    expect(leftFor()).toEqual([[back]]);
  });

  test.each([
    ['a reason with a code is worded from it', () => refusal(409, 'addon_full', { max: 25 }), en.errors.codes.addon_full.replace('{{max}}', '25')],
    ['the add-on is gone', () => refusal(400, 'addon_link_invalid'), en.errors.codes.addon_link_invalid],
    ['an uncoded reason is for a developer and is not shown', () => answer(400, { error: 'invalid resource' }), FAILED],
    ['nor is the rate limit\'s', () => answer(429, { error: 'temporarily_unavailable', error_description: 'Too many OAuth requests' }), FAILED],
    ['an answer that is no JSON', () => ({ ...answer(502), json: async () => { throw new SyntaxError('<html>'); } }), FAILED],
    ['an answer without an address', () => answer(200, {}), FAILED],
    ['no answer at all', () => { throw new TypeError('Failed to fetch'); }, FAILED],
  ])('when Allow fails the page stays, with the reason above the buttons and the focus on it: %s', async (what, reply, reason) => {
    const { apiFetch } = await open(consentOf(), { [APPROVE]: reply });
    fireEvent.click(box(WISHLIST));
    await press('Allow');

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(reason);
    expect(alert.textContent).toBe(reason);
    expect(alert).toHaveFocus();
    expect(alert.nextElementSibling).toContainElement(screen.getByRole('button', { name: 'Allow' }));
    expect(leftFor()).toEqual([]);

    // The ticks are as they were, and both buttons work.
    expect(boxes()[WISHLIST]).toBe('ticked');
    await press('Allow');
    expect(sent(apiFetch)).toHaveLength(2);
    expect(screen.getByRole('alert')).toHaveFocus();
  });

  test('when the add-on changed meanwhile the page says so, reads it again, and the ticks start over', async () => {
    const answers = [
      consentOf(),
      consentOf({ addOn: { operator: 'Somebody Else' }, version: '2026-12-02T08:00:00.000Z', rights: ['identity', 'wishlist_add', 'bottles_add'], held: ['identity', 'bottles_add'] }),
    ];
    const replies = [refusal(409, 'addon_changed'), answer(200, { redirect: SERVER_ADDRESS })];
    const { apiFetch } = await open(null, { [CONSENT]: () => answer(200, answers.shift()), [APPROVE]: () => replies.shift() });
    fireEvent.click(box(WISHLIST));
    await press('Allow');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(en.errors.codes.addon_changed);
    expect(alert).toHaveFocus();
    // Above what has to be read again, not down at the buttons.
    expect(alert.nextElementSibling).toHaveTextContent(words.notChecked);
    expect(screen.getByRole('region', { name: 'What its builder says' })).toHaveTextContent('Somebody Else');
    expect(boxes()).toMatchObject({ [WISHLIST]: 'open', [BOTTLES]: 'ticked' });

    await press('Allow');
    expect(sent(apiFetch)[1]).toMatchObject({ scopes: ['identity', 'bottles_add'], version: '2026-12-02T08:00:00.000Z' });
    expect(leftFor()).toEqual([[SERVER_ADDRESS]]);
  });
});

describe('when there is nothing to allow', () => {
  const onlyTheLinkSentence = (word) => {
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(LINK_INVALID + (word || ''));
    expect(alert.querySelector('code')?.textContent).toBe(word);
    expect(screen.queryByRole('button', { name: /Cancel|Allow|Retry/ })).toBeNull();
  };

  test.each([
    ['client_id', without('client_id'), 'invalid_request'],
    ['redirect_uri', without('redirect_uri'), 'invalid_request'],
    ['code_challenge', without('code_challenge'), 'invalid_request'],
    ['code_challenge_method', without('code_challenge_method'), 'invalid_request'],
    ['everything', '/add-ons/connect', 'invalid_request'],
    ['a known add-on, as /authorize says', '/add-ons/connect?error=invalid_client', 'invalid_client'],
    ['one of its return addresses, as /authorize says', '/add-ons/connect?error=redirect_uri', 'redirect_uri'],
    ['a request that fits, as /authorize says', '/add-ons/connect?error=request_too_long', 'request_too_long'],
    ['a known add-on, whatever else the address holds', address({ error: 'invalid_client' }), 'invalid_client'],
    ['an error of ours: somebody\'s own text is not repeated', '/add-ons/connect?error=Call+this+number', undefined],
  ])('an address without %s says so in one sentence and asks the server nothing', (what, at, word) => {
    const { apiFetch } = renderAt(at);
    onlyTheLinkSentence(word);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  test.each([
    ['an add-on that is gone', () => refusal(404, 'addon_not_found'), 'addon_not_found'],
    ['a return address that is not its own', () => refusal(400, 'addon_link_invalid'), 'addon_link_invalid'],
    ['the feature switched off', () => answer(404, { error: 'Route not found' }), undefined],
  ])('%s is the same sentence', async (what, reply, word) => {
    renderAt(address(), { [CONSENT]: reply });
    await screen.findByRole('alert');
    onlyTheLinkSentence(word);
  });

  test('a demo account is told what to do, and the server is not asked', () => {
    const { apiFetch } = renderAt(address(), {}, { user: { id: 'd1', username: 'demo', isDemo: true } });
    expect(screen.getByText(words.demo)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  test.each([
    ['the add-on is full', { error: 'x', code: 'addon_full', max: 25 }],
    ['the member has as many as an account can have', { error: 'x', code: 'addon_connections_full', max: 20 }],
  ])('%s: the reason, nothing to tick, and Cancel, which works', async (what, blocked) => {
    const { apiFetch } = await open(consentOf({ blocked }), { [APPROVE]: () => answer(200, { redirect: SERVER_ADDRESS }) });
    expect(screen.getByText(en.errors.codes[blocked.code].replace('{{max}}', blocked.max))).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    await press('Cancel');
    expect(sent(apiFetch)).toEqual([{ ...REQUEST, approved: false }]);
    expect(leftFor()).toEqual([[SERVER_ADDRESS]]);
  });

  test.each([
    ['no connection', () => { throw new TypeError('Failed to fetch'); }, en.errors.network],
    ['a server that restarts', () => answer(503, null), en.errors.serverUnavailable],
    ['a refusal in a developer\'s words', () => answer(403, { error: 'Forbidden: scope' }), en.errors.generic],
  ])('a read that failed can be tried again: %s', async (what, reply, reason) => {
    const replies = [reply, () => answer(200, consentOf())];
    renderAt(address(), { [CONSENT]: () => replies.shift()() });
    expect(screen.getByText(en.common.loading)).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(reason);
    await press('Retry');
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('an older answer', () => {
  test('is dropped when the address changed meanwhile, and no tick carries over', async () => {
    const replies = { addon_1: deferred(), addon_2: deferred() };
    renderAt(address(), { [CONSENT]: (url) => replies[new URLSearchParams(url.split('?')[1]).get('client_id')].promise }, { next: address({ client_id: 'addon_2' }) });
    fireEvent.click(screen.getByTestId('at'));

    await act(async () => { replies.addon_2.resolve(answer(200, consentOf({ addOn: { name: 'The second' } }))); });
    await act(async () => { replies.addon_1.resolve(answer(200, consentOf({ addOn: { name: 'The first' }, held: ['identity', 'wishlist_add'] }))); });
    const frame = screen.getByRole('region', { name: 'What its builder says' });
    expect(frame).toHaveTextContent('The second');
    expect(frame).not.toHaveTextContent('The first');
    expect(boxes()[WISHLIST]).toBe('open');
  });

  test('what was read and ticked for one request cannot be allowed for the next', async () => {
    const second = deferred();
    const replies = [answer(200, consentOf()), second.promise];
    await open(null, { [CONSENT]: () => replies.shift() }, { next: address({ state: 's2' }) });
    fireEvent.click(box(WISHLIST));
    fireEvent.click(screen.getByTestId('at'));
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    await act(async () => { second.resolve(answer(200, consentOf())); });
    expect(boxes()[WISHLIST]).toBe('open');
  });

  test('is dropped when the page reads twice, as React\'s strict mode makes it', async () => {
    const replies = [deferred(), deferred()];
    const waiting = [...replies];
    renderAt(address(), { [CONSENT]: () => waiting.shift().promise }, { wrap: (ui) => <StrictMode>{ui}</StrictMode> });
    await act(async () => { replies[1].resolve(answer(200, consentOf())); });
    fireEvent.click(box(WISHLIST));
    await act(async () => { replies[0].resolve(answer(200, consentOf())); });
    expect(boxes()[WISHLIST]).toBe('ticked');
  });
});
