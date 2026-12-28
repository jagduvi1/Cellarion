/**
 * The page of an add-on, from the builder's first word to the list everybody sees, on the
 * REAL app against a REAL MongoDB.
 *
 * WHY THIS TEST EXISTS:
 * Cellarion shows somebody else's words, pictures and links under its own name, and puts
 * a mark on them that members trust. So nothing may be public that no admin has read, the
 * mark must be about the add-on as it was read, and it must go by itself when the add-on
 * becomes another one. And a file that nobody uses any more must not stay public.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); it uses its own database,
 * `cellarion_contract_add_on_pages`, dropped before and after. Skipped without it,
 * except in CI, where a missing address is an error.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'add-on-pages-suite-'.repeat(3);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'add-on-pages-meili-key-0123456789abcd';
process.env.MEILI_URL = 'http://127.0.0.1:1';
process.env.FRONTEND_URL = 'http://127.0.0.1:9';

// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));
// The folder of the pictures: one of this test's own.
jest.mock('../config/upload', () => {
  const { mkdtempSync } = require('fs');
  const { join } = require('path');
  return { ...jest.requireActual('../config/upload'), UPLOAD_DIR: mkdtempSync(join(require('os').tmpdir(), 'cellarion-add-ons-')) };
});

const fs = require('fs');
const http = require('http');
const path = require('path');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const sharp = require('sharp');
const { ADDON_LIMITS } = require('../config/addOnRights');
const { LANGUAGES } = require('../config/addOnLanguages');
const { DEJA_BU, DEJA_BU_PAGE } = require('../config/builtInAddOn');
const featureFlags = require('../config/featureFlags');
const { UPLOAD_DIR } = require('../config/upload');
const { assertContractDb, PASSWORD } = require('../openapi/contract.fixtures');

const BASE_URI = process.env.CONTRACT_MONGO_URI;
const URI = BASE_URI ? (() => { const u = new URL(BASE_URI); u.pathname = '/cellarion_contract_add_on_pages'; return u.toString(); })() : null;
const describeWithMongo = URI ? describe : describe.skip;
if (!URI) {
  if (process.env.CI) throw new Error('CI must set CONTRACT_MONGO_URI: the test of the pages of add-ons needs a MongoDB');
  console.warn('routes/addOnPages.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');
}
jest.setTimeout(60000);

const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);
const REDIRECT = 'https://menu.example/callback';
const ABOUT = 'Out for dinner with forty wines on the list?\n\nMenu Match puts the ones closest to your taste on top.';
const REASON = 'The pictures show another app than the one we got.';
const DIR = path.join(UPLOAD_DIR, 'add-ons');

describeWithMongo('the page of an add-on (real MongoDB)', () => {
  let server; let base; let models; let admin; let png;

  // ── Requests ──────────────────────────────────────────────────────────────

  let ip = 0;
  const call = async (method, address, { key, json, file } = {}) => {
    ip += 1;
    const body = file ? new FormData() : undefined;
    if (file) body.append('picture', new Blob([file.bytes], { type: file.type || 'image/png' }), 'picture.png');
    const res = await fetch(base + address, {
      method,
      headers: {
        'X-Forwarded-For': `10.8.${(ip >> 8) & 255}.${ip & 255}`,
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(json ? { 'Content-Type': 'application/json' } : {}),
      },
      body: json ? JSON.stringify(json) : body,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const refusal = (res) => [res.status, res.body.code];
  const ok = (res, status = 200) => {
    expect([res.status, res.body]).toEqual([status, expect.any(Object)]);
    return res.body;
  };

  const newMember = async (username, roles = ['user']) => {
    const [user] = await models.User.insertMany([{ username, email: `${username}@contract.test`, password: PASSWORD_HASH, roles }]);
    return { _id: user._id, session: jwt.sign({ id: String(user._id), roles }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' }) };
  };

  let people = 0;
  /** An add-on and what its builder can do with it. */
  const newAddOn = async (name) => {
    people += 1;
    const builder = await newMember(`builder-${people}`);
    const as = (method, address, options = {}) => call(method, `/api/add-ons${address}`, { key: builder.session, ...options });
    const { addOn } = ok(await as('POST', '', {
      json: {
        name, purpose: 'Take a photo of the wine list, and see which wines fit you.', operator: 'Example Studio',
        website: 'https://menu.example/', privacyUrl: 'https://menu.example/privacy', contactEmail: 'builder@menu.example',
        cost: '3 € a month', rights: ['wine_match', 'wishlist_add'], redirectUris: [REDIRECT], runsOn: 'device', acceptRules: true, password: PASSWORD,
      },
    }), 201);
    const of = (method, address, options) => as(method, `/${addOn.id}${address}`, options);
    const upload = (kind, bytes = png) => of('POST', `/pictures?kind=${kind}`, { file: { bytes } });
    return {
      builder, ...addOn, upload, of,
      page: (json) => of('PUT', '/page', { json }),
      ask: () => of('POST', '/check'),
      edit: (json) => of('PATCH', '', { json: { ...json, password: PASSWORD } }),
      now: async () => ok(await as('GET', '')).addOns.find((a) => a.id === addOn.id),
      async fillIn() {
        ok(await upload('logo'), 201);
        ok(await upload('picture'), 201);
        ok(await this.page({ about: ABOUT, languages: ['en'], platforms: ['android', 'iphone'], isFree: false, getUrl: 'https://menu.example/get' }));
      },
    };
  };

  const asAdmin = (method, addOn, action, json = {}) => call(method, `/api/admin/add-ons/${addOn.clientId}${action}`, { key: admin.session, json });
  const inAdminList = async (addOn) => ok(await call('GET', '/api/admin/add-ons', { key: admin.session })).addOns.find((a) => a.clientId === addOn.clientId);
  const sayYes = async (addOn) => asAdmin('POST', addOn, '/check', { version: (await inAdminList(addOn)).version });
  /** Without any key: what everybody can see. */
  const names = async () => ok(await call('GET', '/api/add-ons/directory')).addOns.map((a) => a.name);
  const seen = (slug) => call('GET', `/api/add-ons/directory/${slug}`);
  const files = () => (fs.existsSync(DIR) ? fs.readdirSync(DIR) : []);
  const consent = async (member, addOn) => ok(await call('GET', `/api/add-ons/consent?${new URLSearchParams({ client_id: addOn.clientId, redirect_uri: REDIRECT, scope: 'identity wine_match' })}`, { key: member.session }));

  const news = async (type, member) => {
    for (let tries = 0; tries < 100; tries += 1) {
      const rows = await models.Notification.find({ type, user: member._id }).sort({ _id: -1 }).lean();
      if (rows.length) return rows.map((row) => row.message);
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`nobody was told: ${type}`);
  };

  beforeAll(async () => {
    await mongoose.connect(URI);
    assertContractDb();
    await mongoose.connection.dropDatabase();
    models = Object.fromEntries(['User', 'AddOn', 'ApiToken', 'AuditLog', 'Notification', 'OAuthClient'].map((name) => [name, require(`../models/${name}`)]));
    await Promise.all(Object.values(models).map((model) => model.syncIndexes()));
    featureFlags.set({ addOns: { state: 'everyone' } });
    admin = await newMember('admin', ['user', 'admin']);
    await require('../services/builtInAddOn').ensureBuiltInAddOn();
    png = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#2e6aa3' } }).png().toBuffer();
    server = http.createServer(require('../app')).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  }, 180000);

  afterAll(async () => {
    featureFlags.set({});
    if (server) await new Promise((r) => server.close(r));
    if (mongoose.connection.readyState === 1) {
      assertContractDb();
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
    fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
  });

  test('from the first word to the list: nobody sees anything before an admin has said yes', async () => {
    const addOn = await newAddOn('Menu Match');
    expect(refusal(await addOn.ask())).toEqual([400, 'addon_page_incomplete']);
    expect((await addOn.ask()).body.fields).toEqual(['logo', 'about', 'languages', 'platforms', 'getUrl']);
    await addOn.fillIn();

    const page = (await addOn.now()).page;
    expect(page).toMatchObject({ about: ABOUT, texts: [], languages: ['en'], platforms: ['android', 'iphone'], isFree: false, getUrl: 'https://menu.example/get' });
    // Made anew: a square WebP for the logo, whatever was sent.
    const logo = await sharp(path.join(DIR, path.basename(page.logoUrl))).metadata();
    expect([logo.format, logo.width, logo.height]).toEqual(['webp', 512, 512]);

    const asked = ok(await addOn.ask()).addOn;
    expect(asked.check).toMatchObject({ state: 'waiting', isChecked: false });
    expect(refusal(await addOn.ask())).toEqual([409, 'addon_check_waiting']);
    expect(await news('addon_check_asked', admin)).toEqual(['The builder of "Menu Match" asks us to check it.']);
    expect(await names()).toEqual([DEJA_BU.name]);
    expect(refusal(await seen('menu-match'))).toEqual([404, 'addon_not_found']);

    const { slug } = ok(await sayYes(addOn));
    expect(slug).toBe('menu-match');
    expect(await news('addon_check_answered', addOn.builder)).toEqual(['"Menu Match" is now in the list of add-ons, where everybody can see it.']);
    expect(await names()).toEqual([DEJA_BU.name, 'Menu Match']);
    const shown = ok(await seen('menu-match')).addOn;
    expect(shown).toEqual({
      slug: 'menu-match', clientId: addOn.clientId, name: 'Menu Match', operator: 'Example Studio',
      purpose: 'Take a photo of the wine list, and see which wines fit you.', platforms: ['android', 'iphone'], isFree: false,
      cost: '3 € a month', logoUrl: page.logoUrl, comingSoon: false, checkedAt: expect.any(String), about: ABOUT, texts: [], languages: ['en'], website: 'https://menu.example/',
      privacyUrl: 'https://menu.example/privacy', getUrl: 'https://menu.example/get', pictures: page.pictures.map((p) => p.url),
      rights: ['identity', 'wishlist_add', 'wine_match'], needs: [],
    });
    expect(JSON.stringify(shown)).not.toContain('builder@menu.example');
  });

  test('our own app stands among the others, by the alphabet, with the mark and a page of its own', async () => {
    const page = ok(await seen(DEJA_BU_PAGE.slug)).addOn;
    expect(page).toMatchObject({ name: 'Déjà Bu', clientId: DEJA_BU.clientId, isFree: true, pictures: expect.any(Array), rights: expect.arrayContaining(['identity', 'wine_tell']), builtIn: true });
    expect([page.languages, page.texts]).toEqual([['en', 'de', 'fr'], DEJA_BU_PAGE.texts]);
    const addOn = await newAddOn('Cork Counter');
    await addOn.fillIn();
    ok(await addOn.ask());
    ok(await sayYes(addOn));
    expect(DEJA_BU_PAGE.getUrl).toBe('https://play.google.com/store/apps/details?id=app.cellarion.scan');
    expect(await names()).toEqual(['Cork Counter', DEJA_BU.name, 'Menu Match']);
    expect([page.comingSoon, page.checkedAt, page.getUrl]).toEqual([false, DEJA_BU_PAGE.checkedAt, DEJA_BU_PAGE.getUrl]);
  });

  test('one that is not out yet is shown as coming soon, without the mark, until it is checked', async () => {
    const addOn = await newAddOn('Wine Clock');
    await addOn.fillIn();
    ok(await addOn.page({ getUrl: '', comingSoon: true }));
    expect(refusal(await addOn.page({ comingSoon: 'yes' }))).toEqual([400, 'addon_field_invalid']);
    ok(await addOn.ask());
    ok(await sayYes(addOn));
    expect(await news('addon_check_answered', addOn.builder)).toEqual(['"Wine Clock" is now in the list of add-ons, where everybody can see that it is coming. When it is out, change its page and ask for the check.']);

    const now = await addOn.now();
    expect(now.check).toMatchObject({ state: 'coming', isShown: true, isChecked: false });
    expect(now.members.max).toBe(ADDON_LIMITS.membersUnchecked);
    expect((await names()).at(-1)).toBe('Wine Clock');
    expect(ok(await seen('wine-clock')).addOn).toMatchObject({ comingSoon: true, checkedAt: null, getUrl: null });
    // Whoever helps to try it reads that it is not checked.
    const helper = await newMember('helper-clock');
    expect((await consent(helper, addOn)).addOn).toMatchObject({ checked: false, checkedAt: null });

    // It is out: everybody sees the old page until somebody has tried it.
    ok(await addOn.page({ comingSoon: false }));
    expect((await addOn.ask()).body.fields).toEqual(['getUrl']);
    ok(await addOn.page({ getUrl: 'https://menu.example/clock' }));
    ok(await addOn.ask());
    expect((await addOn.now()).check).toMatchObject({ state: 'waiting', isShown: true, isChecked: false });
    expect(ok(await seen('wine-clock')).addOn.comingSoon).toBe(true);
    ok(await sayYes(addOn));
    expect(ok(await seen('wine-clock')).addOn).toMatchObject({ comingSoon: false, checkedAt: expect.any(String), getUrl: 'https://menu.example/clock' });
    expect(await addOn.now()).toMatchObject({ check: { state: 'checked', isChecked: true }, members: { max: null } });
    expect((await consent(helper, addOn)).addOn.checked).toBe(true);
  });

  test('one that is coming soon goes from the list when it becomes another one, or an admin takes it off', async () => {
    const addOn = await newAddOn('Slow Clock');
    await addOn.fillIn();
    ok(await addOn.page({ comingSoon: true }));
    ok(await addOn.ask());
    ok(await sayYes(addOn));
    ok(await addOn.edit({ operator: 'Somebody Else' }));
    expect((await addOn.now()).check).toMatchObject({ state: 'changed', isShown: false });
    expect(refusal(await seen('slow-clock'))).toEqual([404, 'addon_not_found']);
    ok(await addOn.edit({ operator: 'Example Studio' }));
    expect(ok(await seen('slow-clock')).addOn.comingSoon).toBe(true);
    // Behind Wine Clock, which is out, whatever the alphabet says.
    expect((await names()).at(-1)).toBe('Slow Clock');
    ok(await asAdmin('DELETE', addOn, '/check', { reason: REASON }));
    expect((await addOn.now()).check).toMatchObject({ state: 'refused', isShown: false });
    expect(refusal(await seen('slow-clock'))).toEqual([404, 'addon_not_found']);
  });

  test('an admin says yes only to what they have read', async () => {
    const addOn = await newAddOn('Late Change');
    await addOn.fillIn();
    expect(refusal(await sayYes(addOn))).toEqual([409, 'addon_check_not_asked']);
    ok(await addOn.ask());
    const read = (await inAdminList(addOn)).version;
    ok(await addOn.page({ about: `${ABOUT} And buy my book.` }));
    expect(refusal(await asAdmin('POST', addOn, '/check', { version: read }))).toEqual([409, 'addon_changed']);
    expect(refusal(await asAdmin('POST', addOn, '/check'))).toEqual([409, 'addon_changed']);
    // Its rights and addresses are in another row, which has no date of its own.
    for (const change of [{ scopes: ['identity', 'wine_match'] }, { redirectUris: ['https://other.example/cb'] }]) {
      const { version } = await inAdminList(addOn);
      await models.OAuthClient.updateOne({ clientId: addOn.clientId }, { $set: change });
      expect(refusal(await asAdmin('POST', addOn, '/check', { version }))).toEqual([409, 'addon_changed']);
    }
    // Two edits in one moment have one date.
    const { version } = await inAdminList(addOn);
    await models.AddOn.collection.updateOne({ clientId: addOn.clientId }, { $set: { 'page.getUrl': 'https://elsewhere.example/get' } });
    expect(refusal(await asAdmin('POST', addOn, '/check', { version }))).toEqual([409, 'addon_changed']);
    expect(refusal(await seen('late-change'))).toEqual([404, 'addon_not_found']);
  });

  test('a no has a reason, and the builder can ask again', async () => {
    const addOn = await newAddOn('Second Try');
    await addOn.fillIn();
    ok(await addOn.ask());
    expect(refusal(await asAdmin('POST', addOn, '/refuse', { reason: 'No.' }))).toEqual([400, 'addon_check_reason']);
    ok(await asAdmin('POST', addOn, '/refuse', { reason: REASON }));
    expect((await addOn.now()).check).toMatchObject({ state: 'refused', refused: { reason: REASON } });
    expect((await news('addon_check_answered', addOn.builder))[0]).toContain(REASON);
    ok(await addOn.ask());
    expect((await addOn.now()).check).toMatchObject({ state: 'waiting', refused: null });
    const left = ok(await addOn.of('DELETE', '/check')).addOn;
    expect(left.check.state).toBe('none');
  });

  test('asked, taken back and asked again, the admins hear of it once; after their answer, again', async () => {
    const addOn = await newAddOn('Ring Ring');
    await addOn.fillIn();
    const rings = async () => (await models.Notification.find({ type: 'addon_check_asked', user: admin._id }).lean()).filter((row) => row.message.includes('Ring Ring')).length;
    const settled = async (count) => { for (let tries = 0; tries < 100 && (await rings()) < count; tries += 1) await new Promise((r) => setTimeout(r, 50)); };
    for (let i = 0; i < 4; i += 1) {
      ok(await addOn.ask());
      if (i < 3) ok(await addOn.of('DELETE', '/check'));
    }
    await settled(1);
    ok(await asAdmin('POST', addOn, '/refuse', { reason: REASON }));
    ok(await addOn.ask());
    await settled(2);
    expect(await rings()).toBe(2);
    // Being told is no change of what waits.
    ok(await sayYes(addOn));
  });

  test('a changed page waits for its own yes, and everybody sees the old one until then', async () => {
    const addOn = await newAddOn('Slow Pour');
    await addOn.fillIn();
    ok(await addOn.ask());
    ok(await sayYes(addOn));
    const [old] = (await addOn.now()).page.pictures;

    ok(await addOn.page({ about: `${ABOUT}\nNow with sherry.`, pictures: [] }));
    expect(files()).toContain(old.name);
    let page = ok(await seen('slow-pour')).addOn;
    expect([page.about, page.pictures]).toEqual([ABOUT, [old.url]]);
    ok(await addOn.ask());
    // Waiting for a change, it still has the mark.
    expect((await addOn.now()).check).toMatchObject({ state: 'waiting', isChecked: true });
    ok(await asAdmin('POST', addOn, '/refuse', { reason: REASON }));
    expect((await addOn.now()).check).toMatchObject({ state: 'checked', refused: { reason: REASON } });

    ok(await addOn.ask());
    ok(await sayYes(addOn));
    page = ok(await seen('slow-pour')).addOn;
    expect([page.about, page.pictures]).toEqual([`${ABOUT}\nNow with sherry.`, []]);
    expect(files()).not.toContain(old.name);
  });

  test('an add-on that becomes another one loses the mark by itself', async () => {
    const addOn = await newAddOn('True Colours');
    await addOn.fillIn();
    ok(await addOn.ask());
    ok(await sayYes(addOn));
    const member = await newMember('member-colours');
    expect((await consent(member, addOn)).addOn).toMatchObject({ checked: true, checkedAt: expect.any(String) });

    // Less is fine, and so are other words; but beside the mark stand the ones that were read.
    ok(await addOn.edit({ rights: ['wine_match'], cost: 'Free for ever' }));
    expect((await addOn.now()).check.state).toBe('checked');
    expect((await consent(member, addOn)).addOn).toMatchObject({ checked: true, cost: '3 € a month' });

    for (const change of [{ operator: 'Somebody Else' }, { rights: ['wine_match', 'bottles_add'] }, { needs: ['wine_match'] }, { redirectUris: [REDIRECT, 'https://other.example/cb'] }, { website: 'https://other.example/' }]) {
      const before = await addOn.now();
      ok(await addOn.edit(change));
      expect([change, (await addOn.now()).check.state]).toEqual([change, 'changed']);
      expect(refusal(await seen('true-colours'))).toEqual([404, 'addon_not_found']);
      expect((await consent(member, addOn)).addOn).toMatchObject({ checked: false, checkedAt: null, cost: 'Free for ever' });
      // Put back as it was checked, it is that add-on again.
      const [field] = Object.keys(change);
      ok(await addOn.edit({ [field]: before[field] }));
      expect((await addOn.now()).check.state).toBe('checked');
    }
  });

  test('what it does not work without: its builder says it, and the approve page and its own page have those of its rights', async () => {
    const addOn = await newAddOn('Must Have');
    await addOn.fillIn();
    expect((await addOn.now()).needs).toEqual([]);
    // cellar_read is none of its rights, so it counts for nothing until it is.
    ok(await addOn.edit({ rights: ['wishlist_add', 'wine_match'], needs: ['cellar_read', 'wine_match'] }));
    expect((await addOn.now()).needs).toEqual(['wine_match']);
    ok(await addOn.ask());
    ok(await sayYes(addOn));
    expect(ok(await seen('must-have')).addOn).toMatchObject({ rights: ['identity', 'wishlist_add', 'wine_match'], needs: ['wine_match'] });
    const member = await newMember('member-must');
    expect(await consent(member, addOn)).toMatchObject({ needs: ['wine_match'], held: [] });
    // Needing less is still the add-on that was checked.
    ok(await addOn.edit({ needs: [] }));
    expect((await addOn.now()).check.state).toBe('checked');
    expect(await consent(member, addOn)).toMatchObject({ needs: [] });
  });

  test('the mark lifts the limit of members, and without it the limit is back for whoever is new', async () => {
    const addOn = await newAddOn('Full House');
    const crowd = await models.User.insertMany(Array.from({ length: ADDON_LIMITS.membersUnchecked }, (_, i) => ({ username: `crowd-${i}`, email: `crowd-${i}@contract.test`, password: PASSWORD_HASH })));
    await models.ApiToken.insertMany(crowd.map((user, i) => ({
      user: user._id, name: 'Full House', tokenHash: `crowd-hash-${i}`, tokenPrefix: 'cel_x', scopes: ['identity'], audience: 'api', origin: 'oauth',
      oauthClientId: addOn.clientId, expiresAt: new Date(Date.now() + 3600e3),
    })));
    const newcomer = await newMember('newcomer');
    expect((await consent(newcomer, addOn)).blocked.code).toBe('addon_full');
    expect((await addOn.now()).members).toEqual({ taken: ADDON_LIMITS.membersUnchecked, max: ADDON_LIMITS.membersUnchecked });

    await addOn.fillIn();
    ok(await addOn.ask());
    ok(await sayYes(addOn));
    expect((await consent(newcomer, addOn)).blocked).toBeNull();
    expect((await addOn.now()).members).toEqual({ taken: ADDON_LIMITS.membersUnchecked, max: null });

    ok(await asAdmin('DELETE', addOn, '/check', { reason: REASON }));
    expect((await consent(newcomer, addOn)).blocked.code).toBe('addon_full');
    expect(await names()).not.toContain('Full House');
    expect((await addOn.now()).check).toMatchObject({ state: 'refused', isChecked: false, refused: { reason: REASON } });
    expect(refusal(await asAdmin('DELETE', addOn, '/check', { reason: REASON }))).toEqual([409, 'addon_not_checked']);
  });

  test('the admins hear when one with many members is another one than they checked', async () => {
    const addOn = await newAddOn('Grown Up');
    await addOn.fillIn();
    ok(await addOn.ask());
    ok(await sayYes(addOn));
    const keysFor = (from, count) => models.ApiToken.insertMany(Array.from({ length: count }, (_, i) => ({
      user: new mongoose.Types.ObjectId(), name: 'Grown Up', tokenHash: `grown-${from + i}`, tokenPrefix: 'cel_x', scopes: ['identity'], audience: 'api', origin: 'oauth',
      oauthClientId: addOn.clientId, expiresAt: new Date(Date.now() + 3600e3),
    })));
    const lost = async () => (await models.Notification.find({ title: 'An add-on has changed since its check' }).lean()).map((row) => row.message);
    await keysFor(0, ADDON_LIMITS.membersUnchecked);
    ok(await addOn.edit({ operator: 'Somebody Else' }));
    ok(await addOn.edit({ operator: 'Example Studio' }));
    await keysFor(100, 1);
    ok(await addOn.edit({ operator: 'Somebody Else' }));
    for (let tries = 0; tries < 100 && !(await lost()).length; tries += 1) await new Promise((r) => setTimeout(r, 50));
    expect(await lost()).toEqual([`"Grown Up" has ${ADDON_LIMITS.membersUnchecked + 1} members and is not what Cellarion checked any more. Have a look at what changed.`]);
  });

  test('a stopped add-on is not in the list, and comes back with its page', async () => {
    const addOn = await newAddOn('Half Empty');
    await addOn.fillIn();
    ok(await addOn.ask());
    ok(await sayYes(addOn));
    ok(await asAdmin('POST', addOn, '/stop', { reason: REASON }));
    expect(refusal(await seen('half-empty'))).toEqual([404, 'addon_not_found']);
    expect(refusal(await addOn.ask())).toEqual([409, 'addon_stopped']);
    ok(await asAdmin('POST', addOn, '/start'));
    expect(ok(await seen('half-empty')).addOn.name).toBe('Half Empty');
  });

  test('pictures that were public are gone from their addresses once the page is taken down, and the builder still has them', async () => {
    for (const [name, takeDown] of [['Taken Back', (addOn) => asAdmin('DELETE', addOn, '/check', { reason: REASON })], ['Stopped Short', (addOn) => asAdmin('POST', addOn, '/stop', { reason: REASON })]]) {
      const addOn = await newAddOn(name);
      await addOn.fillIn();
      ok(await addOn.ask());
      ok(await sayYes(addOn));
      const addresses = async () => { const { page } = await addOn.now(); return [page.logoUrl, ...page.pictures.map((picture) => picture.url)].map((url) => path.basename(url)); };
      const [were, count] = [await addresses(), files().length];
      ok(await takeDown(addOn));
      const are = await addresses();
      expect([name, are.length, are.filter((file) => were.includes(file))]).toEqual([name, 2, []]);
      expect(files()).toEqual(expect.arrayContaining(are));
      expect([name, files().filter((file) => were.includes(file)), files().length]).toEqual([name, [], count]);
    }
  });

  test('nothing can be put on the page of a stopped add-on', async () => {
    const addOn = await newAddOn('Shut Down');
    ok(await asAdmin('POST', addOn, '/stop', { reason: REASON }));
    const count = files().length;
    for (const kind of ['logo', 'picture']) expect(refusal(await addOn.upload(kind))).toEqual([409, 'addon_stopped']);
    expect(files()).toHaveLength(count);
  });

  test('two names can want one address, and a name can have none in Latin letters', async () => {
    const slugs = [];
    for (const name of ['Vin Café', 'Vin-Cafè 2 go', 'ワイン帳', 'Connect']) {
      const addOn = await newAddOn(name);
      await addOn.fillIn();
      ok(await addOn.ask());
      slugs.push(ok(await sayYes(addOn)).slug);
    }
    expect(slugs).toEqual(['vin-cafe', 'vin-cafe-2-go', expect.stringMatching(/^add-on-[0-9a-f]{6}$/), 'connect-2']);
  });

  test('only pictures get in, no more than fit, and none stays when nobody uses it', async () => {
    const before = files().length;
    const addOn = await newAddOn('Picture Book');
    // No pictures, where there is no page yet.
    expect(ok(await addOn.page({ pictures: [] })).addOn.page.pictures).toEqual([]);
    // A small file that opens to more than any screen shows.
    const huge = await sharp({ create: { width: 5000, height: 3500, channels: 3, background: '#2e6aa3' } }).png().toBuffer();
    for (const bytes of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), Buffer.from('not a picture at all'), Buffer.alloc(6 * 1024 * 1024), huge]) {
      for (const kind of ['picture', 'logo']) expect(refusal(await addOn.upload(kind, bytes))).toEqual([400, 'addon_picture_invalid']);
    }
    expect(refusal(await addOn.of('POST', '/pictures?kind=logo'))).toEqual([400, 'addon_picture_invalid']);
    const sent = await Promise.all(Array.from({ length: 6 }, () => addOn.upload('picture')));
    expect(sent.map((res) => res.status).sort()).toEqual([201, 201, 201, 201, 400, 400]);
    expect(files()).toHaveLength(before + 4);

    // In another order, and one less. A name from elsewhere is refused.
    const [a, b, c, d] = (await addOn.now()).page.pictures.map((p) => p.name);
    expect(refusal(await addOn.page({ pictures: [a, 'somebody-elses.webp'] }))).toEqual([400, 'addon_field_invalid']);
    const saved = ok(await addOn.page({ pictures: [d, a, b] })).addOn;
    expect(saved.page.pictures.map((p) => p.name)).toEqual([d, a, b]);
    expect(files()).not.toContain(c);

    ok(await addOn.upload('logo'), 201);
    const first = path.basename((await addOn.now()).page.logoUrl);
    ok(await addOn.upload('logo'), 201);
    expect(files()).not.toContain(first);

    ok(await addOn.of('DELETE', '', { json: { password: PASSWORD } }));
    expect(files()).toHaveLength(before);
  });

  test('the daily sweep takes the files that no add-on names, and none that is new', async () => {
    const { sweepPictures } = require('../services/addOnPictures');
    const addOn = await newAddOn('Tidy House');
    await addOn.fillIn();
    ok(await addOn.ask());
    ok(await sayYes(addOn));
    // Not on the builder's page any more, and still on the one everybody sees.
    ok(await addOn.page({ pictures: [] }));
    const kept = files();
    const put = (name, hoursAgo) => {
      fs.writeFileSync(path.join(DIR, name), 'x');
      const at = new Date(Date.now() - hoursAgo * 3600e3);
      fs.utimesSync(path.join(DIR, name), at, at);
    };
    for (const name of kept) fs.utimesSync(path.join(DIR, name), new Date(0), new Date(0));
    put('left-behind.webp', 2);
    put('on-its-way.webp', 0);
    expect(await sweepPictures()).toBe(1);
    expect(files().sort()).toEqual([...kept, 'on-its-way.webp'].sort());
    fs.rmSync(path.join(DIR, 'on-its-way.webp'));
    // A database that is still empty, or the wrong one, names no file: nothing is deleted then.
    put('left-behind.webp', 2);
    const nobody = jest.spyOn(models.User, 'exists').mockResolvedValue(null);
    expect(await sweepPictures()).toBe(0);
    nobody.mockRestore();
    expect(await sweepPictures()).toBe(1);
  });

  test('somebody else\'s add-on is not there for a builder, and an ordinary member checks nothing', async () => {
    const addOn = await newAddOn('Mine Alone');
    const other = await newMember('other');
    for (const [method, address, options] of [['PUT', '/page', { json: { about: ABOUT } }], ['POST', '/pictures', { file: { bytes: png } }], ['POST', '/check', {}], ['DELETE', '/check', {}]]) {
      expect(refusal(await call(method, `/api/add-ons/${addOn.id}${address}`, { key: other.session, ...options }))).toEqual([404, 'addon_not_found']);
    }
    for (const [method, action] of [['POST', '/check'], ['POST', '/refuse'], ['DELETE', '/check']]) {
      expect((await call(method, `/api/admin/add-ons/${addOn.clientId}${action}`, { key: other.session, json: { reason: REASON } })).status).toBe(403);
    }
    // Our own app has no builder, so there is no check to give or take.
    expect(refusal(await asAdmin('DELETE', DEJA_BU, '/check', { reason: REASON }))).toEqual([404, 'addon_not_found']);
  });

  test('what a builder writes is judged like everything else about an add-on', async () => {
    const addOn = await newAddOn('Strict Words');
    for (const [body, code] of [
      [{ about: 'x'.repeat(2001) }, 'addon_field_invalid'], [{ about: 'Hidden\u200b text' }, 'addon_field_invalid'],
      [{ platforms: ['fridge'] }, 'addon_field_invalid'], [{ isFree: 'yes' }, 'addon_field_invalid'],
      [{ getUrl: 'http://menu.example/' }, 'addon_https_required'], [{ getUrl: 'javascript:alert(1)' }, 'addon_https_required'],
      [{ getUrl: 'https://scan.cellarion.app/' }, 'addon_https_required'],
    ]) expect([body, ...refusal(await addOn.page(body))]).toEqual([body, 400, code]);
    // Unfinished is fine while it is only the builder's.
    expect(ok(await addOn.page({ about: 'Soon.', getUrl: '' })).addOn.page).toMatchObject({ about: 'Soon.', getUrl: '' });
  });

  test('its texts in more languages: finished before the check, read by the admin, and shown only after the yes', async () => {
    const french = { language: 'fr', purpose: 'Photographiez la carte des vins, et voyez lesquels vous vont.', about: 'Au restaurant, quarante vins sur la carte ?\n\nMenu Match met les plus proches de vos goûts en haut.' };
    const german = { language: 'de', purpose: 'Die Weinkarte fotografieren und sehen, was passt.', about: 'Vierzig Weine auf der Karte? Die passenden stehen oben.' };
    const addOn = await newAddOn('Carte Match');
    await addOn.fillIn();

    // Unfinished is fine while it is only the builder's, and in the order of the list whatever was sent.
    const saved = ok(await addOn.page({ texts: [{ ...french, about: '' }, german], languages: ['fr', 'en'] })).addOn.page;
    expect([saved.texts, saved.languages]).toEqual([[german, { ...french, about: '' }], ['en', 'fr']]);
    const asked = await addOn.ask();
    expect([...refusal(asked), asked.body.fields]).toEqual([400, 'addon_page_incomplete', ['texts']]);
    ok(await addOn.page({ texts: [french, german] }));
    ok(await addOn.ask());

    // What the admin read is every language: a word changed in one of them is another add-on.
    const read = await inAdminList(addOn);
    expect(read.page.texts).toEqual([german, french]);
    ok(await addOn.page({ texts: [{ ...french, purpose: 'Achetez mon livre sur le vin.' }, german] }));
    expect(refusal(await asAdmin('POST', addOn, '/check', { version: read.version }))).toEqual([409, 'addon_changed']);
    ok(await addOn.page({ texts: [french, german] }));
    const { slug } = ok(await sayYes(addOn));

    const everybody = async () => {
      const inList = ok(await call('GET', '/api/add-ons/directory')).addOns.find((one) => one.slug === slug);
      const page = ok(await seen(slug)).addOn;
      return [inList.texts, page.texts, page.languages, (await consent(addOn.builder, addOn)).addOn.texts];
    };
    const purposes = [german, french].map(({ language, purpose }) => ({ language, purpose }));
    expect(await everybody()).toEqual([purposes, [german, french], ['en', 'fr'], purposes]);
    // A change is the builder's own until its own yes.
    ok(await addOn.page({ texts: [], languages: ['en'] }));
    expect(await everybody()).toEqual([purposes, [german, french], ['en', 'fr'], purposes]);
  });

  test('a text in every language at its full length gets in; a language twice, an unknown one and hidden characters do not', async () => {
    const addOn = await newAddOn('Many Tongues');
    const full = LANGUAGES.map((language) => ({ language, purpose: '酒'.repeat(200), about: '酒'.repeat(2000) }));
    expect(ok(await addOn.page({ about: '酒'.repeat(2000), texts: full })).addOn.page.texts).toEqual(full);
    const one = { language: 'fr', purpose: 'Une phrase sur le vin.', about: 'Un peu plus sur le vin.' };
    for (const [body, field] of [
      [{ texts: [one, one] }, 'texts'], [{ texts: [{ ...one, language: 'xx' }] }, 'texts'], [{ texts: [null] }, 'texts'], [{ texts: 'fr' }, 'texts'],
      [{ texts: [{ ...one, purpose: 'x'.repeat(201) }] }, 'purpose'], [{ texts: [{ ...one, purpose: 'Two\nlines' }] }, 'purpose'],
      [{ texts: [{ ...one, about: 'Hidden\u200b text' }] }, 'about'], [{ languages: ['xx'] }, 'languages'], [{ languages: 'fr' }, 'languages'],
    ]) {
      const res = await addOn.page(body);
      expect([body, ...refusal(res), res.body.field]).toEqual([body, 400, 'addon_field_invalid', field]);
    }
  });

  test('closed while add-ons are not open to everybody', async () => {
    featureFlags.set({ addOns: { state: 'off' } });
    try {
      for (const address of ['/api/add-ons/directory', `/api/add-ons/directory/${DEJA_BU_PAGE.slug}`]) {
        expect(await call('GET', address)).toEqual({ status: 404, body: { error: 'Route not found' } });
      }
    } finally {
      featureFlags.set({ addOns: { state: 'everyone' } });
    }
  });
});
