import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { adminGetSecuritySummary } from '../../api/admin';
import useSignOut from '../../hooks/useSignOut';
import useVersion from '../../hooks/useVersion';
import TabOverview from './TabOverview';
import TabServices from './TabServices';
import TabDatabase from './TabDatabase';
import TabUsers from './TabUsers';
import TabAudit from './TabAudit';
import TabSettings from './TabSettings';
import TabAI from './TabAI';
import TabCellars from './TabCellars';
import TabImport from './TabImport';
import TabBackups from './TabBackups';
import TabAnnouncement from './TabAnnouncement';
import TabFeatures from './TabFeatures';
import { RefreshContext } from './helpers';
import '../SuperAdmin.css';
import { formatTime } from '../../utils/appLocale';

const TABS = [
  { id: 'overview',   label: 'Overview' },
  { id: 'services',   label: 'Services' },
  { id: 'database',   label: 'Database' },
  { id: 'backups',    label: 'Backups' },
  { id: 'users',      label: 'Users' },
  { id: 'audit',      label: 'Audit Log' },
  { id: 'cellars',    label: 'Deleted Cellars' },
  { id: 'import',     label: 'Import Wines' },
  { id: 'ai',         label: 'AI & Embeddings' },
  { id: 'announcement', label: 'Announcement' },
  { id: 'features',   label: 'Feature flags' },
  { id: 'settings',   label: 'Settings' },
];

// Tabs that refresh in place (useApi re-fetches via RefreshContext) or hold
// in-flight work / unsaved drafts (announcement, settings, import) — never
// remounted by a refresh. Import fetches nothing on mount and holds a selected
// file, upload progress and result stats, so a remount would only lose state.
// The remaining list tabs (users, audit, cellars) manage their own fetching
// and hold no drafts, so they keep the remount-on-refresh behavior.
const IN_PLACE_REFRESH_TABS = new Set([
  'overview', 'services', 'database', 'backups', 'import', 'ai', 'announcement', 'features', 'settings',
]);

export default function SuperAdmin() {
  const { user, apiFetch } = useAuth();
  const signOut = useSignOut();
  const navigate = useNavigate();
  const appVersion = useVersion();
  const [tab, setTab] = useState('overview');
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [lastRefresh, setLastRefresh] = useState(new Date());
  const [refreshKey, setRefreshKey] = useState(0);
  const [securityCount, setSecurityCount] = useState(null);
  const timerRef = useRef(null);

  // Pull the 24h security event count for the Audit Log tab badge.
  // Refreshes alongside other admin data via refreshKey.
  useEffect(() => {
    if (!user?.isSuperAdmin) return;
    adminGetSecuritySummary(apiFetch)
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setSecurityCount(d.count24h ?? 0); })
      .catch(() => {/* silent — badge just won't appear */});
  }, [user, apiFetch, refreshKey]);

  // Guard: if not super admin, redirect
  useEffect(() => {
    if (user && !user.isSuperAdmin) {
      navigate('/cellars', { replace: true });
    }
  }, [user, navigate]);

  // Auto-refresh every 30s
  useEffect(() => {
    if (autoRefresh) {
      timerRef.current = setInterval(() => {
        setRefreshKey(k => k + 1);
        setLastRefresh(new Date());
      }, 30000);
    } else {
      clearInterval(timerRef.current);
    }
    return () => clearInterval(timerRef.current);
  }, [autoRefresh]);

  const manualRefresh = () => {
    setRefreshKey(k => k + 1);
    setLastRefresh(new Date());
  };

  const handleLogout = async () => {
    const signedOut = signOut();
    if (!signedOut) return;
    await signedOut;
    navigate('/login');
  };

  if (!user?.isSuperAdmin) return null;

  return (
    <div className="sa-root">
      {/* Top bar */}
      <div className="sa-topbar">
        <div className="sa-topbar-title">
          CELLARION SYSTEM MONITOR
          <span>
            {appVersion ? (
              <a
                href={`https://github.com/jagduvi1/Cellarion/releases/tag/v${appVersion}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                v{appVersion}
              </a>
            ) : 'v—'}
            {' · '}{user.email}
          </span>
        </div>
        <div className="sa-topbar-meta">
          <span>Last refresh: {formatTime(lastRefresh)}</span>
          <button
            className={`sa-btn ${autoRefresh ? 'active' : ''}`}
            onClick={() => setAutoRefresh(a => !a)}
          >
            {autoRefresh ? 'Auto: ON' : 'Auto: OFF'}
          </button>
          <button className="sa-btn" onClick={manualRefresh}>Refresh</button>
          <button className="sa-btn" onClick={() => navigate('/cellars')}>Back to App</button>
          <button className="sa-btn sa-btn-danger" onClick={handleLogout}>Logout</button>
        </div>
      </div>

      {/* Tab bar */}
      <div className="sa-tabs">
        {TABS.map(t => (
          <button
            key={t.id}
            className={`sa-tab ${tab === t.id ? 'active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.id === 'audit' && securityCount > 0 && (
              <span
                title={`${securityCount} security events in the last 24h`}
                style={{
                  marginLeft: 6,
                  background: 'var(--sa-danger, #c0392b)',
                  color: '#fff',
                  borderRadius: 10,
                  padding: '1px 7px',
                  fontSize: 10,
                  fontWeight: 600,
                  lineHeight: '14px',
                  verticalAlign: 'middle',
                }}
              >
                {securityCount > 99 ? '99+' : securityCount}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Tab content — see IN_PLACE_REFRESH_TABS for the remount rules. */}
      <RefreshContext.Provider value={refreshKey}>
        <div className="sa-content" key={IN_PLACE_REFRESH_TABS.has(tab) ? tab : `${tab}-${refreshKey}`}>
          {tab === 'overview'   && <TabOverview />}
          {tab === 'services'   && <TabServices />}
          {tab === 'database'   && <TabDatabase />}
          {tab === 'backups'    && <TabBackups />}
          {tab === 'users'      && <TabUsers />}
          {tab === 'audit'      && <TabAudit />}
          {tab === 'cellars'    && <TabCellars />}
          {tab === 'import'     && <TabImport />}
          {tab === 'ai'         && <TabAI />}
          {tab === 'announcement' && <TabAnnouncement />}
          {tab === 'features'   && <TabFeatures />}
          {tab === 'settings'   && <TabSettings />}
        </div>
      </RefreshContext.Provider>

      {/* Footer */}
      <div className="sa-footer">
        <span>Super Admin — {user.email}</span>
        <span>Cellarion System Monitor · Access is logged</span>
      </div>
    </div>
  );
}
