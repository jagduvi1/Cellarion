import { useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';

// Theme toggle cycles system → light → dark.
const NEXT_THEME = { system: 'light', light: 'dark', dark: 'system' };
import { planName } from '../config/plans';
import NotificationBell from './NotificationBell';
import useUnreadBlog from '../hooks/useUnreadBlog';
import InstallPrompt from './InstallPrompt';
import AnnouncementBanner from './AnnouncementBanner';
import DemoBanner from './DemoBanner';
import OfflineBanner from './OfflineBanner';
import { getQueueStatus } from '../utils/offlineQueue';
import OfflinePageNotice from './OfflinePageNotice';
import OfflinePrompt from './OfflinePrompt';
import { useOfflineNow, isOfflineCapablePage } from '../utils/useOfflineNow';
import { useFeature } from '../utils/featureFlags';
import './Layout.css';

const LOGO_LIGHT_WEBP = '/cellarion-logo-light.webp';
const LOGO_DARK_WEBP  = '/cellarion-logo-dark.webp';
const LOGO_LIGHT_PNG  = '/cellarion-logo-light.png';
const LOGO_DARK_PNG   = '/cellarion-logo-dark.png';

function Layout({ children }) {
  const { t } = useTranslation();
  const pickListsOn = useFeature('pickLists');
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const { offline, modeOn } = useOfflineNow();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const unreadBlog = useUnreadBlog();

  const handleLogout = () => {
    // Offline mode: logging out deletes changes made offline that
    // haven't reached the server yet — say so before they are lost.
    const { pending, attention } = getQueueStatus();
    const waiting = pending + attention;
    if (waiting > 0 && !window.confirm(t('offline.logoutConfirm', { count: waiting }))) return;
    logout();
    navigate('/login');
  };

  const isActive = (path) => {
    return location.pathname === path || location.pathname.startsWith(path + '/');
  };

  const closeMenu = () => setMobileMenuOpen(false);

  const planLabel = user ? planName(user.plan, t) : null;
  const roles = user?.roles || [];

  // Built once and rendered into both the desktop nav and the mobile menu. The
  // blog link exists twice, and a badge added to only one of them is the usual
  // way this half-ships — sharing the node makes them impossible to drift apart.
  const blogBadge = unreadBlog > 0 ? (
    <span
      className="badge badge--unread"
      aria-label={t('nav.blogUnread', { count: unreadBlog })}
    >
      {/* Same 9+ cap as the notification bell, so two counters in the same bar
          don't disagree about how they round. The aria-label keeps the exact
          number for screen readers. */}
      {unreadBlog > 9 ? '9+' : unreadBlog}
    </span>
  ) : null;

  return (
    <div className="layout">
      {/* Skip-to-content link — visible only on keyboard focus. Lets users
          who tab through the page jump past the navbar to the main content,
          which is the WCAG 2.4.1 'Bypass Blocks' requirement. */}
      <a href="#main-content" className="skip-link">{t('common.skipToContent')}</a>
      <InstallPrompt />
      {/* ── Top navbar ── */}
      <nav className="navbar">
        <div className="navbar-inner">
          <div className="navbar-brand">
            <Link to="/" onClick={closeMenu} className="brand-link">
              <picture>
                <source srcSet={theme === 'dark' ? LOGO_DARK_WEBP : LOGO_LIGHT_WEBP} type="image/webp" />
                <img src={theme === 'dark' ? LOGO_DARK_PNG : LOGO_LIGHT_PNG} alt="Cellarion" className="brand-logo-img" width="159" height="128" fetchPriority="high" />
              </picture>
            </Link>
          </div>

          {/* Mobile notification bell — visible only on mobile, positioned in top navbar */}
          {user && (
            <div className="mobile-notif-bell">
              <NotificationBell />
            </div>
          )}

          {user && (
            <>
              {/* Desktop navigation links */}
              <div className="navbar-links">
                <Link
                  to="/cellars"
                  className={`nav-link ${isActive('/cellars') ? 'active' : ''}`}
                >
                  {t('nav.myCellars')}
                </Link>
                <Link
                  to="/dashboard"
                  className={`nav-link ${isActive('/dashboard') ? 'active' : ''}`}
                >
                  {t('nav.dashboard', 'Dashboard')}
                </Link>
                <Link
                  to="/statistics"
                  className={`nav-link ${isActive('/statistics') ? 'active' : ''}`}
                >
                  {t('nav.analytics')}
                </Link>
                <Link
                  to="/restock"
                  className={`nav-link ${isActive('/restock') ? 'active' : ''}`}
                >
                  {t('nav.restock')}
                </Link>
                <Link
                  to="/wishlist"
                  className={`nav-link ${isActive('/wishlist') ? 'active' : ''}`}
                >
                  {t('nav.wishlist')}
                </Link>
                {/* Early access (flag pickLists). */}
                {pickListsOn && (
                  <Link
                    to="/pick-lists"
                    className={`nav-link ${isActive('/pick-lists') ? 'active' : ''}`}
                  >
                    {t('nav.pickLists', 'Pick lists')}
                  </Link>
                )}
                <Link
                  to="/recommendations"
                  className={`nav-link ${isActive('/recommendations') ? 'active' : ''}`}
                >
                  {t('nav.recommendations')}
                </Link>
                <Link
                  to="/journal"
                  className={`nav-link ${isActive('/journal') ? 'active' : ''}`}
                >
                  {t('nav.journal')}
                </Link>
                <Link
                  to="/wine-requests"
                  className={`nav-link ${isActive('/wine-requests') ? 'active' : ''}`}
                >
                  {t('nav.myRequests')}
                </Link>
                <Link
                  to="/wine-drafts"
                  className={`nav-link ${isActive('/wine-drafts') ? 'active' : ''}`}
                >
                  {t('nav.myDrafts', 'My Drafts')}
                </Link>
                <Link
                  to="/community/discussions"
                  className={`nav-link ${isActive('/community') ? 'active' : ''}`}
                >
                  {t('nav.community')}
                </Link>
                <Link
                  to="/cellar-chat"
                  className={`nav-link ${isActive('/cellar-chat') ? 'active' : ''}`}
                >
                  {t('nav.cellarChat')}
                </Link>
                <Link
                  to="/blog"
                  className={`nav-link ${isActive('/blog') ? 'active' : ''}`}
                >
                  {t('nav.blog')}
                  {blogBadge}
                </Link>
                <Link
                  to="/supporter"
                  className={`nav-link ${isActive('/supporter') ? 'active' : ''}`}
                >
                  {t('nav.supporter')}
                </Link>
                <Link
                  to="/support"
                  className={`nav-link ${isActive('/support') ? 'active' : ''}`}
                >
                  {t('nav.support')}
                </Link>
                {/* Help sits beside Support: where people look when stuck,
                    before they write a ticket. */}
                <Link
                  to="/help"
                  className={`nav-link ${isActive('/help') ? 'active' : ''}`}
                >
                  {t('nav.help', 'Help')}
                </Link>

                {(roles.includes('somm') || roles.includes('admin')) && (
                  <>
                    <div className="navbar-divider" />
                    <Link
                      to="/somm/maturity"
                      className={`nav-link nav-link--somm ${isActive('/somm/maturity') ? 'active' : ''}`}
                    >
                      {t('nav.maturityQueue')}
                    </Link>
                    <Link
                      to="/somm/prices"
                      className={`nav-link nav-link--somm ${isActive('/somm/prices') ? 'active' : ''}`}
                    >
                      {t('nav.priceQueue')}
                    </Link>
                  </>
                )}

                {user.isSuperAdmin && (
                  <>
                    <div className="navbar-divider" />
                    <Link
                      to="/superadmin"
                      className={`nav-link nav-link--admin ${isActive('/superadmin') ? 'active' : ''}`}
                      title={t('nav.systemMonitor')}
                    >
                      {t('nav.systemMonitor')}
                    </Link>
                  </>
                )}

                {roles.includes('admin') && (
                  <>
                    <div className="navbar-divider" />
                    <Link to="/admin/wines" className={`nav-link nav-link--admin ${isActive('/admin/wines') ? 'active' : ''}`}>{t('nav.wineLibrary')}</Link>
                    <Link to="/admin/requests" className={`nav-link nav-link--admin ${isActive('/admin/requests') ? 'active' : ''}`}>{t('nav.adminRequests')}</Link>
                    <Link to="/admin/taxonomy" className={`nav-link nav-link--admin ${isActive('/admin/taxonomy') ? 'active' : ''}`}>{t('nav.taxonomy')}</Link>
                    <Link to="/admin/images" className={`nav-link nav-link--admin ${isActive('/admin/images') ? 'active' : ''}`}>{t('nav.imageReview')}</Link>
                    <Link to="/admin/support" className={`nav-link nav-link--admin ${isActive('/admin/support') ? 'active' : ''}`}>{t('nav.supportTickets')}</Link>
                    <Link to="/admin/wine-reports" className={`nav-link nav-link--admin ${isActive('/admin/wine-reports') ? 'active' : ''}`}>{t('nav.wineReports')}</Link>
                    <Link to="/admin/registry-data" className={`nav-link nav-link--admin ${isActive('/admin/registry-data') ? 'active' : ''}`}>{t('nav.registryData', 'Data Fields')}</Link>
                    <Link to="/admin/ai-budget-requests" className={`nav-link nav-link--admin ${isActive('/admin/ai-budget-requests') ? 'active' : ''}`}>{t('nav.aiBudgetRequests')}</Link>
                    <Link to="/admin/moderators" className={`nav-link nav-link--admin ${isActive('/admin/moderators') ? 'active' : ''}`}>{t('nav.moderators')}</Link>
                    <Link to="/admin/blog" className={`nav-link nav-link--admin ${isActive('/admin/blog') ? 'active' : ''}`}>{t('nav.blogAdmin')}</Link>
                    <Link to="/admin/stats" className={`nav-link nav-link--admin ${isActive('/admin/stats') ? 'active' : ''}`}>{t('nav.adminStats')}</Link>
                    <Link to="/admin/mcp" className={`nav-link nav-link--admin ${isActive('/admin/mcp') ? 'active' : ''}`}>{t('nav.adminMcp')}</Link>
                    <Link to="/admin/bridge" className={`nav-link nav-link--admin ${isActive('/admin/bridge') ? 'active' : ''}`}>{t('nav.adminBridge')}</Link>
                  </>
                )}

                {/* Moderation queue — visible to moderators AND admins,
                    matching the backend's requireModeratorOrAdmin guard */}
                {(roles.includes('moderator') || roles.includes('admin')) && (
                  <>
                    {!roles.includes('admin') && <div className="navbar-divider" />}
                    <Link to="/admin/moderation-reports" className={`nav-link nav-link--admin ${isActive('/admin/moderation-reports') ? 'active' : ''}`}>{t('nav.moderationReports')}</Link>
                  </>
                )}
              </div>

              {/* Desktop right section */}
              <div className="navbar-right">
                <button
                  className="theme-toggle"
                  onClick={toggleTheme}
                  aria-label={t('nav.switchTheme', { next: t(`nav.theme_${NEXT_THEME[theme]}`) })}
                  title={t('nav.themeCurrent', { current: t(`nav.theme_${theme}`) })}
                >
                  {theme === 'system' && (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
                  )}
                  {theme === 'light' && (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>
                  )}
                  {theme === 'dark' && (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
                  )}
                </button>
                <Link to="/bottles?status=all" className={`btn-icon-nav ${isActive('/bottles') ? 'active' : ''}`} aria-label={t('bottles.searchLabel', 'Search all your bottles')}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                </Link>
                <NotificationBell />
                <span className="user-info">
                  {user.username}
                  {roles.includes('admin') && <span className="badge badge--admin">{t('nav.badge.admin')}</span>}
                  {roles.includes('somm')  && <span className="badge badge--somm">{t('nav.badge.somm')}</span>}
                  {roles.includes('moderator') && <span className="badge badge--mod">{t('nav.badge.mod')}</span>}
                  <span className={`badge badge--plan badge--plan-${user.plan || 'free'}`}>{planLabel}</span>
                </span>
                <Link to="/settings" className={`btn-icon-nav ${isActive('/settings') ? 'active' : ''}`} aria-label={t('nav.settings')}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
                </Link>
                <button onClick={handleLogout} className="btn-logout">
                  {t('nav.logout')}
                </button>
              </div>

              {/* Mobile hamburger (for admin/extra links) */}
              <button
                className="hamburger"
                onClick={() => setMobileMenuOpen(o => !o)}
                aria-label={t('nav.toggleNav')}
                aria-expanded={mobileMenuOpen}
              >
                <span className={`hamburger-icon ${mobileMenuOpen ? 'open' : ''}`}>
                  <span /><span /><span />
                </span>
              </button>
            </>
          )}
        </div>

        {/* Mobile slide-down menu (for admin/somm/extra links) */}
        {user && mobileMenuOpen && (
          <div className="mobile-menu">
            <div className="mobile-menu-section">
              <Link to="/settings" className={`mobile-menu-link ${isActive('/settings') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.settings')}</Link>
              <Link to="/community/discussions" className={`mobile-menu-link ${isActive('/community') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.community')}</Link>
              <Link to="/wishlist" className={`mobile-menu-link ${isActive('/wishlist') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.wishlist')}</Link>
              {pickListsOn && <Link to="/pick-lists" className={`mobile-menu-link ${isActive('/pick-lists') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.pickLists', 'Pick lists')}</Link>}
              <Link to="/recommendations" className={`mobile-menu-link ${isActive('/recommendations') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.recommendations')}</Link>
              <Link to="/journal" className={`mobile-menu-link ${isActive('/journal') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.journal')}</Link>
              <Link to="/restock" className={`mobile-menu-link ${isActive('/restock') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.restock')}</Link>
              <Link to="/wine-requests" className={`mobile-menu-link ${isActive('/wine-requests') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.myRequests')}</Link>
              <Link to="/wine-drafts" className={`mobile-menu-link ${isActive('/wine-drafts') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.myDrafts', 'My Drafts')}</Link>
              <Link to="/cellar-chat" className={`mobile-menu-link ${isActive('/cellar-chat') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.cellarChat')}</Link>
              <Link to="/blog" className={`mobile-menu-link ${isActive('/blog') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.blog')}{blogBadge}</Link>
              <Link to="/supporter" className={`mobile-menu-link ${isActive('/supporter') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.supporter')}</Link>
              <Link to="/support" className={`mobile-menu-link ${isActive('/support') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.support')}</Link>
              <Link to="/help" className={`mobile-menu-link ${isActive('/help') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.help', 'Help')}</Link>
            </div>

            {(roles.includes('somm') || roles.includes('admin')) && (
              <div className="mobile-menu-section">
                <div className="mobile-menu-label">{t('nav.sommelier')}</div>
                <Link to="/somm/maturity" className={`mobile-menu-link ${isActive('/somm/maturity') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.maturityQueue')}</Link>
                <Link to="/somm/prices" className={`mobile-menu-link ${isActive('/somm/prices') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.priceQueue')}</Link>
              </div>
            )}

            {roles.includes('admin') && (
              <div className="mobile-menu-section">
                <div className="mobile-menu-label">{t('nav.admin')}</div>
                <Link to="/admin/wines" className={`mobile-menu-link ${isActive('/admin/wines') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.wineLibrary')}</Link>
                <Link to="/admin/requests" className={`mobile-menu-link ${isActive('/admin/requests') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.adminRequests')}</Link>
                <Link to="/admin/taxonomy" className={`mobile-menu-link ${isActive('/admin/taxonomy') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.taxonomy')}</Link>
                <Link to="/admin/images" className={`mobile-menu-link ${isActive('/admin/images') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.imageReview')}</Link>
                <Link to="/admin/support" className={`mobile-menu-link ${isActive('/admin/support') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.supportTickets')}</Link>
                <Link to="/admin/wine-reports" className={`mobile-menu-link ${isActive('/admin/wine-reports') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.wineReports')}</Link>
                <Link to="/admin/registry-data" className={`mobile-menu-link ${isActive('/admin/registry-data') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.registryData', 'Data Fields')}</Link>
                <Link to="/admin/ai-budget-requests" className={`mobile-menu-link ${isActive('/admin/ai-budget-requests') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.aiBudgetRequests')}</Link>
                <Link to="/admin/blog" className={`mobile-menu-link ${isActive('/admin/blog') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.blogAdmin')}</Link>
                <Link to="/admin/stats" className={`mobile-menu-link ${isActive('/admin/stats') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.adminStats')}</Link>
                <Link to="/admin/mcp" className={`mobile-menu-link ${isActive('/admin/mcp') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.adminMcp')}</Link>
                <Link to="/admin/bridge" className={`mobile-menu-link ${isActive('/admin/bridge') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.adminBridge')}</Link>
              </div>
            )}

            {(roles.includes('moderator') || roles.includes('admin')) && (
              <div className="mobile-menu-section">
                <Link to="/admin/moderation-reports" className={`mobile-menu-link ${isActive('/admin/moderation-reports') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.moderationReports')}</Link>
              </div>
            )}

            <div className="mobile-menu-section mobile-menu-footer">
              <div className="mobile-menu-user">
                <span className="user-info">
                  {user.username}
                  {roles.includes('admin') && <span className="badge badge--admin">{t('nav.badge.admin')}</span>}
                  {roles.includes('somm')  && <span className="badge badge--somm">{t('nav.badge.somm')}</span>}
                  {roles.includes('moderator') && <span className="badge badge--mod">{t('nav.badge.mod')}</span>}
                  <span className={`badge badge--plan badge--plan-${user.plan || 'free'}`}>{planLabel}</span>
                </span>
              </div>
              <div className="mobile-menu-actions">
                <button
                  className="theme-toggle"
                  onClick={toggleTheme}
                  aria-label={t('nav.switchTheme', { next: t(`nav.theme_${NEXT_THEME[theme]}`) })}
                  title={t('nav.themeCurrent', { current: t(`nav.theme_${theme}`) })}
                >
                  {theme === 'system' && (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
                  )}
                  {theme === 'light' && (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>
                  )}
                  {theme === 'dark' && (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
                  )}
                </button>
                <button onClick={handleLogout} className="btn-logout">
                  {t('nav.logout')}
                </button>
              </div>
            </div>
          </div>
        )}
      </nav>

      {/* SuperAdmin-managed site announcement (e.g. planned maintenance) */}
      <AnnouncementBanner />

      {/* Persistent notice for ephemeral demo sessions (data resets + sign-up CTA) */}
      <DemoBanner />

      {/* Offline mode: working from the device's saved copy of the cellar */}
      <OfflineBanner />
      {/* The installed app asks once whether to keep the cellar offline */}
      <OfflinePrompt />

      <main id="main-content" className="main-content" tabIndex={-1}>
        {/* Offline: a page that needs the network gets a calm notice instead of
            its own "Network error"; it renders (and loads) again by itself
            when the connection returns. */}
        {offline && !(modeOn && isOfflineCapablePage(location.pathname))
          ? <OfflinePageNotice modeOn={modeOn} />
          : children}
      </main>

      {/* ── Mobile bottom tab bar ── */}
      {user && (
        <nav className="bottom-nav" aria-label={t('nav.mainNavigation')}>
          <Link to="/cellars" className={`bottom-nav-item ${isActive('/cellars') ? 'active' : ''}`} onClick={closeMenu}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
            <span>{t('nav.cellars')}</span>
          </Link>
          <Link to="/bottles?status=all" className={`bottom-nav-item ${isActive('/bottles') ? 'active' : ''}`} onClick={closeMenu} aria-label={t('bottles.searchLabel', 'Search all your bottles')}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <span>{t('nav.search')}</span>
          </Link>
          <Link to="/statistics" className={`bottom-nav-item ${isActive('/statistics') ? 'active' : ''}`} onClick={closeMenu}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
            <span>{t('nav.analytics')}</span>
          </Link>
          <Link to="/community/discussions" className={`bottom-nav-item ${isActive('/community') ? 'active' : ''}`} onClick={closeMenu}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
            <span>{t('nav.community')}</span>
          </Link>
          <button className="bottom-nav-item" onClick={() => setMobileMenuOpen(o => !o)} aria-label={t('nav.more')} aria-expanded={mobileMenuOpen}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
            <span>{t('nav.more')}</span>
          </button>
        </nav>
      )}

    </div>
  );
}

export default Layout;
