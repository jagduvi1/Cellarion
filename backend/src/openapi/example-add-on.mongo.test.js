/**
 * The add-on the developer guide shows (openapi/example-add-on.mjs), run as its
 * reader runs it: a program of its own, against the REAL app and a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * A builder copies that file, so it is the way most add-ons will sign in,
 * refresh and read a wine check. An example nobody runs goes wrong without
 * anyone noticing, and then every add-on made from it is wrong in the same way.
 * What a copy must not lose is tested beside what it does: an answer from
 * somebody else is turned away, no text of a wine or an error becomes part of a
 * page, and neither the secret nor a key is printed or shown.
 *
 * The browser here is a cookie and the links of a page. The member's side of the
 * approve page goes through its own routes. Only the fit is a stand-in, because
 * measuring it takes an embedding provider; no call here may reach one.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_example_add_on`, dropped before and after. Skipped without
 * it, except in CI, where a missing address is an error.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'example-add-on-suite-'.repeat(3);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'example-add-on-meili-key-0123456789';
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
jest.mock('../services/wineFit', () => ({
  ...jest.requireActual('../services/wineFit'),
  fitFor: async (userId, wine) => (wine._id || wine.type ? { percentile: 85, missing: null } : { percentile: null, missing: 'type_needed' }),
}));

const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const featureFlags = require('../config/featureFlags');
const { seedContractData, assertContractDb, PASSWORD } = require('./contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_example_add_on'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) {
  if (process.env.CI) throw new Error('CI must set CONTRACT_MONGO_URI: the test of the example add-on needs a MongoDB');
  console.warn('openapi/example-add-on.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
}
jest.setTimeout(60000);

const TOKEN_PATH = '/api/mcp/oauth/token';

describeWithMongo('the example add-on of the guide (real MongoDB)', () => {
  let world; let server; let base; let ApiToken; let sessions; let addOn; let secret;
  let program; let site; let printed = '';
  // What passed on the way to /token, and whether its next answer gets lost.
  let tokenRequests = 0; let loseNextAnswer = false;
  // While set, the first call for the member is answered only when a call comes in after a renewal.
  let late = null;
  const shown = []; // every page the add-on answered with

  const listen = (what, ...where) => new Promise((resolve) => { what.listen(...where, () => resolve(what.address().port)); });
  const freePort = async () => {
    const probe = http.createServer();
    const port = await listen(probe, 0, 'localhost');
    await new Promise((r) => probe.close(r));
    return port;
  };

  let ip = 0;
  /** One request to Cellarion that is not the add-on's, from an address of its own. */
  const call = async (method, address, { key, json } = {}) => {
    ip += 1;
    const res = await fetch(new URL(address, base), {
      method,
      redirect: 'manual',
      headers: { 'X-Forwarded-For': `10.5.0.${ip}`, ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}) },
      body: json && JSON.stringify(json),
    });
    const body = await res.json().catch(() => null);
    return { status: res.status, location: res.headers.get('location'), body };
  };

  /** A browser at the add-on's site. `visit` goes to an address, `follow` to the link with this text on the last page. */
  const newBrowser = () => {
    let cookie = ''; let last = '';
    const visit = async (address) => {
      const res = await fetch(new URL(address, site), { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
      const given = res.headers.get('set-cookie');
      if (given) cookie = given.split(';')[0];
      last = await res.text();
      shown.push(last);
      return { status: res.status, location: res.headers.get('location'), html: last };
    };
    const follow = (text) => {
      const [, href] = [...last.matchAll(/<a href="([^"]*)">([^<]*)<\/a>/g)].find((link) => link[2] === text);
      return visit(href.replace(/&#(\d+);/g, (m, code) => String.fromCharCode(code)));
    };
    return { visit, follow };
  };
  const ask = (browser, wine) => browser.visit(`/?${new URLSearchParams({ producer: '', type: '', ...wine })}`);

  /** The member's answer on the approve page: `allowed` of what was asked for, or null for Cancel. Returns where the browser is sent. */
  const answerFrom = async (member, browser, allowed) => {
    const { location: atCellarion } = await browser.visit('/connect');
    const { location: approvePage } = await call('GET', atCellarion);
    const request = Object.fromEntries(new URL(approvePage).searchParams);
    const { client_id, redirect_uri, scope } = request;
    const { body: { version, rights } } = await call('GET', `/api/add-ons/consent?${new URLSearchParams({ client_id, redirect_uri, scope })}`, { key: sessions[member] });
    expect(rights).toEqual(['identity', 'wine_match']);
    const res = await call('POST', '/api/mcp/oauth/approve', {
      key: sessions[member], json: { ...request, ...(allowed ? { approved: true, scopes: allowed, version } : { approved: false }) },
    });
    expect(res.status).toBe(200);
    return res.body.redirect;
  };
  const connected = async (member) => {
    const browser = newBrowser();
    const back = await browser.visit(await answerFrom(member, browser, ['identity', 'wine_match']));
    expect([back.status, back.location]).toEqual([302, '/']);
    return browser;
  };
  /** The hour of the member's access keys is over. */
  const runOut = (member) => ApiToken.updateMany({ user: world.users[member]._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    ApiToken = require('../models/ApiToken');
    await Promise.all([ApiToken, require('../models/AddOnUsageDay'), require('../models/OAuthClient')].map((model) => model.syncIndexes()));
    world = await seedContractData();
    sessions = Object.fromEntries(Object.entries(world.users).map(([name, user]) => [
      name, jwt.sign({ id: String(user._id), roles: ['user'] }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' }),
    ]));
    featureFlags.set({ addOns: { state: 'beta' } });
    const app = require('../app');
    server = http.createServer((req, res) => {
      if (req.url === TOKEN_PATH) {
        tokenRequests += 1;
        // The work is done, and the answer never arrives.
        if (loseNextAnswer) res.end = () => req.socket.destroy();
        loseNextAnswer = false;
      } else if (late) {
        if (tokenRequests) late.release();
        else if (!late.held) {
          late.held = true;
          const end = res.end.bind(res);
          res.end = (...answer) => { late.renewed.then(() => end(...answer)); };
        }
      }
      app(req, res);
    });
    base = `http://127.0.0.1:${await listen(server, 0)}`;

    const PORT = await freePort();
    site = `http://localhost:${PORT}`;
    const registered = await call('POST', '/api/add-ons', {
      key: sessions.bob,
      json: {
        name: 'Wine Checker', purpose: 'Says how close a wine is to yours.', operator: 'Example AB', website: 'https://checker.example/',
        privacyUrl: 'https://checker.example/privacy', contactEmail: 'hello@checker.example', cost: 'Free',
        rights: ['wine_match'], redirectUris: [`${site}/callback`], runsOn: 'server', acceptRules: true, password: PASSWORD,
      },
    });
    expect(registered.status).toBe(201);
    ({ addOn, clientSecret: secret } = registered.body);

    program = spawn(process.execPath, [path.join(__dirname, 'example-add-on.mjs')], {
      env: { ...process.env, CLIENT_ID: addOn.clientId, CLIENT_SECRET: secret, CELLARION: base, PORT },
    });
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

  test('a member connects it and reads what Cellarion knows of a wine, of several that come close, and of one it does not have', async () => {
    const browser = newBrowser();
    expect((await browser.visit('/')).html).toContain('<a href="/connect">Connect Cellarion</a>');
    await browser.visit(await answerFrom('alice', browser, ['identity', 'wine_match']));
    expect((await browser.visit('/')).html).toMatch(/<p>Hello alice<\/p><form>/);

    const blanc = { name: 'Exemple Blanc', producer: 'Domaine Exemple', country: 'France', type: 'white' };
    const close = await ask(browser, blanc);
    expect(close.html).toMatch(/<p>Which one is it\?<\/p><ul><li><a [^>]*>Domaine Exemple Exemple Blanc<\/a><li><a [^>]*>None of these<\/a><\/ul>/);
    const chosen = await browser.follow('Domaine Exemple Exemple Blanc');
    expect(chosen.html).toMatch(/<a href="http:\/\/127\.0\.0\.1:9\/wines\/[^"]+">Domaine Exemple Exemple Blanc<\/a><br>Bottles you have: \d+<br>Closer to your wines than 85 of 100 wines<\/p>/);
    await ask(browser, blanc);
    const none = await browser.follow('None of these');
    expect(none.html).toContain('<p>Cellarion does not know this wine yet.<br>Closer to your wines than 85 of 100 wines</p>');

    // How it is rated, by vintage and on their own scale. Not "your": in a shared cellar it can be somebody else's.
    const rated = await browser.visit(`/?wine=${world.wines.red._id}`);
    expect(rated.html).toMatch(/<br>Bottles you have: 2<br>2015, rated 4\.\d of 5<br>/);
    // The wishlist: silent about a wine that is not on it, and the year when one is named.
    expect(rated.html).not.toContain('wishlist');
    const wishes = require('../models/WishlistItem');
    for (const [vintage, line] of [[undefined, 'On your wishlist<br>'], ['2016', 'On your wishlist, 2016<br>']]) {
      await wishes.create({ user: world.users.alice._id, wineDefinition: world.wines.red._id, vintage });
      expect((await browser.visit(`/?wine=${world.wines.red._id}`)).html).toContain(line);
    }
    // Without a type there is nothing to compare a wine with that the registry does not have.
    const untyped = await ask(browser, { name: 'Clos Inconnu', producer: 'Nobody', country: 'France' });
    expect(untyped.html).toContain('Cellarion does not know this wine yet.<br>Choose the type to see how close it is to your wines.');
    // All of it with the one pair of keys it got for the code.
    expect(tokenRequests).toBe(1);
  });

  test('an answer that is not for this browser is turned away, Cancel and a right left out are taken for what they are', async () => {
    const browser = newBrowser();
    const turnedAway = async (address, by = browser) => expect((await by.visit(address)).status).toBe(400);
    const meant = await answerFrom('carol', browser, ['identity', 'wine_match']);
    await turnedAway(meant, newBrowser());
    await turnedAway('/callback?code=x');
    await turnedAway('/callback?code=x&state=undefined');
    await turnedAway(meant.replace(/state=.{5}/, 'state=AAAAA'));
    expect((await browser.visit('/')).html).toContain('Connect Cellarion');
    // The real one still counts after those, and only once.
    expect((await browser.visit(meant)).location).toBe('/');
    await turnedAway(meant);

    const cancelled = await browser.visit(await answerFrom('carol', browser, null));
    expect(cancelled.html).toContain('Not connected.');
    expect((await browser.visit('/')).html).toContain('Hello carol');

    await browser.visit(await answerFrom('carol', browser, ['identity']));
    expect((await browser.visit('/')).html).toContain('You did not allow the wine check. <a href="/connect">Connect again</a>');
  });

  test('keys whose hour is over are renewed unseen: once for five pages at the same time, and again when the answer is lost', async () => {
    const browser = await connected('alice');
    await runOut('alice');
    tokenRequests = 0;
    const pages = await Promise.all([1, 2, 3, 4, 5].map(() => browser.visit('/')));
    expect(pages.map(({ status, html }) => [status, html.includes('Hello alice')])).toEqual(Array(5).fill([200, true]));
    expect(tokenRequests).toBe(1);

    await runOut('alice');
    loseNextAnswer = true;
    expect((await browser.visit('/')).html).toContain('Hello alice');
    expect([tokenRequests, loseNextAnswer]).toEqual([3, false]);
  });

  test('a page that hears late that its key is over uses the new keys another page got', async () => {
    const browser = await connected('alice');
    await runOut('alice');
    tokenRequests = 0;
    late = {};
    late.renewed = new Promise((resolve) => { late.release = resolve; });
    const pages = await Promise.all([1, 2].map(() => browser.visit('/')));
    expect(late.held).toBe(true);
    late = null;
    expect(pages.map(({ status, html }) => [status, html.includes('Hello alice')])).toEqual(Array(2).fill([200, true]));
    expect(tokenRequests).toBe(1);
  });

  test('a new key that is refused too is not renewed over and over', async () => {
    const browser = await connected('alice');
    const { User } = mongoose.models;
    const { _id } = world.users.alice;
    // The account waits to be deleted: a refresh is answered, a call is not.
    await User.updateOne({ _id }, { $set: { deletionScheduledFor: new Date(Date.now() + 86400000) } });
    tokenRequests = 0;
    expect((await browser.visit('/')).status).toBe(502);
    expect(tokenRequests).toBe(1);
    // The member changed their mind.
    await User.updateOne({ _id }, { $unset: { deletionScheduledFor: '' } });
    expect((await browser.visit('/')).html).toContain('Hello alice');
  });

  test('a member who removes it is forgotten at the next page', async () => {
    const browser = await connected('alice');
    expect((await call('DELETE', `/api/add-ons/connected/${addOn.clientId}`, { key: sessions.alice })).status).toBe(200);
    expect((await browser.visit('/')).status).toBe(502);
    expect((await browser.visit('/')).html).toContain('Connect Cellarion');
  });

  test('no text from elsewhere becomes part of a page', async () => {
    const { WineDefinition } = mongoose.models;
    const { _id } = await WineDefinition.create({
      name: 'Cuvée "<b>Test</b>"', producer: 'A & B', type: 'red', country: world.wines.red.country, normalizedKey: 'cuvee test', createdBy: world.users.alice._id,
    });
    const browser = await connected('alice');
    expect((await browser.visit(`/?wine=${_id}`)).html).toContain('>A &#38; B Cuvée &#34;&#60;b&#62;Test&#60;/b&#62;&#34;</a>');
    const refused = await ask(browser, { name: 'Clos Inconnu', producer: 'Nobody', country: '<script>alert(1)</script>' });
    expect([refused.status, refused.html.includes('&#60;script&#62;'), refused.html.includes('<script')]).toEqual([502, true, false]);
  });

  test('it goes on running, and neither its secret nor a key was printed or shown', async () => {
    expect((await newBrowser().visit('/nowhere')).status).toBe(404);
    expect(printed).toBe(`Open ${site}/\n`);
    const everything = shown.join('\n');
    expect(everything.length).toBeGreaterThan(2000);
    expect(everything).not.toContain(secret);
    // An access key begins with cel_; both keys are 64 hex digits.
    expect(everything).not.toMatch(/cel_|[0-9a-f]{64}/);
  });
});
