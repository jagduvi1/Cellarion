import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { getQueueStatus } from '../utils/offlineQueue';
import { countUnsent } from '../utils/tastingStore';

/**
 * Sign out, for every button that offers it. Signing out deletes what this
 * device has not sent yet: changes made to the cellar offline, and what was
 * entered in a tasting. So whoever has something waiting is asked first.
 *
 * → signOut(): null when they rather stay, else the promise of the sign-out
 *   (AuthContext logout)
 */
export default function useSignOut() {
  const { t } = useTranslation();
  const { logout } = useAuth();
  return () => {
    const { pending, attention } = getQueueStatus();
    const waiting = pending + attention + countUnsent();
    if (waiting > 0 && !window.confirm(t('offline.logoutConfirm', { count: waiting }))) return null;
    return logout();
  };
}
