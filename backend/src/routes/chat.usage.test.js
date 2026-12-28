/**
 * GET /api/chat/usage — the count Cellar Chat reads before it shows anything.
 *
 * WHY THIS TEST EXISTS:
 * Besides the quota, the answer says whether the member already has a Claude
 * connection (`aiConnected`), so the page stops suggesting one they made. A
 * connection is an OAuth token that is not revoked; personal API tokens and
 * revoked connections do not count.
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/aiChat', () => ({}));
jest.mock('../services/aiBudget', () => ({ tryDebitGlobalAi: jest.fn() }));
jest.mock('../config/aiConfig', () => ({ get: () => ({ chatDailyLimit: 20 }) }));
jest.mock('../config/rateLimits', () => ({ get: () => ({ chatBurst: { windowMs: 60000, max: 1000 } }) }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/ChatUsage', () => ({ find: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../models/ApiToken', () => ({ exists: jest.fn() }));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const ChatUsage = require('../models/ChatUsage');
const ApiToken = require('../models/ApiToken');
const chatRouter = require('./chat');

let server, baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/chat', chatRouter);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => {
  server.closeAllConnections();
  server.close(done);
});
beforeEach(() => {
  jest.clearAllMocks();
  ChatUsage.find.mockReturnValue({ lean: async () => [{ count: 3 }] });
});

const usage = () => fetch(`${baseUrl}/api/chat/usage`, {
  headers: { Authorization: `Bearer ${jwt.sign({ id: 'u1', roles: ['user'] }, process.env.JWT_SECRET, { algorithm: 'HS256' })}` },
}).then(async (r) => ({ status: r.status, body: await r.json() }));

test('says the member is connected when an OAuth connection is live', async () => {
  ApiToken.exists.mockResolvedValue({ _id: 't1' });
  const { status, body } = await usage();
  expect(status).toBe(200);
  expect(body).toMatchObject({ used: 3, limit: 20, period: 'daily', aiConnected: true });
  expect(ApiToken.exists).toHaveBeenCalledWith({ user: 'u1', origin: 'oauth', audience: { $ne: 'api' }, revokedAt: null });
});

test('says not connected when there is no live OAuth connection', async () => {
  ApiToken.exists.mockResolvedValue(null);
  const { body } = await usage();
  expect(body.aiConnected).toBe(false);
});
