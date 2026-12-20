/**
 * services/recipientLanguage: one t() per recipient id, in that member's
 * preferences.language, from a single query.
 */
jest.mock('../models/User', () => ({ find: jest.fn() }));
jest.mock('../utils/serverI18n', () => {
  const actual = jest.requireActual('../utils/serverI18n');
  const nb = { server: { notifications: { wineFallback: { unknown: 'Ukjent vin (test)' } } } };
  const { tFor } = actual.createServerI18n({ en: actual.loadResources().en, nb });
  return { ...actual, tFor };
});

const User = require('../models/User');
const { tForUsers } = require('./recipientLanguage');

const KEY = 'notifications.wineFallback.unknown';
const found = (users) => User.find.mockReturnValue({ select: () => ({ lean: async () => users }) });

beforeEach(() => jest.clearAllMocks());

test('each recipient in their own language, from one query', async () => {
  found([{ _id: 'a', preferences: { language: 'nb' } }, { _id: 'b', preferences: { language: 'en' } }]);
  const tOf = await tForUsers(['a', 'b']);
  expect(User.find).toHaveBeenCalledTimes(1);
  expect(User.find).toHaveBeenCalledWith({ _id: { $in: ['a', 'b'] } });
  expect(tOf('a')(KEY)).toBe('Ukjent vin (test)');
  expect(tOf('b')(KEY)).toBe('Unknown wine');
});

test('an id given as an ObjectId-like value matches its string form', async () => {
  found([{ _id: { toString: () => 'a' }, preferences: { language: 'nb' } }]);
  const tOf = await tForUsers([{ toString: () => 'a' }]);
  expect(tOf({ toString: () => 'a' })(KEY)).toBe('Ukjent vin (test)');
});

test('no language, or no user found: English', async () => {
  found([{ _id: 'a' }]);
  const tOf = await tForUsers(['a', 'gone']);
  expect(tOf('a')(KEY)).toBe('Unknown wine');
  expect(tOf('gone')(KEY)).toBe('Unknown wine');
});

test('no recipients: no query', async () => {
  const tOf = await tForUsers([]);
  expect(User.find).not.toHaveBeenCalled();
  expect(tOf('x')(KEY)).toBe('Unknown wine');
});
