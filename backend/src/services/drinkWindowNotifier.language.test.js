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
        reservation: { title: 'Reservert flaske (test)', messageFor: '{{wine}} til {{who}} i {{year}} (test)' },
        arrival: { single: { message: '{{wine}} skulle komme i {{month}} (test)' } },
      },
    },
  };
  // A second test language that has not translated the order reminder.
  const sv = { server: { notifications: { reservation: { title: 'Reserverad flaska (test)' } } } };
  const { tFor, localeFor } = actual.createServerI18n({ en: actual.loadResources().en, nb, sv });
  return { ...actual, tFor, localeFor };
});

const { processUser, processReservations, processArrivals, runDrinkWindowCheck } = require('./drinkWindowNotifier');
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

describe('the bottle reminders', () => {
  beforeEach(() => {
    Bottle.updateOne.mockResolvedValue({});
    Bottle.updateMany.mockResolvedValue({});
  });
  const reserved = { _id: 'r1', cellar: 'cellar1', vintage: '2015', reservedUntil: 2026, reservedFor: 'Anna', wineDefinition: { name: 'Barolo' } };
  const ordered = (iso) => ({ _id: 'o1', cellar: 'cellar1', vintage: '2020', expectedArrival: new Date(`${iso}-01T12:00:00Z`), wineDefinition: { name: 'Rioja' } });
  const mockOrdered = (bottles) => {
    Bottle.find.mockReturnValue({ select: () => ({ populate: () => ({ lean: () => Promise.resolve(bottles) }) }) });
  };

  test('a reservation: the member\'s language, with the name and the year', async () => {
    mockBottles([reserved]);
    await processReservations(user('nb'));
    expect(sent()).toEqual([{ title: 'Reservert flaske (test)', message: 'Barolo 2015 til Anna i 2026 (test)' }]);
  });

  test('an order: the month in the language the sentence is written in', async () => {
    mockOrdered([ordered('2026-03')]);
    await processArrivals(user('nb'));
    // The title is not translated in the test language: English, per key.
    expect(sent()).toEqual([{ title: 'Has your order arrived?', message: 'Rioja 2020 skulle komme i mars 2026 (test)' }]);
  });

  test('an order in a language without that sentence: English sentence, English month', async () => {
    mockOrdered([ordered('2026-03')]);
    await processArrivals(user('sv'));
    expect(sent()[0].message).toBe('Rioja 2020 was expected in March 2026. Has it arrived? Mark it as arrived, or update the expected month.');
  });

  test('in English, the order reminder reads as before', async () => {
    mockOrdered([ordered('2026-03')]);
    await processArrivals(user('en'));
    expect(sent()[0].message).toBe('Rioja 2020 was expected in March 2026. Has it arrived? Mark it as arrived, or update the expected month.');
  });

  test('several late orders in one cellar: a plural sentence with the count', async () => {
    mockOrdered([ordered('2026-03'), { ...ordered('2026-02'), _id: 'o2' }]);
    await processArrivals(user('en'));
    expect(sent()).toEqual([{
      title: 'Have your orders arrived?',
      message: '2 bottles on order were expected by now, including Rioja 2020. Have they arrived? Mark them as arrived, or update the expected month.',
    }]);
  });
});
