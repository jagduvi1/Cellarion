/**
 * services/activeUsers — the weighted active-users figure on the admin stats
 * page: who counts as how much, which weeks the audit log can still draw, and
 * how saved weeks and weeks drawn from the log are put together.
 */
jest.mock('../models/ActiveUsersWeek', () => ({}));

const {
  WEEK_WEIGHTS, dayNumber, dayString, countWeeksSeen, weightedActive,
  firstLoggedDay, completedWeekEnds, summariseActiveUsers,
} = require('./activeUsers');

const d = (s) => dayNumber(s);

describe('dayNumber / dayString', () => {
  it('reads a day, a Date and a timestamp as the same UTC day', () => {
    const day = d('2026-12-14');
    expect(dayNumber(new Date('2026-12-14T23:59:59Z'))).toBe(day);
    expect(dayNumber(Date.parse('2026-12-14T00:00:00Z'))).toBe(day);
    expect(dayString(day)).toBe('2026-12-14');
  });
});

describe('countWeeksSeen', () => {
  const lastDay = d('2026-12-13'); // a Sunday

  it('counts an account by the number of 7-day blocks it was present in, not by its days', () => {
    const { byWeeksSeen } = countWeeksSeen([
      [d('2026-12-13'), d('2026-12-12'), d('2026-12-07')], // three days, all in the newest block
      [d('2026-12-13'), d('2026-11-30')],                  // two blocks
      [d('2026-12-10'), d('2026-12-03'), d('2026-11-26'), d('2026-11-16')], // all four
    ], lastDay);
    expect(byWeeksSeen).toEqual([1, 1, 0, 1]);
  });

  it('puts the block borders on whole weeks back from the last day', () => {
    // 2026-12-07 is the oldest day of the newest block, 2026-12-06 the newest of the next.
    expect(countWeeksSeen([[d('2026-12-07'), d('2026-12-06')]], lastDay).byWeeksSeen).toEqual([0, 1, 0, 0]);
    expect(countWeeksSeen([[d('2026-12-07'), d('2026-12-08')]], lastDay).byWeeksSeen).toEqual([1, 0, 0, 0]);
  });

  it('ignores days outside the four weeks, before or after', () => {
    const r = countWeeksSeen([
      [d('2026-11-15')],                 // 28 days back: just outside
      [d('2026-12-14')],                 // after the last day
      [d('2026-11-16')],                 // 27 days back: inside, oldest block
    ], lastDay);
    expect(r.byWeeksSeen).toEqual([1, 0, 0, 0]);
    expect(r.seen).toBe(1);
    expect(r.seenInWeek).toBe(0);
  });

  it('counts who was present in the newest week', () => {
    const r = countWeeksSeen([[d('2026-12-13')], [d('2026-12-01')], [d('2026-12-09'), d('2026-12-01')]], lastDay);
    expect(r.seen).toBe(3);
    expect(r.seenInWeek).toBe(2);
  });
});

describe('weightedActive', () => {
  it('weighs each account by the share of its kind that comes back', () => {
    expect(WEEK_WEIGHTS).toEqual([0, 0.25, 0.7, 0.9, 1]);
    expect(weightedActive([287, 80, 52, 36])).toBe(Math.round(287 * 0.25 + 80 * 0.7 + 52 * 0.9 + 36));
  });

  it('counts a member here every week as one, and four one-time visitors as one', () => {
    expect(weightedActive([0, 0, 0, 1])).toBe(1);
    expect(weightedActive([4, 0, 0, 0])).toBe(1);
  });
});

describe('firstLoggedDay', () => {
  const today = d('2026-12-18');

  it('starts the day after the oldest row, whose own day may be partly expired', () => {
    expect(firstLoggedDay({ oldestRowAt: new Date('2026-10-01T15:00:00Z'), today, windowDays: 90 })).toBe(d('2026-10-02'));
  });

  it('never starts before the window the query reads', () => {
    expect(firstLoggedDay({ oldestRowAt: new Date('2026-01-01T00:00:00Z'), today, windowDays: 90 })).toBe(today - 89);
  });

  it('has nothing to look back on in an empty log', () => {
    expect(firstLoggedDay({ oldestRowAt: null, today, windowDays: 90 })).toBe(today);
  });
});

describe('completedWeekEnds', () => {
  it('lists the Sundays of the weeks that are over and have four weeks of log behind them', () => {
    const ends = completedWeekEnds({ firstDay: d('2026-09-20'), today: d('2026-12-18') });
    expect(ends.map(dayString)).toEqual([
      '2026-10-18', '2026-10-25', '2026-11-01', '2026-11-08', '2026-11-15',
      '2026-11-22', '2026-11-29', '2026-12-06', '2026-12-13',
    ]);
    // 2026-10-18 looks back to 2026-09-21; 2026-10-11 would need 2026-09-14.
  });

  it('leaves out the running week, even on its Sunday', () => {
    const ends = completedWeekEnds({ firstDay: d('2026-09-01'), today: d('2026-12-20') });
    expect(dayString(ends[ends.length - 1])).toBe('2026-12-13');
  });

  it('counts a week that ended yesterday', () => {
    const ends = completedWeekEnds({ firstDay: d('2026-09-01'), today: d('2026-12-21') });
    expect(dayString(ends[ends.length - 1])).toBe('2026-12-20');
  });

  it('lists nothing while the log holds less than four weeks', () => {
    expect(completedWeekEnds({ firstDay: d('2026-12-01'), today: d('2026-12-18') })).toEqual([]);
  });
});

describe('summariseActiveUsers', () => {
  const today = d('2026-12-18');
  const firstDay = d('2026-11-02');
  const accounts = [
    [d('2026-12-17'), d('2026-12-10'), d('2026-12-02'), d('2026-11-25'), d('2026-11-18')],
    [d('2026-12-17')],
    [d('2026-11-20')],
  ];

  it('gives the figure as of today and one row per completed week, oldest first, labelled by its Monday', () => {
    const r = summariseActiveUsers({ daysByAccount: accounts, firstDay, today });
    expect(r.now).toMatchObject({ byWeeksSeen: [1, 0, 0, 1], seen: 2, seenInWeek: 2, complete: true });
    expect(r.now.active).toBe(weightedActive([1, 0, 0, 1]));
    expect(r.weeks.map((w) => w.weekStart)).toEqual(['2026-11-23', '2026-11-30', '2026-12-07']);
    // The week of 2026-12-07 looks back to 2026-11-16: the first account in
    // all four blocks, the third in one, the second only seen after it.
    expect(r.weeks[2]).toMatchObject({ byWeeksSeen: [1, 0, 0, 1], seenInWeek: 1 });
  });

  it('shows a saved week as saved, and offers only the unsaved weeks for saving', () => {
    const saved = [{ weekStart: '2026-11-30', byWeeksSeen: [9, 9, 9, 9], seen: 36, seenInWeek: 9 }];
    const r = summariseActiveUsers({ daysByAccount: accounts, firstDay, today, saved });
    expect(r.weeks.find((w) => w.weekStart === '2026-11-30')).toMatchObject({ byWeeksSeen: [9, 9, 9, 9], active: weightedActive([9, 9, 9, 9]) });
    expect(r.toSave.map((w) => w.weekStart)).toEqual(['2026-11-23', '2026-12-07']);
  });

  it('keeps saved weeks older than the log reaches, so the line grows past it', () => {
    const saved = [{ weekStart: '2026-06-01', byWeeksSeen: [1, 2, 3, 4], seen: 10, seenInWeek: 5 }];
    const r = summariseActiveUsers({ daysByAccount: accounts, firstDay, today, saved });
    expect(r.weeks[0]).toMatchObject({ weekStart: '2026-06-01', active: weightedActive([1, 2, 3, 4]) });
    expect(r.weeks).toHaveLength(4);
  });

  it('says when today has less than four weeks of log behind it', () => {
    const r = summariseActiveUsers({ daysByAccount: accounts, firstDay: d('2026-12-01'), today });
    expect(r.now.complete).toBe(false);
    expect(r.weeks).toEqual([]);
    expect(r.toSave).toEqual([]);
  });
});
