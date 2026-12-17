import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { adminGetImages, adminApproveImage, adminRejectImage, adminUnapproveImage, adminAssignImageToWine, adminSetImageVisibility } from '../api/admin';
import AuthImage from '../components/AuthImage';
import { API_URL } from '../api/apiConstants';
import AdminImagesByWine from './AdminImagesByWine';
import ContributionReviewSwitch from '../components/ContributionReviewSwitch';
import './AdminImages.css';
import { formatDate, formatDateTime } from '../utils/appLocale';
import { IMAGE_STATUS_KEYS, statusLabel } from '../utils/statusLabels';

function AdminImages() {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [view, setView] = useState('queue'); // 'queue' | 'byWine'
  const [images, setImages] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('processed');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(null);
  const [assignWineId, setAssignWineId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  const limit = 20;

  const statusLabels = [
    { value: 'processed', label: t('admin.images.filterReady') },
    { value: 'uploaded',  label: t('admin.images.filterUploading') },
    { value: 'approved',  label: t('admin.images.filterApproved') },
    { value: '',          label: t('admin.images.filterAll') }
  ];

  useEffect(() => {
    fetchImages();
  }, [statusFilter, page, apiFetch]);

  const fetchImages = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page, limit });
      if (statusFilter) params.append('status', statusFilter);

      const res = await adminGetImages(apiFetch, params);
      const data = await res.json();
      if (res.ok) {
        setImages(data.images);
        setTotal(data.total);
      }
    } catch (err) {
      console.error('Failed to fetch images:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleApprove = async (visibility = 'public') => {
    if (!selected) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await adminApproveImage(apiFetch, selected._id, { visibility });
      const data = await res.json();
      if (res.ok) {
        adoptSelected(data.image);
        fetchImages();
      } else {
        setError(data.error);
      }
    } catch (err) {
      setError('Network error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async () => {
    if (!selected) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await adminRejectImage(apiFetch, selected._id);
      const data = await res.json();
      if (res.ok) {
        setSelected(null);
        fetchImages();
      } else {
        setError(data.error);
      }
    } catch (err) {
      setError('Network error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVisibility = async (visibility) => {
    if (!selected) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await adminSetImageVisibility(apiFetch, selected._id, visibility);
      const data = await res.json();
      if (res.ok) {
        adoptSelected(data.image);
        fetchImages();
      } else {
        setError(data.error);
      }
    } catch (err) {
      setError('Network error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnapprove = async () => {
    if (!selected) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await adminUnapproveImage(apiFetch, selected._id);
      const data = await res.json();
      if (res.ok) {
        adoptSelected(data.image);
        fetchImages();
      } else {
        setError(data.error);
      }
    } catch (err) {
      setError('Network error');
    } finally {
      setSubmitting(false);
    }
  };

  // The wine an image belongs to, DIRECTLY or through its bottle. A photo
  // added through the normal add-bottle flow carries `bottle` and a null
  // `wineDefinition` by design (services/imageOps sets the direct ref only for
  // wine-level uploads, and the by-wine query resolves the rest through the
  // bottle) — so reading the direct ref alone would render every ordinary
  // bottle photo as "no wine linked". The list and the detail both read
  // through this helper.
  const effectiveWine = (img) => img?.wineDefinition || img?.bottle?.wineDefinition || null;

  // Adopt an ACTION response as the selection without losing the populated
  // bottle: approve/visibility/unapprove/assign responses populate only
  // uploadedBy/reviewedBy/wineDefinition, so their `bottle` is a bare id —
  // taking them wholesale would lose the via-bottle wine display one click
  // after it worked. Keep the previously populated bottle whenever the
  // response's isn't an object; a genuinely bottle-less image (null) stays null.
  const adoptSelected = (img) => setSelected(prev => ({
    ...img,
    bottle: (img && img.bottle && typeof img.bottle !== 'object')
      ? (prev && prev.bottle && typeof prev.bottle === 'object' ? prev.bottle : img.bottle)
      : (img ? img.bottle : null),
  }));
  const selectedWine = effectiveWine(selected);
  // True orphan: no bottle AND no wine — an add abandoned between the upload
  // and the link. Swept after 30 days (services/scanImageRetentionJob).
  const selectedOrphan = !!selected && !selected.bottle && !selected.wineDefinition;

  const handleAssignToWine = async () => {
    if (!selected) return;
    const wineDefId = assignWineId || selectedWine?._id;
    if (!wineDefId) {
      setError('Please enter a wine definition ID');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await adminAssignImageToWine(apiFetch, selected._id, { wineDefinitionId: wineDefId });
      const data = await res.json();
      if (res.ok) {
        adoptSelected(data.image);
        fetchImages();
        setAssignWineId('');
      } else {
        setError(data.error);
      }
    } catch (err) {
      setError('Network error');
    } finally {
      setSubmitting(false);
    }
  };

  const totalPages = Math.ceil(total / limit);

  return (
    <div className="admin-images-page">
      <div className="page-header">
        <h1>{t('admin.images.title')}</h1>
        {view === 'queue' && <span className="image-count">{t('admin.images.image', { count: total })}</span>}
      </div>

      <ContributionReviewSwitch />

      <div className="admin-images-tabs">
        <button
          className={`filter-btn ${view === 'queue' ? 'active' : ''}`}
          onClick={() => setView('queue')}
        >
          {t('admin.images.tabQueue')}
        </button>
        <button
          className={`filter-btn ${view === 'byWine' ? 'active' : ''}`}
          onClick={() => setView('byWine')}
        >
          {t('admin.images.tabByWine')}
        </button>
      </div>

      {view === 'byWine' ? (
        <AdminImagesByWine />
      ) : (
      <div className="admin-layout">
        {/* Left panel: image list */}
        <div className="images-panel">
          <div className="panel-filters">
            {statusLabels.map(s => (
              <button
                key={s.value || 'all'}
                className={`filter-btn ${statusFilter === s.value ? 'active' : ''}`}
                onClick={() => { setStatusFilter(s.value); setPage(1); }}
              >
                {s.label}
              </button>
            ))}
          </div>

          {loading ? (
            <div className="loading">{t('common.loading')}</div>
          ) : images.length === 0 ? (
            <div className="empty-state"><p>{t('admin.images.noImages')}</p></div>
          ) : (
            <>
              <div className="images-list">
                {images.map(img => (
                  <div
                    key={img._id}
                    className={`image-item ${selected?._id === img._id ? 'active' : ''}`}
                    onClick={() => { setSelected(img); setError(null); setAssignWineId(''); }}
                  >
                    <div className="image-item-thumb">
                      <AuthImage
                        src={`${API_URL}${img.processedUrl || img.originalUrl}`}
                        alt={t('admin.images.altBottle', 'Bottle')}
                        onError={(e) => { e.target.style.display = 'none'; }}
                      />
                    </div>
                    <div className="image-item-info">
                      <div className="image-item-header">
                        <span className="image-item-wine">
                          {effectiveWine(img)?.name || t('admin.images.noWineLinked')}
                        </span>
                        <span className={`badge status-badge status-${img.status}`}>{statusLabel(IMAGE_STATUS_KEYS, img.status, t)}</span>
                        {img.status === 'approved' && img.visibility === 'private' && (
                          <span className="badge status-badge status-private">{t('admin.images.private', 'private')}</span>
                        )}
                      </div>
                      <div className="image-item-meta">
                        <span>By: {img.uploadedBy?.username}</span>
                        <span>{formatDate(img.createdAt)}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {totalPages > 1 && (
                <div className="pagination">
                  <button
                    disabled={page <= 1}
                    onClick={() => setPage(p => p - 1)}
                  >
                    Previous
                  </button>
                  <span>Page {page} of {totalPages}</span>
                  <button
                    disabled={page >= totalPages}
                    onClick={() => setPage(p => p + 1)}
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Right panel: detail & actions */}
        <div className="action-panel">
          {!selected ? (
            <div className="empty-state"><p>{t('admin.images.selectImage')}</p></div>
          ) : (
            <div>
              <div className="image-detail card">
                <h2>{t('admin.images.imageDetail')}</h2>

                <div className="image-comparison">
                  {selected.originalUrl && (
                    <div className="image-compare-item">
                      <h3>{t('admin.images.original')}</h3>
                      <AuthImage
                        src={`${API_URL}${selected.originalUrl}`}
                        alt={t('admin.images.altOriginal', 'Original')}
                        className="detail-image"
                      />
                    </div>
                  )}
                  {selected.processedUrl && (
                    <div className="image-compare-item">
                      <h3>{t('admin.images.backgroundRemoved')}</h3>
                      <div className="processed-image-container">
                        <AuthImage
                          src={`${API_URL}${selected.processedUrl}`}
                          alt={t('admin.images.altProcessed', 'Processed')}
                          className="detail-image"
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="image-meta">
                  <p><strong>{t('admin.images.statusLabel')}</strong> <span className={`badge status-badge status-${selected.status}`}>{statusLabel(IMAGE_STATUS_KEYS, selected.status, t)}</span></p>
                  <p><strong>{t('admin.images.uploadedBy')}</strong> {selected.uploadedBy?.username}</p>
                  <p><strong>{t('admin.images.dateLabel')}</strong> {formatDateTime(selected.createdAt)}</p>
                  {selectedWine && (
                    <p>
                      <strong>{t('admin.images.wineLabel')}</strong> {selectedWine.name} ({selectedWine.producer})
                      {!selected.wineDefinition && (
                        <span className="help-text"> — {t('admin.images.viaBottle')}</span>
                      )}
                    </p>
                  )}
                  {selectedOrphan && (
                    <p className="help-text">{t('admin.images.notLinked')}</p>
                  )}
                  {selected.reviewedBy && (
                    <p><strong>{t('admin.images.reviewedBy')}</strong> {selected.reviewedBy.username} on {formatDateTime(selected.reviewedAt)}</p>
                  )}
                  {selected.status === 'approved' && (
                    <p><strong>{t('admin.images.visibilityLabel', 'Visibility:')}</strong> {selected.visibility === 'private' ? t('admin.images.visibilityPrivate', 'Uploader only') : t('admin.images.visibilityPublic', 'Public')}</p>
                  )}
                  {selected.assignedToWine && (
                    <p className="assigned-badge">{t('admin.images.assignedBadge')}</p>
                  )}
                </div>
              </div>

              {error && <div className="alert alert-error">{error}</div>}

              {/* Actions for processed/uploaded images */}
              {['processed', 'uploaded'].includes(selected.status) && (
                <div className="review-actions card">
                  <h3>{t('admin.images.reviewActions')}</h3>
                  <div className="form-actions">
                    <button
                      onClick={() => handleApprove('public')}
                      className="btn btn-success"
                      disabled={submitting}
                    >
                      {submitting ? t('admin.images.processing') : t('admin.images.approvePublic', 'Approve for all')}
                    </button>
                    <button
                      onClick={() => handleApprove('private')}
                      className="btn btn-primary"
                      disabled={submitting}
                    >
                      {submitting ? t('admin.images.processing') : t('admin.images.approvePrivate', 'Approve for uploader only')}
                    </button>
                    <button
                      onClick={handleReject}
                      className="btn btn-danger"
                      disabled={submitting}
                    >
                      {submitting ? t('admin.images.processing') : t('admin.images.reject', 'Reject')}
                    </button>
                  </div>
                </div>
              )}

              {/* Actions for approved images */}
              {selected.status === 'approved' && (
                <div className="review-actions card">
                  <h3>{t('admin.images.reviewActions')}</h3>
                  <div className="form-actions">
                    {selected.visibility === 'private' && (
                      <button
                        onClick={() => handleVisibility('public')}
                        className="btn btn-success"
                        disabled={submitting}
                      >
                        {submitting ? t('admin.images.processing') : t('admin.images.makePublic', 'Make public')}
                      </button>
                    )}
                    {selected.visibility !== 'private' && (
                      <button
                        onClick={() => handleVisibility('private')}
                        className="btn btn-primary"
                        disabled={submitting}
                      >
                        {submitting ? t('admin.images.processing') : t('admin.images.makePrivate', 'Make uploader only')}
                      </button>
                    )}
                    <button
                      onClick={handleUnapprove}
                      className="btn btn-warning"
                      disabled={submitting}
                    >
                      {submitting ? t('admin.images.processing') : t('admin.images.unapprove')}
                    </button>
                  </div>
                </div>
              )}

              {/* Assign to wine for approved images */}
              {selected.status === 'approved' && !selected.assignedToWine && (
                <div className="assign-panel card">
                  <h3>{t('admin.images.assignToWine')}</h3>
                  <p className="help-text">
                    {t('admin.images.assignHint')}
                  </p>
                  {selectedWine ? (
                    <p>
                      {t('admin.images.linkedWine')} <strong>{selectedWine.name}</strong> ({selectedWine.producer})
                      {!selected.wineDefinition && (
                        <span className="help-text"> — {t('admin.images.viaBottle')}</span>
                      )}
                    </p>
                  ) : (
                    <div className="form-group">
                      <label>{t('admin.images.wineDefIdLabel')}</label>
                      <input
                        type="text"
                        value={assignWineId}
                        onChange={(e) => setAssignWineId(e.target.value)}
                        placeholder={t('admin.images.wineDefIdPlaceholder')}
                      />
                    </div>
                  )}
                  <button
                    onClick={handleAssignToWine}
                    className="btn btn-primary"
                    disabled={submitting}
                  >
                    {submitting ? t('admin.images.assigning') : t('admin.images.assignBtn')}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      )}
    </div>
  );
}

export default AdminImages;
