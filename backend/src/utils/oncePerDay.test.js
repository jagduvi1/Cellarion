/**
 * utils/oncePerDay — one of something a day for each key.
 *
 * WHY THIS TEST EXISTS: it stands between a request anybody can send and an email to a
 * member (POST /api/auth/resend-verification). Letting a second one through within the
 * day would make the app a way to fill somebody's inbox.
 */
const { oncePerDay } = require('./oncePerDay');

const HOUR = 60 * 60 * 1000;

test('the first passes, the next ones of the same day do not, and a day later one passes again', () => {
  const may = oncePerDay();
  const start = Date.UTC(2030, 0, 1);
  expect([0, 1, 23.9, 24, 30, 48].map((hours) => may('alice', start + hours * HOUR))).toEqual([true, false, false, true, false, true]);
});

test('each key has its own day', () => {
  const may = oncePerDay();
  expect([may('alice', 0), may('bob', 0), may('alice', HOUR)]).toEqual([true, true, false]);
});

test('what is remembered has a bound: the key that passed longest ago is forgotten first', () => {
  const may = oncePerDay(3);
  for (const key of ['a', 'b', 'c', 'd']) may(key, 0);
  expect([may('a', HOUR), may('d', HOUR)]).toEqual([true, false]);
});
