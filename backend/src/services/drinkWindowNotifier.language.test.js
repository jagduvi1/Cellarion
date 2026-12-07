/**
 * services/drinkWindowNotifier: drink-window notifications are written in the
 * member's own language.
 *
 * WHY THIS TEST EXISTS:
 * The title and message are stored once and shown as they are by the bell,
 * push, the token API and MCP. The language must be the RECIPIENT's
 * preferences.language, read with the user in the daily run, with English for
 * any key the language has not translated yet.
 */
jest.mock('../models/Cellar', () => ({ distinct: jest.fn() }));
jest.mock('../models/Bottle', () => ({ find: jest.fn(), updateOne: jest.fn(), updateMany: jest.fn(), bulkWrite: jest.fn() }));
jest.mock('../models/WineVintageProfile', () => ({ find: jest.fn() }));
jest.mock('./notifications', () => ({ createNotification: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../models/User', () => ({ find: jest.fn(), updateOne: jest.fn() }));
jest.mock('../models/SiteConfig', () => ({ findOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('./mailgun', () => ({ sendDrinkWindowDigest: jest.fn().mockResolvedValue(undefined), EMAIL_VERIFICATION_ENABLED: false }));
// English as shipped, plus a test language with part of the strings.
jest.mock('../utils/serverI18n', () => {
  const actual = jest.requireActual('../utils/serverI18n');
  const nb = {
    server: {
      notifications: {
        drinkWindow: {
          peak: { title: 'På topp (test)', message: '{{wine}} er på topp (test)' },
          peakGroup: { title_one: '{{count}} vin på topp (test)', title_other: '{{count}} viner på topp (test)' },
        },
      },
    },
  };
  const { tFor } = actual.createServerI18n({ en: actual.loadResources().en, nb });
  return { ...actual, tFor };
});

const { processUser, runDrinkWindowCheck } = require('./drinkWindowNotifier');
const User = require('../models/User');
const SiteConfig = require('../models/SiteConfig');
const Cellar = require('../models/Cellar');
const Bottle = require('../models/Bottle');
const WineVintageProfile = require('../models/WineVintageProfile');
const { createNotification } = require('./notifications');

const PEAK = { drinkFrom: 2020, drinkTo: 2030 };

let seq = 0;
const bottle = (name, window) => {
  seq += 1;
  return { _id: `b${seq}`, cellar: 'cellar1', vintage: '2015', wineDefinition: { _id: `wd-${name}`, name }, ...window };
};
const mockBottles = (bottles) => {
  Bottle.find.mockReturnValue({ populate: () => ({ lean: () => Promise.resolve(bottles) }) });
};
const sent = () => createNotification.mock.calls.map(([, , title, message]) => ({ title, message }));
const user = (language) => ({ _id: 'u1', preferences: { language } });

beforeAll(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-06-15T00:00:00Z'));
});
afterAll(() => jest.useRealTimers());

beforeEach(() => {
  jest.clearAllMocks();
  seq = 0;
  Cellar.distinct.mockResolvedValue(['cellar1']);
  Bottle.bulkWrite.mockResolvedValue({});
  WineVintageProfile.find.mockReturnValue({ lean: () => Promise.resolve([]) });
});

test('a wine reaching peak is announced in the member\'s language', async () => {
  mockBottles([bottle('Barolo', PEAK)]);
  await processUser(user('nb'), false);
  expect(sent()).toEqual([{ title: 'På topp (test)', message: 'Barolo 2015 er på topp (test)' }]);
});

test('a regional tag reaches its language', async () => {
  mockBottles([bottle('Barolo', PEAK)]);
  await processUser(user('nb-NO'), false);
  expect(sent()[0].title).toBe('På topp (test)');
});

test('a grouped notification: the translated title, English for the message not translated yet', async () => {
  mockBottles(['Barolo', 'Rioja', 'Chablis', 'Sancerre'].map((n) => bottle(n, PEAK)));
  await processUser(user('nb'), false);
  expect(sent()).toEqual([{
    title: '4 viner på topp (test)',
    message: 'Barolo 2015 and 3 other wines in your cellar are in their peak drinking window — time to enjoy them!',
  }]);
});

test.each([['en'], ['fi'], [undefined]])('language %p: the English text, as before', async (language) => {
  mockBottles([bottle('Barolo', PEAK)]);
  await processUser(user(language), false);
  expect(sent()).toEqual([{
    title: 'At peak maturity',
    message: 'Barolo 2015 has entered its peak drinking window — time to enjoy it!',
  }]);
});

test('the daily run reads the language with the user', async () => {
  const select = jest.fn(() => ({ lean: () => Promise.resolve([]) }));
  User.find.mockReturnValue({ select });
  SiteConfig.findOne.mockReturnValue({ lean: () => Promise.resolve({ value: 'seeded' }) });
  jest.spyOn(console, 'log').mockImplementation(() => {});

  await runDrinkWindowCheck();
  expect(select.mock.calls[0][0].split(/\s+/)).toContain('preferences.language');
});
