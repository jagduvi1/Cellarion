import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import Modal from './Modal';
import { useAuth } from '../contexts/AuthContext';
import { changesSince } from '../config/policyChanges';
import useSignOut from '../hooks/useSignOut';

/**
 * Shown when the signed-in user accepted an older privacy-policy version than the
 * current one (User.requiresPolicyReconsent === true, derived server-side). It
 * surfaces the updated terms, with what has changed since the version the member
 * accepted (config/policyChanges), and asks the user to review and acknowledge the
 * update — a transparency prompt, not consent to any optional feature. An account
 * that never accepted one (made through a sign-in provider, which skips the
 * registration form) is new: it gets a welcome and the consent sentence of that
 * form instead of news about an update it knows nothing of. It is
 * intentionally non-dismissible (no close button, backdrop is a no-op, focus is
 * trapped) so the update isn't ignored; acknowledging clears the flag (the
 * refreshed user unmounts this modal). Logging out also removes it.
 *
 * Rendered globally from AppRoutes. Suppressed on /privacy so the user can read
 * the full policy the modal links to without it being covered.
 */
export default function ReconsentModal() {
  const { t } = useTranslation();
  const { user, acceptPolicy } = useAuth();
  const signOut = useSignOut();
  const location = useLocation();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  if (!user || !user.requiresPolicyReconsent) return null;
  // Let the user actually read the policy the modal links to.
  if (location.pathname === '/privacy') return null;

  const handleAccept = async () => {
    setSubmitting(true);
    setError('');
    const res = await acceptPolicy();
    if (!res.success) {
      setError(res.error || t('auth.genericError'));
      setSubmitting(false);
    }
    // On success the user refreshes with requiresPolicyReconsent === false and
    // this component unmounts — no further state changes needed.
  };

  const { accepted, version } = user.gdprConsent?.privacyPolicy || {};
  const isNew = !accepted;
  const news = isNew ? null : changesSince(t, version);

  return (
    <Modal title={isNew ? t('reconsent.welcomeTitle', 'Welcome to Cellarion') : t('reconsent.title')} onClose={() => {}} trapFocus>
      {isNew ? (
        <>
          <p>
            <Trans i18nKey="auth.consent">
              I agree to the <a href="/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</a> and consent to the processing of my personal data as described therein.
            </Trans>
          </p>
          <p className="form-hint">{t('auth.drinkWindowEmailNotice')}</p>
        </>
      ) : (
        <>
          <p>
            {t('reconsent.body')}
          </p>
          {/* Above the list: it takes the focus, and a long list would open at its end. */}
          <p>
            {t('reconsent.readPolicy')}{' '}
            <Link to="/privacy" target="_blank" rel="noopener noreferrer">{t('reconsent.policyLink')}</Link>.
          </p>
          {news.items.length > 0 && (
            <>
              <h3 className="reconsent-news-title">{t('reconsent.whatChanged', 'What has changed since you last accepted it')}</h3>
              <ul className="reconsent-news">{news.items.map((item) => <li key={item}>{item}</li>)}</ul>
              {news.hasOlder && <p className="form-hint">{t('reconsent.olderChanges', 'You accepted an older version than this list goes back to, so there are earlier changes too.')}</p>}
            </>
          )}
        </>
      )}
      {error && <p className="error-message" role="alert">{error}</p>}
      <div className="modal-actions">
        <button type="button" className="btn btn-secondary" onClick={() => signOut()} disabled={submitting}>
          {t('reconsent.logout')}
        </button>
        <button type="button" className="btn btn-primary" onClick={handleAccept} disabled={submitting}>
          {submitting ? t('common.saving') : isNew ? t('reconsent.agree', 'I agree') : t('reconsent.acknowledge')}
        </button>
      </div>
    </Modal>
  );
}
