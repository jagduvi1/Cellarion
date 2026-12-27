import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { adminCheckAddOn, adminRefuseAddOn } from '../api/admin';
import { friendlyError, messageForResponse } from '../utils/friendlyError';
import AddOnPageView, { previewOf } from './AddOnPageView';
import Modal from './Modal';

const REASON = { min: 10, max: 300 };

/**
 * An admin reads the page of an add-on that waits, exactly as everybody would see it and
 * with its texts in every language, and says yes or no (backend services/addOnCheck). A yes is for the version that was read:
 * when the builder has changed something since, the server refuses it and `onDone` loads
 * the list again.
 */
export default function AddOnCheckDialog({ addOn, onDone, onClose }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const length = reason.trim().length;

  const answer = async (send) => {
    setBusy(true);
    setError(null);
    try {
      const res = await send();
      if (res.ok) {
        onDone();
        return;
      }
      setError(messageForResponse(res, await res.json().catch(() => null), undefined, t));
    } catch (err) {
      setError(friendlyError(err, t));
    }
    setBusy(false);
  };

  return (
    <Modal title={t('adminAddOns.checkTitle', 'Check this add-on')} wide trapFocus showClose={!busy} onClose={busy ? undefined : onClose}>
      <p>
        {addOn.page?.comingSoon
          ? t('adminAddOns.checkSoonText', 'It is not out yet, so there is nothing you have to try. Read the page, and look at the website and the privacy policy. With a yes everybody sees it as coming soon. It gets no mark, and it can have no more than 25 members until it is checked.')
          : t('adminAddOns.checkText', 'Try it first: connect it to your own account. Then read the page. With a yes everybody sees it, and the add-on can have as many members as want it.')}
      </p>
      <dl className="admin-bridge-sub">
        <dt>{t('settings.addOns.redirectLabel', 'Return addresses')}</dt>
        {addOn.redirectUris.map((address) => <dd key={address}><code>{address}</code></dd>)}
        <dt>{t('settings.addOns.emailLabel', 'Contact email')}</dt>
        <dd>{addOn.contactEmail}</dd>
        <dt>{t('adminAddOns.inTheList', 'In the list')}</dt>
        <dd>
          {addOn.page?.isFree
            ? t('adminAddOns.shownFree', 'Shown as "Free". Its builder says that it costs: {{cost}}', { replace: { cost: addOn.cost } })
            : t('adminAddOns.shownCost', 'Shown with what it costs: {{cost}}', { replace: { cost: addOn.cost } })}
        </dd>
      </dl>
      <hr />
      <AddOnPageView addOn={previewOf(addOn)} heading="h3" allTexts />
      <hr />
      <div className="form-group">
        <label htmlFor="add-on-check-reason">{t('adminAddOns.checkReason', 'For a no: the reason the builder reads')}</label>
        <textarea id="add-on-check-reason" className="admin-bridge-textarea" value={reason} maxLength={REASON.max} onChange={(e) => setReason(e.target.value)} />
        <div className="admin-bridge-counter">{length}/{REASON.max}</div>
      </div>
      {error && <div className="admin-bridge-error" role="alert">{error}</div>}
      <div className="modal-actions">
        <button type="button" className="btn btn-danger" disabled={busy || length < REASON.min} onClick={() => answer(() => adminRefuseAddOn(apiFetch, addOn.clientId, reason.trim()))}>
          {t('adminAddOns.checkNo', 'No, with this reason')}
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => answer(() => adminCheckAddOn(apiFetch, addOn.clientId, addOn.version))}>
          {t('adminAddOns.checkYes', 'Yes, show it to everybody')}
        </button>
      </div>
    </Modal>
  );
}
