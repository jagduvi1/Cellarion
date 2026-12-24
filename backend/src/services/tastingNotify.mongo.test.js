/**
 * How often a tasting may ring somebody (services/tastingNotify), through both
 * routers against a REAL MongoDB with the rows in the bell written for real: an
 * invitation a host sends over and over, and a seat that strangers with the join
 * link pass back and forth.
 *
 * WHY THIS TEST EXISTS:
 * A notification carries the host's own words into somebody else's bell and onto
 * their phone, and a dropout into the host's, and neither can be turned off for
 * one sender. What a person does only once or twice may ring each time; what one
 * person can repeat without end may not. Whether it does is told by the rows that
 * are there, which the other suites mock away.
 *
 * Needs CONTRACT_MONGO_URI; skipped without it.
 */
// The Meilisearch client is ESM-only (Jest cannot load it); nothing here searches.
jest.mock('meilisearch', () => ({
  Meilisearch: class {
    index() { return {}; }
    health() { return Promise.reject(new Error('no search in this test')); }
  },
}));
jest.mock('./notifications', () => ({
  createNotification: jest.fn(async () => {}),
  createNotifications: jest.fn(async () => {}),
}));
jest.mock('./audit', () => ({
  logAudit: jest.fn(),
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
  onCellarChange: jest.fn(),
}));
jest.mock('./restockChecker', () => ({ checkRestockGap: jest.fn(async () => {}) }));
jest.mock('./tastingNotify', () => jest.requireActual('../routes/tastings.mongo.fixtures')
  .notifyThatCanBeAwaited(jest.requireActual('./tastingNotify')));

const { tastingSuite } = require('../routes/tastings.mongo.fixtures');
const { groupHelpers } = require('../routes/tastingGroups.mongo.fixtures');
const { createNotifications } = require('./notifications');
const { logger } = require('./audit');
const { SEAT_NOTICE_AFTER_MS, INVITATION_RINGS } = require('../config/tastings');

jest.setTimeout(120000);

const suite = tastingSuite('cellarion_contract_tastings_notify');
const describeWithMongo = suite.uri ? describe : describe.skip;
if (!suite.uri) console.warn('services/tastingNotify.mongo.test.js skipped: set CONTRACT_MONGO_URI to run it');

describeWithMongo('how often a tasting rings somebody (real MongoDB)', () => {
  const { api, guestApi, HOST, ANNA, BEN, CARL, newTasting, openLink, joinGuest, settle, beforeNextWrite, clearTastings } = suite;
  const { newGroup, newEvening } = groupHelpers(suite);

  let Tasting; let TastingGroup; let Notification;
  beforeAll(async () => {
    await suite.start();
    ({ Tasting, TastingGroup } = suite.models);
    Notification = require('../models/Notification');
    await TastingGroup.syncIndexes();
  });
  afterAll(suite.stop);
  beforeEach(suite.reset);
  beforeEach(() => {
    createNotifications.mockImplementation(async (items) => Notification.insertMany(items.map(({ userId, type, title, message, link, actor }) => ({ user: userId, type, title, message, link, actor }))));
  });
  afterEach(suite.tidy);
  afterEach(clearTastings);
  afterEach(() => { createNotifications.mockImplementation(async () => {}); });
  afterEach(() => Promise.all([TastingGroup.deleteMany({}), Notification.deleteMany({})]));

  const told = async (user, type) => {
    await settle();
    return (await Notification.find({ user, type }).sort({ createdAt: 1, _id: 1 }).lean()).map((row) => row.message);
  };
  /** Everything in the bells happened so long ago. */
  const later = (ms) => Notification.collection.updateMany({}, [{ $set: { createdAt: { $subtract: ['$createdAt', ms] } } }]);
  const rowOf = async (id, user) => (await Tasting.findById(id).lean()).tasters.find((row) => String(row.user) === String(user));

  describe('an invitation', () => {
    const send = async (id, user, as = HOST) => {
      const { body } = await api('POST', `/${id}/invitations`, as, { userIds: [String(user)] });
      await settle();
      return body;
    };
    const invite = async (...args) => (await send(...args)).invited;
    const rings = async (user) => (await told(user, 'tasting_invitation')).length;

    test('taken back and sent again under another name rings once that day, and is there to answer all the same', async () => {
      const id = await newTasting();
      for (let n = 0; n < 5; n++) {
        await api('PATCH', `/${id}`, HOST, { name: `Message number ${n}` });
        expect(await invite(id, ANNA)).toBe(1);
        if (n < 4) await api('DELETE', `/${id}/tasters/${(await rowOf(id, ANNA))._id}`, HOST);
      }
      expect(await told(ANNA, 'tasting_invitation')).toEqual(['Hanna Host invites you to the tasting "Message number 0".']);
      expect((await api('GET', '', ANNA)).body.tastings.map((row) => [row.name, row.state])).toEqual([['Message number 4', 'invited']]);
      // Somebody else is rung by the same host, and she by another one.
      await invite(id, BEN);
      const carls = (await api('POST', '', CARL, { name: 'Carls' })).body.tasting.id;
      await invite(carls, ANNA, CARL);
      expect([await rings(BEN), await rings(ANNA)]).toEqual([1, 2]);
    });

    test('nor does another tasting of the same host ring again that day, also where the one before it was deleted; the day after it does', async () => {
      const first = await newTasting();
      await invite(first, ANNA);
      await api('POST', `/${first}/respond`, ANNA, { accept: true });
      await invite(await newTasting(), ANNA);
      expect(await rings(ANNA)).toBe(1);
      await later(INVITATION_RINGS.everyMs + 1000);
      await invite(await newTasting(), ANNA);
      expect(await rings(ANNA)).toBe(2);
    });

    test('nor do five of them, sent in the same moment', async () => {
      const ids = [];
      for (let n = 0; n < 5; n++) ids.push(await newTasting({ name: `Evening ${n}` }));
      await Promise.all(ids.map((id) => api('POST', `/${id}/invitations`, HOST, { userIds: [String(ANNA)] })));
      expect(await rings(ANNA)).toBe(1);
      expect((await api('GET', '', ANNA)).body.tastings).toHaveLength(5);
    });

    test('the host is told whom it did not ring, and nobody else is named: one tasting deleted and made anew reaches nobody by itself that day', async () => {
      const wrong = await newTasting({ name: 'Friday, wrong' });
      expect(await send(wrong, ANNA)).toMatchObject({ invited: 1, skipped: [] });
      await api('DELETE', `/${wrong}`, HOST);
      const right = await newTasting({ name: 'Friday, right' });
      const { body } = await api('POST', `/${right}/invitations`, HOST, { userIds: [ANNA, BEN].map(String) });
      expect(body).toMatchObject({ invited: 2, skipped: [], quiet: [String(ANNA)] });
      expect([await rings(ANNA), await rings(BEN)]).toEqual([1, 1]);
      // Whom it did ring is not in the answer at all.
      expect('quiet' in await send(right, CARL)).toBe(false);
    });

    test('an evening that was deleted or closed before the member answered, or that they were at and left afterwards, is no no: the day after, the next one rings', async () => {
      const wasNoNo = {
        'deleted before an answer': async (id) => api('DELETE', `/${id}`, HOST),
        'closed before an answer': async (id) => { await api('POST', `/${id}/start`, HOST); await api('POST', `/${id}/close`, HOST); },
        'left once it was closed': async (id) => {
          await api('POST', `/${id}/respond`, ANNA, { accept: true });
          await api('POST', `/${id}/start`, HOST);
          await api('POST', `/${id}/close`, HOST);
          expect((await api('DELETE', `/${id}/me`, ANNA)).body).toEqual({ left: true });
        },
        'left once the results were out': async (id) => {
          await api('POST', `/${id}/respond`, ANNA, { accept: true });
          await api('POST', `/${id}/start`, HOST);
          await api('POST', `/${id}/reveal`, HOST, { all: true });
          expect((await api('DELETE', `/${id}/me`, ANNA)).body).toEqual({ left: true });
        },
      };
      for (const [how, goes] of Object.entries(wasNoNo)) {
        await Notification.deleteMany({});
        const id = await newTasting();
        await invite(id, ANNA);
        await goes(id);
        await later(INVITATION_RINGS.everyMs + 1000);
        const sent = await send(await newTasting({ name: 'The next one' }), ANNA);
        expect([how, sent.invited, sent.quiet, await rings(ANNA)]).toEqual([how, 1, undefined, 2]);
      }
    });

    test('the host is answered once it is in the bell, however long a phone takes to be reached', async () => {
      let delivered;
      createNotifications.mockImplementation(async (items, { onWritten }) => {
        await Notification.insertMany(items.map(({ userId, type, title, message, link, actor }) => ({ user: userId, type, title, message, link, actor })));
        onWritten();
        await new Promise((done) => { delivered = done; });
      });
      // The second one waits for no phone either, and knows of the first.
      expect('quiet' in await send(await newTasting(), ANNA)).toBe(false);
      expect((await send(await newTasting(), ANNA)).quiet).toEqual([String(ANNA)]);
      delivered();
    });

    test('after a no, also to a tasting the host has deleted since or to an invitation that did not ring, or one the host took back, the host\'s next one stays quiet for longer', async () => {
      const quietly = async () => {
        const id = await newTasting({ name: 'Friday, right' });
        expect((await send(id, ANNA)).quiet).toEqual([String(ANNA)]);
        return id;
      };
      const comesToNothing = [
        async (id) => api('POST', `/${id}/respond`, ANNA, { accept: false }),
        async (id) => { await api('POST', `/${id}/respond`, ANNA, { accept: false }); await api('DELETE', `/${id}`, HOST); },
        async (id) => api('DELETE', `/${id}/tasters/${(await rowOf(id, ANNA))._id}`, HOST),
        // A yes she took back before the evening.
        async (id) => { await api('POST', `/${id}/respond`, ANNA, { accept: true }); await api('DELETE', `/${id}/me`, ANNA); },
        // One that did not ring, made anew for the one that did.
        async (id) => { await api('DELETE', `/${id}`, HOST); await api('POST', `/${await quietly()}/respond`, ANNA, { accept: false }); },
        async (id) => {
          await api('DELETE', `/${id}`, HOST);
          const again = await quietly();
          await api('DELETE', `/${again}/tasters/${(await rowOf(again, ANNA))._id}`, HOST);
        },
        // And one of two evenings, where she has said yes to the one that rang.
        async (id) => { await api('POST', `/${id}/respond`, ANNA, { accept: true }); await api('POST', `/${await quietly()}/respond`, ANNA, { accept: false }); },
      ];
      for (const [n, goes] of comesToNothing.entries()) {
        await Notification.deleteMany({});
        const id = await newTasting();
        await invite(id, ANNA);
        await goes(id);
        await later(INVITATION_RINGS.everyMs + 1000);
        const next = await newTasting({ name: 'Another evening' });
        expect([n, await invite(next, ANNA), await rings(ANNA)]).toEqual([n, 1, 1]);
        // The invitation is in her list, and she can say yes to it.
        expect((await api('POST', `/${next}/respond`, ANNA, { accept: true })).status).toBe(200);
        await later(INVITATION_RINGS.afterNoMs);
        await invite(await newTasting(), ANNA);
        expect([n, await rings(ANNA)]).toEqual([n, 2]);
      }
    });

    test('the week after a no counts from the last time the host rang her, whichever evening that was about', async () => {
      const first = await newTasting();
      await invite(first, ANNA);
      await later(INVITATION_RINGS.everyMs * 3);
      await invite(await newTasting({ name: 'Another evening' }), ANNA);
      expect(await rings(ANNA)).toBe(2);
      await api('POST', `/${first}/respond`, ANNA, { accept: false });
      await later(INVITATION_RINGS.everyMs * 5);
      expect((await send(await newTasting(), ANNA)).quiet).toEqual([String(ANNA)]);
      await later(INVITATION_RINGS.everyMs * 2);
      expect('quiet' in await send(await newTasting(), ANNA)).toBe(false);
      expect(await rings(ANNA)).toBe(3);
    });

    test('a no that became a yes is none: whichever way she came in after all, the next one rings the day after', async () => {
      const says = (id, accept) => api('POST', `/${id}/respond`, ANNA, { accept });
      const takenOut = async (id) => api('DELETE', `/${id}/tasters/${(await rowOf(id, ANNA))._id}`, HOST);
      const byLink = async (id) => api('POST', '/join', ANNA, { code: await openLink(id) });
      const cameAfterAll = {
        'by the link, after she declined': async (id) => { await says(id, false); await byLink(id); },
        'by the link, after the host took her out': async (id) => { await takenOut(id); await byLink(id); },
        'by the link, after she left': async (id) => { await says(id, true); await api('DELETE', `/${id}/me`, ANNA); await byLink(id); },
        'invited again, after the host took her out': async (id) => { await takenOut(id); await invite(id, ANNA); await says(id, true); },
        'as a guest, who took the seat to her account': async (id) => {
          await says(id, false);
          const { guestKey } = await joinGuest(await openLink(id), 'Anna');
          await api('POST', `/${id}/claim`, ANNA, { guestKey });
        },
        'to a place in the line, and to the seat that came free': async (id) => {
          await says(id, false);
          await api('PATCH', `/${id}`, HOST, { seats: 1 });
          await byLink(id);
          expect((await rowOf(id, ANNA)).state).toBe('waiting');
          await api('PATCH', `/${id}`, HOST, { seats: 2 });
        },
      };
      for (const [how, comes] of Object.entries(cameAfterAll)) {
        await Notification.deleteMany({});
        const id = await newTasting();
        await invite(id, ANNA);
        await comes(id);
        await api('POST', `/${id}/start`, HOST);
        await api('POST', `/${id}/close`, HOST);
        expect([how, (await rowOf(id, ANNA))?.state]).toEqual([how, 'joined']);
        await later(INVITATION_RINGS.everyMs + 1000);
        const sent = await send(await newTasting({ name: 'The next one' }), ANNA);
        expect([how, sent.invited, sent.quiet, await rings(ANNA)]).toEqual([how, 1, undefined, 2]);
      }
    });

    test('a yes the host undoes in the same moment is none', async () => {
      const id = await newTasting({ seats: 1 });
      await invite(id, ANNA);
      const code = await openLink(id);
      // She has her place in the line, and is not answered yet.
      const waylaid = beforeNextWrite('findById', async () => api('DELETE', `/${id}/tasters/${(await rowOf(id, ANNA))._id}`, HOST));
      expect((await api('POST', '/join', ANNA, { code })).status).toBe(409);
      expect(waylaid.used).toBe(true);
      await later(INVITATION_RINGS.everyMs + 1000);
      expect((await send(await newTasting(), ANNA)).quiet).toEqual([String(ANNA)]);
    });

    test('so it is through the group, and for an invitation that did not ring; a yes to one evening is none to the one she declined', async () => {
      const post = (path, body) => api('POST', path, ANNA, body);
      const evening = await newEvening(await newGroup());
      await post(`/${evening}/respond`, { accept: false });
      expect((await post(`/${evening}/seat`)).status).toBe(200);
      await later(INVITATION_RINGS.everyMs + 1000);
      const second = await newTasting({ name: 'Second' });
      expect('quiet' in await send(second, ANNA)).toBe(false);

      // Declined without a ring, and come to after all: nothing is left of it on the one that rang.
      const third = await newTasting({ name: 'Third' });
      expect((await send(third, ANNA)).quiet).toEqual([String(ANNA)]);
      await post(`/${third}/respond`, { accept: false });
      await post('/join', { code: await openLink(third) });
      await later(INVITATION_RINGS.everyMs + 1000);
      const fourth = await newTasting({ name: 'Fourth' });
      expect('quiet' in await send(fourth, ANNA)).toBe(false);

      await post(`/${fourth}/respond`, { accept: false });
      const fifth = await newTasting({ name: 'Fifth' });
      await send(fifth, ANNA);
      await post(`/${fifth}/respond`, { accept: true });
      await later(INVITATION_RINGS.everyMs + 1000);
      expect((await send(await newTasting({ name: 'Sixth' }), ANNA)).quiet).toEqual([String(ANNA)]);
    });

    test('one taken back stays quiet for longer to the very same tasting too', async () => {
      const id = await newTasting();
      await invite(id, ANNA);
      await api('DELETE', `/${id}/tasters/${(await rowOf(id, ANNA))._id}`, HOST);
      await later(INVITATION_RINGS.everyMs + 1000);
      expect(await send(id, ANNA)).toMatchObject({ invited: 1, quiet: [String(ANNA)] });
      expect(await rings(ANNA)).toBe(1);
    });

    test('what came of it could not be noted is logged, and the no stands, as does the yes', async () => {
      const id = await newTasting();
      await invite(id, ANNA);
      const failing = ['findOneAndUpdate', 'updateMany'].map((method) => jest.spyOn(Notification, method).mockImplementation(async () => { throw new Error('the database is away'); }));
      expect((await api('POST', `/${id}/respond`, ANNA, { accept: false })).body).toEqual({ declined: true });
      await settle();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect((await rowOf(id, ANNA)).state).toBe('declined');
      expect((await api('POST', '/join', ANNA, { code: await openLink(id) })).status).toBe(200);
      await settle();
      failing.forEach((spy) => spy.mockRestore());
      expect(logger.warn).toHaveBeenCalledTimes(2);
      expect((await rowOf(id, ANNA)).state).toBe('joined');
    });

    test('to a group\'s next evening rings by the group\'s own limit, whose members said yes to it', async () => {
      const group = await newGroup();
      for (let n = 0; n < 2; n++) await newEvening(group);
      expect(await rings(ANNA)).toBe(2);
    });
  });

  describe('a seat given up', () => {
    test('is told to the host once in a while, however fast two guests with the link pass it back and forth', async () => {
      const id = await newTasting({ mode: 'open', seats: 2 });
      const code = await openLink(id);
      let seated = (await joinGuest(code, 'Guest 0')).guestKey;
      let waiting = (await joinGuest(code, 'Guest 1')).guestKey;
      for (let round = 0; round < 6; round++) {
        await guestApi('DELETE', `/${id}/me`, seated);
        seated = waiting;
        waiting = (await joinGuest(code, `Guest ${round + 2}`)).guestKey;
        expect((await guestApi('GET', `/${id}`, seated)).body.tasting.me.state).toBe('joined');
        await settle();
      }
      const once = 'Someone left "Friday flight". The seat went to a guest, who gets no notification: let them know.';
      expect(await told(HOST, 'tasting_dropout')).toEqual([once]);
      // Who has a seat from the line the host's list says at any time.
      expect((await api('GET', `/${id}`, HOST)).body.tasting.tasters.filter((row) => row.waited)).toHaveLength(1);
      await later(SEAT_NOTICE_AFTER_MS + 1000);
      await guestApi('DELETE', `/${id}/me`, seated);
      expect(await told(HOST, 'tasting_dropout')).toEqual([once, once]);
    });

    test('by one member after another is told each time, by name', async () => {
      const id = await newTasting({ mode: 'open' });
      const code = await openLink(id);
      for (const user of [ANNA, BEN]) await api('POST', '/join', user, { code });
      await Tasting.updateOne({ _id: id }, { $set: { 'tasters.$[].joinedAt': new Date(Date.now() - 60 * 60 * 1000) } });
      for (const user of [ANNA, BEN]) await api('DELETE', `/${id}/me`, user);
      expect((await told(HOST, 'tasting_dropout')).sort()).toEqual(['Anna left "Friday flight".', 'Ben left "Friday flight".']);
    });
  });
});
