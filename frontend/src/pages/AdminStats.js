import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { adminGetGlobalStats } from '../api/admin';
import './AdminStats.css';
import { formatDateTime, formatDay, formatNumber } from '../utils/appLocale';

function fmt(n) {
  if (n == null) return '—';
  return formatNumber(Number(n));
}

// Activity-retention tiers that already have their own hand-written card
// ("Returning users", "Power users"). Every other tier the server sends in
// retention.activityTiers renders from the generic template, so extending
// DAY_TIERS server-side needs no change here.
const NAMED_ACTIVITY_TIERS = [2, 4];

// Raw integer formatting for fields where a thousands separator is wrong —
// vintage years (1973 not "1,973") and decade labels (2020 not "2,020").
// Display percentage that shows "<1%" when the value rounds to zero but
// isn't actually zero — avoids "6 (0%)" rows that look like a bug.
function fmtPct(value) {
  if (value == null || value === 0) return '0%';
  if (value < 1) return '<1%';
  return `${Math.round(value)}%`;
}

function StatCard({ label, value, sublabel, accent, tooltip }) {
  return (
    <div
      className={`admin-stats-card ${accent ? `admin-stats-card--${accent}` : ''}`}
      title={tooltip || undefined}
    >
      <div className="admin-stats-card-value">{value ?? '—'}</div>
      <div className="admin-stats-card-label">{label}</div>
      {sublabel && <div className="admin-stats-card-sub">{sublabel}</div>}
    </div>
  );
}

// tickLabel(label, index) writes the text under a bar; showValues puts each
// bar's number on top of it (too crowded once there are many bars, where the
// hover title still carries it).
function BarChart({ data, valueKey = 'count', labelKey = 'month', height = 80, tickLabel = (label) => label.slice(-2), showValues = true }) {
  const max = Math.max(1, ...data.map(d => d[valueKey] || 0));
  return (
    <div className="admin-stats-bars" style={{ height: `${height}px` }}>
      {data.map((d, i) => {
        const v = d[valueKey] || 0;
        const heightPct = (v / max) * 100;
        const label = d[labelKey];
        return (
          <div key={`${label}-${i}`} className="admin-stats-bar-wrap" title={`${label}: ${formatNumber(v)}`}>
            <div className="admin-stats-bar" style={{ height: `${heightPct}%` }}>
              <span className="admin-stats-bar-value">{showValues && v > 0 ? formatNumber(v) : ''}</span>
            </div>
            {/* An unlabelled bar keeps the label's height (a no-break space),
                or it would reach lower than its labelled neighbours. */}
            <div className="admin-stats-bar-label">{tickLabel(label, i) || ' '}</div>
          </div>
        );
      })}
    </div>
  );
}

// A week label is wider than a phone's bar, so at most this many are written
// under the chart; past WEEK_CHART_VALUES weeks the numbers on the bars go too.
// The table under the chart keeps every figure.
const WEEK_CHART_LABELS = 7;
const WEEK_CHART_VALUES = 13;

/**
 * Active users: presence weighted by how many of the last four weeks each
 * account was here in (backend services/activeUsers), today and per week.
 */
function ActiveUsersSection({ data }) {
  const { t } = useTranslation();
  const { now, weeks = [], weights = [], logDays } = data;
  const [w1, w2, w3, w4] = weights.map((w) => formatNumber(w));
  const step = Math.max(1, Math.ceil(weeks.length / WEEK_CHART_LABELS));
  // Count the label steps back from the newest week, so the latest is always named.
  const weekTick = (weekStart, i) => ((weeks.length - 1 - i) % step === 0
    ? formatDay(weekStart, { day: 'numeric', month: 'short' })
    : '');
  const weekCells = (row) => [3, 2, 1, 0].map((k) => (
    <td key={k} className="admin-stats-count">{fmt(row.byWeeksSeen?.[k])}</td>
  ));
  return (
    <section>
      <h2>{t('adminStats.section.activeUsers')}</h2>
      <p className="admin-stats-section-note">{t('adminStats.activeUsersNote', { w1, w2, w3, w4 })}</p>
      <div className="admin-stats-cards">
        <StatCard
          accent="ok"
          label={t('adminStats.activeUsersNow')}
          value={fmt(now?.active)}
          sublabel={now?.complete === false
            ? t('adminStats.activeUsersShortLog')
            : t('adminStats.activeUsersNowSub', { seen: fmt(now?.seen) })}
          tooltip={t('adminStats.activeUsersNowTip')}
        />
      </div>
      <div className="admin-stats-panel">
        <h3>{t('adminStats.activeUsersPerWeek')}</h3>
        {weeks.length > 0 && (
          <BarChart
            data={weeks.map((w) => ({ weekStart: w.weekStart, count: w.active }))}
            labelKey="weekStart"
            height={100}
            tickLabel={weekTick}
            showValues={weeks.length <= WEEK_CHART_VALUES}
          />
        )}
        <div className="admin-stats-scroll admin-stats-scroll--tall">
          <table className="admin-stats-table admin-stats-cohorts">
            <thead>
              <tr>
                <th className="admin-stats-name">{t('adminStats.activeUsersColWeek')}</th>
                <th className="admin-stats-count">{t('adminStats.activeUsersColActive')}</th>
                <th className="admin-stats-count">{t('adminStats.activeUsersColSeen')}</th>
                {[4, 3, 2, 1].map((k) => (
                  <th key={k} className="admin-stats-count">{t('adminStats.activeUsersColWeeksSeen', { weeks: k })}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {now && (
                <tr>
                  <td className="admin-stats-name">{t('adminStats.activeUsersToday')}</td>
                  <td className="admin-stats-count">{fmt(now.active)}</td>
                  <td className="admin-stats-count">{fmt(now.seen)}</td>
                  {weekCells(now)}
                </tr>
              )}
              {[...weeks].reverse().map((w) => (
                <tr key={w.weekStart}>
                  <td className="admin-stats-name">{formatDay(w.weekStart)}</td>
                  <td className="admin-stats-count">{fmt(w.active)}</td>
                  <td className="admin-stats-count">{fmt(w.seen)}</td>
                  {weekCells(w)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="admin-stats-section-note">{t('adminStats.activeUsersHistoryNote', { days: logDays ?? 90 })}</p>
      </div>
    </section>
  );
}

function HorizontalBar({ label, count, total, color }) {
  const p = total > 0 ? (count / total) * 100 : 0;
  return (
    <div className="admin-stats-hbar-row">
      <div className="admin-stats-hbar-label">{label}</div>
      <div className="admin-stats-hbar-track">
        <div className="admin-stats-hbar-fill" style={{ width: `${p}%`, background: color }} />
      </div>
      <div className="admin-stats-hbar-count">{fmt(count)} <span className="admin-stats-hbar-pct">({fmtPct(p)})</span></div>
    </div>
  );
}

function AdminStats() {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // Admins are excluded by default so the dashboard reflects real customers,
  // not our own test/admin accounts. Uncheck the toggle to include them.
  const [excludeAdmins, setExcludeAdmins] = useState(true);

  const fetchStats = useCallback(async ({ force = false } = {}) => {
    setLoading(true);
    setError('');
    try {
      const res = await adminGetGlobalStats(apiFetch, { excludeAdmins, force });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setStats(data);
    } catch (err) {
      setError(err.message || 'Failed to load stats');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, excludeAdmins]);

  useEffect(() => { fetchStats(); }, [fetchStats]);

  if (loading && !stats) {
    return (
      <div className="admin-stats-page">
        <h1>{t('adminStats.title')}</h1>
        <p>{t('adminStats.loading')}</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="admin-stats-page">
        <h1>{t('adminStats.title')}</h1>
        <p className="admin-stats-error">{error}</p>
        <button className="btn btn-secondary" onClick={fetchStats}>{t('adminStats.retry')}</button>
      </div>
    );
  }

  if (!stats) return null;

  const {
    overview, activity, engagement, retention, plans, maturity, trends, bridge, excluded,
  } = stats;
  // Say what was left out, rather than leaving the total to be trusted.
  const excludedNote = (() => {
    const ex = excluded || {};
    const parts = [];
    if (ex.admins) parts.push(t('adminStats.exAdmins', '{{count}} admin', { count: ex.admins }));
    if (ex.demo) parts.push(t('adminStats.exDemo', '{{count}} demo', { count: ex.demo }));
    if (ex.pendingDeletion) parts.push(t('adminStats.exPending', '{{count}} leaving', { count: ex.pendingDeletion }));
    if (!parts.length) return null;
    return t('adminStats.excludedNote', 'excludes {{list}}', { list: parts.join(', ') });
  })();
  // An older payload has no `changed` on its cohorts; the column and its card
  // simply stay away rather than rendering a row of zeros.
  const cohortHasChanged = (retention?.signupCohorts || []).some((c) => c.changed != null);

  const maturityColors = {
    peak:       '#1a7f37',
    early:      '#3fb950',
    notReady:   '#9e9e9e',
    late:       '#bf8a2e',
    declining:  '#dc3545',
    noProfile:  'var(--color-border)',
  };

  return (
    <div className="admin-stats-page">
      <div className="admin-stats-header">
        <h1>{t('adminStats.title')}</h1>
        <div className="admin-stats-meta">
          <label className="admin-stats-toggle">
            <input
              type="checkbox"
              checked={excludeAdmins}
              onChange={(e) => setExcludeAdmins(e.target.checked)}
            />
            <span>{t('adminStats.excludeAdmins')}</span>
            {stats.excludeAdmins && stats.adminsExcludedCount > 0 && (
              <span className="admin-stats-toggle-info"> ({t('adminStats.adminsHidden', { count: stats.adminsExcludedCount })})</span>
            )}
          </label>
          <span className="admin-stats-meta-sep">·</span>
          <span title={stats.fromCache ? t('adminStats.cachedAtTip', { ts: stats.cachedAt ? formatDateTime(stats.cachedAt) : '' }) : undefined}>
            {t('adminStats.generatedAt')}: {formatDateTime(stats.generatedAt)}
            {stats.fromCache && <span className="admin-stats-cache-tag"> · {t('adminStats.cached')}</span>}
          </span>
          <button className="btn btn-secondary btn-sm" onClick={() => fetchStats({ force: true })} disabled={loading}>
            {loading ? '…' : t('adminStats.refresh')}
          </button>
        </div>
      </div>

      <p className="admin-stats-note">{t('adminStats.privacyNote')}</p>

      {/* ── Overview ── */}
      <section>
        <h2>{t('adminStats.section.overview')}</h2>
        <div className="admin-stats-cards">
          <StatCard
            label={t('adminStats.totalUsers')}
            value={fmt(overview.totalUsers)}
            sublabel={excludedNote || t('adminStats.withBottles', { count: overview.usersWithBottles ?? 0 })}
            tooltip={t('adminStats.totalUsersTip', 'Excludes demo accounts and accounts pending deletion. Admins too, unless you switch them back on.')}
          />
          {/* Activation measured against the people who could actually put a
              bottle in a cellar here — bridge-only accounts are real people
              whose wines live on their own server, so counting them as failed
              activations is simply wrong. */}
          <StatCard
            label={t('adminStats.cellarUsers', 'Cellar users')}
            value={fmt(overview.cellarUsers)}
            sublabel={t('adminStats.activationPct', '{{pct}}% have added a bottle', { pct: overview.activationPct ?? 0 })}
            tooltip={t('adminStats.cellarUsersTip', 'Accounts expected to keep a cellar here: everyone except bridge-only accounts. This is the honest denominator for activation.')}
          />
          <StatCard label={t('adminStats.totalCellars')}      value={fmt(overview.totalCellars)} />
          <StatCard label={t('adminStats.activeBottles')}     value={fmt(overview.activeBottles)} sublabel={t('adminStats.allTime', { count: overview.totalBottles ?? 0 })} />
          <StatCard label={t('adminStats.consumedBottles')}   value={fmt(overview.consumedBottles)} sublabel={[
            t('adminStats.drank', { count: overview.drankBottles ?? 0 }),
            t('adminStats.gifted', { count: overview.giftedBottles ?? 0 }),
            t('adminStats.sold', { count: overview.soldBottles ?? 0 }),
            t('adminStats.other', { count: overview.otherBottles ?? 0 }),
          ].join(' · ')} />
          <StatCard label={t('adminStats.avgPerUser')}        value={fmt(overview.avgBottlesPerUser)} />
          <StatCard label={t('adminStats.avgPerCellar')}      value={fmt(overview.avgBottlesPerCellar)} />
          <StatCard label={t('adminStats.uniqueWines')}       value={fmt(overview.totalWineDefinitions)} sublabel={t('adminStats.inLibrary')} />
        </div>
      </section>

      {/* An older payload, or a failed audit query, has no activeUsers. */}
      {stats.activeUsers && <ActiveUsersSection data={stats.activeUsers} />}

      {/* ── Self-hosted installs ── */}
      {bridge && bridge.accounts > 0 && (
        <section>
          <h2>{t('adminStats.section.bridge', 'Self-hosted installs')}</h2>
          <div className="admin-stats-cards">
            <StatCard
              label={t('adminStats.bridgeLive', 'Connected installs')}
              value={fmt(bridge.liveKeys)}
              sublabel={t('adminStats.bridgeEver', '{{count}} ever connected', { count: bridge.everConnected ?? 0 })}
              accent="ok"
            />
            <StatCard
              label={t('adminStats.bridgeAccounts', 'Bridge accounts')}
              value={fmt(bridge.accounts)}
              sublabel={t('adminStats.bridgeOnly', '{{count}} keep no cellar here', { count: bridge.bridgeOnly ?? 0 })}
              tooltip={t('adminStats.bridgeAccountsTip', 'Accounts that accepted the Registry Data Terms. The marker survives a key being revoked, so this counts everyone who came for the bridge.')}
            />
          </div>
        </section>
      )}

      {/* ── Engagement ── */}
      <section>
        <h2>{t('adminStats.section.engagement')}</h2>
        {/* Two measures of the same windows, deliberately shown together.
            Changing a cellar is the narrow one; being here at all is the
            honest denominator for "is anyone using this". Reading your drink
            window is using the app, and the bottle count cannot see it. */}
        <h3 className="admin-stats-subhead">{t('adminStats.engagementChanged')}</h3>
        <p className="admin-stats-section-note">{t('adminStats.engagementNote')}</p>
        <div className="admin-stats-cards">
          <StatCard accent="ok" tooltip={t('adminStats.engagementTooltip')} label={t('adminStats.activeUsers24h')} value={fmt(engagement.activeUsers24h)} sublabel={t('adminStats.dau')} />
          <StatCard tooltip={t('adminStats.engagementTooltip')} label={t('adminStats.activeUsers7d')}  value={fmt(engagement.activeUsers7d)}  sublabel={t('adminStats.wau')} />
          <StatCard tooltip={t('adminStats.engagementTooltip')} label={t('adminStats.activeUsers30d')} value={fmt(engagement.activeUsers30d)} sublabel={t('adminStats.mau')} />
          <StatCard tooltip={t('adminStats.engagementTooltip')} label={t('adminStats.activeUsers90d')} value={fmt(engagement.activeUsers90d)} sublabel={t('adminStats.in90Days')} />
        </div>

        {engagement.present90d != null && (
          <>
            <h3 className="admin-stats-subhead">{t('adminStats.engagementPresent')}</h3>
            <p className="admin-stats-section-note">
              {t('adminStats.presenceNote', { days: engagement.presenceWindowDays ?? 90 })}
            </p>
            <div className="admin-stats-cards">
              <StatCard accent="ok" tooltip={t('adminStats.presenceTooltip')} label={t('adminStats.present24h')} value={fmt(engagement.present24h)} sublabel={t('adminStats.dau')} />
              <StatCard tooltip={t('adminStats.presenceTooltip')} label={t('adminStats.present7d')}  value={fmt(engagement.present7d)}  sublabel={t('adminStats.wau')} />
              <StatCard tooltip={t('adminStats.presenceTooltip')} label={t('adminStats.present30d')} value={fmt(engagement.present30d)} sublabel={t('adminStats.mau')} />
              {/* The widest window IS the audit window, so this is everyone
                  the log can still see — not a rolling quarter next to it. */}
              <StatCard tooltip={t('adminStats.presenceAllTooltip')} label={t('adminStats.present90d')} value={fmt(engagement.present90d)} sublabel={t('adminStats.presenceAllSub', { days: engagement.presenceWindowDays ?? 90 })} />
            </div>
          </>
        )}
      </section>

      {/* ── Retention / returning users ── */}
      {retention && (
        <section>
          <h2>{t('adminStats.section.retention')}</h2>
          <p className="admin-stats-section-note">
            {t('adminStats.retentionNote')}
          </p>
          {/* Do NEW users come back? The ladder below measures the whole
              population at once, so it is dominated by whoever has been here
              longest; this asks the question that tracks growth. */}
          {retention.signupCohorts && retention.signupCohorts.length > 0 && (
            <>
              <h3 className="admin-stats-subhead">{t('adminStats.cohortsHead')}</h3>
              {/* Both answers, side by side. The gap between them is new
                  users who came back to look without changing anything yet. */}
              <div className="admin-stats-cards">
                <StatCard
                  accent="ok"
                  label={t('adminStats.cohortReturned')}
                  value={fmtPct(retention.cohortReturnedPct)}
                  sublabel={t('adminStats.cohortReturnedSub', {
                    returned: retention.cohortReturned ?? 0,
                    total: retention.cohortSignups ?? 0,
                  })}
                  tooltip={t('adminStats.cohortReturnedTooltip')}
                />
                {cohortHasChanged && (
                  <StatCard
                    label={t('adminStats.cohortChanged', 'New users who changed a cellar')}
                    value={fmtPct(retention.cohortChangedPct)}
                    sublabel={t('adminStats.cohortReturnedSub', {
                      returned: retention.cohortChanged ?? 0,
                      total: retention.cohortSignups ?? 0,
                    })}
                    tooltip={t('adminStats.cohortChangedTooltip', 'Of the same signups, the share who added or consumed a bottle in the last 7 days. Always at or below the figure beside it: you cannot change a cellar without being present.')}
                  />
                )}
              </div>
              <div className="admin-stats-panel">
                {/* Own class, not just admin-stats-table: this table's right
                    cell holds "7 · 44%", and on a phone that must never split
                    across lines (it read as broken data when it did). The
                    other admin tables are unaffected. */}
                <div className="admin-stats-scroll">
                <table className="admin-stats-table admin-stats-cohorts">
                  <thead>
                    <tr>
                      <th className="admin-stats-name">{t('adminStats.cohortColSignedUp', 'Signed up')}</th>
                      <th className="admin-stats-count">{t('adminStats.cohortColCount', 'People')}</th>
                      {cohortHasChanged && (
                        <th className="admin-stats-pct">{t('adminStats.cohortColChanged', 'Changed a cellar')}</th>
                      )}
                      <th className="admin-stats-pct">{t('adminStats.cohortColPresent', 'Present')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {retention.signupCohorts.map((c) => (
                      <tr key={c.daysAgoFrom} className={c.tooNew ? 'admin-stats-row-empty' : undefined}>
                        <td className="admin-stats-name">
                          {t('adminStats.cohortRange', { from: c.daysAgoFrom, to: c.daysAgoTo })}
                        </td>
                        <td className="admin-stats-count">{fmt(c.signedUp)}</td>
                        {cohortHasChanged && (
                          <td className="admin-stats-pct">
                            {/* The newest cohort gets a dash here, not a second
                                "too recent": the reason is stated once, in the
                                column beside it. */}
                            {c.tooNew || c.changed == null
                              ? '—'
                              : `${fmt(c.changed)} · ${fmtPct(c.changedPct)}`}
                          </td>
                        )}
                        <td className="admin-stats-pct">
                          {/* The newest cohort shows its intake and NO rate:
                              its members are "active in the last 7 days"
                              because they signed up in them. A number here
                              would read as ~97% retention and mean nothing. */}
                          {c.tooNew
                            ? t('adminStats.cohortTooNew')
                            : `${fmt(c.returned)} · ${fmtPct(c.pct)}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
                <p className="admin-stats-section-note">{t('adminStats.cohortNote')}</p>
              </div>
            </>
          )}

          {/* Which channels bring people who stay. Umami counts visits per
              referrer; only the account record can say who signed up from
              where, added a bottle, and came back. */}
          {stats.signupSources?.rows?.length > 0 && (
            <>
              <h3 className="admin-stats-subhead">
                {t('adminStats.sourcesHead', 'Signups by source (last {{days}} days)', { days: stats.signupSources.spanDays })}
              </h3>
              <div className="admin-stats-panel">
                <div className="admin-stats-scroll">
                <table className="admin-stats-table admin-stats-cohorts">
                  <thead>
                    <tr>
                      <th className="admin-stats-name">{t('adminStats.sourceColChannel', 'Source')}</th>
                      <th className="admin-stats-count">{t('adminStats.cohortColCount', 'People')}</th>
                      <th className="admin-stats-pct">{t('adminStats.sourceColBottle', 'Added a bottle')}</th>
                      <th className="admin-stats-pct">{t('adminStats.cohortColPresent', 'Present')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stats.signupSources.rows.map((r) => (
                      <tr key={r.channel}>
                        <td className="admin-stats-name">
                          {t(`adminStats.sourceChannel.${r.channel}`, r.channel)}
                        </td>
                        <td className="admin-stats-count">{fmt(r.signedUp)}</td>
                        <td className="admin-stats-pct">{`${fmt(r.addedBottle)} · ${fmtPct(r.addedBottlePct)}`}</td>
                        <td className="admin-stats-pct">
                          {/* Same rule as the cohort table: only accounts older
                              than a week can be asked whether they came back. */}
                          {r.returnedPct == null
                            ? t('adminStats.cohortTooNew')
                            : `${fmt(r.returned)}/${fmt(r.mature)} · ${fmtPct(r.returnedPct)}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
                {stats.signupSources.otherSites?.length > 0 && (
                  <p className="admin-stats-section-note">
                    {t('adminStats.sourceOtherSites', 'Other sites:')}{' '}
                    {stats.signupSources.otherSites.map((o) => `${o.domain} (${fmt(o.count)})`).join(', ')}
                  </p>
                )}
                <p className="admin-stats-section-note">
                  {t('adminStats.sourcesNote', '"Present" counts accounts older than a week that were here in the last 7 days. "Unknown" is accounts created before sources were recorded.')}
                </p>
              </div>
            </>
          )}

          <h3 className="admin-stats-subhead">{t('adminStats.retentionByActivity')}</h3>
          <div className="admin-stats-cards">
            <StatCard
              accent="ok"
              label={t('adminStats.returningUsers')}
              value={fmt(retention.returningUsers)}
              sublabel={`${fmtPct(retention.returningPct)} ${t('adminStats.ofActiveUsers')}`}
              tooltip={t('adminStats.returningTooltip')}
            />
            <StatCard
              accent="ok"
              label={t('adminStats.coreUsers')}
              value={fmt(retention.coreUsers)}
              sublabel={`${fmtPct(retention.corePct)} ${t('adminStats.ofActiveUsers')}`}
              tooltip={t('adminStats.coreTooltip')}
            />
            {/* Tiers beyond the two named cards above render generically, so
                adding a threshold to DAY_TIERS on the server needs no change here. */}
            {(retention.activityTiers || [])
              .filter(tier => !NAMED_ACTIVITY_TIERS.includes(tier.days))
              .map(tier => (
                <StatCard
                  key={`activity-${tier.days}`}
                  label={t('adminStats.activityTier', { days: tier.days })}
                  value={fmt(tier.users)}
                  sublabel={`${fmtPct(tier.pct)} ${t('adminStats.ofActiveUsers')}`}
                  tooltip={t('adminStats.activityTierTooltip', { days: tier.days })}
                />
              ))}
            <StatCard
              label={t('adminStats.singleSessionUsers')}
              value={fmt(retention.singleSessionUsers)}
              sublabel={t('adminStats.singleSessionSub')}
              tooltip={t('adminStats.singleSessionTooltip')}
            />
          </div>

          {/* The same ladder over presence rather than bottles. It answers the
              question that comes first — did they come back at all — and it is
              reliably the larger number. Its window is the audit retention
              period, NOT all history, which is why the heading says so: two
              ladders with unstated windows would look like a contradiction. */}
          {retention.presence && retention.presence.usersSeen > 0 && (
            <>
              <h3 className="admin-stats-subhead">
                {t('adminStats.retentionByPresence', { days: retention.presence.windowDays ?? 90 })}
              </h3>
              <p className="admin-stats-section-note">{t('adminStats.presenceLadderNote')}</p>
              <div className="admin-stats-cards">
                <StatCard
                  accent="ok"
                  label={t('adminStats.presenceReturning')}
                  value={fmt(retention.presence.returningUsers)}
                  sublabel={`${fmtPct(retention.presence.returningPct)} ${t('adminStats.ofUsersSeen')}`}
                  tooltip={t('adminStats.presenceReturningTooltip', { days: retention.presence.windowDays ?? 90 })}
                />
                {(retention.presence.tiers || [])
                  .filter(tier => tier.days !== 2)
                  .map(tier => (
                    <StatCard
                      key={`presence-${tier.days}`}
                      label={t('adminStats.presenceTier', { days: tier.days })}
                      value={fmt(tier.users)}
                      sublabel={`${fmtPct(tier.pct)} ${t('adminStats.ofUsersSeen')}`}
                      tooltip={t('adminStats.presenceTierTooltip', { days: tier.days })}
                    />
                  ))}
                <StatCard
                  label={t('adminStats.usersSeen')}
                  value={fmt(retention.presence.usersSeen)}
                  sublabel={t('adminStats.usersSeenSub', { days: retention.presence.windowDays ?? 90 })}
                  tooltip={t('adminStats.usersSeenTooltip')}
                />
              </div>
            </>
          )}

        </section>
      )}

      {/* ── Activity (30/90d) ── */}
      <section>
        <h2>{t('adminStats.section.activity')}</h2>
        <div className="admin-stats-cards">
          <StatCard label={t('adminStats.newUsers30')}        value={fmt(activity.newUsers30)} sublabel={t('adminStats.countIn90Days', { count: activity.newUsers90 ?? 0 })} />
          <StatCard label={t('adminStats.bottlesAdded30')}    value={fmt(activity.bottlesAdded30)} sublabel={t('adminStats.countIn90Days', { count: activity.bottlesAdded90 ?? 0 })} />
          <StatCard label={t('adminStats.bottlesConsumed30')} value={fmt(activity.bottlesConsumed30)} sublabel={t('adminStats.countIn90Days', { count: activity.bottlesConsumed90 ?? 0 })} />
        </div>
      </section>

      {/* ── 12-month trends ── */}
      <section>
        <h2>{t('adminStats.section.trends')}</h2>
        <div className="admin-stats-grid">
          <div className="admin-stats-panel">
            <h3>{t('adminStats.trendBottlesAdded')}</h3>
            <BarChart data={trends.bottlesAdded} />
          </div>
          <div className="admin-stats-panel">
            <h3>{t('adminStats.trendBottlesConsumed')}</h3>
            <BarChart data={trends.bottlesConsumed} />
          </div>
          <div className="admin-stats-panel">
            <h3>{t('adminStats.trendNewUsers')}</h3>
            <BarChart data={trends.newUsers} />
          </div>
          <div className="admin-stats-panel">
            <h3>{t('adminStats.trendNewCellars')}</h3>
            <BarChart data={trends.newCellars} />
          </div>
        </div>
      </section>

      {/* ── Subscriptions ── */}
      <section>
        <h2>{t('adminStats.section.subscriptions')}</h2>
        <div className="admin-stats-cards">
          <StatCard
            accent="ok"
            label={t('adminStats.paidUsers')}
            value={fmt(plans.paidUsers)}
            sublabel={t('adminStats.newSupporters30', { count: plans.newSupporters30d ?? 0 })}
            tooltip={t('adminStats.paidUsersTooltip')}
          />
          {/* The churn number, and the only place on this page it appears. */}
          <StatCard
            label={t('adminStats.formerSupporters')}
            value={fmt(plans.formerSupporters)}
            sublabel={t('adminStats.formerSupportersSub')}
            accent={plans.formerSupporters > 0 ? 'warn' : null}
            tooltip={t('adminStats.formerSupportersTooltip')}
          />
          <StatCard
            label={t('adminStats.newSupporters90')}
            value={fmt(plans.newSupporters90d)}
            tooltip={t('adminStats.newSupportersTooltip')}
          />
          <StatCard label={t('adminStats.withStripeCustomer')} value={fmt(plans.withStripeCustomer)} />
          {/* Only meaningful when a tier actually has an end date. A live
              Stripe subscription renews instead of expiring, so this reads 0
              for every ordinary supporter and would otherwise be a card that
              says nothing on every single load. */}
          {(plans.expiringIn30d > 0 || plans.expiringIn7d > 0) && (
            <StatCard
              label={t('adminStats.expiringIn7d')}
              value={fmt(plans.expiringIn7d)}
              sublabel={t('adminStats.in30Days', { count: plans.expiringIn30d ?? 0 })}
              accent={plans.expiringIn7d > 0 ? 'warn' : null}
            />
          )}
        </div>
        {plans.distribution && plans.distribution.length > 0 && (
          <div className="admin-stats-panel">
            <h3>{t('adminStats.byPlan')}</h3>
            <table className="admin-stats-table">
              <tbody>
                {plans.distribution.map((p, i) => {
                  const pp = overview.totalUsers > 0 ? Math.round((p.count / overview.totalUsers) * 100) : 0;
                  return (
                    // A configured tier with nobody on it renders dimmed rather
                    // than being absent — "nobody chose benefactor" and
                    // "benefactor doesn't exist" are different answers, and
                    // only one of them is worth acting on.
                    <tr
                      key={`${p.plan || 'unknown'}-${i}`}
                      className={p.count === 0 ? 'admin-stats-row-empty' : undefined}
                    >
                      <td className="admin-stats-name">
                        {p.plan || '—'}
                        {/* A plan value in the data that the config doesn't
                            define — retired, or set by hand. Shown, not
                            dropped: it's still real users. */}
                        {p.unconfigured && <span className="admin-stats-tag"> {t('adminStats.planUnconfigured')}</span>}
                      </td>
                      <td className="admin-stats-count">{fmt(p.count)}</td>
                      <td className="admin-stats-pct">{pp}%</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ── Maturity & drink windows (Cellarion's USP) ── */}
      <section>
        <h2>{t('adminStats.section.maturity')}</h2>
        <p className="admin-stats-section-note">
          {t('adminStats.maturityNote', { coverage: maturity.coveragePct })}
        </p>
        <div className="admin-stats-cards">
          <StatCard
            accent="ok"
            label={t('adminStats.maturityHave')}
            value={fmt(maturity.bottlesWithProfile)}
            sublabel={`${fmtPct(maturity.coveragePct)} ${t('adminStats.ofActiveBottles')}`}
            tooltip={t('adminStats.maturityHaveTooltip')}
          />
          <StatCard
            accent={maturity.noProfile > maturity.bottlesWithProfile ? 'warn' : null}
            label={t('adminStats.maturityMissing')}
            value={fmt(maturity.noProfile)}
            sublabel={t('adminStats.maturityMissingSub')}
            tooltip={t('adminStats.maturityMissingTooltip')}
          />
        </div>
        <div className="admin-stats-panel">
          {maturity.bottlesWithProfile > 0 ? (
            <>
              <HorizontalBar label={t('adminStats.maturityPeak')}      count={maturity.peak}      total={maturity.bottlesWithProfile} color={maturityColors.peak} />
              <HorizontalBar label={t('adminStats.maturityEarly')}     count={maturity.early}     total={maturity.bottlesWithProfile} color={maturityColors.early} />
              <HorizontalBar label={t('adminStats.maturityNotReady')}  count={maturity.notReady}  total={maturity.bottlesWithProfile} color={maturityColors.notReady} />
              <HorizontalBar label={t('adminStats.maturityLate')}      count={maturity.late}      total={maturity.bottlesWithProfile} color={maturityColors.late} />
              <HorizontalBar label={t('adminStats.maturityDeclining')} count={maturity.declining} total={maturity.bottlesWithProfile} color={maturityColors.declining} />
            </>
          ) : (
            <p className="admin-stats-empty">{t('adminStats.maturityEmpty')}</p>
          )}
          <p className="admin-stats-sub" style={{ marginTop: '0.75rem' }}>
            {t('adminStats.maturityNoProfile', { count: fmt(maturity.noProfile) })}
          </p>
        </div>
      </section>

    </div>
  );
}

export default AdminStats;
