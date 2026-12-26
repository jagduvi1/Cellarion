/**
 * The add-on in examples/wine-list, run as its reader runs it: a program of its
 * own, against the real app and a real MongoDB. Builders copy it, so an answer
 * of the API that it no longer understands has to fail here and not with them.
 *
 * Signing in and renewing keys against lost and late answers is tested on the
 * guide's own example (example-add-on.mongo.test.js). This holds what only this
 * one does: a whole list, a wish, a right left out, and disconnecting.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_example_wine_list`, dropped before and after. Skipped
 * without it, except in CI, where a missing address is an error.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'example-wine-list-suite-'.repeat(3);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'example-wine-list-meili-key-0123456789';
process.env.MEILI_URL = 'http://127.0.0.1:1';
process.env.FRONTEND_URL = 'http://127.0.0.1:9';
delete process.env.VOYAGE_API_KEY;

// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));
// Measuring the fit takes an embedding provider, and no call here may reach one.
jest.mock('../services/wineFit', () => ({
  ...jest.requireActual('../services/wineFit'),
  fitFor: async () => ({ percentile: 85, missing: null }),
}));

const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const featureFlags = require('../config/featureFlags');
const { seedContractData, assertContractDb, PASSWORD } = require('./contract.fixtures');

const APP = path.join(__dirname, '../../../examples/wine-list/app.mjs');
const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_example_wine_list'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) {
  if (process.env.CI) throw new Error('CI must set CONTRACT_MONGO_URI: the test of the wine list example needs a MongoDB');
  console.warn('openapi/example-wine-list.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
}
jest.setTimeout(60000);

const RIGHTS = ['identity', 'wishlist_add', 'wine_match'];

describeWithMongo('the wine list example (real MongoDB)', () => {
  let world; let server; let base; let site; let program; let addOn; let secret; let printed = '';
  let WishlistItem; let sessions;

  const listen = (what, ...where) => new Promise((resolve) => { what.listen(...where, () => resolve(what.address().port)); });
  const call = async (method, address, { key, json } = {}) => {
    const res = await fetch(new URL(address, base), {
      method, redirect: 'manual', body: json && JSON.stringify(json),
      headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}) },
    });
    return { status: res.status, location: res.headers.get('location'), body: await res.json().catch(() => null) };
  };

  /** A browser at the add-on's site. `press` sends the form of the button with this text, as the page made it. */
  const newBrowser = () => {
    let cookie = ''; let last = '';
    const go = async (address, options = {}) => {
      const res = await fetch(new URL(address, site), { redirect: 'manual', ...options, headers: cookie ? { Cookie: cookie } : {} });
      const given = res.headers.get('set-cookie');
      if (given) cookie = given.split(';')[0];
      last = await res.text();
      return { status: res.status, location: res.headers.get('location'), html: last };
    };
    const formOf = (label) => {
      const form = last.split('<form ').slice(1).find((part) => part.includes(`<button>${label}</button>`));
      const fields = [...form.matchAll(/name="(\w+)" value="([^"]*)"/g)].map(([, name, value]) => [name, value]);
      return { address: /action="([^"]*)"/.exec(form)[1], fields: Object.fromEntries(fields) };
    };
    const post = (address, fields) => go(address, { method: 'POST', body: new URLSearchParams(fields) });
    const press = async (label, more = {}) => {
      const { address, fields } = formOf(label);
      const answer = await post(address, { ...fields, ...more });
      return answer.status === 303 ? go(answer.location) : answer;
    };
    return { go, post, press, formOf };
  };

  const connected = async (member, allowed = RIGHTS) => {
    const browser = newBrowser();
    const { location: atCellarion } = await browser.go('/connect');
    const { location: approvePage } = await call('GET', atCellarion);
    const request = Object.fromEntries(new URL(approvePage).searchParams);
    const { client_id, redirect_uri, scope } = request;
    const { body: { version, rights } } = await call('GET', `/api/add-ons/consent?${new URLSearchParams({ client_id, redirect_uri, scope })}`, { key: sessions[member] });
    expect([...rights].sort()).toEqual([...RIGHTS].sort());
    const { body } = await call('POST', '/api/mcp/oauth/approve', { key: sessions[member], json: { ...request, approved: true, scopes: allowed, version } });
    expect((await browser.go(body.redirect)).location).toBe('/');
    await browser.go('/');
    return browser;
  };
  const lineOf = ({ producer, name, type }, vintage = '') => `${producer}; ${name}; France; ${type}; ${vintage}`;
  const wishesOf = (member) => WishlistItem.find({ user: world.users[member]._id }).lean();

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    WishlistItem = require('../models/WishlistItem');
    await Promise.all(['ApiToken', 'AddOnUsageDay', 'OAuthClient'].map((name) => require(`../models/${name}`).syncIndexes()));
    world = await seedContractData();
    sessions = Object.fromEntries(Object.entries(world.users).map(([name, user]) => [
      name, jwt.sign({ id: String(user._id), roles: ['user'] }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' }),
    ]));
    featureFlags.set({ addOns: { state: 'everyone' } });
    server = http.createServer(require('../app'));
    base = `http://127.0.0.1:${await listen(server, 0)}`;

    const probe = http.createServer();
    const PORT = await listen(probe, 0, 'localhost');
    await new Promise((r) => probe.close(r));
    site = `http://localhost:${PORT}`;
    const registered = await call('POST', '/api/add-ons', {
      key: sessions.bob,
      json: {
        name: 'Wine List Helper', purpose: 'Checks a wine list against your cellar.', operator: 'Example AB', website: 'https://list.example/',
        privacyUrl: 'https://list.example/privacy', contactEmail: 'hello@list.example', cost: 'Free',
        rights: ['wine_match', 'wishlist_add'], redirectUris: [`${site}/callback`], runsOn: 'server', acceptRules: true, password: PASSWORD,
      },
    });
    expect(registered.status).toBe(201);
    ({ addOn, clientSecret: secret } = registered.body);
    program = spawn(process.execPath, [APP], { env: { ...process.env, CLIENT_ID: addOn.clientId, CLIENT_SECRET: secret, CELLARION: base, PORT } });
    await new Promise((resolve, reject) => {
      const heard = (data) => { printed += data; if (printed.startsWith('Open ')) resolve(); };
      program.stdout.on('data', heard);
      program.stderr.on('data', heard);
      program.on('exit', (code) => reject(new Error(`the example stopped (${code}): ${printed}`)));
    });
  }, 180000);

  afterAll(async () => {
    program?.removeAllListeners('exit');
    program?.kill();
    featureFlags.set({});
    if (server) await new Promise((r) => { server.close(r); server.closeAllConnections(); });
    if (mongoose.connection.readyState === 1) {
      assertContractDb();
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  test('a list has a wine that is known, some that come close, an unknown one, a refused one and a line that cannot be read', async () => {
    const browser = await connected('alice');
    const { html } = await browser.press('Check the list', {
      wines: [
        lineOf(world.wines.red, '2015'), 'Domaine Exemple; Exemple Blanc; France; white', 'Nobody; Clos Inconnu; France; red',
        'Nobody; <b>Bold</b>; Freedonia; red', 'only a name',
      ].join('\n'),
    });
    const items = html.split('<li>').slice(1);
    expect(items).toHaveLength(4);
    expect(items[0]).toMatch(/<br>You have 2: .*<br>2015, rated 4\.\d of 5<br>Closer to your wines than 85 of 100 wines/s);
    expect(items[1]).toContain('Is it one of these?');
    expect(items[2]).toContain('Cellarion does not know this wine');
    expect(items[3]).toMatch(/&#60;b&#62;Bold.*Freedonia/s);
    expect(html).not.toContain('<b>');
    expect(html).toContain('Line 5 could not be read: only a name');
  });

  test('a wine is saved with the vintage of the list, once however often the button is pressed', async () => {
    const browser = await connected('alice');
    await browser.press('Check the list', { wines: lineOf(world.wines.red, '2016') });
    const { address, fields } = browser.formOf('Save to wishlist');
    for (const answer of await Promise.all([1, 2].map(() => browser.post(address, fields)))) expect([303, 502]).toContain(answer.status);
    expect((await browser.post(address, fields)).status).toBe(303);
    expect((await browser.go('/')).html).toContain('is on your wishlist');
    expect((await wishesOf('alice')).map(({ wineDefinition, vintage }) => [String(wineDefinition), vintage])).toEqual([[String(world.wines.red._id), '2016']]);
  });

  test('of wines that come close the member chooses, and no other wine can be sent in its place', async () => {
    const browser = await connected('carol');
    await browser.press('Check the list', { wines: 'Domaine Exemple; Exemple Blanc; France; white' });
    const { address, fields } = browser.formOf('Save Domaine Exemple Exemple Blanc');
    expect((await browser.post(address, { ...fields, wine: String(world.wines.red._id) })).status).toBe(400);
    expect((await browser.post(address, { ...fields, form: 'guessed' })).status).toBe(403);
    expect(await wishesOf('carol')).toEqual([]);
    expect((await browser.post(address, fields)).status).toBe(303);
    expect((await wishesOf('carol')).map((wish) => String(wish.wineDefinition))).toEqual([fields.wine]);
  });

  test('it works without the wishlist, and says what it needs without the wine check', async () => {
    const browser = await connected('carol', ['identity', 'wine_match']);
    const { html } = await browser.press('Check the list', { wines: lineOf(world.wines.red) });
    expect(html).toContain('allow adding to your wishlist');
    expect(html).not.toContain('<button>Save');
    const nothing = await connected('carol', ['identity']);
    expect((await nothing.go('/')).html).toContain('needs your permission to ask about wines');
  });

  test('disconnecting ends the connection at Cellarion too, and a member who removes the add-on is not held on to', async () => {
    const browser = await connected('carol');
    const live = () => mongoose.models.ApiToken.countDocuments({ user: world.users.carol._id, oauthClientId: addOn.clientId, revokedAt: null });
    const before = await live();
    expect((await browser.press('Disconnect')).html).toContain('Connect Cellarion');
    expect(await live()).toBe(before - 1);

    const other = await connected('alice');
    expect((await call('DELETE', `/api/add-ons/connected/${addOn.clientId}`, { key: sessions.alice })).status).toBe(200);
    expect((await other.go('/')).html).toContain('The connection to Cellarion has ended.');
    expect((await other.go('/')).html).toContain('Connect Cellarion');
  });

  test('it prints neither its secret nor a key', () => {
    expect(printed).toBe(`Open ${site}/\n`);
    expect(printed).not.toContain(secret);
  });
});
