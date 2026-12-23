/**
 * What the real-MongoDB tasting suites share (routes/tastings.mongo.test.js
 * and the services/tasting*.mongo.test.js beside the services they pin): a
 * few members, a cellar with a bottle, a small registry and taxonomy, and
 * the tasting routers on a bare Express app, each suite in a database of
 * its own so they can run side by side.
 *
 * A suite mocks what lies outside a tasting (search, the notification rows,
 * the audit log, the restock check) in its own file, and wraps
 * services/tastingNotify with `notifyThatCanBeAwaited` so it can wait for a
 * send instead of polling for it.
 *
 * Needs CONTRACT_MONGO_URI (CI provides one); `uri` is null without it.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'tastings-suite-secret-'.repeat(3);
process.env.MEILI_MASTER_KEY = process.env.MEILI_MASTER_KEY || 'tastings-meili-key-0123456789abcdef';
process.env.MEILI_URL = 'http://127.0.0.1:1';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.VOYAGE_API_KEY;

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const DATABASE_PREFIX = 'cellarion_contract_tastings';

/**
 * services/tastingNotify with every send it starts kept, so a test can wait
 * for the notifications an action caused (`settle`) and then say for certain
 * that none was sent. A send is started before its action answers.
 */
function notifyThatCanBeAwaited(actual) {
  const sends = [];
  const kept = (fn) => (...args) => {
    const sent = fn(...args);
    sends.push(sent);
    return sent;
  };
  return {
    notifyInvited: kept(actual.notifyInvited), notifyResults: kept(actual.notifyResults), notifyGroupInvited: kept(actual.notifyGroupInvited), sendsStarted: sends,
  };
}

/** `mount(app)` puts other routers beside the tasting ones, where a suite follows a tasting out of them. */
function tastingSuite(database, { mount = () => {} } = {}) {
  if (!database.startsWith(DATABASE_PREFIX)) throw new Error(`a tasting suite's database is named ${DATABASE_PREFIX}…`);
  const base = process.env.CONTRACT_MONGO_URI;
  const uri = base ? (() => { const u = new URL(base); u.pathname = `/${database}`; return u.toString(); })() : null;

  const oid = () => new mongoose.Types.ObjectId();
  const [HOST, ANNA, BEN, CARL, OUTSIDER] = [oid(), oid(), oid(), oid(), oid()];
  const NAME = { [HOST]: 'Hanna Host', [ANNA]: 'Anna', [BEN]: 'Ben', [CARL]: 'Carl', [OUTSIDER]: 'Olle' };
  const CELLAR = oid();
  const FOREIGN_CELLAR = oid();
  const [BAROLO, CHABLIS] = [oid(), oid()];
  const [BOTTLE, FOREIGN_BOTTLE] = [oid(), oid()];
  const [ITALY, FRANCE, PIEDMONT, TUSCANY, NEBBIOLO, CHARDONNAY] = [oid(), oid(), oid(), oid(), oid(), oid()];

  const models = {};
  // The writes that are waylaid just now (beforeNextWrite), by the method they go through.
  const waylaid = new Map();
  let server; let baseUrl;

  const token = (user, claims = {}) => jwt.sign({ id: String(user), roles: ['user'], ...claims }, process.env.JWT_SECRET);
  /** The whole answer, for a test that reads its headers. `as` is a member's id, or a token already made. */
  const raw = (method, path, { as, guestKey, body } = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    if (as) headers.Authorization = `Bearer ${typeof as === 'string' && as.includes('.') ? as : token(as)}`;
    if (guestKey) headers.Authorization = `Bearer ${guestKey}`;
    return fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  };
  const call = async (method, path, options) => {
    const res = await raw(method, path, options);
    return { status: res.status, body: await res.json() };
  };
  const api = (method, path, as, body) => call(method, `/api/tastings${path}`, { as, body });
  const guestApi = (method, path, guestKey, body) => call(method, `/api/tasting-guest${path}`, { guestKey, body });
  const groupApi = (method, path, as, body) => call(method, `/api/tasting-groups${path}`, { as, body });

  /** A tasting hosted by HOST with three wines; returns its id. */
  const newTasting = async (settings = {}) => {
    const res = await api('POST', '', HOST, {
      name: 'Friday flight',
      mode: 'blind',
      wines: [{ bottleId: String(BOTTLE) }, { wineId: String(CHABLIS), vintage: '2020' }, { name: 'Mystery Rioja', producer: 'Unknown bodega' }],
      ...settings,
    });
    if (res.status !== 201) throw new Error(`the tasting was not created: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.tasting.id;
  };
  /** One more bottle of the Barolo in HOST's cellar (or in `cellar`, as `user`'s); returns its id. */
  const newBottle = async ({ user = HOST, cellar = CELLAR, ...fields } = {}) => {
    const _id = oid();
    await mongoose.connection.collection('bottles').insertOne({
      _id, user, cellar, wineDefinition: BAROLO, vintage: '2016', status: 'active', bottleSize: '750ml', price: 600, currency: 'SEK', ...fields,
    });
    return _id;
  };
  const openLink = async (id, as = HOST) => (await api('PUT', `/${id}/join-link`, as, { open: true })).body.tasting.join.code;
  const joinGuest = async (code, name) => (await guestApi('POST', '/join', null, { code, name })).body;
  /** Anna joins by link and is made the helper a double-blind tasting needs. */
  const withHelper = async (id) => {
    await api('POST', '/join', ANNA, { code: await openLink(id) });
    const anna = (await api('GET', `/${id}`, HOST)).body.tasting.tasters.find((t) => t.name === 'Anna');
    await api('PUT', `/${id}/helper`, HOST, { tasterId: anna.id });
  };
  // Every object in an answer that puts a letter beside a wine's name: together they are the key of a blind tasting.
  const keyedRows = (node, found = []) => {
    if (Array.isArray(node)) node.forEach((item) => keyedRows(item, found));
    else if (node && typeof node === 'object') {
      if (node.letter && node.wine && node.wine.name) found.push(node);
      Object.values(node).forEach((value) => keyedRows(value, found));
    }
    return found;
  };

  /** Wait until every notification an action so far has started is sent (or has failed). */
  const settle = async () => {
    const { sendsStarted } = require('../services/tastingNotify');
    while (sendsStarted.length) await Promise.all(sendsStarted.splice(0));
  };
  /** The one batch of notifications sent since the last clearAllMocks; anything else is an error that says so. */
  const sentNotifications = async () => {
    await settle();
    const { calls } = require('../services/notifications').createNotifications.mock;
    if (calls.length !== 1) throw new Error(`expected one batch of notifications, found ${calls.length}`);
    return calls[0][0];
  };

  /**
   * What a write read is stale by the time it lands. Runs `between` just
   * before the next write through Tasting[method] whose filter `matches`, and
   * only then sends that write: the place where another request gets in. `Model`
   * is another model than the tasting's, where the write is of that one.
   */
  const beforeNextWrite = (method, between, matches = () => true, Model = models.Tasting) => {
    // One at a time for a method: the one before has had its turn.
    const place = Model === models.Tasting ? method : `${Model.modelName}.${method}`;
    if (waylaid.has(place)) waylaid.get(place).mockRestore();
    const real = Model[method];
    let used = false;
    const spy = jest.spyOn(Model, method).mockImplementation((...args) => {
      if (used || !matches(args[0] || {})) return real.apply(Model, args);
      used = true;
      let lean = false;
      // A query is sent when it is awaited, so the wait can sit in front of it.
      const pending = {
        lean() { lean = true; return pending; },
        then(resolve, reject) {
          return Promise.resolve().then(between).then(() => {
            const query = real.apply(Model, args);
            return lean ? query.lean() : query;
          }).then(resolve, reject);
        },
      };
      return pending;
    });
    waylaid.set(place, spy);
    return { get used() { return used; } };
  };

  async function start() {
    if (new URL(uri).pathname !== `/${database}`) throw new Error('refusing to drop a database that is not this suite\'s own');
    await mongoose.connect(uri);
    await mongoose.connection.dropDatabase();
    Object.assign(models, {
      Tasting: require('../models/Tasting'),
      TastingGroup: require('../models/TastingGroup'),
      Bottle: require('../models/Bottle'),
      JournalEntry: require('../models/JournalEntry'),
      TastingInviteBudget: require('../models/TastingInviteBudget'),
    });
    await models.Tasting.syncIndexes();
    // One budget document per host is what its unique index says.
    await models.TastingInviteBudget.syncIndexes();

    const db = mongoose.connection;
    await db.collection('users').insertMany([HOST, ANNA, BEN, CARL, OUTSIDER].map((_id, i) => ({
      _id, username: `user${i}`, displayName: NAME[_id], email: `user${i}@example.invalid`,
    })));
    await db.collection('cellars').insertMany([
      { _id: CELLAR, user: HOST, name: 'Home', members: [], deletedAt: null },
      { _id: FOREIGN_CELLAR, user: OUTSIDER, name: 'Elsewhere', members: [], deletedAt: null },
    ]);
    await db.collection('countries').insertMany([
      { _id: ITALY, name: 'Italy', code: 'IT', normalizedName: 'italy' },
      { _id: FRANCE, name: 'France', code: 'FR', normalizedName: 'france' },
    ]);
    await db.collection('regions').insertMany([
      { _id: PIEDMONT, name: 'Piedmont', country: ITALY, normalizedName: 'piedmont' },
      { _id: TUSCANY, name: 'Tuscany', country: ITALY, normalizedName: 'tuscany' },
      // Minted by a member's add and never reviewed: not offered as a guess.
      { _id: oid(), name: 'Piemonte typo', country: ITALY, normalizedName: 'piemonte typo', createdByUser: true, reviewedAt: null },
    ]);
    await db.collection('grapes').insertMany([
      { _id: NEBBIOLO, name: 'Nebbiolo', normalizedName: 'nebbiolo', synonyms: ['Spanna'] },
      { _id: CHARDONNAY, name: 'Chardonnay', normalizedName: 'chardonnay', synonyms: [] },
    ]);
    await db.collection('winedefinitions').insertMany([
      { _id: BAROLO, name: 'Barolo Cannubi', producer: 'Brovia', type: 'red', country: ITALY, region: PIEDMONT, appellation: 'Barolo', grapes: [NEBBIOLO] },
      { _id: CHABLIS, name: 'Chablis Les Clos', producer: 'Dauvissat', type: 'white', country: FRANCE, grapes: [CHARDONNAY] },
    ]);
    await db.collection('bottles').insertMany([
      { _id: BOTTLE, user: HOST, cellar: CELLAR, wineDefinition: BAROLO, vintage: '2016', status: 'active', bottleSize: '750ml', price: 600, currency: 'SEK' },
      { _id: FOREIGN_BOTTLE, user: OUTSIDER, cellar: FOREIGN_CELLAR, wineDefinition: CHABLIS, vintage: '2019', status: 'active', bottleSize: '750ml' },
    ]);

    const app = express();
    app.use(express.json());
    app.use('/api/tastings', require('./tastings'));
    app.use('/api/tasting-guest', require('./tastingGuest'));
    app.use('/api/tasting-groups', require('./tastingGroups'));
    app.use('/api/tasting-writeups', require('./tastingWriteups'));
    mount(app);
    // eslint-disable-next-line no-unused-vars
    app.use((err, req, res, next) => res.status(500).json({ error: err.message }));
    server = http.createServer(app);
    await new Promise((resolve) => { server.listen(0, resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  }

  async function stop() {
    if (server) { server.closeAllConnections(); await new Promise((resolve) => { server.close(resolve); }); }
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }

  /** Before each case: the flag open, the mocks empty, and every host's invitations of the day still to send. */
  async function reset() {
    require('../config/featureFlags').set({ tastings: { state: 'beta' } });
    jest.clearAllMocks();
    await models.TastingInviteBudget.deleteMany({});
  }

  /** After each case: no send of its own is left for the next one to find, and no write is still waylaid. */
  async function tidy() {
    await settle();
    for (const spy of waylaid.values()) spy.mockRestore();
    waylaid.clear();
  }

  // A host may keep only so many tastings open: each group of cases leaves none behind.
  const clearTastings = () => models.Tasting.deleteMany({});

  return {
    uri, models, oid, token, raw, call, api, guestApi, groupApi,
    HOST, ANNA, BEN, CARL, OUTSIDER, CELLAR, FOREIGN_CELLAR, BAROLO, CHABLIS, BOTTLE, FOREIGN_BOTTLE,
    ITALY, FRANCE, PIEDMONT, TUSCANY, NEBBIOLO, CHARDONNAY,
    newTasting, newBottle, openLink, joinGuest, withHelper, keyedRows, settle, sentNotifications, beforeNextWrite,
    start, stop, reset, tidy, clearTastings,
  };
}

module.exports = { tastingSuite, notifyThatCanBeAwaited };
