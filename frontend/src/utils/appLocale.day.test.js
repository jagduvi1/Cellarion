import { formatDate, formatDay } from './appLocale';

// A picked day, such as a purchase date, is stored as its UTC midnight.
// West of Greenwich the browser's time zone reads it as the evening before;
// formatDay reads it in UTC. The time zone is set for the whole file: the
// formatters are cached, as a browser's time zone does not change mid-session.
const PICKED = '2024-03-14T00:00:00.000Z';

let tz;
beforeAll(() => { tz = process.env.TZ; process.env.TZ = 'America/Los_Angeles'; });
afterAll(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });

test('formatDate reads a stored day in the browser time zone, a day early here', () => {
  expect(formatDate(PICKED, {}, 'nb')).toBe('13.3.2024');
});

test('formatDay writes the day that was picked', () => {
  expect(formatDay(PICKED, {}, 'nb')).toBe('14.3.2024');
  expect(formatDay(PICKED, { year: 'numeric', month: 'short' }, 'nb')).toBe('mars 2024');
});
