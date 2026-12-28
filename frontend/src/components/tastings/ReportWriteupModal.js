import { useState } from 'react';
import PropTypes from 'prop-types';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { useAuth } from '../../contexts/AuthContext';
import { reportTastingWriteup } from '../../api/tastings';
import { friendlyError, messageForResponse } from '../../utils/friendlyError';

// The forum's reasons, without the one about a forum's subject.
const REASONS = [['spam', 'Spam'], ['harassment', 'Harassment'], ['inappropriate', 'Inappropriate'], ['other', 'Other']];
const DETAILS_MAX = 1000;

/**
 * Report a published write-up to the moderators, with the words of the forum's
 * own form. Nobody has to sign in for it: a page may be about somebody who has no
 * account. The form is the same for a member, whose report has their account.
 * Not every report is kept (backend services/tastingWriteupReports), and the
 * answer does not say so. The thanks therefore name another way to reach us, for
 * everybody: the policy has the address.
 */
export default function ReportWriteupModal({ token, onClose }) {
  const { t } = useTranslation();
  const { user, apiFetch } = useAuth();
  const [reason, setReason] = useState('');
  const [details, setDetails] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const title = t('discussions.report', 'Report');

  const submit = async (e) => {
    e.preventDefault();
    if (!reason || sending) return;
    setSending(true);
    setError('');
    try {
      const res = await reportTastingWriteup(user ? apiFetch : null, token, { reason, details: details.trim() || undefined });
      if (res.ok) setSent(true);
      else setError(messageForResponse(res, await res.json().catch(() => null), null, t));
    } catch (err) {
      setError(friendlyError(err, t));
    }
    setSending(false);
  };

  if (sent) {
    return (
      <Modal title={title} onClose={onClose}>
        <p role="status">{t('reportWine.sentBody', 'Thank you for your report. Our team will review it shortly.')}</p>
        <p className="help-text">
          {t('support.contactTitle', 'Contact Support')}: <Link to="/privacy#tastings">{t('tastings.join.privacyLink', 'Privacy Policy')}</Link>
        </p>
        <div className="modal-actions"><button type="button" className="btn btn-primary" onClick={onClose}>{t('common.close', 'Close')}</button></div>
      </Modal>
    );
  }
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit}>
        <label className="tasting-field">
          <span>{t('discussions.reason', 'Reason')}</span>
          <select className="input" value={reason} onChange={(e) => setReason(e.target.value)} required>
            <option value="">{t('discussions.selectReason', 'Select a reason...')}</option>
            {REASONS.map(([value, english]) => <option key={value} value={value}>{t(`discussions.${value}`, english)}</option>)}
          </select>
        </label>
        <label className="tasting-field">
          <span>{t('discussions.detailsOptional', 'Details (optional)')}</span>
          <textarea
            className="input"
            rows={3}
            maxLength={DETAILS_MAX}
            value={details}
            placeholder={t('discussions.detailsPlaceholder', 'Provide additional context...')}
            onChange={(e) => setDetails(e.target.value)}
          />
        </label>
        {error && <p className="alert alert-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>{t('common.cancel', 'Cancel')}</button>
          <button type="submit" className="btn btn-primary" disabled={!reason || sending}>
            {sending ? t('discussions.submitting', 'Submitting...') : t('discussions.submitReport', 'Submit Report')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
ReportWriteupModal.propTypes = { token: PropTypes.string.isRequired, onClose: PropTypes.func.isRequired };
