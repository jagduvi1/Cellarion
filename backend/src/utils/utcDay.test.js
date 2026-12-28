/** utils/utcDay — the day a daily counter is kept by, and the seconds until it ends. */
const { utcDayKey, secondsToNextUtcDay } = require('./utcDay');

test('the day is the UTC one, whatever the clock here says', () => {
  expect(utcDayKey(new Date('2026-12-24T23:59:59.999Z'))).toBe('2026-12-24');
  expect(utcDayKey(new Date('2026-12-25T01:00:00+02:00'))).toBe('2026-12-24');
});

test('the wait ends with the day, also over the end of a year, and is never 0', () => {
  expect(secondsToNextUtcDay(new Date('2026-12-31T22:00:00Z'))).toBe(2 * 3600);
  expect(secondsToNextUtcDay(new Date('2026-12-24T00:00:00Z'))).toBe(24 * 3600);
  expect(secondsToNextUtcDay(new Date('2026-12-24T23:59:59.900Z'))).toBe(1);
});
