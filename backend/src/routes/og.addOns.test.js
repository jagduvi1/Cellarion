/**
 * GET /api/og/add-ons and /api/og/add-ons/:slug — the crawler-rendered add-ons.
 *
 * The words, the pictures and the links are a builder's. An admin has read them, but this
 * page is HTML and the app's is not: so nothing of theirs may become markup here, end the
 * JSON-LD block, or lend a link our good name.
 */
jest.mock('../services/addOnDirectory', () => ({ listDirectory: jest.fn(), directoryPage: jest.fn() }));

const { listDirectory, directoryPage } = require('../services/addOnDirectory');
const featureFlags = require('../config/featureFlags');
const { SITE, openPages, graphByType, canonical, metaDescription, hreflangs, expectedHreflangs } = require('./og.testKit');

const HOSTILE = 'Match </script><script>alert(1)</script> & "more"';
const addOn = (over = {}) => ({
  slug: 'menu-match', clientId: 'addon_1', name: 'Menu Match', operator: 'Example Studio', purpose: 'Which wines on the list fit you.', platforms: ['android', 'smart_home'],
  isFree: false, cost: '3 € a month', logoUrl: '/api/uploads/add-ons/logo.webp', checkedAt: '2026-12-25T10:00:00.000Z', about: 'Out for dinner?\n\nTake a photo of the list.',
  website: 'https://menu.example/', privacyUrl: 'https://menu.example/privacy', getUrl: 'https://menu.example/get', pictures: ['/api/uploads/add-ons/one.webp'], rights: ['identity'], ...over,
});

let pages;
beforeAll(async () => { pages = await openPages(require('./og')); });
afterAll(() => { featureFlags.set({}); return pages.close(); });
beforeEach(() => {
  featureFlags.set({ addOns: { state: 'everyone' } });
  listDirectory.mockResolvedValue({ addOns: [addOn(), addOn({ slug: 'deja-bu', name: 'Déjà Bu' })] });
  directoryPage.mockImplementation(async (slug) => (slug === 'menu-match' ? { addOn: addOn() } : { error: { status: 404 } }));
});

test('the list names each add-on and leads to its page', async () => {
  const { status, html, headers } = await pages.get('/add-ons');
  expect([status, headers.get('cache-control'), canonical(html)]).toEqual([200, 'public, max-age=3600', `${SITE}/add-ons`]);
  // A browser gets another page at the same address.
  expect(headers.get('vary')).toMatch(/User-Agent/i);
  expect(hreflangs(html)).toEqual(expectedHreflangs(`${SITE}/add-ons`));
  expect(html).toContain(`<a href="${SITE}/add-ons/menu-match"><strong>Menu Match</strong></a> by Example Studio`);
  expect(graphByType(html).CollectionPage.mainEntity.itemListElement.map((item) => item.url)).toEqual([`${SITE}/add-ons/menu-match`, `${SITE}/add-ons/deja-bu`]);
});

test('one add-on has its words, its pictures at our address, and links that say they are the builder\'s', async () => {
  const { status, html } = await pages.get('/add-ons/menu-match');
  expect([status, canonical(html), metaDescription(html)]).toEqual([200, `${SITE}/add-ons/menu-match`, 'Which wines on the list fit you.']);
  for (const words of ['<p>Out for dinner?</p>', '<p>Take a photo of the list.</p>', 'by Example Studio. Android, Smart home. 3 € a month.']) expect(html).toContain(words);
  expect(html).toContain(`<img src="${SITE}/api/uploads/add-ons/one.webp"`);
  const out = [...html.matchAll(/<a href="https:\/\/menu\.example[^>]*>/g)].map(([link]) => link);
  expect(out).toHaveLength(3);
  for (const link of out) expect(link).toContain('rel="nofollow ugc"');
  const app = graphByType(html).SoftwareApplication;
  expect([app.name, app.operatingSystem, app.image, app.offers]).toEqual(['Menu Match', 'Android, Smart home', `${SITE}/api/uploads/add-ons/logo.webp`, undefined]);
});

test('a free one says so', async () => {
  directoryPage.mockResolvedValue({ addOn: addOn({ isFree: true, cost: 'Free, and a paid part' }) });
  const { html } = await pages.get('/add-ons/menu-match');
  expect(html).toContain('Smart home. Free.');
  expect(graphByType(html).SoftwareApplication.offers).toMatchObject({ price: 0 });
});

test('one that is coming soon says so, and offers nothing yet', async () => {
  const coming = addOn({ isFree: true, comingSoon: true, checkedAt: null, getUrl: null });
  listDirectory.mockResolvedValue({ addOns: [coming] });
  directoryPage.mockResolvedValue({ addOn: coming });
  expect((await pages.get('/add-ons')).html).toContain('</a> by Example Studio (coming soon)<br/>');
  const { html } = await pages.get('/add-ons/menu-match');
  expect(html).toContain('Smart home. Free. Coming soon.</p>');
  expect([html.includes('Get Menu Match'), html.includes('null'), graphByType(html).SoftwareApplication.offers]).toEqual([false, false, undefined]);
});

test('the pages are in English: with the builder\'s English words where the main ones are in another language', async () => {
  const french = { purpose: 'Les vins de la carte qui vous vont.', about: 'Au restaurant ?' };
  const english = { language: 'en', purpose: 'The wines on the menu that suit you.', about: 'Dinner tonight?' };
  const german = { language: 'de', purpose: 'Weine, die passen.', about: 'Heute Abend essen gehen?' };
  listDirectory.mockResolvedValue({ addOns: [addOn({ ...french, texts: [german, english].map(({ language, purpose }) => ({ language, purpose })) })] });
  directoryPage.mockResolvedValue({ addOn: addOn({ ...french, texts: [german, english] }) });
  expect((await pages.get('/add-ons')).html).toContain(english.purpose);
  const { html } = await pages.get('/add-ons/menu-match');
  expect([metaDescription(html), html.includes(`<p>${english.about}</p>`), html.includes(french.about)]).toEqual([english.purpose, true, false]);
  directoryPage.mockResolvedValue({ addOn: addOn({ ...french, texts: [german] }) });
  expect(metaDescription((await pages.get('/add-ons/menu-match')).html)).toBe(french.purpose);
});

test('no word of a builder becomes markup', async () => {
  const words = Object.fromEntries(['name', 'operator', 'purpose', 'about', 'cost'].map((field) => [field, HOSTILE]));
  listDirectory.mockResolvedValue({ addOns: [addOn(words)] });
  directoryPage.mockResolvedValue({ addOn: addOn({ ...words, website: 'https://menu.example/"onclick="alert(1)' }) });
  for (const path of ['/add-ons', '/add-ons/menu-match']) {
    const { html } = await pages.get(path);
    expect([path, html.includes('<script>alert(1)'), html.includes('"onclick="')]).toEqual([path, false, false]);
    expect(JSON.stringify(graphByType(html))).toContain('alert(1)');
  }
});

test('nothing is there for an add-on that is not shown, nor while add-ons are closed', async () => {
  expect((await pages.get('/add-ons/gone')).status).toBe(404);
  for (const state of ['off', 'superadmin']) {
    featureFlags.set({ addOns: { state } });
    for (const path of ['/add-ons', '/add-ons/menu-match']) expect([state, path, (await pages.get(path)).status]).toEqual([state, path, 404]);
  }
});
