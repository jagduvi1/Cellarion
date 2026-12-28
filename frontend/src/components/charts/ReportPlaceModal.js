import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { submitSupportTicket } from '../../api/support';
import { useAuth } from '../../contexts/AuthContext';
import useTaxonomyNames from '../../hooks/useTaxonomyNames';
import { messageForResponse, friendlyError } from '../../utils/friendlyError';
import { taxonomyName } from '../../utils/taxonomyName';
import Modal from '../Modal';

const MAX = 4000;
const OTHER = 'other';

/**
 * Something is wrong on the map by region (RegionMap): a dot in the wrong place, a region
 * that is missing, or a wine that is not from there. It goes to the people who run this
 * server as a support ticket that names the region and where its dot is, so the answer
 * comes back like any other. They read English, so what the app adds is in English, with the
 * registry's own name of the region. `about` is the id of the region the reader had chosen.
 */
export default function ReportPlaceModal({ regionMap, about, onClose }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const names = useTaxonomyNames();
  const id = useId();
  const [regionId, setRegionId] = useState(about || OTHER);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [isSent, setIsSent] = useState(false);
  const regions = [...regionMap.places, ...(regionMap.unplaced || [])];

  const submit = async (e) => {
    e.preventDefault();
    const region = regions.find((one) => one.id === regionId);
    const where = region && (region.lat === undefined ? 'not on the map' : `on the map at ${region.lat}, ${region.lng}`);
    const name = region && [region.name, region.country].filter(Boolean).join(', ');
    setSending(true);
    setError(null);
    try {
      const res = await submitSupportTicket(apiFetch, {
        category: 'bug',
        subject: region ? `Map: ${name}` : 'Map of the regions',
        message: region ? `${text.trim()}\n\n[${name}: ${where}. Region ${region.id}]` : text.trim(),
      });
      if (res.ok) setIsSent(true);
      else setError(messageForResponse(res, await res.json().catch(() => null), undefined, t));
    } catch (err) {
      setError(friendlyError(err, t));
    } finally {
      setSending(false);
    }
  };

  if (isSent) {
    return (
      <Modal title={t('earlyAccess.feedbackSentTitle', 'Thank you')} onClose={onClose} showClose trapFocus>
        <p>{t('earlyAccess.feedbackSent', 'Your feedback is with the Cellarion team. The answer comes like a support reply: in the app under Support, and by email unless you turned those off.')}</p>
        <div className="modal-actions">
          <Link to="/support" className="btn btn-secondary" onClick={onClose}>{t('earlyAccess.openSupport', 'Open Support')}</Link>
          <button type="button" className="btn btn-primary" onClick={onClose}>{t('common.close', 'Close')}</button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={t('statistics.regionMap.report', 'Something wrong on the map?')} onClose={sending ? undefined : onClose} showClose={!sending} trapFocus>
      <form onSubmit={submit}>
        <div className="form-group">
          <label htmlFor={`${id}-region`}>{t('statistics.regionMap.reportRegion', 'Which region is it about?')}</label>
          <select id={`${id}-region`} className="input" value={regionId} onChange={(e) => setRegionId(e.target.value)} disabled={sending}>
            {regions.map((region) => (
              <option key={region.id} value={region.id}>{[taxonomyName({ _id: region.id, name: region.name }, names), taxonomyName(region.country, names)].filter(Boolean).join(', ')}</option>
            ))}
            <option value={OTHER}>{t('statistics.regionMap.reportOther', 'Another one, or none of them')}</option>
          </select>
        </div>
        <div className="form-group">
          <label htmlFor={`${id}-text`}>{t('statistics.regionMap.reportText', 'What is wrong? If you know the right place, name a town near it.')}</label>
          <textarea id={`${id}-text`} className="input" rows={4} maxLength={MAX} value={text} onChange={(e) => setText(e.target.value)} disabled={sending} />
        </div>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={sending}>{t('common.cancel', 'Cancel')}</button>
          <button type="submit" className="btn btn-primary" disabled={sending || !text.trim()}>{t('statistics.regionMap.reportSend', 'Send')}</button>
        </div>
      </form>
    </Modal>
  );
}
