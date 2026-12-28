/**
 * Which scopes a member can put on a token in Settings (POST /api/tokens),
 * asked of the scope lists the server really has.
 *
 * tokens.test.js mocks the ApiToken model, its scope list included, so it
 * cannot see a scope that joins the model become one a member can pick. Here
 * the model is the real one and only its two database calls are replaced.
 */

process.env.JWT_SECRET = 'test-secret';

jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../config/rateLimits', () => ({
  get: () => ({ auth: { max: 1000 }, api: { max: 1000 }, write: { max: 1000 } }),
}));
jest.mock('../models/User', () => ({ findById: jest.fn() }));

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const ApiToken = require('../models/ApiToken');
const { ADDON_SCOPES } = require('../config/addOnRights');
const tokensRouter = require('./tokens');

const USER = 'a'.repeat(24);
const MINTABLE = ['read', 'consume', 'write'];
// Every other scope a token may carry: a device's, and each add-on right.
const NOT_MINTABLE = [...new Set([...ApiToken.TOKEN_SCOPES, ...ADDON_SCOPES])].filter((s) => !MINTABLE.includes(s));

let server, baseUrl;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use('/api/tokens', tokensRouter);
  server = http.createServer(app);
  server.listen(0, () => { baseUrl = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => {
  // fetch() keeps sockets alive — sever them or close() never calls back.
  server.closeAllConnections();
  server.close(done);
});

beforeEach(() => {
  jest.clearAllMocks();
  User.findById.mockResolvedValue({ _id: USER, password: 'bcrypt-hash', comparePassword: async () => true });
  jest.spyOn(ApiToken, 'countDocuments').mockResolvedValue(0);
  // As the real one up to the write: a row the schema refuses is an error here too.
  jest.spyOn(ApiToken, 'create').mockImplementation(async (doc) => {
    const row = new ApiToken(doc);
    await row.validate();
    return row;
  });
});

const createToken = (scopes) => fetch(`${baseUrl}/api/tokens`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${jwt.sign({ id: USER, roles: ['user'] }, process.env.JWT_SECRET, { algorithm: 'HS256' })}`,
  },
  body: JSON.stringify({ name: 'My script', scopes, password: 'pw' }),
});

describe('only read, consume and write can be made in Settings', () => {
  test.each(MINTABLE)('%s → 201, and the token carries exactly that scope', async (scope) => {
    const res = await createToken([scope]);
    expect(res.status).toBe(201);
    expect((await res.json()).scopes).toEqual([scope]);
    expect(ApiToken.create.mock.calls[0][0].scopes).toEqual([scope]);
  });

  test.each(NOT_MINTABLE)('%s → 400, alone and beside read, before the account is looked up', async (scope) => {
    for (const scopes of [[scope], ['read', scope]]) {
      const res = await createToken(scopes);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe('Scopes must be a non-empty subset of: read, consume, write');
    }
    expect(User.findById).not.toHaveBeenCalled();
    expect(ApiToken.create).not.toHaveBeenCalled();
  });
});
