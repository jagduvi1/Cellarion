/**
 * The flavours offered while a taster types (services/tastingVocabulary
 * flavourWords): read from the registry once a day, and never waited for by
 * someone who could have been given the list from before. What it leaves out is
 * covered against a real database in tastingFlavours.mongo.test.js.
 */
const { FLAVOUR_WORDS } = require('../config/tastings');

let found; let flavourWords; let logger; let now;
// Each case has the module as a server that was just started has it.
beforeEach(() => {
  jest.resetModules();
  found = jest.fn(async () => [{ _id: 'cherry', wines: 9 }]);
  jest.doMock('../models/WineDefinition', () => ({ aggregate: jest.fn(() => ({ option: (options) => found(options) })) }));
  for (const model of ['Country', 'Region', 'Grape']) jest.doMock(`../models/${model}`, () => ({}));
  logger = { warn: jest.fn() };
  jest.doMock('./audit', () => ({ logger }));
  now = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  ({ flavourWords } = require('./tastingVocabulary'));
});
afterEach(() => jest.restoreAllMocks());

const names = (body) => body.words.map((word) => word.name);
const soon = () => new Promise((resolve) => { setImmediate(resolve); });

test('spellings of one word are one, under the commonest; one on too few wines, and what is no flavour word, are left out', async () => {
  found.mockResolvedValue([
    { _id: 'cherry', wines: 5 }, { _id: 'Tar', wines: 4 }, { _id: 'cherries', wines: 3 }, { _id: 'rose', wines: 2 }, { _id: 'roses', wines: 1 },
    { _id: 'tar', wines: 3 }, { _id: 'leather', wines: 2 }, { _id: '100% cocoa', wines: 9 }, { _id: null, wines: 9 },
  ]);
  expect(await flavourWords()).toEqual({ lang: 'en', words: [{ name: 'cherry' }, { name: 'Tar' }, { name: 'rose' }] });
});

test('at most four hundred, the most used first', async () => {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  const all = Array.from({ length: 500 }, (_, i) => ({ _id: `x${letters[Math.floor(i / 26)]}${letters[i % 26]}`, wines: 1000 - i }));
  found.mockResolvedValue(all);
  expect(names(await flavourWords())).toEqual(all.slice(0, FLAVOUR_WORDS.max).map((row) => row._id));
});

test('everyone who asks at once shares one reading, and within the day nobody reads again', async () => {
  const answers = await Promise.all([flavourWords(), flavourWords(), flavourWords()]);
  now += FLAVOUR_WORDS.keepMs - 1;
  answers.push(await flavourWords());
  expect(answers.map(names)).toEqual(Array(4).fill(['cherry']));
  expect(found).toHaveBeenCalledTimes(1);
  // One that hangs is given up.
  expect(found).toHaveBeenCalledWith({ maxTimeMS: expect.any(Number) });
});

test('a list a day old is answered with while the next one is read', async () => {
  await flavourWords();
  now += FLAVOUR_WORDS.keepMs;
  let read;
  found.mockImplementation(() => new Promise((resolve) => { read = resolve; }));
  expect(names(await flavourWords())).toEqual(['cherry']);
  expect(names(await flavourWords())).toEqual(['cherry']);
  read([{ _id: 'tar', wines: 3 }]);
  await soon();
  expect(names(await flavourWords())).toEqual(['tar']);
  expect(found).toHaveBeenCalledTimes(2);
});

test('a reading that fails is logged, leaves the list there was, and is tried again after ten minutes', async () => {
  found.mockRejectedValue(new Error('too slow'));
  expect(await flavourWords()).toEqual({ lang: 'en', words: [] });
  expect(logger.warn).toHaveBeenCalledWith({ err: expect.any(Error) }, expect.any(String));
  now += FLAVOUR_WORDS.retryMs - 1;
  expect(names(await flavourWords())).toEqual([]);
  expect(found).toHaveBeenCalledTimes(1);
  found.mockResolvedValue([{ _id: 'cherry', wines: 9 }]);
  now += 1;
  expect(names(await flavourWords())).toEqual(['cherry']);

  found.mockRejectedValue(new Error('away'));
  now += FLAVOUR_WORDS.keepMs;
  await flavourWords();
  await soon();
  expect(names(await flavourWords())).toEqual(['cherry']);
  expect(logger.warn).toHaveBeenCalledTimes(2);
});
