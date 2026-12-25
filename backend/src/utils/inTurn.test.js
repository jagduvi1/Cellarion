/** Work with one key runs one after the other (utils/inTurn). */
const inTurn = require('./inTurn');

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

test('work with one key waits for the work before it, in the order it was asked for', async () => {
  const seen = [];
  const work = (name, ms) => inTurn('anna', async () => { seen.push(`${name} starts`); await pause(ms); seen.push(`${name} ends`); return name; });
  expect(await Promise.all([work('a', 20), work('b', 1), work('c', 5)])).toEqual(['a', 'b', 'c']);
  expect(seen).toEqual(['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']);
});

test('another key does not wait', async () => {
  const seen = [];
  await Promise.all([
    inTurn('anna', async () => { await pause(30); seen.push('anna'); }),
    inTurn('ben', async () => { seen.push('ben'); }),
  ]);
  expect(seen).toEqual(['ben', 'anna']);
});

test('work that fails tells its own caller and nobody after it', async () => {
  const fails = inTurn('anna', async () => { throw new Error('no'); });
  const next = inTurn('anna', async () => 'yes');
  await expect(fails).rejects.toThrow('no');
  expect(await next).toBe('yes');
});
