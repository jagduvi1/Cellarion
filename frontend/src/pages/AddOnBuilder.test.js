import { cleanup, render, screen, within, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// /add-ons/build/:id: a builder makes the page of their add-on and asks Cellarion to
// check it. They have to know at every moment what everybody sees and what waits.

vi.mock('react-i18next', async () => {
  const { default: words } = await import('../locales/en/translation.json');
  const t = (key, a, b) => {
    const opts = (a && typeof a === 'object' ? a : b) || {};
    const text = key.split('.').reduce((node, part) => node?.[part], words) ?? key;
    return text.replace(/\{\{(\w+)\}\}/g, (m, name) => opts.replace?.[name] ?? opts[name] ?? m);
  };
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
const AddOnBuilder = (await import('./AddOnBuilder')).default;

const answer = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const EMPTY = { about: '', texts: [], languages: [], platforms: [], isFree: false, comingSoon: false, getUrl: '', logoUrl: null, pictures: [] };
const ABOUT = 'Out for dinner with forty wines on the list? It puts yours on top.';
const FULL = {
  about: ABOUT, texts: [], languages: ['en'], platforms: ['android'], isFree: true, comingSoon: false, getUrl: 'https://menu.example/get', logoUrl: '/api/uploads/add-ons/l.webp',
  pictures: ['a', 'b'].map((name) => ({ name: `${name}.webp`, url: `/api/uploads/add-ons/${name}.webp` })),
};
const NEVER = { state: 'none', isShown: false, isChecked: false, askedAt: null, checkedAt: null, refused: null };
const addOn = (over = {}) => ({
  id: 'a1', clientId: 'addon_1', name: 'Menu Match', purpose: 'See which wines fit you.', operator: 'Example Studio', cost: '3 € a month',
  website: 'https://menu.example/', privacyUrl: 'https://menu.example/privacy', rights: ['identity', 'wine_match'], incomplete: false, stopped: null,
  members: { taken: 12, max: 25 }, page: EMPTY, check: NEVER, slug: null, ...over,
});

/** The server: the add-on as it is now, and what each call does to it. */
function show(first, calls = {}) {
  let now = first;
  const apiFetch = vi.fn(async (url, { method = 'GET', body } = {}) => {
    if (method === 'GET') return answer(200, { addOns: [now], max: 5, rules: {} });
    const call = calls[`${method} ${url.replace('/api/add-ons/a1', '')}`];
    if (!call) throw new Error(`unexpected request: ${method} ${url}`);
    const change = call(typeof body === 'string' ? JSON.parse(body) : body);
    if (change.status) return change;
    now = { ...now, ...change };
    const { members, ...told } = now;
    return answer(200, { addOn: told });
  });
  auth = { user: { id: 'u1' }, apiFetch };
  render(
    <MemoryRouter initialEntries={['/add-ons/build/a1']}>
      <Routes><Route path="/add-ons/build/:id" element={<AddOnBuilder />} /></Routes>
    </MemoryRouter>,
  );
  return apiFetch;
}
const button = (name) => screen.getByRole('button', { name });
const press = (name) => act(async () => { fireEvent.click(button(name)); });
const sent = (apiFetch) => apiFetch.mock.calls.filter(([, opts]) => opts?.method).map(([url, { method }]) => `${method} ${url.replace('/api/add-ons/a1', '')}`);
const at = () => screen.getAllByRole('listitem').filter((item) => item.classList.contains('add-on-step')).map((item) => [item.textContent, item.className.split('--')[1]]);

test('the way to the list: what is done, and what is next', async () => {
  show(addOn());
  expect(await screen.findByRole('heading', { level: 1, name: 'Menu Match' })).toBeInTheDocument();
  expect(at()).toEqual([
    ['1. Registered', 'done'], ['2. Tried by 12 of 25 members', 'done'], ['3. Your page, and ask for the check', 'now'], ['4. Shown to everybody', 'later'],
  ]);
});

test('asking saves first what is still in the form, and then says that it waits', async () => {
  const apiFetch = show(addOn({ page: { ...FULL, about: '' } }), {
    'PUT /page': (page) => ({ page: { ...FULL, ...page } }),
    'POST /check': () => ({ check: { ...NEVER, state: 'waiting' } }),
    'DELETE /check': () => ({ check: NEVER }),
  });
  fireEvent.change(await screen.findByLabelText('More about it'), { target: { value: ABOUT } });
  await press('Ask for the check');
  expect(sent(apiFetch)).toEqual(['PUT /page', 'POST /check']);
  expect(JSON.parse(apiFetch.mock.calls[1][1].body)).toEqual({ about: ABOUT, texts: [], languages: ['en'], platforms: ['android'], isFree: true, comingSoon: false, getUrl: 'https://menu.example/get' });
  expect(screen.getByText('You have asked, and we are looking at it.')).toBeInTheDocument();
  expect(at()[2]).toEqual(['3. We are looking at it', 'now']);
  // Of the members nothing was answered, so what was known stays.
  expect(at()[1]).toEqual(['2. Tried by 12 of 25 members', 'done']);
  await press('Take the question back');
  expect(button('Ask for the check')).toBeEnabled();
});

test('a page that is not finished says what is missing, by the names on the screen', async () => {
  show(addOn(), { 'POST /check': () => answer(400, { error: 'Fill in the page first.', code: 'addon_page_incomplete', fields: ['logo', 'about', 'texts', 'languages', 'platforms', 'getUrl'] }) });
  await screen.findByLabelText('More about it');
  await press('Ask for the check');
  expect(screen.getByRole('alert')).toHaveTextContent('This is missing or too short: Logo, More about it, The texts in other languages, Languages it speaks, Where members use it, Where a member gets it');
});

test('the texts in one more language, and the languages it speaks, in the order of the list', async () => {
  const saved = [];
  show(addOn({ page: { ...FULL, texts: [{ language: 'sv', purpose: 'Se vilka viner som passar.', about: 'Fyrtio viner på listan?' }] } }), {
    'PUT /page': (page) => { saved.push(page); return { page: { ...FULL, ...page } }; },
  });
  await screen.findByLabelText('More about it');
  const choice = screen.getByRole('combobox', { name: 'Add a language' });
  expect(within(choice).getAllByRole('option').map((option) => option.value)).not.toContain('sv');
  fireEvent.change(choice, { target: { value: 'fr' } });
  await press('Add a language');
  fireEvent.change(screen.getByLabelText('What it adds (French)'), { target: { value: 'Les vins qui vous vont.' } });
  fireEvent.change(screen.getByLabelText('More about it (French)'), { target: { value: 'Au restaurant ?' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'French' }));

  await press('See your page');
  const page = within(screen.getByRole('dialog', { name: 'See your page' }));
  for (const words of ['See which wines fit you.', 'Les vins qui vous vont.', 'Au restaurant ?', 'Fyrtio viner på listan?']) expect(page.getByText(words)).toBeInTheDocument();
  await act(async () => { fireEvent.click(page.getByRole('button', { name: /close/i })); });

  await press('Save');
  expect(saved.at(-1).languages).toEqual(['en', 'fr']);
  expect(saved.at(-1).texts).toEqual([
    { language: 'fr', purpose: 'Les vins qui vous vont.', about: 'Au restaurant ?' }, { language: 'sv', purpose: 'Se vilka viner som passar.', about: 'Fyrtio viner på listan?' },
  ]);
  expect(button('Save')).toBeDisabled();
  await press('Remove (Swedish)');
  await press('Save');
  expect(saved.at(-1).texts.map((text) => text.language)).toEqual(['fr']);
});

test('pictures: a new one, another order, one less', async () => {
  const kept = [];
  const apiFetch = show(addOn({ page: FULL }), {
    'POST /pictures?kind=picture': (body) => { expect(body.get('picture').name).toBe('c.png'); return { page: { ...FULL, pictures: [...FULL.pictures, { name: 'c.webp', url: '/api/uploads/add-ons/c.webp' }] } }; },
    'POST /pictures?kind=logo': () => answer(400, { error: 'x', code: 'addon_picture_invalid', max: 5 }),
    'PUT /page': ({ pictures }) => { kept.push(pictures); return { page: { ...FULL, pictures: pictures.map((name) => ({ name, url: `/api/uploads/add-ons/${name}` })) } }; },
  });
  await screen.findByLabelText('More about it');
  const choose = (kind, name) => act(async () => { fireEvent.change(screen.getByTestId(`add-on-${kind}`), { target: { files: [new File(['x'], name, { type: 'image/png' })] } }); });
  await choose('picture', 'c.png');
  expect(screen.getAllByAltText(/^Picture \d of Menu Match$/)).toHaveLength(3);
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Move forward' })[1]); });
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]); });
  expect(kept).toEqual([['a.webp', 'c.webp', 'b.webp'], ['c.webp', 'b.webp']]);
  await choose('logo', 'l.txt');
  expect(screen.getByRole('alert')).toHaveTextContent('Choose a JPEG, PNG or WebP picture of at most 5 MB.');
  expect(sent(apiFetch)).toHaveLength(4);
});

test('the preview shows what is in the form, also before it is saved', async () => {
  show(addOn({ page: FULL }));
  fireEvent.change(await screen.findByLabelText('More about it'), { target: { value: 'Something new to read here.' } });
  await press('See your page');
  const page = within(screen.getByRole('dialog', { name: 'See your page' }));
  expect(page.getByText('Something new to read here.')).toBeInTheDocument();
  expect(page.getByRole('link', { name: 'Get it at menu.example' })).toBeInTheDocument();
  expect(page.queryByText(/^Works with Cellarion/)).toBeNull();
});

test.each([
  ['checked, and shown', { check: { ...NEVER, state: 'checked', isShown: true, isChecked: true, checkedAt: '2026-12-10T09:00:00.000Z' }, slug: 'menu-match', members: { taken: 40, max: null } }, /^Works with Cellarion, checked .*2026\./, 'done'],
  ['refused, with the reason', { check: { ...NEVER, state: 'refused', refused: { at: '2026-12-10T09:00:00.000Z', reason: 'The logo is another app\'s.' } } }, 'We could not say yes. The reason: The logo is another app\'s.', 'later'],
  ['changed since', { check: { ...NEVER, state: 'changed', checkedAt: '2026-12-10T09:00:00.000Z' } }, /^You changed what the add-on is or may do/, 'later'],
])('what Cellarion said: %s', async (_label, over, words, last) => {
  show(addOn({ page: FULL, ...over }));
  expect(await screen.findByText(words)).toBeInTheDocument();
  expect(at()[3][1]).toBe(last);
  if (over.slug) {
    expect(screen.getByRole('link', { name: 'See what everybody sees' })).toHaveAttribute('href', '/add-ons/menu-match');
    expect(at()[1][0]).toBe('2. Members: 40');
  }
});

test('one that is not out yet: no address is asked for, and the builder reads what a yes means', async () => {
  const saved = [];
  show(addOn({ page: FULL }), { 'PUT /page': (page) => { saved.push(page); return { page: { ...FULL, ...page } }; } });
  const tick = await screen.findByRole('checkbox', { name: 'It is not out yet: show it as coming soon' });
  expect(screen.getByLabelText('Where a member gets it')).toBeInTheDocument();
  fireEvent.click(tick);
  expect(screen.queryByLabelText('Where a member gets it')).toBeNull();
  expect(screen.getByText(/^We read your page, and you get the answer/)).toBeInTheDocument();
  await press('See your page');
  const page = within(screen.getByRole('dialog', { name: 'See your page' }));
  expect(page.getByText('Coming soon')).toBeInTheDocument();
  expect(page.queryByRole('link', { name: /^Get it/ })).toBeNull();
  await act(async () => { fireEvent.click(page.getByRole('button', { name: /close/i })); });
  await press('Save');
  // The address that was written stays for later.
  expect(saved).toEqual([expect.objectContaining({ comingSoon: true, getUrl: 'https://menu.example/get' })]);
});

test('shown as coming soon, it is on the list and still has to be checked; one with the mark is out', async () => {
  const since = '2026-12-10T09:00:00.000Z';
  show(addOn({ page: { ...FULL, comingSoon: true }, check: { ...NEVER, state: 'coming', isShown: true, checkedAt: since }, slug: 'menu-match' }));
  expect(await screen.findByText(/^Everybody sees this add-on as coming soon/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'See what everybody sees' })).toHaveAttribute('href', '/add-ons/menu-match');
  expect(at().map(([, place]) => place)).toEqual(['done', 'done', 'now', 'later']);
  expect(screen.queryByText(/^Works with Cellarion/)).toBeNull();
  cleanup();
  show(addOn({ page: FULL, check: { ...NEVER, state: 'checked', isShown: true, isChecked: true, checkedAt: since }, slug: 'menu-match', members: { taken: 40, max: null } }));
  await screen.findByText(/^Works with Cellarion/);
  expect(screen.queryByRole('checkbox', { name: /coming soon/ })).toBeNull();
});

test('an add-on of somebody else, or one half removed, is not here', async () => {
  show(addOn({ incomplete: true }));
  expect(await screen.findByText('This add-on is not here, or not any more.')).toBeInTheDocument();
  expect(screen.queryByRole('button')).toBeNull();
});
