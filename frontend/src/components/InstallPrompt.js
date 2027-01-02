import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from './Modal';
import { homeScreenGuide } from '../utils/homeScreenGuide';
import { track } from '../utils/track';
import { readStored, writeStored } from '../utils/safeStorage';

const GUIDE_DISMISSED_KEY = 'home-screen-guide-dismissed';

function InstallBar({ message, action, onAction, onDismiss }) {
  const { t } = useTranslation();
  return (
    <div className="install-prompt">
      <span className="install-prompt-text">
        {message}
      </span>
      <div className="install-prompt-actions">
        <button className="btn btn-primary btn-sm" onClick={onAction}>
          {action}
        </button>
        <button className="install-prompt-dismiss" onClick={onDismiss} aria-label={t('installPrompt.dismiss')}>
          &times;
        </button>
      </div>
    </div>
  );
}

/**
 * The same bar for Safari and the browsers on iPhone and iPad, where a page
 * cannot start the install: the button shows the steps instead.
 */
function HomeScreenGuide() {
  const { t } = useTranslation();
  // A page is never told that it was added, so a dismissal is kept for good:
  // asking again would mostly ask people who already have the icon.
  const [guide, setGuide] = useState(() => (readStored(GUIDE_DISMISSED_KEY) ? null : homeScreenGuide()));
  const [stepsOpen, setStepsOpen] = useState(false);

  if (!guide) return null;

  const openSteps = () => {
    setStepsOpen(true);
    track('install-hint', { outcome: 'steps' });
  };

  const handleDismiss = () => {
    setGuide(null);
    writeStored(GUIDE_DISMISSED_KEY, '1');
    track('install-hint', { outcome: 'dismissed' });
  };

  const onDock = guide === 'dock';
  const title = onDock ? t('installPrompt.dock.message') : t('installPrompt.homeScreen.message');

  return (
    <>
      <InstallBar message={title} action={t('installPrompt.showSteps')} onAction={openSteps} onDismiss={handleDismiss} />
      {stepsOpen && (
        <Modal title={title} onClose={() => setStepsOpen(false)} showClose trapFocus>
          {onDock ? (
            <>
              <ol>
                <li>{t('installPrompt.dock.step1')}</li>
                <li>{t('installPrompt.dock.step2')}</li>
                <li>{t('installPrompt.dock.step3')}</li>
              </ol>
              {/* Safari 17 also runs on older macOS versions, where the menu
                  item is missing, and a page cannot read the macOS version. */}
              <p className="modal-hint">{t('installPrompt.dock.needs')}</p>
            </>
          ) : (
            <ol>
              <li>{t('installPrompt.homeScreen.step1')}</li>
              <li>{t('installPrompt.homeScreen.step2')}</li>
              <li>{t('installPrompt.homeScreen.step3')}</li>
            </ol>
          )}
        </Modal>
      )}
    </>
  );
}

function InstallPrompt() {
  const { t } = useTranslation();
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    // Don't show if user previously dismissed
    if (readStored('pwa-install-dismissed', 'session')) {
      setDismissed(true);
      return;
    }

    const handler = (e) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };

    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  const handleInstall = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    // How many want the app on their home screen — the cheap signal for
    // whether a store app would be worth building.
    track('install-prompt', { outcome });
    if (outcome === 'accepted') {
      setDeferredPrompt(null);
    }
  };

  const handleDismiss = () => {
    setDismissed(true);
    setDeferredPrompt(null);
    writeStored('pwa-install-dismissed', '1', 'session');
  };

  if (dismissed) return null;
  if (!deferredPrompt) return <HomeScreenGuide />;

  return (
    <InstallBar
      message={t('installPrompt.message')}
      action={t('installPrompt.install')}
      onAction={handleInstall}
      onDismiss={handleDismiss}
    />
  );
}

export default InstallPrompt;
