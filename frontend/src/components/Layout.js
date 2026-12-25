import { lazy, Suspense, useState } from 'react';
import { ChartNoAxesColumn, House, Menu, Moon, Search, Settings, Sun, Users } from 'lucide-react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { planName } from '../config/plans';
import Icon from './Icon';
import NotificationBell from './NotificationBell';
import useSignOut from '../hooks/useSignOut';
import useUnreadBlog from '../hooks/useUnreadBlog';
import InstallPrompt from './InstallPrompt';
import AnnouncementBanner from './AnnouncementBanner';
import DemoBanner from './DemoBanner';
import OfflineBanner from './OfflineBanner';
import OfflinePageNotice from './OfflinePageNotice';
import OfflinePrompt from './OfflinePrompt';
import { useOfflineNow, isOfflineCapablePage } from '../utils/useOfflineNow';
import { useFeature } from '../utils/featureFlags';
import './Layout.css';

// The invitation to Your year in wine asks once, on the first opening after
// New Year. Its code is fetched only where the feature is on, and an
// invitation that cannot be fetched is skipped: it never takes the app down.
// A failed fetch answers with an error or, when index.js cancels it to reload
// the app once, with nothing.
const NO_INVITE = { default: () => null };
const YearInWineInvite = lazy(() => import('./yearInWine/YearInWineInvite').then((mod) => mod || NO_INVITE, () => NO_INVITE));

const LOGO_LIGHT_WEBP = '/cellarion-logo-light.webp';
const LOGO_DARK_WEBP  = '/cellarion-logo-dark.webp';
const LOGO_LIGHT_PNG  = '/cellarion-logo-light.png';
const LOGO_DARK_PNG   = '/cellarion-logo-dark.png';

function Layout({ children }) {
  const { t } = useTranslation();
  const yearInWineOn = useFeature('yearInWine');
  const tastingsOn = useFeature('tastings');
  const addOnsOn = useFeature('addOns');
  const { user, updatePreferences } = useAuth();
  const signOut = useSignOut();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const { offline, modeOn } = useOfflineNow();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const unreadBlog = useUnreadBlog();

  // Both theme toggles (top bar and phone menu). When the account already has
  // a synced theme, the toggle updates it too: otherwise it would change only
  // this device until the next sign-in, and a Save on Settings would write the
  // account's old theme back.
  const handleThemeToggle = () => {
    toggleTheme();
    const next = theme === 'dark' ? 'light' : 'dark';
    if (user?.preferences?.theme) updatePreferences({ theme: next });
  };

  const handleLogout = () => {
    if (signOut()) navigate('/login');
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
  // Brand, not the bell's alert colour: an unread announcement is an invitation,
  // and borrowing the alert would train people to ignore both.
  const blogBadge = unreadBlog > 0 ? (
    <span
      className="count count--brand badge--unread"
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
                <Link
                  to="/pick-lists"
                  className={`nav-link ${isActive('/pick-lists') ? 'active' : ''}`}
                >
                  {t('nav.pickLists', 'Pick lists')}
                </Link>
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
                {tastingsOn && (
                  <Link
                    to="/tastings"
                    className={`nav-link ${isActive('/tastings') ? 'active' : ''}`}
                  >
                    {t('nav.tastings', 'Tastings')}
                  </Link>
                )}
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
                {addOnsOn && (
                  <Link
                    to="/add-ons"
                    className={`nav-link ${isActive('/add-ons') ? 'active' : ''}`}
                  >
                    {t('addOns.list.title', 'Add-ons')}
                  </Link>
                )}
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
                    <Link to="/admin/add-ons" className={`nav-link nav-link--admin ${isActive('/admin/add-ons') ? 'active' : ''}`}>{t('adminAddOns.title', 'Add-ons')}</Link>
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
                  onClick={handleThemeToggle}
                  aria-label={theme === 'light' ? t('nav.switchToDark') : t('nav.switchToLight')}
                  title={theme === 'light' ? t('nav.switchToDark') : t('nav.switchToLight')}
                >
                  {theme === 'light' ? (
                    <Icon icon={Moon} size="lg" />
                  ) : (
                    <Icon icon={Sun} size="lg" />
                  )}
                </button>
                <Link to="/bottles?status=all" className={`btn-icon-nav ${isActive('/bottles') ? 'active' : ''}`} aria-label={t('bottles.searchLabel', 'Search all your bottles')}>
                  <Icon icon={Search} size="lg" />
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
                  <Icon icon={Settings} size="lg" />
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
              <Link to="/pick-lists" className={`mobile-menu-link ${isActive('/pick-lists') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.pickLists', 'Pick lists')}</Link>
              <Link to="/recommendations" className={`mobile-menu-link ${isActive('/recommendations') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.recommendations')}</Link>
              <Link to="/journal" className={`mobile-menu-link ${isActive('/journal') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.journal')}</Link>
              {tastingsOn && <Link to="/tastings" className={`mobile-menu-link ${isActive('/tastings') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.tastings', 'Tastings')}</Link>}
              <Link to="/restock" className={`mobile-menu-link ${isActive('/restock') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.restock')}</Link>
              <Link to="/wine-requests" className={`mobile-menu-link ${isActive('/wine-requests') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.myRequests')}</Link>
              <Link to="/wine-drafts" className={`mobile-menu-link ${isActive('/wine-drafts') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.myDrafts', 'My Drafts')}</Link>
              <Link to="/cellar-chat" className={`mobile-menu-link ${isActive('/cellar-chat') ? 'active' : ''}`} onClick={closeMenu}>{t('nav.cellarChat')}</Link>
              {addOnsOn && <Link to="/add-ons" className={`mobile-menu-link ${isActive('/add-ons') ? 'active' : ''}`} onClick={closeMenu}>{t('addOns.list.title', 'Add-ons')}</Link>}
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
                <Link to="/admin/add-ons" className={`mobile-menu-link ${isActive('/admin/add-ons') ? 'active' : ''}`} onClick={closeMenu}>{t('adminAddOns.title', 'Add-ons')}</Link>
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
                <button className="theme-toggle" onClick={handleThemeToggle} aria-label={theme === 'light' ? t('nav.switchToDark') : t('nav.switchToLight')}>
                  {theme === 'light' ? (
                    <Icon icon={Moon} size="lg" />
                  ) : (
                    <Icon icon={Sun} size="lg" />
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
      {/* The first opening after New Year: an invitation to the year that just ended */}
      {user && yearInWineOn && <Suspense fallback={null}><YearInWineInvite /></Suspense>}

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
            <Icon icon={House} size={22} />
            <span>{t('nav.cellars')}</span>
          </Link>
          <Link to="/bottles?status=all" className={`bottom-nav-item ${isActive('/bottles') ? 'active' : ''}`} onClick={closeMenu} aria-label={t('bottles.searchLabel', 'Search all your bottles')}>
            <Icon icon={Search} size={22} />
            <span>{t('nav.search')}</span>
          </Link>
          <Link to="/statistics" className={`bottom-nav-item ${isActive('/statistics') ? 'active' : ''}`} onClick={closeMenu}>
            <Icon icon={ChartNoAxesColumn} size={22} />
            <span>{t('nav.analytics')}</span>
          </Link>
          <Link to="/community/discussions" className={`bottom-nav-item ${isActive('/community') ? 'active' : ''}`} onClick={closeMenu}>
            <Icon icon={Users} size={22} />
            <span>{t('nav.community')}</span>
          </Link>
          <button className="bottom-nav-item" onClick={() => setMobileMenuOpen(o => !o)} aria-label={t('nav.more')} aria-expanded={mobileMenuOpen}>
            <Icon icon={Menu} size={22} />
            <span>{t('nav.more')}</span>
          </button>
        </nav>
      )}

    </div>
  );
}

export default Layout;
