/**
 * Active users: one number for "how many people use Cellarion", in which a
 * member who signs up, looks around for a day or two and leaves counts as a
 * quarter of a user (and not at all once four weeks have passed), and a member
 * who comes every week counts as one.
 *
 *   active = N4 + 0.9·N3 + 0.7·N2 + 0.25·N1
 *
 * Nk = accounts present in exactly k of the last four 7-day blocks, under the
 * presence rule of the admin stats page (signed in, or did anything the audit
 * log records; machine traffic left out — presenceStages in
 * services/globalStatsService, which runs the query and calls this module).
 *
 * Each weight is the share of such accounts that were present again in the
 * four weeks that followed, on a day past their own first week: measured on
 * the hosted instance's history and steady across the periods tried. The sum
 * landed within a few per cent of the number of people who really stayed,
 * where counting everyone seen in the four weeks came to about twice that.
 * The weights are a measurement, not a choice: re-measure before changing one.
 * A saved week keeps its four counts, never the weighted figure, so a new
 * weight redraws the whole line the same way.
 *
 * The audit log keeps AuditLog.TTL_DAYS of history and each week needs four
 * weeks behind it, so the log alone draws only the most recent weeks. Every
 * completed week is therefore saved (models/ActiveUsersWeek, counts only) by a
 * weekly job, and the line reaches back to the first saved week.
 */
const ActiveUsersWeek = require('../models/ActiveUsersWeek');

const DAY_MS = 86400000;
const LOOKBACK_WEEKS = 4;
const LOOKBACK_DAYS = LOOKBACK_WEEKS * 7;
// Index = how many of the last four weeks the account was present in.
const WEEK_WEIGHTS = Object.freeze([0, 0.25, 0.7, 0.9, 1]);

/** UTC day number (whole days since 1970-01-01) of a Date, a timestamp or a 'YYYY-MM-DD' day. */
function dayNumber(value) {
  const ms = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(`${value}T00:00:00Z`)
    : new Date(value).getTime();
  return Math.floor(ms / DAY_MS);
}

/** 'YYYY-MM-DD' of a UTC day number. */
const dayString = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10);

// Day 0 (1970-01-01) was a Thursday. Monday = 0 … Sunday = 6.
const weekdayOf = (day) => (((day + 3) % 7) + 7) % 7;

/**
 * Count accounts by how many of the four 7-day blocks ending on `lastDay`
 * (inclusive) they were present in. `daysByAccount` holds one list of day
 * numbers per account.
 * Returns { byWeeksSeen: [in 1, in 2, in 3, in all 4], seen, seenInWeek }.
 */
function countWeeksSeen(daysByAccount, lastDay) {
  const byWeeksSeen = [0, 0, 0, 0];
  let seenInWeek = 0;
  for (const days of daysByAccount) {
    const blocks = new Set();
    for (const day of days) {
      const back = lastDay - day;
      if (back >= 0 && back < LOOKBACK_DAYS) blocks.add(Math.floor(back / 7));
    }
    if (blocks.size === 0) continue;
    byWeeksSeen[blocks.size - 1] += 1;
    if (blocks.has(0)) seenInWeek += 1;
  }
  return { byWeeksSeen, seen: byWeeksSeen.reduce((a, b) => a + b, 0), seenInWeek };
}

/** The weighted figure for four counts (in 1, 2, 3, 4 of the last four weeks). */
function weightedActive(byWeeksSeen) {
  return Math.round(byWeeksSeen.reduce((sum, n, i) => sum + n * WEEK_WEIGHTS[i + 1], 0));
}

/**
 * The first whole day the audit log answers for: the day after its oldest row
 * (that day may be partly expired already), and never earlier than the
 * window the query reads (`windowDays` back, today included).
 */
function firstLoggedDay({ oldestRowAt, today, windowDays }) {
  if (!oldestRowAt) return today;
  return Math.max(dayNumber(oldestRowAt) + 1, today - (windowDays - 1));
}

/**
 * The Sunday of every Monday–Sunday week that is over before `today` and has
 * four whole weeks of log behind it (its first look-back day is `firstDay` or
 * later). Oldest first.
 */
function completedWeekEnds({ firstDay, today }) {
  let end = today - 1;
  while (weekdayOf(end) !== 6) end -= 1;
  const ends = [];
  for (; end - (LOOKBACK_DAYS - 1) >= firstDay; end -= 7) ends.push(end);
  return ends.reverse();
}

const withActive = (row) => ({ ...row, active: weightedActive(row.byWeeksSeen) });

/**
 * Turn each account's presence days into the figure as of today and one row
 * per completed week, oldest first. A saved week is shown as saved; the log
 * fills in the weeks it can still see that have no saved row yet, and those
 * come back as `toSave` for the weekly job. A week is labelled by its Monday.
 * Returns { now, weeks, toSave }; `now.complete` is false while the log holds
 * less than four weeks.
 */
function summariseActiveUsers({ daysByAccount, firstDay, today, saved = [] }) {
  const accounts = [...daysByAccount];
  const computed = completedWeekEnds({ firstDay, today }).map((end) => ({
    weekStart: dayString(end - 6),
    ...countWeeksSeen(accounts, end),
  }));
  const savedStarts = new Set(saved.map((w) => w.weekStart));
  const byStart = new Map(computed.map((w) => [w.weekStart, w]));
  for (const w of saved) byStart.set(w.weekStart, w);
  return {
    now: { ...withActive(countWeeksSeen(accounts, today)), complete: today - (LOOKBACK_DAYS - 1) >= firstDay },
    weeks: [...byStart.values()].sort((a, b) => a.weekStart.localeCompare(b.weekStart)).map(withActive),
    toSave: computed.filter((w) => !savedStarts.has(w.weekStart)),
  };
}

/** The saved weeks of one view of the stats page, oldest first, as summariseActiveUsers reads them. */
async function loadSavedWeeks(includesAdmins) {
  const rows = await ActiveUsersWeek.find({ includesAdmins }).sort({ weekStart: 1 }).lean();
  return rows.map((r) => ({
    weekStart: dayString(dayNumber(r.weekStart)),
    byWeeksSeen: r.byWeeksSeen,
    seen: r.byWeeksSeen.reduce((a, b) => a + b, 0),
    seenInWeek: r.seenInWeek,
  }));
}

/**
 * Save weeks that have no saved row yet; a saved week is never rewritten.
 * Called by globalStatsService.recordActiveUserWeeks (the weekly job).
 * Returns how many rows were written.
 */
async function saveWeeks(includesAdmins, weeks) {
  if (!weeks.length) return 0;
  const result = await ActiveUsersWeek.bulkWrite(weeks.map((w) => ({
    updateOne: {
      filter: { includesAdmins, weekStart: new Date(`${w.weekStart}T00:00:00Z`) },
      update: { $setOnInsert: { byWeeksSeen: w.byWeeksSeen, seenInWeek: w.seenInWeek, createdAt: new Date() } },
      upsert: true,
    },
  })), { ordered: false });
  return result.upsertedCount || 0;
}

module.exports = {
  WEEK_WEIGHTS,
  LOOKBACK_WEEKS,
  dayNumber,
  dayString,
  countWeeksSeen,
  weightedActive,
  firstLoggedDay,
  completedWeekEnds,
  summariseActiveUsers,
  loadSavedWeeks,
  saveWeeks,
};
