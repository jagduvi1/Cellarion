import { render, screen, waitFor, within } from '@testing-library/react';
import AdminStats from './AdminStats';

/**
 * Admin → global stats, the active-users block: the weighted figure today and
 * one row per week, newest first. The block is optional in the payload (an
 * older backend, or a failed audit query on this one), and the page must
 * still render without it.
 */

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, a) => {
      const opts = typeof a === 'object' && a !== null ? a : null;
      if (opts && opts.seen !== undefined) return `${key}:${opts.seen}`;
      if (opts && opts.weeks !== undefined) return `${key}:${opts.weeks}`;
      if (opts && opts.w1 !== undefined) return `${key}:${opts.w4}/${opts.w3}/${opts.w2}/${opts.w1}`;
      return key;
    },
  }),
}));

const apiFetch = vi.fn();
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ apiFetch }) }));

const getStats = vi.fn();
vi.mock('../api/admin', () => ({ adminGetGlobalStats: (...a) => getStats(...a) }));

const BASE = {
  generatedAt: '2026-12-18T10:00:00.000Z',
  excludeAdmins: true,
  adminsExcludedCount: 2,
  overview: {
    totalUsers: 1004, cellarUsers: 1000, activationPct: 60, usersWithBottles: 600,
    totalCellars: 900, totalBottles: 50000, activeBottles: 42000, consumedBottles: 8000,
    drankBottles: 7000, giftedBottles: 500, soldBottles: 300, otherBottles: 200,
    avgBottlesPerUser: 70, avgBottlesPerCellar: 46, totalWineDefinitions: 20000,
  },
  activity: { newUsers30: 300, newUsers90: 500, bottlesAdded30: 5000, bottlesAdded90: 12000, bottlesConsumed30: 900, bottlesConsumed90: 2500 },
  engagement: { activeUsers24h: 40, activeUsers7d: 200, activeUsers30d: 380, activeUsers90d: 600 },
  retention: {
    returningUsers: 90, coreUsers: 40, singleSessionUsers: 30, usersWithActivity: 120,
    returningPct: 75, corePct: 33, activityTiers: [], signupCohorts: [],
    cohortWindowDays: 7, cohortSignups: 0, cohortReturned: 0, cohortReturnedPct: 0,
  },
  plans: { distribution: [] },
  trends: {
    bottlesAdded:    [{ month: '2026-11', count: 300 }, { month: '2026-12', count: 100 }],
    bottlesConsumed: [{ month: '2026-11', count: 60 }, { month: '2026-12', count: 20 }],
    newUsers:        [{ month: '2026-11', count: 30 }, { month: '2026-12', count: 10 }],
    newCellars:      [{ month: '2026-11', count: 12 }, { month: '2026-12', count: 4 }],
  },
  maturity: {
    bottlesWithProfile: 0, noProfile: 0, coveragePct: 0,
    peak: 0, early: 0, notReady: 0, late: 0,
  },
};

const ACTIVE = {
  now: { active: 211, seen: 455, seenInWeek: 230, byWeeksSeen: [287, 80, 52, 36], complete: true },
  weeks: [
    { weekStart: '2026-11-30', active: 167, seen: 343, seenInWeek: 163, byWeeksSeen: [201, 72, 34, 36] },
    { weekStart: '2026-12-07', active: 181, seen: 383, seenInWeek: 193, byWeeksSeen: [234, 75, 38, 36] },
  ],
  weights: [0.25, 0.7, 0.9, 1],
  lookbackWeeks: 4,
  logDays: 90,
};

const renderWith = async (payload) => {
  getStats.mockResolvedValue({ ok: true, json: async () => payload });
  render(<AdminStats />);
  await waitFor(() => expect(screen.getByText('adminStats.section.overview')).toBeInTheDocument());
};

beforeEach(() => getStats.mockReset());

describe('AdminStats — active users', () => {
  it('shows the weighted figure today, out of everyone seen in four weeks', async () => {
    await renderWith({ ...BASE, activeUsers: ACTIVE });
    expect(screen.getByText('adminStats.section.activeUsers')).toBeInTheDocument();
    const card = screen.getByText('adminStats.activeUsersNow').closest('.admin-stats-card');
    expect(within(card).getByText('211')).toBeInTheDocument();
    expect(within(card).getByText('adminStats.activeUsersNowSub:455')).toBeInTheDocument();
  });

  it('states the weights it counts with', async () => {
    await renderWith({ ...BASE, activeUsers: ACTIVE });
    expect(screen.getByText('adminStats.activeUsersNote:1/0.9/0.7/0.25')).toBeInTheDocument();
  });

  it('lists today first, then every week newest first, each split by weeks present', async () => {
    await renderWith({ ...BASE, activeUsers: ACTIVE });
    const table = screen.getByText('adminStats.activeUsersColWeek').closest('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText('adminStats.activeUsersToday')).toBeInTheDocument();
    // Today: active, seen, then present in 4, 3, 2 and 1 of the four weeks.
    expect(within(rows[0]).getAllByRole('cell').slice(1).map((c) => c.textContent))
      .toEqual(['211', '455', '36', '52', '80', '287']);
    expect(within(rows[1]).getAllByRole('cell')[1].textContent).toBe('181');
    expect(within(rows[2]).getAllByRole('cell')[1].textContent).toBe('167');
  });

  it('draws one bar per week, with its number on it', async () => {
    await renderWith({ ...BASE, activeUsers: ACTIVE });
    const panel = screen.getByText('adminStats.activeUsersPerWeek').closest('.admin-stats-panel');
    expect(panel.querySelectorAll('.admin-stats-bar-wrap')).toHaveLength(2);
    expect([...panel.querySelectorAll('.admin-stats-bar-value')].map((v) => v.textContent)).toEqual(['167', '181']);
  });

  it('labels only some weeks once there are many, always the newest', async () => {
    const weeks = Array.from({ length: 30 }, (_, i) => {
      const start = new Date(Date.UTC(2026, 5, 1) + i * 7 * 86400000).toISOString().slice(0, 10);
      return { weekStart: start, active: 100 + i, seen: 200, seenInWeek: 90, byWeeksSeen: [100, 20, 10, 5] };
    });
    await renderWith({ ...BASE, activeUsers: { ...ACTIVE, weeks } });
    const panel = screen.getByText('adminStats.activeUsersPerWeek').closest('.admin-stats-panel');
    const labels = [...panel.querySelectorAll('.admin-stats-bar-label')].map((l) => l.textContent);
    expect(labels).toHaveLength(30);
    // An unlabelled bar still holds a no-break space, so every bar stands on the same line.
    expect(labels.every((l) => l.length > 0)).toBe(true);
    expect(labels.filter((l) => l.trim()).length).toBeLessThanOrEqual(7);
    expect(labels[labels.length - 1].trim()).not.toBe('');
    // Too many bars for a number on each: the hover title still carries it.
    expect([...panel.querySelectorAll('.admin-stats-bar-value')].every((v) => v.textContent === '')).toBe(true);
  });

  it('says so while the log holds less than four weeks', async () => {
    await renderWith({ ...BASE, activeUsers: { ...ACTIVE, now: { ...ACTIVE.now, complete: false }, weeks: [] } });
    expect(screen.getByText('adminStats.activeUsersShortLog')).toBeInTheDocument();
    expect(screen.getByText('adminStats.activeUsersPerWeek').closest('.admin-stats-panel').querySelectorAll('.admin-stats-bar-wrap')).toHaveLength(0);
  });

  it('renders the page without the block from an older backend', async () => {
    await renderWith(BASE);
    expect(screen.queryByText('adminStats.section.activeUsers')).not.toBeInTheDocument();
  });

  it('renders the page without the block when the audit query failed', async () => {
    await renderWith({ ...BASE, activeUsers: null });
    expect(screen.queryByText('adminStats.section.activeUsers')).not.toBeInTheDocument();
  });
});
