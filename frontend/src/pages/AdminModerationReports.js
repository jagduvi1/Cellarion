import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import {
  getModerationReports,
  resolveReport,
  deleteDiscussion,
  deleteReply,
  banUser
} from '../api/discussions';
import { takeDownTastingWriteup } from '../api/tastings';
import ConfirmModal from '../components/ConfirmModal';
import { authorDisplayName } from '../utils/deletedUser';
import './AdminModerationReports.css';
import { formatDate } from '../utils/appLocale';
import { friendlyError, messageForResponse } from '../utils/friendlyError';

// Moderation queue for the reports on discussions, on replies and on the
// published write-ups of tastings.
//
// The UI for the moderation endpoints:
//   GET   /api/discussions/moderation/reports            — list reports by status
//   PATCH /api/discussions/moderation/reports/:reportId  — mark resolved / dismissed
//   POST  /api/discussions/moderation/ban                — ban the content author
// plus the mod-capable content deletes (DELETE discussion / reply), and
//   POST  /api/tastings/:id/writeup/takedown             — take a write-up's page down
//
// Accessible to moderators AND admins — mirrors the backend's
// requireModeratorOrAdmin (roles include 'moderator' or 'admin').

// Report reasons reuse the existing discussions.* report vocabulary.
const REASON_KEYS = {
  spam: 'discussions.spam',
  harassment: 'discussions.harassment',
  off_topic: 'discussions.offTopic',
  inappropriate: 'discussions.inappropriate',
  other: 'discussions.other'
};

// Backend GET only accepts these (invalid values fall back to 'pending'),
// so there is no "All" tab.
const STATUS_OPTIONS = ['pending', 'resolved', 'dismissed'];

// Must match BAN_DURATIONS in backend/src/routes/discussions.js
const BAN_DURATIONS = ['10m', '1h', '1d', '1w', 'permanent'];

const LIMIT = 20;

function AdminModerationReports() {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();

  const [reports, setReports] = useState([]);
  const [total, setTotal] = useState(0);
  const [statusFilter, setStatusFilter] = useState('pending');
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [selected, setSelected] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmTakeDown, setConfirmTakeDown] = useState(false);
  const [confirmBan, setConfirmBan] = useState(false);
  const [banDuration, setBanDuration] = useState('1d');

  /** Resolves to the reports now on the page (or on the one asked for), or to undefined where they could not be read. */
  const fetchReports = useCallback(async (at = page) => {
    setLoading(true);
    setLoadError(null);
    try {
      const params = new URLSearchParams({ page: at, limit: LIMIT, status: statusFilter });
      const res = await getModerationReports(apiFetch, params.toString());
      const data = await res.json();
      if (!res.ok) {
        setLoadError(data.error || t('moderationReports.failedLoad'));
        return;
      }
      setReports(data.reports || []);
      setTotal(data.total || 0);
      setPages(data.pages || 1);
      return data.reports || [];
    } catch {
      setLoadError(t('moderationReports.networkError'));
    } finally {
      setLoading(false);
    }
  }, [apiFetch, page, statusFilter, t]);

  useEffect(() => { fetchReports(); }, [fetchReports]);

  // With null: none is open, and what was said about the last one goes too.
  const openReport = (report) => {
    setSelected(report);
    setError(null);
    setSuccess(null);
    setConfirmDelete(false);
    setConfirmTakeDown(false);
    setConfirmBan(false);
  };

  // The reported content: the discussion itself, one of its replies, or the
  // published write-up of a tasting (one that is published no more comes without it).
  const targetInfo = (report) => {
    if (report.discussion) {
      return {
        type: 'discussion',
        preview: report.discussion.title,
        author: report.discussion.author,
        link: `/community/discussions/${report.discussion._id}`
      };
    }
    if (report.reply) {
      return {
        type: 'reply',
        preview: report.reply.body,
        author: report.reply.author,
        // reply.discussion is an unpopulated ObjectId in the list response
        link: report.reply.discussion ? `/community/discussions/${report.reply.discussion}` : null
      };
    }
    if (report.tasting) {
      const { name, host, writeup } = report.tasting;
      return {
        type: 'writeup',
        // A page without a text still has what its host called the tasting.
        preview: writeup.text || name,
        author: host,
        link: `/tastings/writeup/${writeup.token}`,
        linkText: name,
        editedSince: Boolean(writeup.editedAt) && new Date(writeup.editedAt) > new Date(report.createdAt)
      };
    }
    // Content deleted since the report was filed
    return { type: null, preview: null, author: null, link: null };
  };

  // After a refusal: the report that is open, as the queue has it now. It is on this
  // page, or on the first one, since new words put it at the front of the queue. One
  // that is on neither closes: what it says here may be so no more. A queue that
  // could not be read closes nothing.
  const readAgain = async () => {
    const { _id: id } = selected;
    const isOpen = (report) => report._id === id;
    let queue = await fetchReports();
    if (queue && page > 1 && !queue.some(isOpen)) {
      queue = await fetchReports(1);
      if (queue) setPage(1);
    }
    if (queue) setSelected((prev) => (prev?._id === id ? queue.find(isOpen) || null : prev));
  };

  // PATCH — mark the report resolved or dismissed. Refused where it has new words
  // since it was read here: those are there to read first.
  const handleResolve = async (status) => {
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await resolveReport(apiFetch, selected._id, status, { createdAt: selected.createdAt });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(messageForResponse(res, data, t('moderationReports.failedAction'), t));
        if (data?.code === 'report_changed') await readAgain();
        return;
      }
      setSuccess(status === 'resolved'
        ? t('moderationReports.successResolved')
        : t('moderationReports.successDismissed'));
      // The answer has ids where the list had what is reported and who sent it.
      setSelected(prev => ({ ...prev, ...data.report, discussion: prev.discussion, reply: prev.reply, tasting: prev.tasting, user: prev.user }));
      fetchReports();
    } catch {
      setError(t('moderationReports.networkError'));
    } finally {
      setSubmitting(false);
    }
  };

  // Delete the reported content. The backend also removes the associated
  // report(s), so the item disappears from the queue afterwards.
  const handleDeleteContent = async () => {
    const target = targetInfo(selected);
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = target.type === 'discussion'
        ? await deleteDiscussion(apiFetch, selected.discussion._id)
        : await deleteReply(apiFetch, selected.reply.discussion, selected.reply._id);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || t('moderationReports.failedAction'));
        return;
      }
      setSuccess(t('moderationReports.successDeleted'));
      setSelected(null);
      fetchReports();
    } catch {
      setError(t('moderationReports.networkError'));
    } finally {
      setSubmitting(false);
      setConfirmDelete(false);
    }
  };

  // Ban the author of the reported content. Leaves the report pending so the
  // moderator still explicitly resolves it.
  const handleBan = async () => {
    const target = targetInfo(selected);
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await banUser(apiFetch, target.author._id, banDuration);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || t('moderationReports.failedAction'));
        return;
      }
      setSuccess(t('moderationReports.successBanned'));
    } catch {
      setError(t('moderationReports.networkError'));
    } finally {
      setSubmitting(false);
      setConfirmBan(false);
    }
  };

  // Take the page of a write-up down. The server resolves the reports on it, and
  // refuses where the host has changed the text since this queue was loaded: then
  // the new text is there to read first.
  const handleTakeDown = async () => {
    const { _id: id, writeup } = selected.tasting;
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await takeDownTastingWriteup(apiFetch, id, { shown: { editedAt: writeup.editedAt || null } });
      if (res.ok) {
        setSuccess(t('moderationReports.successTakenDown'));
        setSelected((prev) => ({ ...prev, status: 'resolved', resolvedAt: new Date().toISOString(), tasting: null }));
        fetchReports();
      } else {
        setError(messageForResponse(res, await res.json().catch(() => null), t('moderationReports.failedAction'), t));
        await readAgain();
      }
    } catch (err) {
      setError(friendlyError(err, t));
    } finally {
      setSubmitting(false);
      setConfirmTakeDown(false);
    }
  };

  // What kind of content it is; nothing for one that is gone, of which nobody knows it any more.
  const typeText = (type) => {
    if (type === 'writeup') return t('moderationReports.typeWriteup');
    if (type === 'reply') return t('moderationReports.typeReply');
    return type === 'discussion' ? t('moderationReports.typeDiscussion') : null;
  };

  const selectedTarget = selected ? targetInfo(selected) : null;
  const selectedAuthorName = selectedTarget?.author
    ? authorDisplayName(selectedTarget.author, t, t('common.unknown'))
    : null;

  return (
    <div className="admin-moderation-reports">
      <h1>{t('moderationReports.title')}</h1>
      <p className="amr-intro">{t('moderationReports.intro')}</p>

      <div className="amr-filters">
        <div className="amr-tabs">
          {STATUS_OPTIONS.map(s => (
            <button
              key={s}
              className={statusFilter === s ? 'active' : ''}
              onClick={() => { setStatusFilter(s); setPage(1); openReport(null); }}
            >
              {t(`moderationReports.status.${s}`)}
            </button>
          ))}
        </div>
        <span className="amr-count">{t('moderationReports.count', { count: total })}</span>
      </div>

      <div className="amr-layout">
        <div className="amr-list">
          {loading && <p className="amr-msg">{t('common.loading')}</p>}
          {!loading && loadError && <p className="amr-msg amr-error">{loadError}</p>}
          {!loading && !loadError && reports.length === 0 && (
            <p className="amr-msg">{t('moderationReports.empty')}</p>
          )}
          {!loading && !loadError && reports.map(report => {
            const target = targetInfo(report);
            return (
              <div
                key={report._id}
                className={`amr-item ${selected?._id === report._id ? 'selected' : ''}`}
                onClick={() => openReport(report)}
                role="button"
                tabIndex={0}
                onKeyDown={e => e.key === 'Enter' && openReport(report)}
              >
                <div className="amr-item-top">
                  <span className={`badge amr-badge reason-${report.reason}`}>
                    {t(REASON_KEYS[report.reason] || 'discussions.other')}
                  </span>
                  {typeText(target.type) && <span className="badge amr-badge amr-badge-type">{typeText(target.type)}</span>}
                  <span className={`badge amr-badge status-${report.status}`}>
                    {t(`moderationReports.status.${report.status}`)}
                  </span>
                </div>
                <div className="amr-item-preview">
                  {target.preview || t('moderationReports.contentRemoved')}
                </div>
                <div className="amr-item-meta">
                  <span>{report.user?.displayName || report.user?.username || t('common.unknown')}</span>
                  <span>{formatDate(report.createdAt)}</span>
                </div>
              </div>
            );
          })}

          {pages > 1 && (
            <div className="amr-pagination">
              <button disabled={page === 1} onClick={() => setPage(p => p - 1)}>
                {t('moderationReports.prev')}
              </button>
              <span>{page} / {pages}</span>
              <button disabled={page === pages} onClick={() => setPage(p => p + 1)}>
                {t('moderationReports.next')}
              </button>
            </div>
          )}
        </div>

        <div className="amr-detail">
          {!selected ? (
            <p className="amr-placeholder">{t('moderationReports.selectPrompt')}</p>
          ) : (
            <>
              <div className="amr-detail-header">
                <h2>{typeText(selectedTarget.type) || t('moderationReports.reportedContent')}</h2>
                <div className="amr-detail-badges">
                  <span className={`badge amr-badge reason-${selected.reason}`}>
                    {t(REASON_KEYS[selected.reason] || 'discussions.other')}
                  </span>
                  <span className={`badge amr-badge status-${selected.status}`}>
                    {t(`moderationReports.status.${selected.status}`)}
                  </span>
                </div>
              </div>

              <div className="amr-detail-meta">
                <span>
                  {t('moderationReports.reportedBy')}{' '}
                  <strong>{selected.user?.displayName || selected.user?.username || t('common.unknown')}</strong>
                </span>
                <span>{formatDate(selected.createdAt)}</span>
              </div>

              <div className="amr-section">
                <h4>{t('moderationReports.reportedContent')}</h4>
                {selectedTarget.preview ? (
                  <p className="amr-content-preview">{selectedTarget.preview}</p>
                ) : (
                  <p className="amr-content-removed">{t('moderationReports.contentRemoved')}</p>
                )}
                {selectedAuthorName && (
                  <p className="amr-content-author">
                    {t('moderationReports.author')}: <strong>{selectedAuthorName}</strong>
                  </p>
                )}
                {selectedTarget.editedSince && <p className="amr-content-removed">{t('moderationReports.editedSince')}</p>}
                {selectedTarget.type === 'writeup' && (
                  // In a tab of its own: the queue stays where it is. What the tasting is called is public text too.
                  <a href={selectedTarget.link} target="_blank" rel="noopener" className="amr-thread-link">{selectedTarget.linkText} →</a>
                )}
                {selectedTarget.link && selectedTarget.type !== 'writeup' && (
                  <Link to={selectedTarget.link} className="amr-thread-link">
                    {t('moderationReports.viewThread')} →
                  </Link>
                )}
              </div>

              {selected.details && (
                <div className="amr-section">
                  <h4>{t('moderationReports.details')}</h4>
                  <p className="amr-content-preview">{selected.details}</p>
                </div>
              )}

              {selected.status === 'pending' && (
                <div className="amr-actions">
                  <h4>{t('moderationReports.actions')}</h4>
                  <div className="amr-action-buttons">
                    <button
                      className="btn btn-primary btn-small"
                      onClick={() => handleResolve('resolved')}
                      disabled={submitting}
                    >
                      {t('moderationReports.markResolved')}
                    </button>
                    <button
                      className="btn btn-secondary btn-small"
                      onClick={() => handleResolve('dismissed')}
                      disabled={submitting}
                    >
                      {t('moderationReports.dismiss')}
                    </button>
                    {selectedTarget.preview && (
                      <button
                        className="btn btn-danger btn-small"
                        onClick={() => (selectedTarget.type === 'writeup' ? setConfirmTakeDown(true) : setConfirmDelete(true))}
                        disabled={submitting}
                      >
                        {selectedTarget.type === 'writeup' ? t('moderationReports.takeDown') : t('moderationReports.deleteContent')}
                      </button>
                    )}
                  </div>

                  {selectedTarget.author?._id && (
                    <div className="amr-ban-row">
                      <label htmlFor="amr-ban-duration">{t('moderationReports.banDurationLabel')}</label>
                      <select
                        id="amr-ban-duration"
                        value={banDuration}
                        onChange={e => setBanDuration(e.target.value)}
                        disabled={submitting}
                      >
                        {BAN_DURATIONS.map(d => (
                          <option key={d} value={d}>{t(`discussions.banDuration.${d}`)}</option>
                        ))}
                      </select>
                      <button
                        className="btn btn-warning btn-small"
                        onClick={() => setConfirmBan(true)}
                        disabled={submitting}
                      >
                        {t('moderationReports.banAuthor')}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {selected.status !== 'pending' && selected.resolvedAt && (
                <p className="amr-resolved-info">
                  {t('moderationReports.handledOn', {
                    date: formatDate(selected.resolvedAt)
                  })}
                </p>
              )}
            </>
          )}
          {/* Also where the report it is about has closed. */}
          {error && <p className="amr-error">{error}</p>}
          {success && <p className="amr-success">{success}</p>}
        </div>
      </div>

      {confirmDelete && selected && (
        <ConfirmModal
          title={t('moderationReports.deleteContentTitle')}
          message={selectedTarget.type === 'discussion'
            ? t('moderationReports.deleteDiscussionConfirm')
            : t('moderationReports.deleteReplyConfirm')}
          warning={t('moderationReports.deleteWarning')}
          confirmLabel={t('moderationReports.deleteContent')}
          onConfirm={handleDeleteContent}
          onCancel={() => setConfirmDelete(false)}
        />
      )}

      {confirmTakeDown && selected?.tasting && (
        <ConfirmModal
          title={t('moderationReports.takeDown')}
          message={t('moderationReports.takeDownConfirm')}
          confirmLabel={t('moderationReports.takeDown')}
          onConfirm={handleTakeDown}
          onCancel={() => setConfirmTakeDown(false)}
        />
      )}

      {confirmBan && selected && selectedTarget.author?._id && (
        <ConfirmModal
          title={t('discussions.banUserTitle')}
          message={t(`discussions.confirmBanFor.${banDuration}`, { name: selectedAuthorName })}
          confirmLabel={t('moderationReports.banAuthor')}
          confirmClass="btn btn-warning btn-small"
          onConfirm={handleBan}
          onCancel={() => setConfirmBan(false)}
        />
      )}
    </div>
  );
}

export default AdminModerationReports;
