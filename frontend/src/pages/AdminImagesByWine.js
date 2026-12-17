import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { adminGetImagesByWine, adminSetOfficialImage, adminSetVintageOfficialImage, adminDeleteImage } from '../api/admin';
import AuthImage from '../components/AuthImage';
import Icon from '../components/Icon';
import { Star } from 'lucide-react';
import { API_URL } from '../api/apiConstants';
import { wineTypeLabel } from '../utils/wineColour';
import { IMAGE_STATUS_KEYS, statusLabel } from '../utils/statusLabels';

const LIMIT = 12;

// Wine-centric image curation: wines that have 2+ images to choose between,
// each shown with all its images so an admin can pick the official one, spot
// duplicates (same photo uploaded/imported more than once), and remove images.
export default function AdminImagesByWine() {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [confirmRejectId, setConfirmRejectId] = useState(null);
  const [error, setError] = useState(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
      const res = await adminGetImagesByWine(apiFetch, params);
      const data = await res.json();
      if (res.ok) {
        setItems(data.items || []);
        setTotal(data.total || 0);
      } else {
        setError(data.error || 'Failed to load');
      }
    } catch {
      setError('Network error');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, page]);

  useEffect(() => { fetchData(); }, [fetchData]);

  // When a delete / set-official empties the last page but earlier pages still
  // exist, step back one page instead of stranding the admin on an empty page
  // (the pagination controls only render in the non-empty branch).
  useEffect(() => {
    if (!loading && items.length === 0 && total > 0 && page > 1) {
      setPage(p => Math.max(1, p - 1));
    }
  }, [loading, items.length, total, page]);

  // An image is the wine's official one if it's flagged assignedToWine, or its
  // file URL matches the wine's stored image (belt-and-suspenders).
  const isOfficial = (wine, img) => {
    if (img.assignedToWine) return true;
    if (!wine.image) return false;
    return wine.image === img.processedUrl || wine.image === img.originalUrl;
  };

  // "This is the photo of its vintage". Without a
  // choice a vintage shows the first photo of it approved; this overrides.
  const setVintageOfficial = async (img) => {
    setBusyId(img._id);
    setError(null);
    try {
      const res = await adminSetVintageOfficialImage(apiFetch, img._id);
      const data = await res.json();
      if (res.ok) await fetchData();
      else setError(data.error || 'Failed to set the vintage\'s photo');
    } catch {
      setError('Network error');
    } finally {
      setBusyId(null);
    }
  };

  const setOfficial = async (img) => {
    setBusyId(img._id);
    setError(null);
    try {
      const res = await adminSetOfficialImage(apiFetch, img._id);
      const data = await res.json();
      if (res.ok) await fetchData();
      else setError(data.error || 'Failed to set official image');
    } catch {
      setError('Network error');
    } finally {
      setBusyId(null);
    }
  };

  // Silent housekeeping delete (no uploader notification) — the backend hands
  // starred/official references over to an identical surviving copy.
  const deleteImage = async (img) => {
    setBusyId(img._id);
    setError(null);
    try {
      const res = await adminDeleteImage(apiFetch, img._id);
      if (res.ok) {
        setConfirmRejectId(null);
        await fetchData();
      } else {
        const data = await res.json();
        setError(data.error || 'Failed to delete image');
      }
    } catch {
      setError('Network error');
    } finally {
      setBusyId(null);
    }
  };

  const totalPages = Math.ceil(total / LIMIT);

  if (loading) return <div className="loading">{t('common.loading')}</div>;

  return (
    <div className="by-wine">
      {error && <div className="alert alert-error">{error}</div>}

      {items.length === 0 ? (
        <div className="empty-state"><p>{t('admin.images.byWineEmpty')}</p></div>
      ) : (
        <>
          <p className="by-wine-count">{t('admin.images.byWineCount', { count: total })}</p>

          {items.map(({ wine, images, imageCount, bottleCount }) => {
            const hasOfficial = images.some(img => isOfficial(wine, img));
            // Same photo uploaded/imported more than once → identical content hash.
            const hashCount = {};
            for (const im of images) {
              if (im.contentHash) hashCount[im.contentHash] = (hashCount[im.contentHash] || 0) + 1;
            }
            const isDup = (im) => !!im.contentHash && hashCount[im.contentHash] > 1;
            const dupCount = images.filter(isDup).length;

            return (
              <div key={wine._id} className="by-wine-card">
                <div className="by-wine-head">
                  <div className="by-wine-title">
                    <h3>{wine.name}</h3>
                    <span className="by-wine-producer">{wine.producer}</span>
                  </div>
                  <div className="by-wine-stats">
                    {wine.type && <span className={`badge wine-type-pill ${wine.type}`}>{wineTypeLabel(wine, t)}</span>}
                    <span>{t('admin.images.bottleCount', { count: bottleCount })}</span>
                    <span>{t('admin.images.imageCountLabel', { count: imageCount })}</span>
                    {dupCount > 0 && (
                      <span className="badge by-wine-tag by-wine-tag--dup">{t('admin.images.duplicateCount', { count: dupCount })}</span>
                    )}
                    {hasOfficial
                      ? <span className="badge by-wine-tag by-wine-tag--ok">{t('admin.images.officialSet')}</span>
                      : <span className="badge by-wine-tag by-wine-tag--warn">{t('admin.images.noOfficial')}</span>}
                  </div>
                </div>

                <div className="by-wine-gallery">
                  {images.map(img => {
                    const official = isOfficial(wine, img);
                    const dup = isDup(img);
                    const busy = busyId === img._id;
                    return (
                      <div key={img._id} className={`by-wine-img${official ? ' is-official' : ''}${dup ? ' is-dup' : ''}`}>
                        <div className="by-wine-thumb">
                          <AuthImage
                            src={`${API_URL}${img.processedUrl || img.originalUrl}`}
                            alt={wine.name}
                            onError={(e) => { e.target.style.display = 'none'; }}
                          />
                          {official && <span className="by-wine-star" title={t('admin.images.official')}><Icon icon={Star} size="md" fill="currentColor" /></span>}
                          {dup && <span className="badge by-wine-dup-flag" title={t('admin.images.duplicateHint')}>{t('admin.images.duplicate')}</span>}
                        </div>

                        <div className="by-wine-img-meta by-wine-img-meta--vintage">
                          {img.vintage ? (
                            img.vintageOfficial ? (
                              <span className="badge by-wine-tag by-wine-tag--vintage" title={t('admin.images.vintagePhotoHint', { vintage: img.vintage })}>
                                <Icon icon={Star} size="sm" fill="currentColor" /> {t('admin.images.vintagePhoto', { vintage: img.vintage })}
                              </span>
                            ) : (
                              <span className="by-wine-vintage">{img.vintage}</span>
                            )
                          ) : (
                            <span className="by-wine-vintage by-wine-vintage--none">{t('admin.images.noVintage')}</span>
                          )}
                        </div>

                        <div className="by-wine-img-meta">
                          <span className="by-wine-uploader" title={img.uploadedBy?.username || ''}>
                            {img.uploadedBy?.username || '—'}
                          </span>
                          {img.status === 'approved' ? (
                            <span className={`badge vis-badge vis-${img.visibility}`}>
                              {img.visibility === 'public'
                                ? t('admin.images.visPublic')
                                : t('admin.images.visUploaderOnly')}
                            </span>
                          ) : (
                            <span className={`badge status-badge status-${img.status}`}>{statusLabel(IMAGE_STATUS_KEYS, img.status, t)}</span>
                          )}
                        </div>

                        <div className="by-wine-img-actions">
                          {confirmRejectId === img._id ? (
                            <div className="by-wine-confirm">
                              <span className="by-wine-confirm-q">{t('admin.images.removeConfirm')}</span>
                              <div className="by-wine-confirm-btns">
                                <button
                                  type="button"
                                  className="btn btn-small btn-danger"
                                  onClick={() => deleteImage(img)}
                                  disabled={busy}
                                >
                                  {busy ? t('admin.images.removing') : t('admin.images.removeYes')}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-small btn-ghost"
                                  onClick={() => setConfirmRejectId(null)}
                                  disabled={busy}
                                >
                                  {t('common.cancel', 'Cancel')}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="btn btn-small btn-primary by-wine-set"
                                onClick={() => setOfficial(img)}
                                disabled={official || busy}
                              >
                                {official
                                  ? t('admin.images.official')
                                  : busy
                                    ? t('admin.images.processing')
                                    : t('admin.images.setOfficial')}
                              </button>
                              {img.vintage && !img.vintageOfficial && (
                                <button
                                  type="button"
                                  className="btn btn-small btn-secondary by-wine-set-vintage"
                                  onClick={() => setVintageOfficial(img)}
                                  disabled={busy}
                                >
                                  {t('admin.images.setVintagePhoto', { vintage: img.vintage })}
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-small btn-ghost by-wine-reject"
                                onClick={() => { setConfirmRejectId(img._id); setError(null); }}
                                disabled={busy}
                              >
                                {t('admin.images.deleteImage')}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {totalPages > 1 && (
            <div className="pagination">
              <button disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</button>
              <span>Page {page} of {totalPages}</span>
              <button disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}>Next</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
