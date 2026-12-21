/**
 * services/climateOfflineJob: "sensor offline" is written in the device
 * owner's preferences.language, with English for any key that language has
 * not translated yet.
 */
jest.mock('../models/ClimateDevice', () => ({ find: jest.fn() }));
jest.mock('./notifications', () => ({ createNotification: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../utils/serverI18n', () => {
  const actual = jest.requireActual('../utils/serverI18n');
  const nb = { server: { notifications: { climate: { offline: {
    title: 'Sensoren svarer ikke: {{device}} (test)',
    messageInCellar_one: '{{count}} minutt uten målinger i «{{cellar}}» (test)',
    messageInCellar_other: '{{count}} minutter uten målinger i «{{cellar}}» (test)',
  } } } } };
  const { tFor } = actual.createServerI18n({ en: actual.loadResources().en, nb });
  return { ...actual, tFor };
});

const ClimateDevice = require('../models/ClimateDevice');
const { createNotification } = require('./notifications');
const { runClimateOfflineCheck } = require('./climateOfflineJob');

const NOW = new Date('2026-12-20T12:00:00Z');
const silentDevice = ({ language, cellar = { _id: 'c1', name: 'Kjelleren', climate: {} } }) => ({
  name: 'Hylle 3',
  user: { _id: 'u1', preferences: { language } },
  cellar,
  lastSeenAt: new Date(NOW.getTime() - 90 * 60 * 1000),
  offlineNotifiedAt: null,
  save: jest.fn().mockResolvedValue(undefined),
});
const found = (devices) => ClimateDevice.find.mockReturnValue({ populate: () => ({ populate: async () => devices }) });

beforeEach(() => jest.clearAllMocks());

test('the owner\'s language, with the minutes counted', async () => {
  found([silentDevice({ language: 'nb' })]);
  await runClimateOfflineCheck(NOW);
  expect(createNotification).toHaveBeenCalledWith('u1', 'climate_offline', 'Sensoren svarer ikke: Hylle 3 (test)',
    '90 minutter uten målinger i «Kjelleren» (test)', '/cellars/c1');
});

test('a sentence the language has not translated is English, per key', async () => {
  found([silentDevice({ language: 'nb', cellar: null })]);
  await runClimateOfflineCheck(NOW);
  expect(createNotification.mock.calls[0][3]).toBe('No readings for 90 minutes. Check power and Wi-Fi.');
});

test('in English, the text reads as before', async () => {
  found([silentDevice({ language: undefined })]);
  await runClimateOfflineCheck(NOW);
  expect(createNotification.mock.calls[0].slice(2, 4)).toEqual([
    'Sensor offline: Hylle 3', 'No readings for 90 minutes from the sensor in "Kjelleren". Check power and Wi-Fi.',
  ]);
});
