/**
 * services/addOnOps — registering an add-on and looking after it.
 *
 * WHY THIS TEST EXISTS:
 * An add-on is two rows and the keys members hold for it, written one after
 * the other without a transaction. What a member is told about an add-on, and
 * what it may do, must hold whichever of those writes fails:
 *  - a refused name changes nothing, or the consent screen would show another
 *    add-on's name;
 *  - a right that was taken off leaves every live key, also when the first try
 *    stopped half-way and the second save sees no difference;
 *  - a registration whose client row fails gives the name back;
 *  - a removal that stopped is finished by removing again;
 *  - the cap holds when registrations are sent at once.
 * And the secret is answered once: its hash is in no answer, audit row or
 * export.
 *
 * The real models with their reads and writes replaced by small in-memory
 * collections that apply the filters and updates the service sends.
 * routes/addOns.mongo.test.js runs the same service on a database.
 */

jest.mock('./audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('./eventBus', () => ({ dropToken: jest.fn() }));
process.env.FRONTEND_URL = 'https://cellar.example';

const crypto = require('crypto');
const mongoose = require('mongoose');
const AddOn = require('../models/AddOn');
const ApiToken = require('../models/ApiToken');
const OAuthClient = require('../models/OAuthClient');
const User = require('../models/User');
const { CURRENT_ADDON_RULES_VERSION } = require('../config/legal');
const { nameKey } = require('../utils/addOnName');
const { logAudit, logger } = require('./audit');
const eventBus = require('./eventBus');
const {
  CLIENT_FIELDS, addOnView, listAddOns, registerAddOn, updateAddOn, replaceSecret, removeAddOn, endAddOn,
} = require('./addOnOps');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const REQ = { ip: '203.0.113.7' };
const OWNER = new mongoose.Types.ObjectId();
const OTHER = new mongoose.Types.ObjectId();
const PASSWORD = 'the right one';

// ── The in-memory collections ───────────────────────────────────────────────

let db; // { AddOn: [], OAuthClient: [], ApiToken: [] }
let steps; // every read and write, in order: 'AddOn.create'
let failing; // { 'OAuthClient.create': error }: what the database answers instead

const same = (a, b) => String(a ?? null) === String(b ?? null);
const matches = (row, filter) => Object.entries(filter).every(([key, wanted]) => {
  if (wanted && wanted.$in) return wanted.$in.some((v) => same(v, row[key]));
  return same(wanted, row[key]);
});
const apply = (row, { $set = {}, $pull = {} }) => {
  Object.assign(row, $set);
  for (const [key, { $nin }] of Object.entries($pull)) row[key] = row[key].filter((v) => $nin.includes(v));
};

function replaceModel(Model, name, { unique } = {}) {
  const rows = () => db[name];
  const step = (op) => {
    steps.push(`${name}.${op}`);
    if (failing[`${name}.${op}`]) throw failing[`${name}.${op}`];
  };
  const refuseTaken = (value, self) => {
    if (unique && value !== undefined && rows().some((r) => r !== self && r[unique] === value)) {
      throw Object.assign(new Error('E11000'), { code: 11000, keyPattern: { [unique]: 1 } });
    }
  };
  // A read answers copies, and only the fields that were asked for.
  const query = (run) => {
    let picked = null;
    const copy = (row) => (row && picked ? Object.fromEntries(Object.entries(row).filter(([k]) => picked.includes(k))) : row && { ...row });
    const q = {
      select: (fields) => { picked = ['_id', ...fields.split(' ')]; return q; },
      sort: () => q,
      limit: () => q,
      lean: async () => { const found = run(); return Array.isArray(found) ? found.map(copy) : copy(found); },
    };
    return q;
  };
  const on = (method, fn) => jest.spyOn(Model, method).mockImplementation(fn);
  on('find', (filter) => query(() => { step('find'); return rows().filter((r) => matches(r, filter)); }));
  on('findOne', (filter) => query(() => { step('findOne'); return rows().find((r) => matches(r, filter)) || null; }));
  on('countDocuments', async (filter) => { step('countDocuments'); return rows().filter((r) => matches(r, filter)).length; });
  on('create', async (doc) => {
    step('create');
    refuseTaken(doc[unique]);
    const row = { _id: new mongoose.Types.ObjectId(), ...doc };
    rows().push(row);
    return { ...row };
  });
  on('findOneAndUpdate', (filter, update) => query(() => {
    step('findOneAndUpdate');
    const row = rows().find((r) => matches(r, filter));
    if (!row) return null;
    refuseTaken(update.$set[unique], row);
    apply(row, update);
    return row;
  }));
  on('updateOne', async (filter, update) => {
    step('updateOne');
    const row = rows().find((r) => matches(r, filter));
    if (row) apply(row, update);
    return { matchedCount: row ? 1 : 0 };
  });
  on('updateMany', async (filter, update) => {
    step('updateMany');
    const found = rows().filter((r) => matches(r, filter));
    found.forEach((r) => apply(r, update));
    return { modifiedCount: found.length };
  });
  on('deleteOne', async (filter) => {
    step('deleteOne');
    db[name] = rows().filter((r) => !matches(r, filter));
    return {};
  });
}

let account;
beforeEach(() => {
  jest.clearAllMocks();
  db = { AddOn: [], OAuthClient: [], ApiToken: [] };
  steps = [];
  failing = {};
  replaceModel(AddOn, 'AddOn', { unique: 'nameKey' });
  replaceModel(OAuthClient, 'OAuthClient', { unique: 'clientId' });
  replaceModel(ApiToken, 'ApiToken');
  account = { _id: OWNER, password: 'bcrypt', comparePassword: jest.fn(async (p) => p === PASSWORD) };
  jest.spyOn(User, 'findById').mockImplementation(async () => account);
  jest.spyOn(User, 'exists').mockImplementation(async ({ _id, ...filter }) => (matches(account, filter) ? { _id } : null));
});
afterEach(() => jest.restoreAllMocks());

// ── The world of a test ─────────────────────────────────────────────────────

const FORM = {
  name: 'Cellar Planner',
  purpose: 'Plans where new bottles go before you buy them.',
  operator: 'Example AB',
  website: 'https://planner.example/',
  privacyUrl: 'https://planner.example/privacy',
  contactEmail: 'hello@planner.example',
  cost: 'Free',
  rights: ['wishlist_add', 'wine_match'],
  redirectUris: ['https://planner.example/callback'],
};
const BODY = { ...FORM, runsOn: 'server', acceptRules: true, password: PASSWORD };

const register = (over = {}, userId = OWNER) => registerAddOn({ req: REQ }, userId, { ...BODY, ...over });
const update = (id, over, userId = OWNER) => updateAddOn({ req: REQ }, userId, String(id), { password: PASSWORD, ...over });
const secret = (id, over = {}, userId = OWNER) => replaceSecret({ req: REQ }, userId, String(id), { password: PASSWORD, ...over });
const remove = (id, over = {}, userId = OWNER) => removeAddOn({ req: REQ }, userId, String(id), { password: PASSWORD, ...over });

/** Register an add-on, then forget that it happened: what a test looks at starts here. */
async function anAddOn(over) {
  const { addOn, clientSecret } = await register(over);
  steps.length = 0;
  jest.clearAllMocks();
  return { ...addOn, clientSecret };
}
const rowOf = ({ id }) => db.AddOn.find((r) => same(r._id, id));
const clientRowOf = ({ clientId }) => db.OAuthClient.find((r) => r.clientId === clientId);

/** A key as a member holds it for an add-on. */
function aKey(clientId, over = {}) {
  const key = {
    _id: new mongoose.Types.ObjectId(), user: OTHER, name: 'Cellar Planner', origin: 'oauth', audience: 'api', oauthClientId: clientId,
    scopes: ['identity', 'wishlist_add', 'wine_match'], revokedAt: null, ...over,
  };
  db.ApiToken.push(key);
  return key;
}

const refusal = (status, code, fields = {}) => ({ error: { status, message: expect.any(String), code, ...fields } });
const auditRows = (action) => logAudit.mock.calls.filter((call) => call[1] === action);
const WRITES = /\.(create|findOneAndUpdate|updateOne|updateMany|deleteOne)$/;
const writes = () => steps.filter((s) => WRITES.test(s));

// ── What a body may hold ────────────────────────────────────────────────────

const NAME_INVALID = refusal(400, 'addon_name_invalid', { min: 2, max: 60 });
const NAME_RESERVED = refusal(400, 'addon_name_reserved');
const NAME_CHARACTERS = refusal(400, 'addon_name_characters');
const HTTPS_REQUIRED = refusal(400, 'addon_https_required');
const EMAIL_INVALID = refusal(400, 'addon_email_invalid');
const ADDRESSES_INVALID = refusal(400, 'addon_return_addresses_invalid', { max: 5 });
const fieldInvalid = (field) => refusal(400, 'addon_field_invalid', { field });
const rightInvalid = (right) => refusal(400, 'addon_rights_invalid', { right });
const NOT_TEXT = [undefined, null, 7, ['Cellar Planner'], { $ne: null }];

const REFUSED = [
  ...NOT_TEXT.map((value) => ['name', value, NAME_INVALID]),
  ['name', 'A', NAME_INVALID],
  ['name', '  A  ', NAME_INVALID],
  ['name', '!!', NAME_INVALID],
  ['name', 'x'.repeat(61), NAME_INVALID],
  ['name', 'My Cellarion', NAME_RESERVED],
  ['name', 'CeIIarion', NAME_RESERVED],
  ['name', 'Déjà Bu App', NAME_RESERVED],
  ['name', 'Cel\u200blar', NAME_CHARACTERS],
  ['name', '\u0421ellar Planner', NAME_CHARACTERS],
  ['name', 'Cellar Planner \u2713', NAME_CHARACTERS],
  ...NOT_TEXT.map((value) => ['operator', value, fieldInvalid('operator')]),
  ['operator', 'A', fieldInvalid('operator')],
  ['operator', '...', fieldInvalid('operator')],
  ['operator', 'x'.repeat(81), fieldInvalid('operator')],
  ['operator', 'Cellarion AB', NAME_RESERVED],
  ['operator', 'Deja Bu', NAME_RESERVED],
  ['operator', 'Example\nAB', NAME_CHARACTERS],
  ['operator', '\u2705 Example AB', NAME_CHARACTERS],
  ...NOT_TEXT.map((value) => ['purpose', value, fieldInvalid('purpose')]),
  ['purpose', 'Too short', fieldInvalid('purpose')],
  ['purpose', 'x'.repeat(201), fieldInvalid('purpose')],
  ['purpose', 'Adds notes\nto a wine', fieldInvalid('purpose')],
  ['purpose', 'Adds notes \u202eto a wine', fieldInvalid('purpose')],
  ...NOT_TEXT.map((value) => ['cost', value, fieldInvalid('cost')]),
  ['cost', '   ', fieldInvalid('cost')],
  ['cost', 'x'.repeat(121), fieldInvalid('cost')],
  ['cost', 'Fr\u200bee', fieldInvalid('cost')],
  ...['website', 'privacyUrl'].flatMap((field) => [
    ...NOT_TEXT.map((value) => [field, value, HTTPS_REQUIRED]),
    [field, 'planner.example', HTTPS_REQUIRED],
    [field, 'http://planner.example', HTTPS_REQUIRED],
    [field, 'javascript:alert(1)', HTTPS_REQUIRED],
    [field, 'https://anna@planner.example', HTTPS_REQUIRED],
    [field, 'https://:pw@planner.example', HTTPS_REQUIRED],
    // This server's own pages are not the add-on's.
    [field, 'https://cellar.example/privacy', HTTPS_REQUIRED],
    [field, 'https://www.cellar.example/privacy', HTTPS_REQUIRED],
    [field, 'https://cellar.example../privacy', HTTPS_REQUIRED],
    [field, 'https://CELLAR.example.:443', HTTPS_REQUIRED],
    // Nor are those of our own app.
    [field, 'https://scan.cellarion.app/privacy', HTTPS_REQUIRED],
    [field, `https://planner.example/${'x'.repeat(300)}`, fieldInvalid(field)],
    // Short as typed, too long as it would be stored.
    [field, `https://planner.example/${'å'.repeat(60)}`, fieldInvalid(field)],
  ]),
  ...NOT_TEXT.map((value) => ['contactEmail', value, EMAIL_INVALID]),
  ['contactEmail', 'planner.example', EMAIL_INVALID],
  ['contactEmail', 'a@planner.example\nBcc: b@planner.example', EMAIL_INVALID],
  ['rights', 'wishlist_add', rightInvalid('wishlist_add')],
  ['rights', null, rightInvalid('null')],
  ['rights', { length: 1 }, rightInvalid('{"length":1}')],
  // The wide right cannot be asked for, and the scopes of the other keys are no rights at all.
  ['rights', ['wishlist_add', 'write'], rightInvalid('write')],
  ['rights', ['read'], rightInvalid('read')],
  ['rights', [{ $ne: null }], rightInvalid('{"$ne":null}')],
  ['rights', ['x'.repeat(500)], rightInvalid('x'.repeat(40))],
  ['needs', null, rightInvalid('null')],
  ['needs', ['wishlist_add', 'write'], rightInvalid('write')],
  ...[undefined, null, [], 'https://planner.example/callback', { 0: 'https://planner.example/callback', length: 1 }]
    .map((value) => ['redirectUris', value, ADDRESSES_INVALID]),
  ['redirectUris', Array(6).fill('https://planner.example/callback'), ADDRESSES_INVALID],
  ...[
    7, { $ne: null }, '', 'planner.example/callback', 'http://planner.example/callback', 'planner://callback',
    'https://planner.example/callback#', 'https://planner.example/callback#token', 'https://anna@planner.example/callback',
    'https://anna:pw@planner.example/callback', ' https://planner.example/callback', 'https://planner.example/call back',
    'https://pl\u0430nner.example/callback', `https://planner.example/${'x'.repeat(477)}`,
    'https://cellar.example/api/mcp/oauth/authorize?client_id=addon_other', 'https://cellar.example./callback', 'https://www.cellar.example/callback',
    'https://scan.cellarion.app/connected',
  ].map((uri) => ['redirectUris', ['https://planner.example/ok', uri], ADDRESSES_INVALID]),
];

describe('a field that breaks its rule is refused before anything is asked of the database', () => {
  test.each(REFUSED)('%s = %j', async (field, value, expected) => {
    expect(await register({ [field]: value })).toEqual(expected);
    expect(steps).toEqual([]);
    expect(User.findById).not.toHaveBeenCalled();
  });

  test.each(REFUSED.filter(([, value]) => value !== undefined))('also when it is changed: %s = %j', async (field, value, expected) => {
    const addOn = await anAddOn();
    expect(await update(addOn.id, { [field]: value })).toEqual(expected);
    expect(writes()).toEqual([]);
  });

  test.each([undefined, null, 'browser', ['server'], { $ne: null }])('runsOn = %j', async (runsOn) => {
    expect(await register({ runsOn })).toEqual(refusal(400, 'addon_runs_on_invalid'));
    expect(steps).toEqual([]);
  });

  // Only a real yes: 'false' is a string that is true.
  test.each([undefined, false, 'true', 'false', 1])('acceptRules = %j', async (acceptRules) => {
    expect(await register({ acceptRules })).toEqual(refusal(400, 'addon_rules_required'));
    expect(steps).toEqual([]);
  });
});

test('what a field may hold is kept: at the limits, trimmed, and the return addresses exactly as typed', async () => {
  const redirectUris = [
    'https://planner.example/callback?from=app', 'https://PLANNER.example:443/Callback', 'http://localhost:4321/cb', 'http://127.0.0.1/cb',
    `https://planner.example/${'x'.repeat(476)}`,
  ];
  const { addOn } = await register({
    name: ` ${'x'.repeat(60)} `, purpose: '  Works with Cellarion  ', operator: 'x'.repeat(80), cost: 'x',
    website: ' https://PLÅNNER.example ', contactEmail: ' Hello@planner.example ', redirectUris,
  });
  expect(redirectUris[4]).toHaveLength(500);
  expect(addOn).toMatchObject({
    name: 'x'.repeat(60), purpose: 'Works with Cellarion', operator: 'x'.repeat(80), cost: 'x',
    website: 'https://xn--plnner-jua.example/', contactEmail: 'Hello@planner.example', redirectUris,
  });
});

test('an address whose host only ends like this server\'s is not this server', async () => {
  const redirectUris = ['https://my-cellar.example/callback'];
  const { addOn } = await register({ website: 'https://my-cellar.example/', redirectUris });
  expect(addOn).toMatchObject({ website: 'https://my-cellar.example/', redirectUris });
});

test('another port of this server is this server, unless it has a port of its own: then the add-on can be the service next to it', async () => {
  const beside = { website: 'https://cellar.example:8443/', redirectUris: ['https://cellar.example:8443/callback'] };
  expect(await register(beside)).toEqual(HTTPS_REQUIRED);
  process.env.FRONTEND_URL = 'https://cellar.example:5443';
  try {
    expect((await register(beside)).addOn).toMatchObject(beside);
    expect(await register({ website: 'https://cellar.example:5443/' })).toEqual(HTTPS_REQUIRED);
  } finally {
    process.env.FRONTEND_URL = 'https://cellar.example';
  }
});

test.each([
  ['identity may be sent', ['identity', 'wine_match']],
  ['the order and a repeat do not matter', ['wine_match', 'wine_match']],
])('rights: %s', async (_label, rights) => {
  const { addOn } = await register({ rights });
  expect(addOn.rights).toEqual(['identity', 'wine_match']);
  expect(clientRowOf(addOn).scopes).toEqual(['wine_match']);
});

test('an add-on that asks for no right gets identity alone', async () => {
  for (const [name, rights] of [['Cellar One', undefined], ['Cellar Two', []]]) {
    const { addOn } = await register({ name, rights });
    expect(addOn.rights).toEqual(['identity']);
    expect(clientRowOf(addOn).scopes).toEqual([]);
  }
});

// ── The password ────────────────────────────────────────────────────────────

describe.each([
  ['registering', () => (over) => register({ name: 'Another One', ...over })],
  ['changing', (addOn) => (over) => update(addOn.id, { cost: '3 € a month', ...over })],
  ['a new secret', (addOn) => (over) => secret(addOn.id, over)],
  ['removing', (addOn) => (over) => remove(addOn.id, over)],
])('%s confirms the password', (_label, actionOn) => {
  let act;
  beforeEach(async () => { act = actionOn(await anAddOn()); });
  const failedRow = (reason) => [REQ, 'addon.confirm_failed', { type: 'user', id: OWNER }, { reason }];

  test.each([undefined, '', null, { $ne: null }, ['x']])('none is given: %j', async (password) => {
    expect(await act({ password })).toEqual(refusal(400, 'password_confirmation_required'));
    expect(writes()).toEqual([]);
    expect(User.findById).not.toHaveBeenCalled();
  });

  test('a wrong one is a 403 with its audit row, and changes nothing', async () => {
    expect(await act({ password: 'wrong' })).toEqual(refusal(403, 'password_incorrect'));
    expect(writes()).toEqual([]);
    expect(logAudit.mock.calls).toEqual([failedRow('incorrect_password')]);
  });

  test('an account without one is told so, with its audit row', async () => {
    account.password = undefined;
    expect(await act({})).toEqual(refusal(403, 'no_password'));
    expect(writes()).toEqual([]);
    expect(logAudit.mock.calls).toEqual([failedRow('no_password')]);
  });

  test('an account that is gone is answered, not crashed on', async () => {
    account = null;
    expect(await act({})).toEqual({ error: { status: 404, message: 'User not found' } });
    expect(writes()).toEqual([]);
  });
});

test('a wrong password does not tell whether a name is taken or the cap is reached', async () => {
  await register();
  steps.length = 0;
  expect(await register({ password: 'wrong' })).toEqual(refusal(403, 'password_incorrect'));
  expect(steps).toEqual([]);
});

// ── Registering ─────────────────────────────────────────────────────────────

describe('registering', () => {
  test('one that runs on a server: two rows, the secret in the answer and only its hash stored', async () => {
    const result = await register();

    const [row] = db.AddOn;
    const { rights: _rights, redirectUris: _uris, ...own } = FORM;
    expect(row).toEqual({
      ...own, needs: [], _id: expect.anything(), owner: OWNER, nameKey: nameKey('Cellar Planner'), clientId: expect.stringMatching(/^addon_[a-f0-9]{48}$/),
      rulesVersion: CURRENT_ADDON_RULES_VERSION, rulesAcceptedAt: expect.any(Date),
    });
    // No expiresAt: the index on it would delete the add-on after a month.
    expect(db.OAuthClient).toEqual([{
      _id: expect.anything(), clientId: row.clientId, audience: 'api', scopes: ['wishlist_add', 'wine_match'], clientName: 'Cellar Planner',
      redirectUris: FORM.redirectUris, tokenEndpointAuthMethod: 'client_secret_basic', clientSecretHash: sha256(result.clientSecret),
      memberIdSalt: expect.stringMatching(/^[a-f0-9]{64}$/),
    }]);
    expect(result).toEqual({
      addOn: {
        ...FORM, id: row._id, clientId: row.clientId, runsOn: 'server', rights: ['identity', 'wishlist_add', 'wine_match'], needs: [],
        rulesVersion: CURRENT_ADDON_RULES_VERSION, rulesAcceptedAt: row.rulesAcceptedAt, createdAt: undefined, updatedAt: undefined, incomplete: false, stopped: null,
        page: { about: '', texts: [], languages: [], platforms: [], isFree: false, comingSoon: false, getUrl: '', logoUrl: null, pictures: [] },
        check: { state: 'none', isShown: false, isChecked: false, askedAt: null, checkedAt: null, refused: null }, slug: null,
      },
      clientSecret: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(logAudit.mock.calls).toEqual([[REQ, 'addon.registered', { type: 'addOn', id: row._id },
      { name: 'Cellar Planner', clientId: row.clientId, rights: ['identity', 'wishlist_add', 'wine_match'] }]]);
  });

  test('one that runs on a device has no secret', async () => {
    const result = await register({ runsOn: 'device' });
    expect(result.addOn.runsOn).toBe('device');
    expect(result).not.toHaveProperty('clientSecret');
    expect(db.OAuthClient[0]).toMatchObject({ tokenEndpointAuthMethod: 'none', clientSecretHash: null });
  });

  test('the add-on row is written first: only it can be refused', async () => {
    await register();
    expect(steps).toEqual(['AddOn.countDocuments', 'AddOn.find', 'OAuthClient.find', 'AddOn.create', 'OAuthClient.create', 'AddOn.countDocuments']);
  });

  test('what only the server decides is not read from the body', async () => {
    const { addOn } = await register({
      owner: OTHER, nameKey: 'mine', clientId: 'addon_mine', rulesVersion: '1999', rulesAcceptedAt: 0, _id: 'x',
      audience: 'mcp', clientSecretHash: 'known', memberIdSalt: 'known', tokenEndpointAuthMethod: 'none', expiresAt: 1,
    });
    expect(rowOf(addOn)).toMatchObject({ owner: OWNER, nameKey: nameKey('Cellar Planner'), rulesVersion: CURRENT_ADDON_RULES_VERSION });
    expect(addOn.clientId).toMatch(/^addon_[a-f0-9]{48}$/);
    expect(clientRowOf(addOn)).toMatchObject({ audience: 'api', tokenEndpointAuthMethod: 'client_secret_basic' });
    expect(clientRowOf(addOn).clientSecretHash).not.toBe('known');
    expect(clientRowOf(addOn).memberIdSalt).not.toBe('known');
    expect(clientRowOf(addOn)).not.toHaveProperty('expiresAt');
  });

  test('a name that looks like one that is taken is refused, whoever has it', async () => {
    await register({}, OTHER);
    expect(await register({ name: 'CELLAR-P1ANNER' })).toEqual(refusal(409, 'addon_name_taken'));
    expect([db.AddOn.length, db.OAuthClient.length]).toEqual([1, 1]);
    expect(auditRows('addon.registered')).toHaveLength(1);
  });

  test('another duplicate than the name is a fault, not an answer', async () => {
    failing['AddOn.create'] = Object.assign(new Error('E11000'), { code: 11000, keyPattern: { clientId: 1 } });
    await expect(register()).rejects.toThrow('E11000');
  });

  test('when the client row cannot be written the add-on goes again, and its name is free', async () => {
    failing['OAuthClient.create'] = new Error('no database');
    await expect(register()).rejects.toThrow('no database');
    expect(db.AddOn).toEqual([]);
    expect(logAudit).not.toHaveBeenCalled();
    failing = {};
    expect(await register()).toHaveProperty('addOn');
  });

  test('when that clean-up fails too it is logged, and the first fault is the one that counts', async () => {
    failing['OAuthClient.create'] = new Error('no database');
    jest.spyOn(AddOn, 'deleteOne').mockRejectedValue(new Error('still none'));
    await expect(register()).rejects.toThrow('no database');
    expect(logger.warn).toHaveBeenCalledWith(
      { err: expect.objectContaining({ message: 'still none' }), addOnId: db.AddOn[0]._id }, expect.any(String),
    );
  });

  // The secret is gone with the answer, so an add-on that stayed would only
  // hold its own name against the next try.
  test('when the second count fails nothing stays either, and the same form works again', async () => {
    const count = AddOn.countDocuments.getMockImplementation();
    AddOn.countDocuments.mockImplementationOnce(count).mockRejectedValueOnce(new Error('no database'));
    await expect(register()).rejects.toThrow('no database');
    expect([db.AddOn, db.OAuthClient]).toEqual([[], []]);
    expect(await register()).toHaveProperty('addOn');
  });

  test('an account that is scheduled for deletion registers nothing, and can still remove what it has', async () => {
    const addOn = await anAddOn();
    account.deletionScheduledFor = new Date();
    expect(await register({ name: 'Cellar Radio' })).toEqual({ error: { status: 403, message: expect.stringMatching(/scheduled for deletion/) } });
    expect(db.AddOn).toHaveLength(1);
    expect(await remove(addOn.id)).toEqual({ message: 'Add-on removed' });
  });

  // One more add-on is saved between the two counts of this registration.
  test('a registration that finds itself past the cap at its second count goes again', async () => {
    for (const n of ['One', 'Two', 'Three', 'Four']) await register({ name: `Cellar ${n}` });
    const create = OAuthClient.create.getMockImplementation();
    OAuthClient.create.mockImplementationOnce(async (doc) => {
      db.AddOn.push({ _id: new mongoose.Types.ObjectId(), owner: OWNER, name: 'Cellar Five', nameKey: nameKey('Cellar Five'), clientId: 'addon_five' });
      return create(doc);
    });
    expect(await register({ name: 'Cellar Six' })).toEqual(refusal(400, 'addon_limit', { max: 5 }));
    expect(db.AddOn.map((a) => a.name)).not.toContain('Cellar Six');
    expect(db.OAuthClient).toHaveLength(4);
  });

  test('a sixth add-on is refused and writes nothing', async () => {
    for (const n of ['One', 'Two', 'Three', 'Four', 'Five']) await register({ name: `Cellar ${n}` });
    steps.length = 0;
    expect(await register({ name: 'Cellar Six' })).toEqual(refusal(400, 'addon_limit', { max: 5 }));
    expect(writes()).toEqual([]);
    // The cap is the account's own.
    expect(await register({ name: 'Cellar Six' }, OTHER)).toHaveProperty('addOn');
  });

  test('registrations sent at once never pass the cap, and one that goes again leaves nothing behind', async () => {
    for (const n of ['One', 'Two', 'Three', 'Four']) await register({ name: `Cellar ${n}` });
    jest.clearAllMocks();
    // The password check is slow: every request has counted before any is saved.
    let open;
    const gate = new Promise((resolve) => { open = resolve; });
    account.comparePassword = async () => { await gate; return true; };

    const racing = Promise.all(['Five', 'Six', 'Seven'].map((n) => register({ name: `Cellar ${n}` })));
    open();
    const results = await racing;

    const kept = results.filter((r) => r.addOn);
    const refused = results.filter((r) => r.error);
    expect(refused.length).toBeGreaterThan(0);
    for (const r of refused) expect(r).toEqual(refusal(400, 'addon_limit', { max: 5 }));
    expect(db.AddOn.length).toBe(4 + kept.length);
    expect(db.AddOn.length).toBeLessThanOrEqual(5);
    expect(db.OAuthClient.map((c) => c.clientId).sort()).toEqual(db.AddOn.map((a) => a.clientId).sort());
    expect(auditRows('addon.registered')).toHaveLength(kept.length);
  });
});

// ── The list ────────────────────────────────────────────────────────────────

test('the list is the member\'s own, with the cap and the version of the rules', async () => {
  const mine = await anAddOn();
  await register({ name: 'Somebody Else' }, OTHER);
  const { clientSecret: _secret, ...view } = mine;
  expect(await listAddOns(OWNER)).toEqual({ addOns: [view], max: 5, rules: { version: CURRENT_ADDON_RULES_VERSION } });
});

test('an add-on whose client row is gone is listed as incomplete, beside the others', async () => {
  const broken = await anAddOn();
  const whole = await anAddOn({ name: 'Cellar Radio', runsOn: 'device' });
  db.OAuthClient = db.OAuthClient.filter((c) => c.clientId !== broken.clientId);

  const { addOns } = await listAddOns(OWNER);
  expect(addOns.find((a) => same(a.id, broken.id))).toMatchObject({
    name: 'Cellar Planner', runsOn: null, rights: ['identity'], redirectUris: [], incomplete: true,
  });
  expect(addOns.find((a) => same(a.id, whole.id))).toMatchObject({ runsOn: 'device', incomplete: false });
});

// ── Changing ────────────────────────────────────────────────────────────────

describe('another member\'s add-on, and an id that is none, do not exist', () => {
  test.each([['changing', update], ['a new secret', secret], ['removing', remove]])('%s', async (_label, act) => {
    const addOn = await anAddOn();
    for (const [id, userId] of [[addOn.id, OTHER], [new mongoose.Types.ObjectId(), OWNER], ['nope', OWNER], ['undefined', OWNER]]) {
      expect(await act(id, {}, userId)).toEqual(refusal(404, 'addon_not_found'));
    }
    expect(writes()).toEqual([]);
    expect(User.findById).not.toHaveBeenCalled();
  });
});

describe('changing', () => {
  test('writes the add-on, then its client, then the keys', async () => {
    const addOn = await anAddOn();
    await update(addOn.id, { name: 'Cellar Radio', rights: ['wine_match'] });
    expect(writes()).toEqual(['AddOn.findOneAndUpdate', 'OAuthClient.findOneAndUpdate', 'ApiToken.updateMany']);
  });

  test('a new name reaches the row the consent screen reads, and no key a member approved', async () => {
    const addOn = await anAddOn();
    const key = aKey(addOn.clientId);
    const result = await update(addOn.id, { name: 'Cellar Radio' });
    expect(result.addOn.name).toBe('Cellar Radio');
    expect(rowOf(addOn)).toMatchObject({ name: 'Cellar Radio', nameKey: nameKey('Cellar Radio') });
    expect(clientRowOf(addOn).clientName).toBe('Cellar Radio');
    expect(key.name).toBe('Cellar Planner');
  });

  test('a name that is taken changes nothing else that was sent with it', async () => {
    const addOn = await anAddOn();
    const key = aKey(addOn.clientId);
    await register({ name: 'Cellar Radio' }, OTHER);
    const before = JSON.stringify(db);

    expect(await update(addOn.id, { name: 'Cellar RADl0', rights: [], redirectUris: ['https://other.example/'], cost: 'More' }))
      .toEqual(refusal(409, 'addon_name_taken'));
    expect(JSON.stringify(db)).toBe(before);
    expect(key.scopes).toEqual(['identity', 'wishlist_add', 'wine_match']);
    expect(auditRows('addon.updated')).toEqual([]);
  });

  test('what it has already is saved along with a change, also when it would be refused today; anything else is judged', async () => {
    const addOn = await anAddOn();
    const had = { name: 'Cellarion Helper', operator: 'Cellarion AB', website: 'https://cellar.example/' };
    Object.assign(rowOf(addOn), had, { nameKey: nameKey(had.name) });
    clientRowOf(addOn).redirectUris = ['https://cellar.example/callback'];

    const result = await update(addOn.id, { ...had, redirectUris: ['https://cellar.example/callback'], cost: 'More' });
    expect(result.addOn).toMatchObject({ ...had, redirectUris: ['https://cellar.example/callback'], cost: 'More' });
    expect(auditRows('addon.updated').map((call) => call[3])).toEqual([{ fields: ['cost'] }]);
    expect(await update(addOn.id, { ...had, name: 'Cellarion Helper 2' })).toEqual(NAME_RESERVED);
    expect(await update(addOn.id, { redirectUris: ['https://cellar.example/callback', 'https://cellar.example/other'] })).toEqual(ADDRESSES_INVALID);
  });

  test('its own name written another way is not taken', async () => {
    const addOn = await anAddOn();
    expect((await update(addOn.id, { name: 'CELLAR planner' })).addOn.name).toBe('CELLAR planner');
  });

  test('a right that is taken off leaves every live key of this add-on and no other key', async () => {
    const addOn = await anAddOn();
    const other = await anAddOn({ name: 'Cellar Radio' });
    const mine = aKey(addOn.clientId, { user: OWNER });
    const theirs = aKey(addOn.clientId);
    const ended = aKey(addOn.clientId, { revokedAt: new Date() });
    const others = aKey(other.clientId);
    const assistant = aKey(addOn.clientId, { audience: undefined, scopes: ['read', 'write'] });

    const result = await update(addOn.id, { rights: ['wishlist_add'] });

    expect(result.addOn.rights).toEqual(['identity', 'wishlist_add']);
    expect(clientRowOf(addOn).scopes).toEqual(['wishlist_add']);
    expect([mine.scopes, theirs.scopes]).toEqual([['identity', 'wishlist_add'], ['identity', 'wishlist_add']]);
    expect(ended.scopes).toContain('wine_match');
    expect(others.scopes).toContain('wine_match');
    expect(assistant.scopes).toEqual(['read', 'write']);
  });

  // The first save stopped before the keys. The second one sees no difference
  // between the old rights and the new.
  test('saving again takes the right off the keys an earlier save did not reach', async () => {
    const addOn = await anAddOn();
    const key = aKey(addOn.clientId);
    failing['ApiToken.updateMany'] = new Error('no database');
    await expect(update(addOn.id, { rights: ['wishlist_add'] })).rejects.toThrow('no database');
    expect(clientRowOf(addOn).scopes).toEqual(['wishlist_add']);
    expect(key.scopes).toContain('wine_match');

    failing = {};
    await update(addOn.id, { rights: ['wishlist_add'] });
    expect(key.scopes).toEqual(['identity', 'wishlist_add']);
  });

  test('a rename that stopped before the client row is finished by any later save', async () => {
    const addOn = await anAddOn();
    failing['OAuthClient.findOneAndUpdate'] = new Error('no database');
    await expect(update(addOn.id, { name: 'Cellar Radio' })).rejects.toThrow('no database');
    failing = {};
    await update(addOn.id, { cost: '3 € a month' });
    expect(clientRowOf(addOn).clientName).toBe('Cellar Radio');
  });

  // Another rename writes both rows between this one's two writes.
  test('of two renames sent at once the consent screen gets the name the add-on ended up with', async () => {
    const addOn = await anAddOn();
    const write = OAuthClient.findOneAndUpdate.getMockImplementation();
    OAuthClient.findOneAndUpdate.mockImplementationOnce((...args) => {
      Object.assign(rowOf(addOn), { name: 'Cellar Compass', nameKey: nameKey('Cellar Compass') });
      clientRowOf(addOn).clientName = 'Cellar Compass';
      return write(...args);
    });
    await update(addOn.id, { name: 'Cellar Radio' });
    expect([rowOf(addOn).name, clientRowOf(addOn).clientName]).toEqual(['Cellar Compass', 'Cellar Compass']);
  });

  // This rename reads the name an older one left, and a third one writes both
  // rows before the repair does.
  test('a late repair of the name does not undo a newer rename', async () => {
    const addOn = await anAddOn();
    const repair = OAuthClient.updateOne.getMockImplementation();
    const write = OAuthClient.findOneAndUpdate.getMockImplementation();
    OAuthClient.findOneAndUpdate.mockImplementationOnce((...args) => { rowOf(addOn).name = 'Cellar Compass'; return write(...args); });
    OAuthClient.updateOne.mockImplementationOnce(async (...args) => {
      rowOf(addOn).name = 'Cellar Atlas';
      clientRowOf(addOn).clientName = 'Cellar Atlas';
      return repair(...args);
    });
    await update(addOn.id, { name: 'Cellar Radio' });
    expect(clientRowOf(addOn).clientName).toBe('Cellar Atlas');
  });

  test('a change is in the audit log also when the keys could not be reached', async () => {
    const addOn = await anAddOn();
    failing['ApiToken.updateMany'] = new Error('no database');
    await expect(update(addOn.id, { name: 'Cellar Radio', rights: [] })).rejects.toThrow('no database');
    expect(auditRows('addon.updated').map((call) => call[3])).toEqual([{ fields: ['name', 'rights'] }]);
  });

  test('a key never loses identity, also when every other right goes', async () => {
    const addOn = await anAddOn();
    const key = aKey(addOn.clientId);
    await update(addOn.id, { rights: [] });
    expect(key.scopes).toEqual(['identity']);
  });

  test('without rights in the body the rights, the addresses and the keys stay as they are', async () => {
    const addOn = await anAddOn();
    aKey(addOn.clientId);
    const result = await update(addOn.id, { cost: '3 € a month' });
    expect(result.addOn).toMatchObject({ cost: '3 € a month', rights: addOn.rights, redirectUris: addOn.redirectUris });
    expect(writes()).toEqual(['AddOn.findOneAndUpdate', 'OAuthClient.findOneAndUpdate']);
    // Not written back from what was read before: another save may have
    // narrowed them in between.
    expect(OAuthClient.findOneAndUpdate.mock.calls[0][1]).toEqual({ $set: { clientName: 'Cellar Planner' } });
  });

  test('what is not one of the fields is not read', async () => {
    const addOn = await anAddOn();
    const row = { ...rowOf(addOn) };
    await update(addOn.id, { owner: OTHER, clientId: 'addon_other', nameKey: 'x', rulesVersion: '1999', runsOn: 'device', scopes: ['cellar_read'] });
    expect(rowOf(addOn)).toEqual(row);
    expect(clientRowOf(addOn)).toMatchObject({ clientId: addOn.clientId, tokenEndpointAuthMethod: 'client_secret_basic', scopes: ['wishlist_add', 'wine_match'] });
  });

  test('the audit row names the fields that changed and none of what they hold', async () => {
    const addOn = await anAddOn();
    await update(addOn.id, { ...FORM, operator: 'Anna Example', contactEmail: 'anna@planner.example', rights: ['wine_match'] });
    expect(logAudit.mock.calls).toEqual([[REQ, 'addon.updated', { type: 'addOn', id: rowOf(addOn)._id }, { fields: ['operator', 'contactEmail', 'rights'] }]]);
  });
});

// ── A new secret ────────────────────────────────────────────────────────────

describe('a new secret', () => {
  test('replaces the old one and is in this answer only', async () => {
    const { clientSecret: old, ...addOn } = await anAddOn();
    const { memberIdSalt } = clientRowOf(addOn);
    const result = await secret(addOn.id);
    expect(result).toEqual({ addOn, clientSecret: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(result.clientSecret).not.toBe(old);
    expect(clientRowOf(addOn).clientSecretHash).toBe(sha256(result.clientSecret));
    // The add-on knows its members by ids made with it.
    expect(clientRowOf(addOn).memberIdSalt).toBe(memberIdSalt);
    expect(logAudit.mock.calls).toEqual([[REQ, 'addon.secret_replaced', { type: 'addOn', id: rowOf(addOn)._id }]]);
  });

  test('is refused for one that runs on a device', async () => {
    const addOn = await anAddOn({ runsOn: 'device' });
    expect(await secret(addOn.id)).toEqual(refusal(400, 'addon_no_secret'));
    expect(clientRowOf(addOn).clientSecretHash).toBeNull();
  });
});

// ── An add-on without its client row ────────────────────────────────────────

describe('an add-on whose client row is gone', () => {
  let addOn;
  beforeEach(async () => { addOn = await anAddOn(); db.OAuthClient = []; });

  test.each([['changing', () => update(addOn.id, { cost: 'More' })], ['a new secret', () => secret(addOn.id)]])('%s is refused and writes nothing', async (_label, act) => {
    const before = JSON.stringify(db);
    expect(await act()).toEqual(refusal(409, 'addon_incomplete'));
    expect(writes()).toEqual([]);
    expect(JSON.stringify(db)).toBe(before);
  });

  test('removing finishes the job, with the keys that were left', async () => {
    const key = aKey(addOn.clientId);
    expect(await remove(addOn.id)).toEqual({ message: 'Add-on removed' });
    expect(db.AddOn).toEqual([]);
    expect(key.revokedAt).toBeInstanceOf(Date);
  });
});

// It was there when the request began: the removal came in between.
test.each([
  ['changing', 'findOneAndUpdate', (id) => update(id, { cost: 'More' })],
  ['a new secret', 'updateOne', (id) => secret(id)],
])('%s an add-on that is being removed never answers a success', async (_label, method, act) => {
  const addOn = await anAddOn();
  const write = OAuthClient[method].getMockImplementation();
  OAuthClient[method].mockImplementation((...args) => { db.OAuthClient = []; return write(...args); });
  expect(await act(addOn.id)).toEqual(refusal(409, 'addon_incomplete'));
  expect(logAudit).not.toHaveBeenCalled();
});

// ── Removing ────────────────────────────────────────────────────────────────

describe('removing', () => {
  test('ends the client first, then every live key with what it holds open, then the add-on', async () => {
    const addOn = await anAddOn();
    const { _id } = rowOf(addOn);
    const keys = [aKey(addOn.clientId, { user: OWNER }), aKey(addOn.clientId)];
    const endedBefore = new Date('2026-01-01');
    const ended = aKey(addOn.clientId, { revokedAt: endedBefore });
    const assistant = aKey('mcpc_1', { audience: undefined, scopes: ['read'] });

    expect(await remove(addOn.id)).toEqual({ message: 'Add-on removed' });

    // The second time the keys lose the name of who ran it.
    expect(writes()).toEqual(['OAuthClient.deleteOne', 'ApiToken.updateMany', 'ApiToken.updateMany', 'AddOn.deleteOne']);
    expect([db.AddOn, db.OAuthClient]).toEqual([[], []]);
    for (const key of keys) expect(key.revokedAt).toBeInstanceOf(Date);
    expect(eventBus.dropToken.mock.calls).toEqual(keys.map((key) => [key._id]));
    expect(ended.revokedAt).toBe(endedBefore);
    expect(assistant.revokedAt).toBeNull();
    expect(logAudit.mock.calls).toEqual([[REQ, 'addon.removed', { type: 'addOn', id: _id }, { name: 'Cellar Planner', clientId: addOn.clientId, keysEnded: 2 }]]);
  });

  test('leaves the other add-ons and their keys', async () => {
    const addOn = await anAddOn();
    const other = await anAddOn({ name: 'Cellar Radio' });
    const key = aKey(other.clientId);
    await remove(addOn.id);
    expect(db.AddOn.map((a) => a.name)).toEqual(['Cellar Radio']);
    expect(db.OAuthClient.map((c) => c.clientId)).toEqual([other.clientId]);
    expect(key.revokedAt).toBeNull();
  });

  test.each(['ApiToken.updateMany', 'AddOn.deleteOne'])('stopped at %s, it is still there to be removed again', async (at) => {
    const addOn = await anAddOn();
    const key = aKey(addOn.clientId);
    failing[at] = new Error('no database');
    await expect(remove(addOn.id)).rejects.toThrow('no database');
    // Nothing can connect or refresh any more, and the member still sees it.
    expect(db.OAuthClient).toEqual([]);
    expect((await listAddOns(OWNER)).addOns).toHaveLength(1);
    expect(auditRows('addon.removed')).toEqual([]);

    failing = {};
    expect(await remove(addOn.id)).toEqual({ message: 'Add-on removed' });
    expect(db.AddOn).toEqual([]);
    expect(key.revokedAt).toBeInstanceOf(Date);
  });
});

// Account erasure calls it: a row with the leaver as its actor could be
// written after their rows were cleared.
test('endAddOn answers how many keys it ended and writes no audit row, also with the client row gone', async () => {
  const addOn = await anAddOn();
  aKey(addOn.clientId);
  db.OAuthClient = [];
  expect(await endAddOn(rowOf(addOn))).toBe(1);
  expect(db.AddOn).toEqual([]);
  expect(logAudit).not.toHaveBeenCalled();
});

// ── The secret ──────────────────────────────────────────────────────────────

test('no answer and no audit row ever holds the hash of a secret or the salt, and no audit row the secret', async () => {
  const answers = [];
  const secrets = [];
  const hashes = [];
  const salts = [];
  const run = async (promise) => {
    const answer = await promise;
    if (answer.clientSecret) secrets.push(answer.clientSecret);
    hashes.push(...db.OAuthClient.map((c) => c.clientSecretHash));
    salts.push(...db.OAuthClient.map((c) => c.memberIdSalt));
    answers.push(answer);
    return answer;
  };
  const { addOn } = await run(register());
  await run(update(addOn.id, { ...FORM, rights: [] }));
  await run(secret(addOn.id));
  await run(listAddOns(OWNER));
  await run(remove(addOn.id));

  expect(secrets).toHaveLength(2);
  expect(new Set(hashes)).toEqual(new Set(secrets.map(sha256)));
  const told = JSON.stringify(answers);
  const audited = JSON.stringify(logAudit.mock.calls);
  for (const hidden of [...hashes, ...salts]) expect(told.includes(hidden) || audited.includes(hidden)).toBe(false);
  for (const raw of secrets) expect(audited).not.toContain(raw);
  expect(audited).not.toContain(FORM.contactEmail);
  expect(audited).not.toContain(FORM.operator);
});

test('the hash is not even read, and a view is built from named fields, whatever its rows hold', () => {
  expect(CLIENT_FIELDS.split(' ')).toEqual(['clientId', 'clientName', 'tokenEndpointAuthMethod', 'scopes', 'redirectUris', 'stopped']);
  const view = addOnView({ _id: 'a1', name: 'Cellar Planner', nameKey: 'k', owner: 'u1', clientId: 'addon_1' }, { clientSecretHash: 'the hash', memberIdSalt: 'the salt', scopes: ['cellar_read'] });
  expect(Object.keys(view)).toEqual(['id', 'clientId', 'name', 'purpose', 'operator', 'website', 'privacyUrl', 'contactEmail', 'cost', 'runsOn',
    'rights', 'needs', 'redirectUris', 'rulesVersion', 'rulesAcceptedAt', 'createdAt', 'updatedAt', 'incomplete', 'stopped', 'page', 'check', 'slug']);
  expect(JSON.stringify(view)).not.toMatch(/the hash|the salt/);
  // A row can hold the wide right although nobody can ask for it here.
  expect(view.rights).toEqual(['identity', 'cellar_read']);
});
