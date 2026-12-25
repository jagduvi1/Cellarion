import { useState, useEffect, useCallback } from 'react';
import ImportPolicySwitch from './ImportPolicySwitch';
import { useTranslation } from 'react-i18next';
import Modal from './Modal';
import { sommGetPendingWines, sommFixPendingWine, sommMergePendingWine } from '../api/somm';

const PAGE_SIZE = 25;

/**
 * PENDING-IDENTITY queue — the web half of the feature whose whole point is
 * that a bottle with an unreadable label still saves. Sibling of
 * WineCrossFieldChecksModal / WineProducerInNameModal, but a different KIND of
 * queue: those flag data that looks wrong, this one holds rows that were never
 * complete. A wine here is invisible to every user except the one who added it
 * until a curator fills in the producer.
 *
 * Unlike the scan queues, this one lets the admin FIX in place — the whole
 * value is reading the label photo and typing what it says without leaving the
 * row. Saving a producer + name promotes the wine automatically (server-side
 * hook) and it disappears from the list.
 *
 * Deliberately NOT shown: who added the bottle. The queue is anonymised the
 * same way the owner-inquiry queue is — a curator judges a record, not a
 * person, and the same rows are served over MCP.
 *
 * Props:
 *   apiFetch  — from useAuth()
 *   onClose() — close the modal
 */
const WINE_TYPES = ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified'];

function WinePendingIdentityModal({ apiFetch, onClose }) {
  const { t } = useTranslation();

  const [wines, setWines] = useState(null); // null = not yet loaded
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [viaFilter, setViaFilter] = useState('');
  const [viaOptions, setViaOptions] = useState([]);
  const [showUnavailable, setShowUnavailable] = useState(false);
  const [unavailableTotal, setUnavailableTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState(null);   // wineId being edited
  const [draft, setDraft] = useState(null);       // the edit form's values
  const [saving, setSaving] = useState(false);
  // Keyed by wine id, NOT a single string: the error renders inside every
  // non-editing row, so one shared value paints the same red paragraph under
  // all 25 rows and follows the curator through paging.
  const [rowErrors, setRowErrors] = useState({});
  // The published wine a fix collided with, per row: the fix cannot go
  // through, and the row is that wine. Offered as a merge.
  const [duplicates, setDuplicates] = useState({});
  // What the last write answered. It stays through the reload that follows the
  // write, and goes when the curator pages, changes a filter or writes again.
  const [successMsg, setSuccessMsg] = useState(null);

  const fetchPage = useCallback(async (p) => {
    setLoading(true);
    setError(null);
    // Row errors belong to the rows that were on screen; they do not follow
    // the curator into the next load.
    setRowErrors({});
    try {
      const params = new URLSearchParams({ page: p, limit: PAGE_SIZE });
      if (viaFilter) params.set('createdVia', viaFilter);
      if (showUnavailable) params.set('includeUnavailable', '1');
      const res = await sommGetPendingWines(apiFetch, params);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || `Failed to load (${res.status})`);
        setWines([]);
        return;
      }
      setWines(data.wines || []);
      setTotal(data.total || 0);
      setPages(data.pages || 1);
      setViaOptions(data.createdViaOptions || []);
      setUnavailableTotal(data.unavailableTotal || 0);
    } catch {
      setError(t('common.networkError'));
      setWines([]);
    } finally {
      setLoading(false);
    }
  }, [apiFetch, t, viaFilter, showUnavailable]);

  useEffect(() => { fetchPage(page); }, [fetchPage, page]);

  // The curator moved on: the last write's confirmation is about the view
  // they left, so it goes with it.
  const moveToPage = (nextPage) => { setSuccessMsg(null); setPage(nextPage); };

  const startEdit = (w) => {
    setRowErrors({});
    setEditing(w._id);
    setDraft({
      producer: w.producer || '',
      name: w.name || '',
      appellation: w.appellation || '',
      regionName: w.regionName || '',
      countryName: w.countryName || '',
      grapeNames: (w.grapeNames || []).join(', '),
      // A wine from a file often has none: publishing it without one leaves
      // every owner with a wine of no colour.
      type: w.type || '',
    });
  };

  const cancelEdit = () => { setEditing(null); setDraft(null); setRowErrors({}); };

  /** A refused write: keep the reason, and the duplicate it names when it names one. */
  const refused = (wineId, res, data) => {
    setRowErrors({ [wineId]: data.error || `Failed to save (${res.status})` });
    setDuplicates(res.status === 409 && data.duplicate?.published ? { [wineId]: data.duplicate } : {});
  };

  /** The row is the published wine the fix collided with: move its bottles there. */
  const mergeInto = async (wineId, duplicate) => {
    const label = [duplicate.producer, duplicate.name].filter(Boolean).join(' — ');
    if (!window.confirm(t('admin.wines.pendingIdentity.mergeConfirm', { wine: label }))) return;
    setSaving(true);
    setSuccessMsg(null);
    try {
      const res = await sommMergePendingWine(apiFetch, wineId, duplicate.wineId);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRowErrors({ [wineId]: data.error || `Failed to save (${res.status})` });
        return;
      }
      setRowErrors({});
      setDuplicates({});
      setSuccessMsg(data.message);
      cancelEdit();
      await refetchAfterWrite();
    } catch {
      setRowErrors({ [wineId]: t('common.networkError') });
    } finally {
      setSaving(false);
    }
  };

  /**
   * Re-read the current page after a write, stepping back when the row that
   * just left was the last one on a later page (audit M-3 — refetching the same
   * index would show "nothing waiting" while rows sit on page 1).
   */
  const refetchAfterWrite = async () => {
    const rowLeavesList = !showUnavailable;   // with the filter on, a dispositioned row stays visible
    const stepBack = rowLeavesList && wines.length === 1 && page > 1;
    // A new page number is loaded by the effect above; loading it here as
    // well would ask the server twice.
    if (stepBack) setPage(page - 1);
    else await fetchPage(page);
  };

  /**
   * "No producer on the label" — a DISPOSITION, not a fix. The row leaves the
   * queue; the wine stays pending and stays out of the registry, because
   * promoting a producerless wine would wreck deduplication (producer is 45% of
   * the composite score). Reversible from the same button once the filter is
   * showing those rows.
   */
  const setUnavailable = async (wineId, value) => {
    if (value && !window.confirm(t('admin.wines.pendingIdentity.unavailableConfirm'))) return;
    setSaving(true);
    setRowErrors({});
    setSuccessMsg(null);
    try {
      const res = await sommFixPendingWine(apiFetch, wineId, { identityUnavailable: value });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRowErrors({ [wineId]: data.error || `Failed to save (${res.status})` });
        return;
      }
      setSuccessMsg(data.message);
      await refetchAfterWrite();
    } catch {
      setRowErrors({ [wineId]: t('common.networkError') });
    } finally {
      setSaving(false);
    }
  };

  /**
   * Publish a wine that waits for a check as it stands: its details are right.
   * (A wine that needs corrections is published by saving them.)
   */
  const publish = async (wineId) => {
    setSaving(true);
    setRowErrors({});
    setSuccessMsg(null);
    try {
      const res = await sommFixPendingWine(apiFetch, wineId, { identityChecked: true });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        refused(wineId, res, data);
        return;
      }
      setDuplicates({});
      setSuccessMsg(data.message);
      await refetchAfterWrite();
    } catch {
      setRowErrors({ [wineId]: t('common.networkError') });
    } finally {
      setSaving(false);
    }
  };

  const save = async (wineId) => {
    setSaving(true);
    setRowErrors({});
    setSuccessMsg(null);
    try {
      // Only send what the curator actually typed — an untouched field must
      // not be echoed back as a "change" (and an empty producer would be
      // refused by the server anyway).
      const patch = {};
      if (draft.producer.trim()) patch.producer = draft.producer.trim();
      if (draft.name.trim()) patch.name = draft.name.trim();
      patch.appellation = draft.appellation.trim();
      patch.regionName = draft.regionName.trim();
      if (draft.countryName.trim()) patch.countryName = draft.countryName.trim();
      patch.grapeNames = draft.grapeNames.split(',').map(g => g.trim()).filter(Boolean);
      if (draft.type) patch.type = draft.type;
      // For a wine that waits for a check, the curator's corrections ARE the
      // check: saving them publishes it, as completing the producer publishes
      // any other row here. Only once it has a producer: without one the
      // server refuses the check and would save nothing, and a curator must
      // be able to save the place or the grapes of a row they cannot finish.
      const row = (wines || []).find(w => w._id === wineId);
      if (row?.unchecked && (patch.producer || row.producer)) patch.identityChecked = true;

      const res = await sommFixPendingWine(apiFetch, wineId, patch);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        refused(wineId, res, data);
        return;
      }
      setDuplicates({});
      setSuccessMsg(data.message);
      cancelEdit();
      await refetchAfterWrite();
    } catch {
      setRowErrors({ [wineId]: t('common.networkError') });
    } finally {
      setSaving(false);
    }
  };

  const thStyle = {
    textAlign: 'left',
    padding: '0.4rem 0.5rem',
    fontSize: '0.8rem',
    color: 'var(--color-text-secondary, #666)',
    borderBottom: '1px solid var(--color-border, #e5e5e5)',
    whiteSpace: 'nowrap',
  };
  const tdStyle = {
    padding: '0.45rem 0.5rem',
    borderBottom: '1px solid var(--color-border, #eee)',
    verticalAlign: 'top',
  };
  const thumbStyle = {
    width: 56,
    height: 56,
    objectFit: 'cover',
    borderRadius: 4,
    border: '1px solid var(--color-border, #e5e5e5)',
    marginRight: 4,
    background: 'var(--color-surface, #f4f4f4)',
  };

  // The bytes are served by the unauthenticated random-UUID static mount, so a
  // plain <img> works — but an <img> cannot send the Authorization header, so
  // the queue payload carries the URLs rather than making the client resolve
  // each id through /api/images/:id.
  const thumbSrc = (w, id) => (w.imageUrls || {})[id] || null;

  return (
    <Modal title={t('admin.wines.pendingIdentity.title')} onClose={onClose} showClose wide>
      <ImportPolicySwitch />
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12, flexWrap: 'wrap' }}>
        <span style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary, #666)' }}>
          {t('admin.wines.pendingIdentity.intro')}
          {(wines || []).some(w => w.unchecked) && <> {t('admin.wines.pendingIdentity.uncheckedIntro')}</>}
          {(wines || []).some(w => w.toldBy > 0) && <> {t('admin.wines.pendingIdentity.toldIntro')}</>}
        </span>
        <label style={{ fontSize: '0.85rem' }}>
          {t('admin.wines.pendingIdentity.sourceLabel')}:{' '}
          <select
            value={viaFilter}
            onChange={e => { setViaFilter(e.target.value); moveToPage(1); }}
            disabled={loading || saving}
          >
            <option value="">{t('admin.wines.pendingIdentity.allSources')}</option>
            {viaOptions.map(v => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        <label style={{ fontSize: '0.85rem' }} title={t('admin.wines.pendingIdentity.showUnavailableTitle')}>
          <input
            type="checkbox"
            checked={showUnavailable}
            onChange={e => { setShowUnavailable(e.target.checked); moveToPage(1); }}
            disabled={loading || saving}
          />{' '}
          {t('admin.wines.pendingIdentity.showUnavailable', { n: unavailableTotal })}
        </label>
      </div>

      {successMsg && <div className="alert alert-success">{successMsg}</div>}
      {error && <div className="alert alert-error">{error}</div>}
      {loading && <p>{t('common.loading')}</p>}
      {/* "every wine has a usable identity" is only true of an UNFILTERED
          empty queue. With a source filter on, or with dispositioned rows
          hidden, it asserts the exact opposite of the truth. */}
      {wines !== null && !loading && wines.length === 0 && !error && (
        <p>{(viaFilter || unavailableTotal > 0)
          ? t('admin.wines.pendingIdentity.emptyFiltered', { n: unavailableTotal })
          : t('admin.wines.pendingIdentity.empty')}</p>
      )}

      {wines !== null && !loading && wines.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={thStyle}>{t('admin.wines.pendingIdentity.imagesCol')}</th>
                <th style={thStyle}>{t('admin.wines.pendingIdentity.wineCol')}</th>
                <th style={thStyle}>{t('admin.wines.pendingIdentity.placeCol')}</th>
                <th style={thStyle}>{t('admin.wines.pendingIdentity.sourceCol')}</th>
                <th style={thStyle}></th>
              </tr>
            </thead>
            <tbody>
              {wines.map(w => {
                // Front scan, then the optional BACK scan (the rescue photo
                // taken when the front label read half an identity), then the
                // owners' bottle photos. The back label is usually the one
                // that names the importer, the full appellation and the blend.
                const imageIds = [w.scanImageId, w.scanImageBackId, ...(w.bottleImageIds || [])]
                  .filter(Boolean)
                  .filter(id => thumbSrc(w, id));
                const conflicts = w.scanFieldConflicts || [];
                return (
                  <tr key={w._id}>
                    <td style={tdStyle}>
                      {imageIds.length === 0
                        ? <span style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary, #888)' }}>
                            {t('admin.wines.pendingIdentity.noImages')}
                          </span>
                        : imageIds.map(id => (
                          <a key={id} href={thumbSrc(w, id)} target="_blank" rel="noreferrer">
                            <img src={thumbSrc(w, id)} alt="" style={thumbStyle} />
                          </a>
                        ))}
                    </td>
                    <td style={tdStyle}>
                      {editing === w._id ? (
                        <div style={{ display: 'grid', gap: 4, minWidth: 240 }}>
                          <input
                            type="text"
                            value={draft.producer}
                            placeholder={t('admin.wines.pendingIdentity.producerPlaceholder')}
                            onChange={e => setDraft(d => ({ ...d, producer: e.target.value }))}
                          />
                          <input
                            type="text"
                            value={draft.name}
                            placeholder={t('admin.wines.pendingIdentity.namePlaceholder')}
                            onChange={e => setDraft(d => ({ ...d, name: e.target.value }))}
                          />
                          <input
                            type="text"
                            value={draft.appellation}
                            placeholder={t('admin.wines.pendingIdentity.appellationPlaceholder')}
                            onChange={e => setDraft(d => ({ ...d, appellation: e.target.value }))}
                          />
                          <input
                            type="text"
                            value={draft.grapeNames}
                            placeholder={t('admin.wines.pendingIdentity.grapesPlaceholder')}
                            onChange={e => setDraft(d => ({ ...d, grapeNames: e.target.value }))}
                          />
                        </div>
                      ) : (
                        <>
                          {/* Deliberately NOT a link: /wines/:id renders from
                              the public route, which excludes pending rows — so
                              every link here would 404. The row's
                              own edit form + photos are the working surface. */}
                          <strong>{w.name}</strong>
                          <div style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary, #666)' }}>
                            {w.producer || <em>{t('admin.wines.pendingIdentity.noProducer')}</em>}
                            {[w.appellation, w.classification].filter(Boolean).map((part) => ` · ${part}`).join('')}
                          </div>
                          {w.identityUnavailable && (
                            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary, #888)' }}>
                              {t('admin.wines.pendingIdentity.unavailableBadge')}
                            </div>
                          )}
                          {w.unchecked && (
                            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary, #888)' }}>
                              {t('admin.wines.pendingIdentity.uncheckedBadge')}
                            </div>
                          )}
                          {w.toldBy > 0 && (
                            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary, #888)' }}>
                              {t('admin.wines.pendingIdentity.toldBy', { count: w.toldBy })}
                            </div>
                          )}
                          {/* What the front and back labels disagreed about at
                              scan time. The FRONT value is what was stored, so
                              this is usually enough to settle the row without
                              opening the photos at all. */}
                          {conflicts.length > 0 && (
                            <div style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary, #888)' }}>
                              {t('admin.wines.pendingIdentity.frontBackDisagree')}{' '}
                              {conflicts.map(c => `${c.field}: “${c.front}” / “${c.back}”`).join('; ')}
                            </div>
                          )}
                        </>
                      )}
                    </td>
                    <td style={tdStyle}>
                      {editing === w._id ? (
                        <div style={{ display: 'grid', gap: 4, minWidth: 160 }}>
                          <input
                            type="text"
                            value={draft.countryName}
                            placeholder={t('admin.wines.pendingIdentity.countryPlaceholder')}
                            onChange={e => setDraft(d => ({ ...d, countryName: e.target.value }))}
                          />
                          <input
                            type="text"
                            value={draft.regionName}
                            placeholder={t('admin.wines.pendingIdentity.regionPlaceholder')}
                            onChange={e => setDraft(d => ({ ...d, regionName: e.target.value }))}
                          />
                          <select
                            value={draft.type}
                            aria-label={t('admin.wines.pendingIdentity.typeLabel')}
                            onChange={e => setDraft(d => ({ ...d, type: e.target.value }))}
                          >
                            <option value="">{t('admin.wines.pendingIdentity.noType')}</option>
                            {WINE_TYPES.map(v => <option key={v} value={v}>{t(`statistics.typeLabels.${v}`, v)}</option>)}
                          </select>
                        </div>
                      ) : (
                        <span style={{ fontSize: '0.85rem' }}>
                          {[w.countryName, w.regionName].filter(Boolean).join(' · ') || '—'}
                          <div style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary, #666)' }}>
                            {w.type ? [w.type, w.colour].filter(Boolean).map((v) => t(`statistics.typeLabels.${v}`, v)).join(' · ') : <em>{t('admin.wines.pendingIdentity.noType')}</em>}
                          </div>
                        </span>
                      )}
                    </td>
                    <td style={{ ...tdStyle, fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                      {w.createdVia || '—'}
                      <div style={{ color: 'var(--color-text-secondary, #888)' }}>
                        {t('admin.wines.pendingIdentity.bottles', { n: w.bottleCount })}
                      </div>
                    </td>
                    <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>
                      {editing === w._id ? (
                        <>
                          <button className="btn btn-primary btn-sm" disabled={saving} onClick={() => save(w._id)}>
                            {saving ? t('common.saving') : (w.unchecked ? t('admin.wines.pendingIdentity.saveAndPublish') : t('common.save'))}
                          </button>{' '}
                          <button className="btn btn-secondary btn-sm" disabled={saving} onClick={cancelEdit}>
                            {t('common.cancel')}
                          </button>
                          {rowErrors[w._id] && <div className="alert alert-error" style={{ marginTop: 6 }}>{rowErrors[w._id]}</div>}
                          {duplicates[w._id] && (
                            <button
                              className="btn btn-secondary btn-sm"
                              style={{ marginTop: 6 }}
                              disabled={saving}
                              onClick={() => mergeInto(w._id, duplicates[w._id])}
                            >
                              {t('admin.wines.pendingIdentity.mergeBtn', { wine: [duplicates[w._id].producer, duplicates[w._id].name].filter(Boolean).join(' — ') })}
                            </button>
                          )}
                        </>
                      ) : (
                        <>
                          <button className="btn btn-secondary btn-sm" disabled={saving} onClick={() => startEdit(w)}>
                            {t('admin.wines.pendingIdentity.fixBtn')}
                          </button>{' '}
                          {w.unchecked && w.producer && (
                            <>
                              <button
                                className="btn btn-secondary btn-sm"
                                disabled={saving}
                                title={t('admin.wines.pendingIdentity.publishTitle')}
                                onClick={() => publish(w._id)}
                              >
                                {t('admin.wines.pendingIdentity.publishBtn')}
                              </button>{' '}
                            </>
                          )}
                          {/* A DISPOSITION, not a fix: the row leaves the queue
                              and the wine stays pending and out of the registry.
                              Last resort — ask the bottle's owner first. */}
                          <button
                            /* Deliberately NOT btn-secondary: as a visual peer
                               of "Fix" this is the path of least resistance
                               (one click vs reading a photo and typing), and a
                               queue emptied this way is a queue that stopped
                               working. Muted link styling marks it an escape
                               hatch. */
                            className="btn btn-sm"
                            style={{
                              background: 'none',
                              border: 'none',
                              padding: '0.2rem 0.3rem',
                              textDecoration: 'underline',
                              color: 'var(--color-text-secondary, #666)',
                              fontSize: '0.8rem',
                            }}
                            disabled={saving}
                            title={t('admin.wines.pendingIdentity.unavailableTitle')}
                            onClick={() => setUnavailable(w._id, !w.identityUnavailable)}
                          >
                            {w.identityUnavailable
                              ? t('admin.wines.pendingIdentity.unavailableUndoBtn')
                              : t('admin.wines.pendingIdentity.unavailableBtn')}
                          </button>
                          {rowErrors[w._id] && <div className="alert alert-error" style={{ marginTop: 6 }}>{rowErrors[w._id]}</div>}
                          {duplicates[w._id] && (
                            <button
                              className="btn btn-secondary btn-sm"
                              style={{ marginTop: 6 }}
                              disabled={saving}
                              onClick={() => mergeInto(w._id, duplicates[w._id])}
                            >
                              {t('admin.wines.pendingIdentity.mergeBtn', { wine: [duplicates[w._id].producer, duplicates[w._id].name].filter(Boolean).join(' — ') })}
                            </button>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 12 }}>
          <button className="btn btn-secondary btn-sm" disabled={page <= 1 || loading} onClick={() => moveToPage(page - 1)}>
            {t('common.previous')}
          </button>
          <span style={{ fontSize: '0.85rem' }}>{t('admin.audit.page', { current: page, total: pages })}</span>
          <button className="btn btn-secondary btn-sm" disabled={page >= pages || loading} onClick={() => moveToPage(page + 1)}>
            {t('common.next')}
          </button>
          <span style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary, #888)' }}>
            {t('admin.wines.pendingIdentity.found', { n: total })}
          </span>
        </div>
      )}
    </Modal>
  );
}

export default WinePendingIdentityModal;
