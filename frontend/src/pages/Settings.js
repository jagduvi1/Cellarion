import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation, Trans } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { chooseLanguage } from '../i18n';
import useVersion from '../hooks/useVersion';
import { updateProfile } from '../api/profiles';
import { changePassword } from '../api/auth';
import { CURRENCIES } from '../config/currencies';
import { findLanguage } from '../config/locales';
import { planName, planDescription } from '../config/plans';
import { scaleLabel, SCALE_META, VALID_SCALES } from '../utils/ratingUtils';
import { isPushSupported, getPushPermissionState, subscribeToPush, unsubscribeFromPush, getCurrentEndpoint, getDeviceStatus, sendTestPush } from '../utils/pushSubscription';
import { downloadBlobObject } from '../utils/downloadBlob';
import { friendlyError, httpError } from '../utils/friendlyError';
import ApiTokensSection from '../components/ApiTokensSection';
import LanguagePicker from '../components/LanguagePicker';
import AiConnectSection from '../components/AiConnectSection';
import ConnectedAddOnsSection from '../components/ConnectedAddOnsSection';
import SelfHostedBridgeSection from '../components/SelfHostedBridgeSection';
import RegistryAppKeysSection from '../components/RegistryAppKeysSection';
import BuildAddOnLink from '../components/BuildAddOnLink';
import RegistryConnectionSection from '../components/RegistryConnectionSection';
import { isHostedOrigin } from '../utils/mcpConnect';
import { PASSWORD_POLICY } from '../utils/accountRules';
import SetPasswordNotice from '../components/SetPasswordNotice';
import McpActivitySection from '../components/McpActivitySection';
import ClimateDevicesSection from '../components/ClimateDevicesSection';
import LightControllersSection from '../components/LightControllersSection';
import { journalPromptOptedOut, setJournalPromptOptOut } from '../components/JournalPrompt';
import OfflineSettings from '../components/OfflineSettings';
import EarlyAccessSettings from '../components/EarlyAccessSettings';
import SettingsGroup from '../components/SettingsGroup';
import { confirmWordFrom, matchesConfirmWord } from '../utils/confirmWord';
import './Settings.css';
import { formatDate } from '../utils/appLocale';

function Settings() {
  const { t, i18n } = useTranslation();
  const { user, apiFetch, updatePreferences, setUser } = useAuth();
  const { themeChoice: liveThemeChoice, setTheme } = useTheme();
  const appVersion = useVersion();
  const [currency, setCurrency] = useState(user?.preferences?.currency || 'USD');
  // The account's synced theme if one was picked, else this device's local choice.
  const [theme, setThemeChoice] = useState(user?.preferences?.theme || liveThemeChoice || 'light');
  // Sent to the account only when the member actually changes it (or when an
  // account theme already exists) — otherwise saving e.g. only the currency would
  // turn this device's local theme into an account-wide one.
  // Captured once: after an external toggle flip, liveThemeChoice changes too, so
  // recomputing this per render would hide the change from the save.
  const [initialTheme] = useState(user?.preferences?.theme || liveThemeChoice || 'light');
  // Keep the select in step with themeChoice: flipping the header toggle while on
  // this page must not be undone by a later Save writing the stale select value back.
  useEffect(() => { setThemeChoice(user?.preferences?.theme || liveThemeChoice || 'light'); }, [liveThemeChoice, user?.preferences?.theme]);
  // Matched to a locale this build actually has: a stored regional tag (pt-BR)
  // or a language whose translation has since been withdrawn would otherwise
  // leave the select showing English while state said otherwise — a control
  // that lies about the saved value. A language below the listing floor is kept
  // (the picker adds it back as an option) rather than silently reset.
  const [language, setLanguage] = useState(() => {
    const stored = user?.preferences?.language || i18n.language || 'en';
    return findLanguage(stored)?.code || 'en';
  });
  const [ratingScale, setRatingScale] = useState(user?.preferences?.ratingScale || '5');
  const [temperatureUnit, setTemperatureUnit] = useState(user?.preferences?.temperatureUnit === 'F' ? 'F' : 'C');
  const [rackNavigation, setRackNavigation] = useState(user?.preferences?.rackNavigation || 'auto');
  const [cardImage, setCardImage] = useState(user?.preferences?.cardImage === 'label' ? 'label' : 'bottle');
  const [restockScope, setRestockScope] = useState(user?.preferences?.restockScope || 'all');
  const [wineTexts, setWineTexts] = useState(user?.preferences?.wineTexts === 'original' ? 'original' : 'translated');
  // Device-local (localStorage) — applies immediately, no save button needed.
  const [journalPromptEnabled, setJournalPromptEnabled] = useState(() => !journalPromptOptedOut());
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(null);

  // Profile state
  const [displayName, setDisplayName] = useState(user?.displayName || '');
  const [bio, setBio] = useState(user?.bio || '');
  const [profileVisibility, setProfileVisibility] = useState(user?.profileVisibility || 'public');
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);
  const [profileError, setProfileError] = useState(null);

  // Change password state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordSaved, setPasswordSaved] = useState(false);
  const [passwordError, setPasswordError] = useState(null);

  // Notification preferences — per-category × per-channel grid. The state
  // mirrors the User schema shape so updatePreferences just passes through.
  // Defaults match the backend schema defaults so unsaved-yet users see the
  // same toggles their account will get on first save.
  const notifPrefs = user?.preferences?.notifications || {};
  const dwInit = notifPrefs.drinkWindow || {};
  const crInit = notifPrefs.communityReply || {};
  const cmInit = notifPrefs.communityMention || {};
  const cfInit = notifPrefs.communityFollow || {};
  const srInit = notifPrefs.supportReply || {};
  const oiInit = notifPrefs.ownerInquiry || {};
  const [drinkWindowEnabled, setDrinkWindowEnabled] = useState(dwInit.enabled !== false);
  const [drinkWindowEmail, setDrinkWindowEmail] = useState(dwInit.email === true);
  const [drinkWindowPush,  setDrinkWindowPush]  = useState(dwInit.push  === true);
  const [communityReplyEmail, setCommunityReplyEmail] = useState(crInit.email === true);
  const [communityReplyPush,  setCommunityReplyPush]  = useState(crInit.push  !== false); // defaults true
  const [communityMentionEmail, setCommunityMentionEmail] = useState(cmInit.email === true);
  const [communityMentionPush,  setCommunityMentionPush]  = useState(cmInit.push  !== false);
  const [communityFollowPush,   setCommunityFollowPush]   = useState(cfInit.push  !== false);
  // Support answers are a service email, on unless turned off (User schema).
  const [supportReplyEmail,     setSupportReplyEmail]     = useState(srInit.email !== false);
  // Curators' questions about your wines: on unless turned off (User schema).
  const [ownerInquiryEmail,     setOwnerInquiryEmail]     = useState(oiInit.email !== false);
  // Combined "any push enabled?" flag — drives the device-registration UX
  // below. If the user turns off all push categories there's no reason to
  // keep a registered device.
  const anyPushEnabled = drinkWindowPush || communityReplyPush || communityMentionPush || communityFollowPush;
  const [notifSaving, setNotifSaving] = useState(false);
  const [notifSaved, setNotifSaved] = useState(false);
  const [notifError, setNotifError] = useState(null);
  const [vapidKey, setVapidKey] = useState(null);
  const pushSupported = isPushSupported();
  const pushDenied = getPushPermissionState() === 'denied';

  // Per-device push state
  const [deviceStatus, setDeviceStatus] = useState({ totalDevices: 0, thisDeviceRegistered: false });
  const [deviceLoading, setDeviceLoading] = useState(false);
  const [testSending, setTestSending] = useState(false);
  const [testResult, setTestResult] = useState(null);

  // Fetch VAPID key for push subscription
  const fetchVapidKey = useCallback(async () => {
    try {
      const res = await apiFetch('/api/settings');
      const data = await res.json();
      if (data.vapidPublicKey) setVapidKey(data.vapidPublicKey);
    } catch {}
  }, [apiFetch]);

  // Fetch current device push status
  const refreshDeviceStatus = useCallback(async () => {
    const ep = await getCurrentEndpoint();
    const status = await getDeviceStatus(apiFetch, ep);
    setDeviceStatus(status);
  }, [apiFetch]);

  useEffect(() => { fetchVapidKey(); }, [fetchVapidKey]);
  useEffect(() => { if (pushSupported) refreshDeviceStatus(); }, [pushSupported, refreshDeviceStatus]);

  const handleRegisterDevice = async () => {
    setDeviceLoading(true);
    setNotifError(null);
    const result = await subscribeToPush(apiFetch, vapidKey);
    if (!result.success) {
      setNotifError(result.error);
    } else if (!anyPushEnabled) {
      // Registering a device with no push categories enabled would never
      // deliver anything — flip on the community categories (matches the
      // schema defaults for new accounts) so the device is actually useful.
      setCommunityReplyPush(true);
      setCommunityMentionPush(true);
      setCommunityFollowPush(true);
      await updatePreferences({
        notifications: {
          drinkWindow:      { enabled: drinkWindowEnabled, email: drinkWindowEmail, push: drinkWindowPush },
          communityReply:   { email: communityReplyEmail,   push: true },
          communityMention: { email: communityMentionEmail, push: true },
          communityFollow:  { push: true }
        }
      });
    }
    await refreshDeviceStatus();
    setDeviceLoading(false);
  };

  const handleRemoveDevice = async () => {
    setDeviceLoading(true);
    setNotifError(null);
    await unsubscribeFromPush(apiFetch);
    await refreshDeviceStatus();
    setDeviceLoading(false);
  };

  const handleTestPush = async () => {
    setTestSending(true);
    setTestResult(null);
    const ep = await getCurrentEndpoint();
    if (!ep) {
      setTestResult({ success: false, error: 'This device is not registered' });
      setTestSending(false);
      return;
    }
    const result = await sendTestPush(apiFetch, ep);
    setTestResult(result);
    if (!result.success && result.error?.includes('expired')) {
      await refreshDeviceStatus();
    }
    setTestSending(false);
    if (result.success) setTimeout(() => setTestResult(null), 5000);
  };

  const handleNotifSave = async () => {
    setNotifSaving(true);
    setNotifError(null);
    setNotifSaved(false);

    const result = await updatePreferences({
      notifications: {
        drinkWindow:      { enabled: drinkWindowEnabled, email: drinkWindowEmail, push: drinkWindowPush },
        communityReply:   { email: communityReplyEmail,   push: communityReplyPush },
        communityMention: { email: communityMentionEmail, push: communityMentionPush },
        communityFollow:  { push: communityFollowPush },
        supportReply:     { email: supportReplyEmail },
        ownerInquiry:     { email: ownerInquiryEmail }
      }
    });
    setNotifSaving(false);
    if (result.success) {
      setNotifSaved(true);
      setTimeout(() => setNotifSaved(false), 3000);
    } else {
      setNotifError(result.error);
    }
  };

  // Delete account state
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState(null);
  // The word to type is the one the instruction shows in the user's language;
  // DELETE is accepted as well.
  const deleteWord = confirmWordFrom(t('settings.danger.typeToConfirm', 'Type <strong>DELETE</strong> to confirm:'), 'DELETE');
  const deleteConfirmed = matchesConfirmWord(deleteConfirmText, [deleteWord, 'DELETE']);

  // Data export state (full GDPR data dump)
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(null);

  // Deletion scheduled state
  const isDeletionScheduled = !!user?.deletionScheduledFor;
  const [cancelling, setCancelling] = useState(false);
  const [cancelDeletionError, setCancelDeletionError] = useState(null);

  const handleProfileSave = async (e) => {
    e.preventDefault();
    setProfileSaving(true);
    setProfileError(null);
    setProfileSaved(false);
    try {
      const res = await updateProfile(apiFetch, { displayName: displayName || null, bio: bio || null, profileVisibility });
      const data = await res.json();
      if (res.ok) {
        setUser(data.user);
        setProfileSaved(true);
        setTimeout(() => setProfileSaved(false), 3000);
      } else {
        setProfileError(data.error || 'Failed to update profile');
      }
    } catch {
      setProfileError('Failed to update profile');
    } finally {
      setProfileSaving(false);
    }
  };

  // Mirrors the backend password policy (backend/src/models/User.js):
  // min 12 chars with an uppercase letter, lowercase letter, number and
  // special character. Checked client-side for instant feedback; the
  // backend re-validates and returns 400 if it disagrees.

  const handleChangePassword = async (e) => {
    e.preventDefault();
    setPasswordError(null);
    setPasswordSaved(false);

    if (newPassword !== confirmNewPassword) {
      setPasswordError(t('settings.changePassword.errorMismatch'));
      return;
    }
    if (!PASSWORD_POLICY.test(newPassword)) {
      setPasswordError(t('settings.changePassword.errorPolicy'));
      return;
    }

    setPasswordSaving(true);
    try {
      const res = await changePassword(apiFetch, { currentPassword, newPassword });
      if (res.ok) {
        // Backend rotated this browser's refresh cookie and invalidated all
        // other sessions — this session continues via apiFetch auto-refresh.
        setCurrentPassword('');
        setNewPassword('');
        setConfirmNewPassword('');
        setPasswordSaved(true);
        setTimeout(() => setPasswordSaved(false), 5000);
      } else if (res.status === 401) {
        setPasswordError(t('settings.changePassword.errorWrongCurrent'));
      } else if (res.status === 429) {
        setPasswordError(t('settings.changePassword.errorRateLimited'));
      } else if (res.status === 400) {
        setPasswordError(t('settings.changePassword.errorPolicy'));
      } else {
        setPasswordError(t('settings.changePassword.errorGeneric'));
      }
    } catch {
      setPasswordError(t('settings.changePassword.errorGeneric'));
    } finally {
      setPasswordSaving(false);
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSaved(false);
    const themeChanged = theme !== initialTheme || !!user?.preferences?.theme;
    const result = await updatePreferences({ currency, language, ratingScale, rackNavigation, cardImage, restockScope, temperatureUnit, wineTexts, ...(themeChanged ? { theme } : {}) });
    setSaving(false);
    if (result.success) {
      chooseLanguage(language);
      setTheme(theme); // apply locally at once; the account copy syncs it to other devices
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } else {
      setError(result.error);
    }
  };

  const handleDeleteAccount = async () => {
    if (!deleteConfirmed) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await apiFetch('/api/users/me', { method: 'DELETE' });
      const data = await res.json();
      if (res.ok) {
        setUser({ ...user, deletionScheduledFor: data.deletionScheduledFor });
        setShowDeleteConfirm(false);
        setDeleteConfirmText('');
      } else {
        setDeleteError(data.error || 'Failed to schedule deletion');
      }
    } catch {
      setDeleteError('Failed to schedule deletion');
    } finally {
      setDeleting(false);
    }
  };

  const handleExportData = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const res = await apiFetch('/api/users/me/export');
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw httpError(res, data, 'Export failed');
      }
      const blob = await res.blob();
      downloadBlobObject(blob, `cellarion-data-export-${user?.username || 'user'}.json`);
    } catch (err) {
      setExportError(friendlyError(err, t));
    } finally {
      setExporting(false);
    }
  };

  // A cancel that did not go through must say so: the notice above keeps
  // counting down to the day the account is erased.
  const handleCancelDeletion = async () => {
    setCancelling(true);
    setCancelDeletionError(null);
    try {
      const res = await apiFetch('/api/users/me/cancel-deletion', { method: 'POST' });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw httpError(res, data, t('settings.danger.cancelFailed'));
      }
      setUser({ ...user, deletionScheduledFor: null, deletionRequestedAt: null });
    } catch (err) {
      setCancelDeletionError(friendlyError(err, t));
    } finally {
      setCancelling(false);
    }
  };

  const planKey = user?.plan || 'free';
  const planExpiresAt = user?.planExpiresAt || null;
  const planLabel = planName(planKey, t);
  const planExpired = planExpiresAt && Date.now() > new Date(planExpiresAt).getTime();

  function formatExpiry(expiresAt) {
    if (!expiresAt) return t('settings.plan.noExpiry');
    if (Date.now() > new Date(expiresAt).getTime()) return t('plans.expired');
    return formatDate(expiresAt, {
      year: 'numeric', month: 'long', day: 'numeric'
    });
  }

  return (
    <div className="settings-page">
      <div className="page-header">
        <h1>{t('settings.title')}</h1>
      </div>

      {/* Grouped and collapsible (components/SettingsGroup): a few calm blocks
          instead of one long page — especially with API tokens and MCP. */}
      <SettingsGroup
        id="account"
        title={t('settings.groups.account.title')}
        summary={t('settings.groups.account.summary')}
        defaultOpen
      >
      {/* ── Profile card ── */}
      <div className="card settings-card">
        <h2 className="settings-section-title">{t('settings.profile.title', 'Profile')}</h2>
        <form onSubmit={handleProfileSave}>
          <div className="form-group">
            <label>{t('settings.signedInAs', 'Signed in as')}</label>
            <div className="settings-email-display">{user?.email || '—'}</div>
          </div>
          <div className="form-group">
            <label htmlFor="display-name-input">{t('settings.profile.displayName', 'Display Name')}</label>
            <p className="settings-hint">
              {t('settings.profile.displayNameHint', 'How your name appears to other users. Leave blank to use your username.')}
            </p>
            <input
              id="display-name-input"
              type="text"
              className="input"
              value={displayName}
              onChange={e => setDisplayName(e.target.value)}
              placeholder={user?.username || t('settings.profile.displayName', 'Display Name')}
              maxLength={50}
            />
          </div>
          <div className="form-group">
            <label htmlFor="bio-input">{t('settings.profile.bio', 'Bio')}</label>
            <p className="settings-hint">
              {t('settings.profile.bioHint', 'A short description visible on your public profile.')}
            </p>
            <textarea
              id="bio-input"
              className="input"
              value={bio}
              onChange={e => setBio(e.target.value)}
              placeholder={t('settings.profile.bioPlaceholder', 'Tell others about your wine journey...')}
              maxLength={500}
              rows={3}
            />
          </div>

          <div className="form-group">
            <label htmlFor="visibility-select">{t('settings.profile.visibility', 'Profile Visibility')}</label>
            <p className="settings-hint">
              {t('settings.profile.visibilityHint', 'Public profiles appear in search results and the Discover feed. Private profiles are hidden from other users.')}
            </p>
            <select
              id="visibility-select"
              className="input settings-select"
              value={profileVisibility}
              onChange={e => setProfileVisibility(e.target.value)}
            >
              <option value="public">{t('settings.profile.public', 'Public')}</option>
              <option value="private">{t('settings.profile.private', 'Private')}</option>
            </select>
          </div>

          {profileError && <div className="alert alert-error">{profileError}</div>}

          <div className="settings-actions">
            <button type="submit" className="btn btn-primary" disabled={profileSaving}>
              {profileSaving ? t('settings.savingBtn') : t('settings.saveBtn')}
            </button>
            {profileSaved && <span className="settings-saved">{t('settings.savedMsg')}</span>}
          </div>
        </form>
      </div>

      {/* ── Set-password card: SSO-only accounts (no password) get the email
             set-password flow instead of a change form they can't fill. An
             account that cannot be given one (canSetPassword false) is told
             so by SetPasswordNotice, under a title that offers nothing ── */}
      {!user?.isDemo && user?.hasPassword === false && (
      <div className="card settings-card">
        <h2 className="settings-section-title">
          {user?.canSetPassword === false
            ? t('admin.staffAccount.passwordTitle')
            : t('settings.setPassword.title', 'Set a password')}
        </h2>
        <SetPasswordNotice text={t('settings.setPassword.hint',
          'You sign in with Google. Setting a password also lets you log in with email + password, and unlocks actions that ask for a password as extra confirmation (API tokens, climate devices).')} />
      </div>
      )}

      {/* ── Change password card (hidden for demo accounts — no credential changes) ── */}
      {!user?.isDemo && user?.hasPassword !== false && (
      <div className="card settings-card">
        <h2 className="settings-section-title">{t('settings.changePassword.title')}</h2>
        <p className="settings-hint">{t('settings.changePassword.hint')}</p>
        <form onSubmit={handleChangePassword}>
          {/* Hidden username field so password managers associate the new
              credentials with the right account */}
          <input
            type="text"
            autoComplete="username"
            value={user?.username || ''}
            readOnly
            hidden
          />
          <div className="form-group">
            <label htmlFor="current-password-input">{t('settings.changePassword.currentLabel')}</label>
            <input
              id="current-password-input"
              type="password"
              className="input"
              autoComplete="current-password"
              value={currentPassword}
              onChange={e => setCurrentPassword(e.target.value)}
              required
            />
          </div>
          <div className="form-group">
            <label htmlFor="new-password-input">{t('settings.changePassword.newLabel')}</label>
            <input
              id="new-password-input"
              type="password"
              className="input"
              autoComplete="new-password"
              value={newPassword}
              onChange={e => setNewPassword(e.target.value)}
              required
            />
          </div>
          <div className="form-group">
            <label htmlFor="confirm-password-input">{t('settings.changePassword.confirmLabel')}</label>
            <input
              id="confirm-password-input"
              type="password"
              className="input"
              autoComplete="new-password"
              value={confirmNewPassword}
              onChange={e => setConfirmNewPassword(e.target.value)}
              required
            />
          </div>

          {passwordError && <div className="alert alert-error">{passwordError}</div>}

          <div className="settings-actions">
            <button type="submit" className="btn btn-primary" disabled={passwordSaving}>
              {passwordSaving ? t('settings.changePassword.submittingBtn') : t('settings.changePassword.submitBtn')}
            </button>
            {passwordSaved && <span className="settings-saved">{t('settings.changePassword.successMsg')}</span>}
          </div>
        </form>
      </div>
      )}

      {/* ── Your Supporter Tier card ── */}
      <div className="card settings-card settings-plan-card">
        <h2 className="settings-section-title">{t('settings.plan.title')}</h2>
        <div className="settings-plan-row">
          <span className={`badge settings-plan-badge settings-plan-badge--${planKey}`}>{planLabel}</span>
          <span className="settings-plan-desc">{planDescription(planKey, t)}</span>
        </div>
        <p className="settings-hint">
          {planExpired
            ? <span className="settings-plan-expired">{t('supporter.expired')}</span>
            : <>{t('settings.plan.expires')} <strong>{formatExpiry(planExpiresAt)}</strong></>
          }
        </p>
        <Link to="/supporter" className="btn btn-secondary settings-plan-link">
          {t('settings.plan.comparePlans')}
        </Link>
      </div>

      </SettingsGroup>

      <SettingsGroup
        id="preferences"
        title={t('settings.groups.preferences.title')}
        summary={t('settings.groups.preferences.summary')}
      >
      {/* ── Notifications card ── */}
      <div className="card settings-card">
        <h2 className="settings-section-title">{t('settings.notifications.title')}</h2>
        <p className="settings-hint settings-notif-intro">
          {t('settings.notifications.intro')}
        </p>

        {/* Per-category × per-channel grid. In-app notifications (the bell)
            are always on; this grid only governs outbound channels. */}
        <table className="settings-notif-grid">
          <thead>
            <tr>
              <th scope="col">{t('settings.notifications.category')}</th>
              <th scope="col">{t('settings.notifications.email')}</th>
              <th scope="col">{t('settings.notifications.push')}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <label className="settings-toggle-row">
                  <input
                    type="checkbox"
                    checked={drinkWindowEnabled}
                    onChange={e => setDrinkWindowEnabled(e.target.checked)}
                  />
                  <span>{t('settings.notifications.drinkWindow')}</span>
                </label>
              </td>
              <td>
                <input type="checkbox" aria-label={`${t('settings.notifications.drinkWindow')} — ${t('settings.notifications.email')}`}
                  checked={drinkWindowEmail} onChange={e => setDrinkWindowEmail(e.target.checked)} />
              </td>
              <td>
                <input type="checkbox" aria-label={`${t('settings.notifications.drinkWindow')} — ${t('settings.notifications.push')}`}
                  checked={drinkWindowPush}
                  onChange={e => setDrinkWindowPush(e.target.checked)}
                  disabled={!pushSupported || pushDenied} />
              </td>
            </tr>
            <tr>
              <td>{t('settings.notifications.communityReply')}</td>
              <td>
                <input type="checkbox" aria-label={`${t('settings.notifications.communityReply')} — ${t('settings.notifications.email')}`}
                  checked={communityReplyEmail} onChange={e => setCommunityReplyEmail(e.target.checked)} />
              </td>
              <td>
                <input type="checkbox" aria-label={`${t('settings.notifications.communityReply')} — ${t('settings.notifications.push')}`}
                  checked={communityReplyPush}
                  onChange={e => setCommunityReplyPush(e.target.checked)}
                  disabled={!pushSupported || pushDenied} />
              </td>
            </tr>
            <tr>
              <td>{t('settings.notifications.communityMention')}</td>
              <td>
                <input type="checkbox" aria-label={`${t('settings.notifications.communityMention')} — ${t('settings.notifications.email')}`}
                  checked={communityMentionEmail} onChange={e => setCommunityMentionEmail(e.target.checked)} />
              </td>
              <td>
                <input type="checkbox" aria-label={`${t('settings.notifications.communityMention')} — ${t('settings.notifications.push')}`}
                  checked={communityMentionPush}
                  onChange={e => setCommunityMentionPush(e.target.checked)}
                  disabled={!pushSupported || pushDenied} />
              </td>
            </tr>
            <tr>
              <td>{t('settings.notifications.communityFollow')}</td>
              <td className="settings-notif-grid__na">—</td>
              <td>
                <input type="checkbox" aria-label={`${t('settings.notifications.communityFollow')} — ${t('settings.notifications.push')}`}
                  checked={communityFollowPush}
                  onChange={e => setCommunityFollowPush(e.target.checked)}
                  disabled={!pushSupported || pushDenied} />
              </td>
            </tr>
            <tr>
              <td>{t('settings.notifications.supportReply')}</td>
              <td>
                <input type="checkbox" aria-label={`${t('settings.notifications.supportReply')} — ${t('settings.notifications.email')}`}
                  checked={supportReplyEmail} onChange={e => setSupportReplyEmail(e.target.checked)} />
              </td>
              <td className="settings-notif-grid__na">—</td>
            </tr>
            <tr>
              <td>{t('settings.notifications.ownerInquiry')}</td>
              <td>
                <input type="checkbox" aria-label={`${t('settings.notifications.ownerInquiry')} — ${t('settings.notifications.email')}`}
                  checked={ownerInquiryEmail} onChange={e => setOwnerInquiryEmail(e.target.checked)} />
              </td>
              <td className="settings-notif-grid__na">—</td>
            </tr>
          </tbody>
        </table>

        <p className="settings-hint settings-notif-push-hint">
          {!pushSupported
            ? t('settings.notifications.pushUnsupported')
            : pushDenied
              ? t('settings.notifications.pushBlocked')
              : !vapidKey
                ? t('settings.notifications.pushNotConfigured')
                : t('settings.notifications.pushHint')}
        </p>

        {/* ── Per-device push management ── */}
        {pushSupported && vapidKey && !pushDenied && (
          <div className="settings-push-devices">
            <div className="settings-push-device-row">
              <span className={`settings-push-device-status ${deviceStatus.thisDeviceRegistered ? 'settings-push-device-status--active' : ''}`}>
                {deviceStatus.thisDeviceRegistered ? t('settings.push.deviceRegistered', 'This device is registered') : t('settings.push.deviceNotRegistered', 'This device is not registered')}
              </span>
              {deviceStatus.thisDeviceRegistered ? (
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={handleRemoveDevice}
                  disabled={deviceLoading}
                >
                  {deviceLoading ? t('settings.push.removing', 'Removing...') : t('settings.push.removeDevice', 'Remove this device')}
                </button>
              ) : (
                <button
                  className="btn btn-primary btn-sm"
                  onClick={handleRegisterDevice}
                  disabled={deviceLoading}
                >
                  {deviceLoading ? t('settings.push.registering', 'Registering...') : t('settings.push.registerDevice', 'Register this device')}
                </button>
              )}
            </div>
            {deviceStatus.totalDevices > 0 && (
              <p className="settings-hint" style={{ marginTop: '0.25rem' }}>
                {t('settings.push.devicesRegistered', { count: deviceStatus.totalDevices, defaultValue: '{{count}} devices registered for push notifications.' })}
              </p>
            )}
            {deviceStatus.thisDeviceRegistered && (
              <div className="settings-push-test-row">
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={handleTestPush}
                  disabled={testSending}
                >
                  {testSending ? t('settings.push.sending', 'Sending...') : t('settings.push.sendTest', 'Send test notification')}
                </button>
                {testResult && (
                  <span className={testResult.success ? 'settings-saved' : 'settings-push-test-error'}>
                    {testResult.success ? t('settings.push.testSent', 'Test sent!') : testResult.error}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {notifError && <div className="alert alert-error">{notifError}</div>}

        <div className="settings-actions">
          <button className="btn btn-primary" onClick={handleNotifSave} disabled={notifSaving}>
            {notifSaving ? t('settings.savingBtn') : t('settings.saveBtn')}
          </button>
          {notifSaved && <span className="settings-saved">{t('settings.savedMsg')}</span>}
        </div>
      </div>

      <div className="card settings-card">
        <h2 className="settings-section-title">{t('settings.displayPreferences')}</h2>

        <form onSubmit={handleSave}>
          <div className="form-group">
            <label htmlFor="currency-select">{t('settings.defaultCurrency')}</label>
            <p className="settings-hint">
              {t('settings.currencyHint')}
            </p>
            <select
              id="currency-select"
              translate="no"
              className="input settings-select"
              value={currency}
              onChange={e => setCurrency(e.target.value)}
            >
              {CURRENCIES.map(c => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label htmlFor="temperature-unit-select">{t('settings.temperatureUnit', 'Temperature')}</label>
            <p className="settings-hint">
              {t('settings.temperatureUnitHint', 'How temperatures are shown: the serving advice on a bottle and your cellar\'s climate readings.')}
            </p>
            <select
              id="temperature-unit-select"
              className="input settings-select"
              value={temperatureUnit}
              onChange={e => setTemperatureUnit(e.target.value)}
            >
              <option value="C">{t('settings.temperatureUnitC', 'Celsius (°C)')}</option>
              <option value="F">{t('settings.temperatureUnitF', 'Fahrenheit (°F)')}</option>
            </select>
          </div>

          <div className="form-group">
            <label htmlFor="theme-select">{t('settings.theme')}</label>
            <p className="settings-hint">
              {t('settings.themeHint')}
            </p>
            <select
              id="theme-select"
              className="input settings-select"
              value={theme}
              onChange={e => setThemeChoice(e.target.value)}
            >
              <option value="light">{t('settings.themeLight')}</option>
              <option value="dark">{t('settings.themeDark')}</option>
              <option value="system">{t('settings.themeSystem')}</option>
            </select>
          </div>

          <div className="form-group">
            <label htmlFor="language-select">{t('settings.language')}</label>
            <p className="settings-hint">
              {t('settings.languageHint')}
            </p>
            <LanguagePicker value={language} onChange={setLanguage} />
          </div>

          {/* The texts are written in English, so there is nothing to choose there. */}
          {language !== 'en' && (
            <div className="form-group">
              <label htmlFor="wine-texts-select">{t('settings.wineTexts', 'Texts about wines')}</label>
              <p className="settings-hint">
                {t('settings.wineTextsHint', 'Tasting notes and notes on drink windows are written in English. Some have been translated with AI. You can always switch on the page.')}
              </p>
              <select
                id="wine-texts-select"
                className="input settings-select"
                value={wineTexts}
                onChange={e => setWineTexts(e.target.value)}
              >
                <option value="translated">{t('settings.wineTextsTranslated', 'In my language, where translated')}</option>
                <option value="original">{t('settings.wineTextsOriginal', 'In the original English')}</option>
              </select>
            </div>
          )}

          <div className="form-group">
            <label htmlFor="rating-scale-select">{t('settings.defaultRatingScale', 'Default Rating Scale')}</label>
            <p className="settings-hint">
              {t('settings.ratingScaleHint', 'Choose which rating scale to use by default when adding ratings. You can always override per bottle.')}
            </p>
            <select
              id="rating-scale-select"
              className="input settings-select"
              value={ratingScale}
              onChange={e => setRatingScale(e.target.value)}
            >
              {VALID_SCALES.map(s => (
                <option key={s} value={s}>
                  {scaleLabel(s, t)} ({SCALE_META[s].min}–{SCALE_META[s].max}{SCALE_META[s].suffix})
                </option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label htmlFor="rack-nav-select">{t('settings.rackNavigation', 'Rack Navigation')}</label>
            <p className="settings-hint">
              {t('settings.rackNavigationHint', 'Choose where rack links take you. Auto uses 3D room on large screens and flat rack view on mobile.')}
            </p>
            <select
              id="rack-nav-select"
              className="input settings-select"
              value={rackNavigation}
              onChange={e => setRackNavigation(e.target.value)}
            >
              <option value="auto">{t('settings.rackNavAuto', 'Auto (desktop: 3D room, mobile: rack)')}</option>
              <option value="room">{t('settings.rackNavRoom', 'Always 3D room')}</option>
              <option value="rack">{t('settings.rackNavRack', 'Always flat rack')}</option>
            </select>
          </div>

          <div className="form-group">
            <label htmlFor="card-image-select">{t('settings.cardImage')}</label>
            <p className="settings-hint">{t('settings.cardImageHint')}</p>
            <select
              id="card-image-select"
              className="input settings-select"
              value={cardImage}
              onChange={e => setCardImage(e.target.value)}
            >
              <option value="bottle">{t('settings.cardImageBottle')}</option>
              <option value="label">{t('settings.cardImageLabel')}</option>
            </select>
          </div>

          <div className="form-group">
            <label htmlFor="restock-scope-select">{t('settings.restockScope', 'Restock Alert Scope')}</label>
            <p className="settings-hint">
              {t('settings.restockScopeHint', 'When checking if you have similar wines after consuming a bottle, should we check all your cellars or only the one the bottle came from?')}
            </p>
            <select
              id="restock-scope-select"
              className="input settings-select"
              value={restockScope}
              onChange={e => setRestockScope(e.target.value)}
            >
              <option value="all">{t('settings.restockScopeAll', 'All cellars (default)')}</option>
              <option value="cellar">{t('settings.restockScopeCellar', 'Same cellar only')}</option>
            </select>
          </div>

          <div className="form-group">
            <label className="settings-toggle-row">
              <input
                type="checkbox"
                checked={journalPromptEnabled}
                onChange={e => {
                  setJournalPromptEnabled(e.target.checked);
                  setJournalPromptOptOut(!e.target.checked);
                }}
              />
              <span>{t('settings.journalPrompt', 'Ask to add a journal entry after drinking a bottle')}</span>
            </label>
            <p className="settings-hint">
              {t('settings.journalPromptHint', 'When you mark a bottle as drunk, Cellarion offers to capture the moment in your wine journal. Applies immediately and is stored on this device, so choosing "Don\'t ask again" in the prompt can be undone here.')}
            </p>
          </div>

          {error && <div className="alert alert-error">{error}</div>}

          <div className="settings-actions">
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? t('settings.savingBtn') : t('settings.saveBtn')}
            </button>
            {saved && <span className="settings-saved">{t('settings.savedMsg')}</span>}
          </div>
        </form>
      </div>

      {/* ── Offline mode ── */}
      <OfflineSettings />

      </SettingsGroup>

      {/* ── Early access: one switch for every feature in beta, the list of
          them, and the way to send feedback (backend config/featureFlags) ── */}
      <SettingsGroup
        id="early-access"
        title={t('settings.groups.earlyAccess.title', 'Early access')}
        summary={t('settings.groups.earlyAccess.summary', 'Try new features before everyone else, and tell us what you think')}
      >
        <EarlyAccessSettings />
      </SettingsGroup>

      {/* ── AI & connections (none of it for demo — tokens are blocked there) ── */}
      {!user?.isDemo && (
      <SettingsGroup
        id="connections"
        title={t('settings.groups.connections.title')}
        summary={t('settings.groups.connections.summary')}
      >
        {/* Tokens first: Connect your AI tells you to create one "above" */}
        <ApiTokensSection />
        <AiConnectSection />
        {/* The add-ons this member has connected (hides itself when there are none) */}
        <ConnectedAddOnsSection />
        {/* Recent AI activity (self-hides when the ledger is empty) */}
        <McpActivitySection />
        {/* Registry Bridge: on cellarion.app the card issues keys to self-hosters;
            on a self-hosted install it shows this server's own connection */}
        {isHostedOrigin(window.location.origin) ? <SelfHostedBridgeSection /> : <RegistryConnectionSection />}
        {/* App keys for the Registry API are issued by cellarion.app, like bridge keys */}
        {isHostedOrigin(window.location.origin) && <RegistryAppKeysSection />}
        {/* Shows itself only while the feature is on */}
        <BuildAddOnLink />
        <ClimateDevicesSection />
        <LightControllersSection />
      </SettingsGroup>
      )}

      <SettingsGroup
        id="data"
        title={t('settings.groups.data.title')}
        summary={t('settings.groups.data.summary')}
      >
      {/* ── Your Data (GDPR) ── */}
      <div className="card settings-card">
        <h2 className="settings-section-title">{t('settings.data.title', 'Your Data')}</h2>
        <p className="settings-hint">
          {t('settings.data.intro', 'Download a complete copy of all your personal data stored in Cellarion, including your profile, bottles, cellars, reviews, and activity log.')}
        </p>
        <button
          className="btn btn-secondary"
          onClick={handleExportData}
          disabled={exporting}
        >
          {exporting ? t('settings.data.exporting', 'Exporting...') : t('settings.data.exportBtn', 'Export my data')}
        </button>
        {exportError && <div className="alert alert-error" style={{ marginTop: '0.75rem' }}>{exportError}</div>}
        <p className="settings-hint" style={{ marginTop: '1rem' }}>
          <Trans i18nKey="settings.data.privacyLink" components={{ a: <a href="/privacy" /> }}>
            Read our <a href="/privacy">Privacy Policy</a> to learn how your data is processed and what rights you have.
          </Trans>
        </p>
      </div>

      {/* ── Portability (hidden for demo — cellar import is blocked, export is moot) ── */}
      {!user?.isDemo && (
      <div className="card settings-card">
        <h2 className="settings-section-title">{t('settings.portability.title', 'Take your cellars with you')}</h2>
        <p className="settings-hint">
          {t('settings.portability.intro', 'Export one cellar or all of them — bottles, rack placements, 3D room layout, reviews, maturity data and the images you uploaded yourself — in a format you can import into any Cellarion instance. Your data is yours; we never lock it in.')}
        </p>

        <div className="settings-actions" style={{ marginTop: '1rem' }}>
          <Link to="/export-cellar" className="btn btn-secondary">{t('settings.portability.exportBtn', 'Export your cellars →')}</Link>
        </div>

        <p className="settings-hint" style={{ marginTop: '1rem' }}>
          <Trans i18nKey="settings.portability.importLink" components={{ a: <Link to="/import-cellar" /> }}>
            Moving in from another Cellarion instance? <Link to="/import-cellar">Import a cellar export</Link> to recreate your cellars, bottles and images here.
          </Trans>
        </p>
      </div>
      )}

      </SettingsGroup>

      {!user?.isDemo && (
      <SettingsGroup
        id="danger"
        title={t('settings.groups.danger.title')}
        summary={t('settings.groups.danger.summary')}
        danger
        forceOpen={!!isDeletionScheduled}
      >
      {/* ── Danger zone (hidden for demo — account deletion is blocked) ── */}
      {!user?.isDemo && (
      <div className="card settings-card settings-danger-card">
        <h2 className="settings-section-title settings-danger-title">{t('settings.danger.title', 'Danger zone')}</h2>
        {isDeletionScheduled ? (
          <div>
            <div className="alert alert-error" style={{ marginBottom: '1rem' }}>
              <Trans
                i18nKey="settings.danger.scheduledFor"
                components={{ strong: <strong /> }}
                values={{ date: formatDate(user.deletionScheduledFor, { year: 'numeric', month: 'long', day: 'numeric' }) }}
              >
                Account deletion is scheduled for <strong>{'{{date}}'}</strong>. All your data will be permanently removed after this date.
              </Trans>
            </div>
            <button
              className="btn btn-secondary"
              onClick={handleCancelDeletion}
              disabled={cancelling}
            >
              {cancelling ? t('settings.danger.cancelling', 'Cancelling...') : t('settings.danger.cancelDeletion', 'Cancel deletion')}
            </button>
            {cancelDeletionError && <div className="alert alert-error" role="alert" style={{ marginTop: '0.75rem' }}>{cancelDeletionError}</div>}
          </div>
        ) : (
          <>
            <p className="settings-hint">
              {t('settings.danger.intro', 'Permanently delete your account and all associated data — cellars, bottles, reviews, and settings. After requesting deletion, you have 7 days to change your mind before the deletion is permanent.')}
            </p>
            {!showDeleteConfirm ? (
              <button className="btn btn-danger" onClick={() => setShowDeleteConfirm(true)}>
                {t('settings.danger.deleteBtn', 'Delete my account')}
              </button>
            ) : (
              <div className="settings-delete-confirm">
                <p>
                  <Trans i18nKey="settings.danger.typeToConfirm" components={{ strong: <strong /> }}>
                    Type <strong>DELETE</strong> to confirm:
                  </Trans>
                </p>
                <input
                  type="text"
                  className="input"
                  value={deleteConfirmText}
                  onChange={e => setDeleteConfirmText(e.target.value)}
                  placeholder={deleteWord}
                  autoFocus
                />
                {deleteError && <div className="alert alert-error">{deleteError}</div>}
                <div className="settings-actions">
                  <button
                    className="btn btn-danger"
                    onClick={handleDeleteAccount}
                    disabled={!deleteConfirmed || deleting}
                  >
                    {deleting ? t('settings.danger.scheduling', 'Scheduling...') : t('settings.danger.scheduleBtn', 'Schedule account deletion')}
                  </button>
                  <button className="btn btn-secondary" onClick={() => { setShowDeleteConfirm(false); setDeleteConfirmText(''); }}>
                    {t('common.cancel')}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
      )}

      </SettingsGroup>
      )}

      {appVersion && (
        <p className="settings-version">
          Cellarion{' '}
          <a
            href={`https://github.com/jagduvi1/Cellarion/releases/tag/v${appVersion}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            v{appVersion}
          </a>
        </p>
      )}
    </div>
  );
}

export default Settings;
