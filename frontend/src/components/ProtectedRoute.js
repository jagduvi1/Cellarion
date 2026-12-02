import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useTranslation } from 'react-i18next';

/**
 * Protected Route Component
 * Redirects to login if user is not authenticated.
 * requireAdmin      — user must have the 'admin' role
 * requireSomm       — user must have the 'somm' or 'admin' role
 * requireModerator  — user must have the 'moderator' or 'admin' role
 *                     (mirrors the backend's requireModeratorOrAdmin)
 * requireSuperAdmin — user must have isSuperAdmin: true (set server-side by /api/auth/me)
 */
function ProtectedRoute({ children, requireAdmin = false, requireSomm = false, requireModerator = false, requireSuperAdmin = false }) {
  const { user, loading } = useAuth();
  const { t } = useTranslation();
  const location = useLocation();

  if (loading) {
    return (
      <div style={{ padding: '2rem', textAlign: 'center' }}>
        <p>Loading...</p>
      </div>
    );
  }

  if (!user) {
    // Carry where they were heading, so signing in finishes the journey they
    // started instead of dumping them on /cellars. The case that
    // makes it more than a nicety: NFC tags on a fridge shelf open Safari, not
    // the installed PWA, and iOS gives a standalone web app its own cookie
    // jar — so that Safari session has almost always expired by the next tap.
    // Without this you sign in, land on /cellars, walk back to the fridge and
    // tap again.
    //
    // The destination travels in router STATE, never a ?next= query param:
    // state is set here and can't be steered by a crafted link, so it needs no
    // allow-list. A string rather than the location object keeps the read on
    // the login side to one optional chain while preserving the query.
    return <Navigate to="/login" state={{ from: location.pathname + location.search }} replace />;
  }

  const roles = user.roles || [];

  if (requireSuperAdmin && !user.isSuperAdmin) {
    return <Navigate to="/cellars" replace />;
  }

  if (requireAdmin && !roles.includes('admin')) {
    return (
      <div style={{ padding: '2rem', textAlign: 'center' }}>
        <h2>{t('accessDenied.title', 'Access denied')}</h2>
        <p>{t('accessDenied.admin', 'You need admin privileges to access this page.')}</p>
      </div>
    );
  }

  if (requireSomm && !roles.includes('somm') && !roles.includes('admin')) {
    return (
      <div style={{ padding: '2rem', textAlign: 'center' }}>
        <h2>{t('accessDenied.title', 'Access denied')}</h2>
        <p>{t('accessDenied.somm', 'You need sommelier (or admin) privileges to access this page.')}</p>
      </div>
    );
  }

  if (requireModerator && !roles.includes('moderator') && !roles.includes('admin')) {
    return (
      <div style={{ padding: '2rem', textAlign: 'center' }}>
        <h2>{t('accessDenied.title', 'Access denied')}</h2>
        <p>{t('accessDenied.moderator', 'You need moderator (or admin) privileges to access this page.')}</p>
      </div>
    );
  }

  return children;
}

export default ProtectedRoute;
