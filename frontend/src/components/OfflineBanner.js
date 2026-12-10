import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { isOfflineModeEnabled, OFFLINE_MODE_EVENT } from '../utils/offlineMode';
import { getOfflineStatus, subscribeOfflineStatus } from '../utils/offlineSnapshot';
import { getQueueStatus, subscribeQueueStatus } from '../utils/offlineQueue';
import OfflineAttentionModal from './OfflineAttentionModal';
import './AnnouncementBanner.css';
import { formatDateTime } from '../utils/appLocale';
import { DOT } from '../utils/dot';
import Icon from './Icon';
import { RefreshCw, WifiOff } from 'lucide-react';

function formatSavedAt(iso) {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return { today, time: formatDateTime(d, today ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' }) };
}

/**
 * Offline mode status, shown with offline mode on:
 *  - "Offline — showing your cellar as saved at …" while the app works from
 *    the device's copy (no network, an offline start, or a read the network
 *    didn't answer);
 *  - how many changes made offline are waiting to be sent;
 *  - how many need the user's decision, with a Review button.
 */
export default function OfflineBanner() {
  const { t } = useTranslation();
  const { user, offlineSession } = useAuth();
  const [status, setStatus] = useState(getOfflineStatus);
  const [queue, setQueue] = useState(getQueueStatus);
  const [reviewing, setReviewing] = useState(false);
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  const [, setModeTick] = useState(0);
  useEffect(() => {
    const onMode = () => setModeTick((n) => n + 1);
    window.addEventListener(OFFLINE_MODE_EVENT, onMode);
    return () => window.removeEventListener(OFFLINE_MODE_EVENT, onMode);
  }, []);
  useEffect(() => subscribeOfflineStatus(setStatus), []);
  useEffect(() => subscribeQueueStatus(setQueue), []);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down); };
  }, []);

  if (!isOfflineModeEnabled()) return null;
  const offline = !online || offlineSession || status.usingSaved;
  if (!offline && !queue.pending && !queue.attention) return null;

  let copyText = null;
  if (offline) {
    if (status.savedAt) {
      const { today, time } = formatSavedAt(status.savedAt);
      copyText = today
        ? t('offline.bannerSavedToday', 'Offline — showing your cellar as saved at {{time}}', { time })
        : t('offline.bannerSavedEarlier', 'Offline — showing your cellar as saved on {{time}}', { time });
    } else {
      copyText = t('offline.bannerNoCopy', "Offline — your cellar hasn't been saved on this device yet");
    }
  }

  return (
    <>
      <div className={`announcement-banner ${queue.attention ? 'warning' : 'info'} offline-banner`} role="status">
        <Icon icon={offline ? WifiOff : RefreshCw} />
        <span>
          {copyText}
          {copyText && (queue.pending > 0 || queue.attention > 0) ? DOT : ''}
          {queue.pending > 0 && (queue.syncing
            ? t('offline.syncing', { count: queue.pending })
            : t('offline.pending', { count: queue.pending }))}
          {queue.pending > 0 && queue.attention > 0 ? DOT : ''}
          {queue.attention > 0 && t('offline.attention', { count: queue.attention })}
        </span>
        {queue.attention > 0 && (
          <button type="button" className="btn btn-secondary btn-small" onClick={() => setReviewing(true)}>
            {t('offline.review', 'Review')}
          </button>
        )}
      </div>
      {reviewing && user && (
        <OfflineAttentionModal userId={String(user.id || user._id)} onClose={() => setReviewing(false)} />
      )}
    </>
  );
}
