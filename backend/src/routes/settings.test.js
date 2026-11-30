/**
 * GET /api/settings — the site settings anyone may read.
 *
 * WHY THIS TEST EXISTS:
 * The front page shows its demo button from `demoOffered`. It must be true on
 * an install that changed nothing, and false exactly when a demo attempt would
 * be refused: the demo switched off (DEMO_ENABLED=false), or a ceiling of 0
 * demo accounts.
 */
jest.mock('../models/SiteConfig', () => ({ findOne: jest.fn() }));

const express = require('express');
const http = require('http');
const SiteConfig = require('../models/SiteConfig');
const rateLimitsConfig = require('../config/rateLimits');
const settingsRouter = require('./settings');

const savedDemo = process.env.DEMO_ENABLED;
const savedVapid = process.env.VAPID_PUBLIC_KEY;
const startLimits = rateLimitsConfig.get();

let server;
let baseUrl;
beforeAll((done) => {
  const app = express();
  app.use('/api/settings', settingsRouter);
  // Stands in for the app's central error handler (app.js).
  app.use((err, req, res, _next) => { res.status(500).json({ error: 'Internal server error' }); });
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.closeAllConnections(); server.close(done); });

beforeEach(() => {
  delete process.env.DEMO_ENABLED;
  delete process.env.VAPID_PUBLIC_KEY;
  SiteConfig.findOne.mockReturnValue({ lean: async () => ({ key: 'contactEmail', value: 'hello@example.com' }) });
});
afterEach(() => {
  rateLimitsConfig.set(startLimits);
  for (const [name, value] of [['DEMO_ENABLED', savedDemo], ['VAPID_PUBLIC_KEY', savedVapid]]) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const readSettings = async () => {
  const res = await fetch(`${baseUrl}/api/settings`);
  return { status: res.status, body: await res.json() };
};

test('an install that changed nothing offers the demo', async () => {
  expect(await readSettings()).toEqual({
    status: 200,
    body: { contactEmail: 'hello@example.com', vapidPublicKey: null, demoOffered: true },
  });
});

test('with the demo switched off the front page is told not to offer it', async () => {
  process.env.DEMO_ENABLED = 'false';
  expect((await readSettings()).body.demoOffered).toBe(false);
});

test('a ceiling of 0 demo accounts is not offered either', async () => {
  const limits = rateLimitsConfig.get();
  rateLimitsConfig.set({ ...limits, demo: { ...limits.demo, globalMax: 0 } });
  expect((await readSettings()).body.demoOffered).toBe(false);
});

test('no contact address stored reads as null', async () => {
  SiteConfig.findOne.mockReturnValue({ lean: async () => null });
  expect((await readSettings()).body.contactEmail).toBeNull();
});

test('a settings read that fails is answered, not left hanging', async () => {
  SiteConfig.findOne.mockReturnValue({ lean: async () => { throw new Error('database unreachable'); } });
  expect((await readSettings()).status).toBe(500);
});
