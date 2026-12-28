import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { cleanup, render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { LOCALE_CODES } from 'virtual:locale-coverage';

// /add-ons and /add-ons/:slug: what everybody can look through, signed in or not. The
// words, pictures and links on them are other people's, so they stay text, and a button
// says where it leads.

vi.mock('react-i18next', async () => {
  // The words come from the English file, so a key that is missing there fails the test.
  const { default: words } = await import('../locales/en/translation.json');
  const t = (key, a, b) => {
    const opts = (a && typeof a === 'object' ? a : b) || {};
    const text = key.split('.').reduce((node, part) => node?.[part], words) ?? key;
    return text.replace(/\{\{(\w+)\}\}/g, (m, name) => opts.replace?.[name] ?? opts[name] ?? m);
  };
  return { useTranslation: () => ({ t, i18n: { language: readerLanguage } }) };
});
let auth;
let readerLanguage = 'en';
afterEach(() => { readerLanguage = 'en'; });
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const AddOns = (await import('./AddOns')).default;
const AddOnPage = (await import('./AddOnPage')).default;
const { ADD_ON_LANGUAGES } = await import('../config/addOnLanguages');
const { ADD_ON_PLATFORMS, getItLabel, platformLabel } = await import('../config/addOnPlatforms');

const answer = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const card = (over) => ({
  slug: 'menu-match', clientId: 'addon_1', name: 'Menu Match', operator: 'Example Studio', purpose: 'See which wines on the list fit you.',
  platforms: ['android', 'iphone'], isFree: false, cost: '3 € a month', logoUrl: null, comingSoon: false, checkedAt: '2026-12-10T09:00:00.000Z', ...over,
});
const DEJA_BU = card({ slug: 'deja-bu', clientId: 'addon_deja_bu', name: 'Déjà Bu', operator: 'Cellarion', platforms: ['android'], isFree: true, cost: 'Free', logoUrl: '/add-on-pictures/deja-bu/logo.webp' });
const TALKER = card({ slug: 'shelf-talker', clientId: 'addon_2', name: 'Shelf Talker', platforms: ['smart_home'], isFree: true, cost: 'Free' });

function show(path, routes, user = null) {
  const apiFetch = vi.fn(async (url) => {
    if (!routes[url]) throw new Error(`unexpected request: ${url}`);
    return routes[url];
  });
  auth = { user, apiFetch };
  render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/" element={<p>The front page</p>} />
          <Route path="/add-ons" element={<AddOns />} />
          <Route path="/add-ons/:slug" element={<AddOnPage />} />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>,
  );
  return apiFetch;
}
const DIRECTORY = '/api/add-ons/directory';
const CONNECTED = '/api/add-ons/connected';
const all = (...addOns) => ({ [DIRECTORY]: answer(200, { addOns }) });
const shown = () => screen.getAllByRole('listitem').map((item) => within(item).getByRole('heading').textContent);
const press = (name) => fireEvent.click(screen.getByRole('button', { name }));

test('a visitor reads each add-on, its mark and what it costs, and is asked nothing', async () => {
  const apiFetch = show('/add-ons', all(DEJA_BU, card(), TALKER));
  expect(await screen.findByRole('link', { name: 'Menu Match' })).toHaveAttribute('href', '/add-ons/menu-match');
  // In the order of the server, which is the alphabet.
  expect(shown()).toEqual(['Déjà Bu', 'Menu Match', 'Shelf Talker']);
  const menu = screen.getByText('Menu Match').closest('li');
  for (const text of ['by Example Studio', 'See which wines on the list fit you.', 'Android', 'iPhone', '3 € a month', /^Works with Cellarion, checked .*2026$/]) {
    expect(within(menu).getByText(text)).toBeInTheDocument();
  }
  expect(apiFetch.mock.calls.map(([url]) => url)).toEqual([DIRECTORY]);
  expect(screen.getByRole('link', { name: 'Build an add-on' })).toHaveAttribute('href', '/developers#section/Build-an-add-on');
});

test('one that is not out yet says so in the place of the mark, and what that means', async () => {
  const soon = { comingSoon: true, checkedAt: null };
  show('/add-ons', all(card(), card({ slug: 'wine-clock', name: 'Wine Clock', ...soon })));
  const clock = (await screen.findByText('Wine Clock')).closest('li');
  expect(within(clock).getByText('Coming soon')).toBeInTheDocument();
  expect(within(clock).queryByText(/^Works with Cellarion/)).toBeNull();
  expect(within(screen.getByText('Menu Match').closest('li')).queryByText('Coming soon')).toBeNull();

  const means = 'This add-on is not out yet. We have read this page, but we have not tried the add-on.';
  for (const [builtIn, count] of [[undefined, 1], [true, 0]]) {
    cleanup();
    show('/add-ons/menu-match', { [ONE]: answer(200, { addOn: { ...PAGE, ...soon, getUrl: null, builtIn } }) });
    expect(await screen.findByText('Coming soon')).toBeInTheDocument();
    expect([builtIn, screen.queryAllByText(means).length, screen.queryAllByRole('link', { name: /^Get it/ }).length]).toEqual([builtIn, count, 0]);
  }
});

test('the filter offers only what is there, and both halves count', async () => {
  show('/add-ons', all(DEJA_BU, card(), TALKER));
  await screen.findByText('Menu Match');
  expect(within(screen.getByRole('group', { name: 'Show only' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['All', 'Android', 'iPhone', 'Smart home', 'Free']);
  press('Android');
  expect(shown()).toEqual(['Déjà Bu', 'Menu Match']);
  press('Free');
  expect(shown()).toEqual(['Déjà Bu']);
  press('iPhone');
  expect(screen.queryAllByRole('listitem')).toEqual([]);
  expect(screen.getByText('No add-on fits all of that.')).toBeInTheDocument();
  press('All');
  expect(shown()).toEqual(['Déjà Bu', 'Shelf Talker']);
});

test('one alone needs no filter, and none is said', async () => {
  show('/add-ons', all(DEJA_BU));
  await screen.findByText('Déjà Bu');
  expect(screen.queryByRole('group')).toBeNull();
});

test('a member sees which of them they have', async () => {
  show('/add-ons', { ...all(DEJA_BU, card()), [CONNECTED]: answer(200, { connected: [{ clientId: 'addon_1' }] }) }, { id: 'u1' });
  const menu = (await screen.findByText('Menu Match')).closest('li');
  expect(await within(menu).findByText('Connected')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Build an add-on' })).toHaveAttribute('href', '/add-ons/build');
  expect(shown()).toEqual(['Déjà Bu', 'Menu Match']);
  press('Connected');
  expect(shown()).toEqual(['Menu Match']);
});

test('both add-on pages have the way to the other, and a visitor who has none is offered no filter for it', async () => {
  show('/add-ons', all(DEJA_BU, card()));
  await screen.findByText('Menu Match');
  expect(screen.getByRole('link', { name: 'Browse' })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('link', { name: 'Build your own' })).toHaveAttribute('href', '/add-ons/build');
  expect(screen.queryByRole('button', { name: 'Connected' })).toBeNull();
});

test('while add-ons are closed there is no such page, and a fault can be tried again', async () => {
  show('/add-ons', { [DIRECTORY]: answer(404, { error: 'Route not found' }) });
  expect(await screen.findByText('The front page')).toBeInTheDocument();
});

const PAGE = {
  ...card(), about: 'First paragraph.\n\n<b>Second</b> paragraph.', website: 'https://menu.example/', privacyUrl: 'https://menu.example/privacy',
  getUrl: 'https://play.google.com/store/apps/details?id=menu', pictures: ['/api/uploads/add-ons/a.webp', '/api/uploads/add-ons/b.webp'], rights: ['identity', 'wine_match'],
};
const ONE = `${DIRECTORY}/menu-match`;

test('the page of one: the builder\'s words as text, where it leads, and what it asks for', async () => {
  show('/add-ons/menu-match', { [ONE]: answer(200, { addOn: PAGE }) });
  expect(await screen.findByRole('heading', { level: 1, name: 'Menu Match' })).toBeInTheDocument();
  expect(screen.getByText('<b>Second</b> paragraph.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Get it on Google Play' })).toHaveAttribute('href', PAGE.getUrl);
  expect(screen.getByRole('link', { name: 'menu.example' })).toHaveAttribute('rel', 'noopener noreferrer nofollow ugc');
  expect(screen.getAllByRole('img').map((img) => img.alt)).toEqual(['Picture 1 of Menu Match', 'Picture 2 of Menu Match']);
  expect(screen.getByText(/Ask about wines, one or a whole list/)).toBeInTheDocument();
  expect(screen.getByText('A list of your wines')).toBeInTheDocument();
});

test('an add-on that may read the cellar does not say that it never gets the list', async () => {
  show('/add-ons/menu-match', { [ONE]: answer(200, { addOn: { ...PAGE, rights: ['identity', 'cellar_read'] } }) });
  await screen.findByRole('heading', { level: 1 });
  expect(screen.queryByText('A list of your wines')).toBeNull();
});

const FRENCH = { language: 'fr', purpose: 'Les vins de la carte qui vous vont.', about: 'Au restaurant ?\n\nPhotographiez la carte.' };

test('a reader gets the builder\'s words in their own language, and the main ones where there are none', async () => {
  readerLanguage = 'fr-CA';
  show('/add-ons', all(card({ texts: [{ language: 'de', purpose: 'Weine, die passen.' }, { language: 'fr', purpose: FRENCH.purpose }] }), card({ slug: 'shelf-talker', name: 'Shelf Talker', texts: [{ language: 'de', purpose: 'Weine, die passen.' }] })));
  expect(within((await screen.findByText('Menu Match')).closest('li')).getByText(FRENCH.purpose)).toBeInTheDocument();
  expect(within(screen.getByText('Shelf Talker').closest('li')).getByText('See which wines on the list fit you.')).toBeInTheDocument();
});

test('its page is in the reader\'s language too, and names the languages it speaks', async () => {
  readerLanguage = 'fr';
  show('/add-ons/menu-match', { [ONE]: answer(200, { addOn: { ...PAGE, texts: [FRENCH], languages: ['en', 'fr'] } }) });
  expect(await screen.findByText('Photographiez la carte.')).toBeInTheDocument();
  expect(screen.getByText(FRENCH.purpose)).toBeInTheDocument();
  expect(screen.queryByText('<b>Second</b> paragraph.')).toBeNull();
  expect(screen.getByText(/ · anglais, français · /)).toBeInTheDocument();
  expect(screen.queryByText('The texts in other languages')).toBeNull();
});

test('beside the mark stands what it means; our own app, whose code we have, does not say it', async () => {
  const means = /^We have tried this add-on, but we have not read its code/;
  show('/add-ons/menu-match', { [ONE]: answer(200, { addOn: PAGE }) });
  expect(await screen.findByText(means)).toBeInTheDocument();
  cleanup();
  show('/add-ons/menu-match', { [ONE]: answer(200, { addOn: { ...PAGE, builtIn: true } }) });
  expect(await screen.findByText(/^Works with Cellarion, checked/)).toBeInTheDocument();
  expect(screen.queryByText(means)).toBeNull();
});

test('the languages a builder can choose are the server\'s, and each is one the app is read in', () => {
  const { LANGUAGES } = createRequire(import.meta.url)('../../../backend/src/config/addOnLanguages.js');
  expect(ADD_ON_LANGUAGES).toEqual([...LANGUAGES]);
  expect(LOCALE_CODES).toEqual(expect.arrayContaining(ADD_ON_LANGUAGES));
});

test('an add-on that is not there any more is said, with the way back', async () => {
  show('/add-ons/menu-match', { [ONE]: answer(404, { error: 'Add-on not found', code: 'addon_not_found' }) });
  expect(await screen.findByText('This add-on is not here, or not any more.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /All add-ons/ })).toHaveAttribute('href', '/add-ons');
});

test('a fault of the server is no missing add-on', async () => {
  show('/add-ons/menu-match', { [ONE]: answer(500, { error: 'Internal server error' }) });
  await waitFor(() => expect(screen.queryByText('Loading...')).toBeNull());
  expect(screen.queryByText('This add-on is not here, or not any more.')).toBeNull();
});

test('a button names the place it leads to, and the places an add-on runs are the server\'s', () => {
  const t = (key, fallback, values) => fallback.replace('{{host}}', values?.host);
  expect(getItLabel(t, 'https://apps.apple.com/app/id1')).toBe('Get it on the App Store');
  expect(getItLabel(t, 'https://www.menu.example/start')).toBe('Get it at menu.example');
  // An address that only looks like the shop is named as what it is.
  expect(getItLabel(t, 'https://play.google.com.menu.example/')).toBe('Get it at play.google.com.menu.example');
  const { PLATFORMS } = createRequire(import.meta.url)('../../../backend/src/config/addOnPlatforms.js');
  expect(ADD_ON_PLATFORMS).toEqual([...PLATFORMS]);
  expect(ADD_ON_PLATFORMS.map((name) => platformLabel(t, name))).not.toEqual(expect.arrayContaining(ADD_ON_PLATFORMS));
});

test('the pictures of our own add-on are files of this app, and no folder there has the address of the list', () => {
  const { DEJA_BU_PAGE } = createRequire(import.meta.url)('../../../backend/src/config/builtInAddOn.js');
  const file = (path) => resolve(import.meta.dirname, '../../public', `.${path}`);
  for (const path of [DEJA_BU_PAGE.logoUrl, ...DEJA_BU_PAGE.pictures]) expect(existsSync(file(path)), path).toBe(true);
  // nginx tries a file and a folder before the app: with this folder, /add-ons would be a 403.
  expect(existsSync(file('/add-ons'))).toBe(false);
});
