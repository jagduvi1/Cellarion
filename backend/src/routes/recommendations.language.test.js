/**
 * routes/recommendations: the in-app notification for a recommendation is
 * written in the RECIPIENT's preferences.language, with English for any key
 * that language has not translated yet.
 */
process.env.JWT_SECRET = 'test-secret';

jest.mock('../models/Recommendation', () => ({ create: jest.fn(), findById: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn(), findOne: jest.fn() }));
jest.mock('../models/Follow', () => ({}));
jest.mock('../services/wineVisibility', () => ({ findVisibleWine: jest.fn() }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/notifications', () => ({ createNotification: jest.fn() }));
jest.mock('../services/mailgun', () => ({ sendRecommendationEmail: jest.fn(), EMAIL_VERIFICATION_ENABLED: false }));
// English as shipped, plus a test language with part of the strings.
jest.mock('../utils/serverI18n', () => {
  const actual = jest.requireActual('../utils/serverI18n');
  const nb = {
    server: {
      notifications: {
        sharing: {
          recommendation: {
            title: 'Vinanbefaling (test)',
            messageWithNote: '{{who}} anbefaler «{{wine}}»: «{{note}}» (test)',
            someWine: 'en vin (test)',
          },
        },
      },
    },
  };
  const { tFor } = actual.createServerI18n({ en: actual.loadResources().en, nb });
  return { ...actual, tFor };
});

const express = require('express');
const http = require('http');
const jwt = require('jsonwebtoken');
const Recommendation = require('../models/Recommendation');
const User = require('../models/User');
const { findVisibleWine } = require('../services/wineVisibility');
const { createNotification } = require('../services/notifications');
const router = require('./recommendations');

const SENDER_ID = '64b000000000000000000001';
const RECIPIENT_ID = '64b000000000000000000002';
const WINE_ID = '64b0000000000000000000a1';

function post(body) {
  const app = express();
  app.use(express.json());
  app.use('/api/recommendations', router);
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, () => {
      const payload = JSON.stringify(body);
      const req = http.request({
        port: server.address().port,
        path: '/api/recommendations',
        method: 'POST',
        headers: {
          authorization: `Bearer ${jwt.sign({ id: SENDER_ID, roles: ['user'] }, 'test-secret', { algorithm: 'HS256', expiresIn: '1h' })}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      }, (res) => {
        res.resume();
        res.on('end', () => { server.close(); resolve(res.statusCode); });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      req.write(payload);
      req.end();
    });
  });
}

// User.findById(...).select(...) is awaited as it is for the recipient and
// with .lean() for the sender.
const selectable = (doc) => ({
  select: () => {
    const q = Promise.resolve(doc);
    q.lean = () => Promise.resolve(doc);
    return q;
  },
});

const recipient = (language) => ({ _id: RECIPIENT_ID, username: 'ola', preferences: { language } });
const sender = { _id: SENDER_ID, username: 'kari', displayName: 'Kari' };

beforeEach(() => {
  jest.clearAllMocks();
  Recommendation.create.mockResolvedValue({ _id: '64b0000000000000000000f1' });
  const populated = { populate: () => populated, lean: () => Promise.resolve({}) };
  Recommendation.findById.mockReturnValue(populated);
});

function setUp({ language, wineName = 'Barolo' }) {
  findVisibleWine.mockResolvedValue({ _id: WINE_ID, name: wineName });
  User.findById.mockImplementation((id) => selectable(String(id) === RECIPIENT_ID ? recipient(language) : sender));
}

test('with a note: the recipient\'s language', async () => {
  setUp({ language: 'nb' });
  expect(await post({ wineId: WINE_ID, recipientId: RECIPIENT_ID, note: 'Til lammet' })).toBe(201);
  expect(createNotification.mock.calls[0].slice(0, 4)).toEqual([
    RECIPIENT_ID, 'wine_recommendation', 'Vinanbefaling (test)', 'Kari anbefaler «Barolo»: «Til lammet» (test)',
  ]);
});

test('without a note, untranslated in that language: English, per key', async () => {
  setUp({ language: 'nb', wineName: '' });
  await post({ wineId: WINE_ID, recipientId: RECIPIENT_ID });
  expect(createNotification.mock.calls[0][3]).toBe('Kari recommends "en vin (test)"');
});

test('in English, the text reads as before', async () => {
  setUp({ language: 'en' });
  await post({ wineId: WINE_ID, recipientId: RECIPIENT_ID, note: 'With the lamb' });
  expect(createNotification.mock.calls[0].slice(2, 4)).toEqual(['Wine Recommendation', 'Kari recommends "Barolo": "With the lamb"']);
});
