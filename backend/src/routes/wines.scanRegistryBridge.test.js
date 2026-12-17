/**
 * POST /api/wines/scan-label on a self-hosted install connected to the shared
 * registry (Registry Bridge): the scan answer carries `registryWines`, the
 * shared registry's wines for the read label, so the camera can offer a wine
 * the registry knows instead of a bare new record. Which scans search, and how
 * often, is pinned in services/registryBridge.test.js (registryAlternatives).
 */
process.env.JWT_SECRET = 'test-secret';

jest.mock('../services/search', () => ({
  getIsAvailable: () => false,
  search: async () => ({ ids: [] }),
}));
jest.mock('../services/labelScan', () => ({
  scanLabelFull: jest.fn(),
  identifyWineFromQuery: jest.fn(),
}));
jest.mock('../services/findOrCreateWine', () => ({ findOrCreateWine: jest.fn() }));
jest.mock('../middleware/aiBurstLimiter', () => (req, res, next) => next());
jest.mock('../services/aiBudget', () => ({
  tryDebitAi: jest.fn().mockResolvedValue({ ok: true, refund: jest.fn() }),
  isRefundableFailure: jest.fn().mockReturnValue(false),
}));
jest.mock('../services/registryBridge', () => ({
  isEnabled: jest.fn(() => true),
  registrySearch: jest.fn(async () => []),
  registryAlternatives: jest.fn(async () => []),
}));

const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');
const sharp = require('sharp');
const winesRouter = require('./wines');
const { scanLabelFull } = require('../services/labelScan');
const registryBridge = require('../services/registryBridge');

sharp.cache(false);

function buildApp() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api/wines', winesRouter);
  return app;
}

function postJson(app, url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, () => {
      const payload = JSON.stringify(body);
      const req = http.request(
        {
          port: server.address().port,
          path: url,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
            ...headers,
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            server.close();
            resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) });
          });
        }
      );
      req.on('error', (err) => { server.close(); reject(err); });
      req.end(payload);
    });
  });
}

function authHeader() {
  const token = jwt.sign({ id: 'u1', roles: ['user'] }, 'test-secret', {
    algorithm: 'HS256',
    expiresIn: '1h',
  });
  return { Authorization: `Bearer ${token}` };
}

describe('POST /api/wines/scan-label with the Registry Bridge', () => {
  const realFetch = global.fetch;
  let app;

  beforeEach(() => {
    app = buildApp();
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
  });

  afterEach(() => {
    global.fetch = realFetch;
    jest.clearAllMocks();
  });

  test('the shared registry\'s wines for the read label come back as registryWines', async () => {
    const png = await sharp({
      create: { width: 6, height: 4, channels: 3, background: { r: 120, g: 0, b: 40 } },
    }).png().toBuffer();
    // A half-read label: no producer, so nothing here can match it.
    scanLabelFull.mockResolvedValue({ name: 'Salmos', producer: null });
    const row = { id: 'f'.repeat(24), registryId: 'f'.repeat(24), source: 'registry', name: 'Salmos', producer: 'Torres' };
    registryBridge.registryAlternatives.mockResolvedValue([row]);

    const res = await postJson(app, '/api/wines/scan-label', { image: png.toString('base64'), mediaType: 'image/png' }, authHeader());

    expect(res.status).toBe(200);
    expect(res.body.match).toBeNull();
    expect(res.body.registryWines).toEqual([row]);
    expect(registryBridge.registryAlternatives).toHaveBeenCalledWith(expect.objectContaining({ name: 'Salmos' }), undefined);
  });
});
