/**
 * GET /api/site/features — the public list the app reads to decide which
 * screens to show (combined with the user's own "Try new features early").
 *
 * WHY THIS TEST EXISTS:
 * A feature switched off, or one only the super admin has, must not be visible
 * at all (unfinished work stays dark), and the answer carries only what the app needs — not the English
 * admin titles or the notification bookkeeping.
 */
const express = require('express');
const http = require('http');
const featureFlags = require('../config/featureFlags');
const siteRouter = require('./site');

function get(path) {
  const app = express();
  app.use('/api/site', siteRouter);
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, () => {
      http.get({ port: server.address().port, path }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          server.close();
          resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(Buffer.concat(chunks).toString()) });
        });
      }).on('error', (e) => { server.close(); reject(e); });
    });
  });
}

afterEach(() => featureFlags.set({}));

test('a feature in beta is listed with its dates and forum thread, and nothing else', async () => {
  featureFlags.set({ tableEdit: { state: 'beta', betaAt: '2026-10-10T09:00:00.000Z', forumPath: '/community/discussions/vintage-page', betaNotifiedAt: '2026-10-10T09:00:00.000Z' } });
  const { status, headers, body } = await get('/api/site/features');
  expect(status).toBe(200);
  expect(headers['cache-control']).toBe('public, max-age=60');
  // Other flags may be listed too; this one carries exactly these fields.
  expect(body.features.find((f) => f.key === 'tableEdit')).toEqual({
    key: 'tableEdit', state: 'beta', betaAt: '2026-10-10T09:00:00.000Z', releasedAt: null, forumPath: '/community/discussions/vintage-page',
  });
  for (const f of body.features) {
    expect(Object.keys(f).sort()).toEqual(['betaAt', 'forumPath', 'key', 'releasedAt', 'state']);
  }
});

test.each(['off', 'superadmin'])('a feature in the state %s is left out entirely', async (state) => {
  featureFlags.set({ tableEdit: { state } });
  const { body } = await get('/api/site/features');
  expect(body.features.find((f) => f.key === 'tableEdit')).toBeUndefined();
});

// GET /api/site/review — whether this server reviews contributions, so the
// app promises "a curator reviews it" only where one does.
describe('GET /api/site/review', () => {
  const contributionReview = require('../config/contributionReview');
  afterEach(() => contributionReview.set({ enabled: true }));

  test('reviewed by default; false once the admin turned review off; cached like the rest', async () => {
    const on = await get('/api/site/review');
    expect(on.status).toBe(200);
    expect(on.headers['cache-control']).toBe('public, max-age=60');
    expect(on.body).toEqual({ reviewed: true });
    contributionReview.set({ enabled: false });
    expect((await get('/api/site/review')).body).toEqual({ reviewed: false });
  });
});
