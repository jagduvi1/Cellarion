import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import Modal from './Modal';
import WineSearchPicker from './WineSearchPicker';
import {
  adminGetWineProposals, adminApproveWineProposal, adminRejectWineProposal,
  adminBulkApproveWineProposals, adminBulkRejectWineProposals, adminSetWineNonWine,
} from '../api/admin';
import { formatDate } from '../utils/appLocale';

const PAGE_SIZE = 20;
// The server's bounds on a reject reason (backend routes/admin/wineProposals,
// REJECT_REASON_MIN / REJECT_REASON_MAX), for the single and the bulk reject.
const REJECT_REASON_MIN = 5;
const REJECT_REASON_MAX = 2000;

const KIND_KEYS = {
  field_correction: 'admin.wines.proposals.kindFieldCorrection',
  merge: 'admin.wines.proposals.kindMerge',
  non_wine: 'admin.wines.proposals.kindNonWine',
};

const FIELD_KEYS = {
  producer: 'admin.wines.proposals.fields.producer',
  name: 'admin.wines.proposals.fields.name',
  appellation: 'admin.wines.proposals.fields.appellation',
  region: 'admin.wines.proposals.fields.region',
  country: 'admin.wines.proposals.fields.country',
  classification: 'admin.wines.proposals.fields.classification',
  // Type and grapes are proposable too. Grapes arrive as a
  // joined string from the route, so the generic diff row renders them as-is.
  type: 'admin.wines.proposals.fields.type',
  // The colour of a sparkling/dessert/fortified wine.
  colour: 'admin.wines.proposals.fields.colour',
  grapes: 'admin.wines.proposals.fields.grapes',
  // The term a wine is known by when its label prints none: "term (source)"
  // on both sides, with the page that names the proposed term as a link.
  sweetnessStyle: 'admin.wines.proposals.fields.sweetnessStyle',
};

const wineLabel = (w) => (w ? [w.producer, w.name].filter(Boolean).join(' — ') : null);

/**
 * Admin review queue for sommelier correction PROPOSALS (identity-field fixes,
 * merges, non-wine flags — filed from the maturity queue via the MCP tool
 * propose_wine_correction). Identity fields stay human-gated because curator
 * assertions on producer/name have been confidently wrong; this modal shows
 * the per-field diff + evidence so the admin applies or rejects in one click
 * instead of re-typing research out of a prose ticket.
 *
 * Interlocks follow WineFragmentationModal exactly: functional state updaters
 * (never derive the new list from the render closure after an await), EVERY
 * action button + pagination + filter switch disabled while a POST is pending,
 * and the offset-drain pagination for rows this session removed from the
 * pending view.
 *
 * Styling follows its siblings: generic classes + inline layout, no bespoke
 * stylesheet.
 *
 * Props: apiFetch (from useAuth()), onClose(), onChanged?() — fired after any
 * decision so the opener can refresh its pending badge.
 */
function WineProposalsModal({ apiFetch, onClose, onChanged }) {
  const { t } = useTranslation();
  const [statusView, setStatusView] = useState('pending'); // 'pending' | 'decided'
  const [items, setItems] = useState(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [pendingCount, setPendingCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [pendingId, setPendingId] = useState(null); // proposal id (or 'bulk') with a POST in flight
  const [rejectingId, setRejectingId] = useState(null); // row showing the inline reason input
  const [rejectReason, setRejectReason] = useState('');
  // With the rejection of a member's field correction: the wine their bottle
  // belongs to instead (optional). Their bottle page then offers the move.
  const [rejectMoveTo, setRejectMoveTo] = useState(null);
  // Bulk selection (pending view only). rowErrors carries per-proposal
  // failures from the last bulk call — failed rows STAY listed and selected
  // with their reason shown, so nothing silently drops out of the batch.
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [bulkRejecting, setBulkRejecting] = useState(false); // shared-reason input visible
  const [bulkReason, setBulkReason] = useState('');
  const [rowErrors, setRowErrors] = useState({});
  // Rows whose approve needs a producer-spelling pick, learned from a 409 or a
  // bulk result: { [proposalId]: { proposed, spellings } }. The list sends the
  // same up front on the producer diff row (diff.producer.otherSpellings).
  const [spellingSplits, setSpellingSplits] = useState({});
  const fetchGen = useRef(0);
  // Rows this session decided leave the pending view — the set shrinks under a
  // fixed page*limit offset, so subtract what we removed (the fragmentation
  // modal's drain pattern). The decided view is append-only here: no drain.
  const decidedDelta = useRef(0);

  // `keepError`: a reload that answers an error the admin should still read
  // (the split they picked from was resolved meanwhile) leaves the banner up.
  const fetchPage = useCallback(async (p, { keepError = false } = {}) => {
    const gen = ++fetchGen.current;
    setLoading(true);
    if (!keepError) setError(null);
    try {
      const drained = statusView === 'pending' ? decidedDelta.current : 0;
      const offset = Math.max(0, (p - 1) * PAGE_SIZE - drained);
      const params = new URLSearchParams({ status: statusView, offset, limit: PAGE_SIZE });
      const res = await adminGetWineProposals(apiFetch, params);
      const data = await res.json().catch(() => ({}));
      // A newer fetch (view/page change) started while this one was in flight.
      if (gen !== fetchGen.current) return;
      if (!res.ok) {
        setError(data.error || t('admin.wines.proposals.loadError'));
        return;
      }
      setItems(data.proposals || []);
      setTotal(data.total || 0);
      setPages(data.pages || 1);
      setPendingCount(data.pendingCount || 0);
      // A fresh page is a fresh selection — post-bulk failure state is set
      // AFTER the bulk call returns and never triggers a refetch itself.
      setSelectedIds(new Set());
      setRowErrors({});
      setSpellingSplits({});
    } catch {
      if (gen === fetchGen.current) setError(t('common.networkError'));
    } finally {
      if (gen === fetchGen.current) setLoading(false);
    }
  }, [apiFetch, statusView, t]);

  useEffect(() => { fetchPage(page); }, [fetchPage, page]);

  const switchView = (v) => {
    // Blocked while a decision is in flight (belt to the button-disable braces
    // below): its resolve would drain rows out of the wrong view's list.
    if (v === statusView || pendingId) return;
    decidedDelta.current = 0;
    setStatusView(v);
    setItems(null);
    setRejectingId(null);
    setRejectReason('');
    setSelectedIds(new Set());
    setBulkRejecting(false);
    setBulkReason('');
    setRowErrors({});
    setSpellingSplits({});
    setPage(1);
  };

  // Shared post-decision bookkeeping for the pending view: drop the row(s) via
  // functional updaters and refill the page when it drained empty.
  const removeDecidedRows = (ids) => {
    const gone = new Set(ids);
    decidedDelta.current += gone.size;
    setItems(prev => (prev || []).filter(x => !gone.has(x._id)));
    // Decided rows leave the SELECTION too: a row approved via its own button
    // would keep its id in selectedIds, inflating the count and making the
    // next bulk call send an already-decided id whose 409 lands as an error
    // on a row no longer rendered. (After a bulk call,
    // applyBulkResults re-sets the selection to the failed ids — functional
    // updates apply in order, so that write wins, as intended.)
    setSelectedIds(prev => {
      const next = new Set(prev);
      for (const id of gone) next.delete(id);
      return next;
    });
    setRowErrors(prev => {
      const next = { ...prev };
      for (const id of gone) delete next[id];
      return next;
    });
    setSpellingSplits(prev => {
      const next = { ...prev };
      for (const id of gone) delete next[id];
      return next;
    });
    setTotal(prev => Math.max(0, prev - gone.size));
    setPendingCount(prev => Math.max(0, prev - gone.size));
    // The drain check may use the closure: every interleaving path (second
    // decision, view switch, page change) is disabled while one is pending.
    const remaining = (items || []).filter(x => !gone.has(x._id)).length;
    if (remaining === 0 && total - gone.size > 0) {
      if (page > 1) setPage(p => p - 1);
      else fetchPage(1);
    }
  };
  const removeDecidedRow = (id) => removeDecidedRows([id]);

  // An applied non-wine flag — usually applied by the curator on filing — is
  // lifted here. The row stays in the decided list; only its wine changes.
  const restoreWine = async (proposal) => {
    setPendingId(proposal._id);
    setError(null);
    setRowErrors(prev => { const next = { ...prev }; delete next[proposal._id]; return next; });
    try {
      const res = await adminSetWineNonWine(apiFetch, proposal.wineDefinition._id, false);
      if (res.ok) {
        setItems(prev => (prev || []).map(x => (x._id === proposal._id
          ? { ...x, wineDefinition: { ...x.wineDefinition, nonWine: false } }
          : x)));
        onChanged?.();
      } else {
        const data = await res.json().catch(() => ({}));
        setRowErrors(prev => ({ ...prev, [proposal._id]: data.error || t('admin.wines.proposals.restoreWineError') }));
      }
    } catch {
      setRowErrors(prev => ({ ...prev, [proposal._id]: t('common.networkError') }));
    } finally {
      setPendingId(null);
    }
  };

  // `spelling` is the admin's pick for a producer-spelling split (see
  // adminApproveWineProposal); absent for every other approve.
  const approve = async (proposal, spelling) => {
    // Approving supersedes a half-typed reject on the same row — close the
    // input so the in-flight labels can't point at the wrong action.
    if (rejectingId === proposal._id) { setRejectingId(null); setRejectReason(''); }
    setPendingId(proposal._id);
    setError(null);
    try {
      const res = await adminApproveWineProposal(apiFetch, proposal._id, spelling);
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        removeDecidedRow(proposal._id);
        onChanged?.();
      } else {
        setError(data.error || t('admin.wines.proposals.approveError'));
        if (data.code === 'producer_spelling_split' && Array.isArray(data.spellings)) {
          // Still pending — offer the pick right on the row.
          setSpellingSplits(prev => ({ ...prev, [proposal._id]: { proposed: data.proposed, spellings: data.spellings } }));
        } else if (data.code === 'producer_spelling_gone') {
          // The split the picks were offered for was resolved meanwhile: drop
          // the stale picks and reload so the row shows the plain Approve.
          setSpellingSplits(prev => { const next = { ...prev }; delete next[proposal._id]; return next; });
          fetchPage(page, { keepError: true });
        } else if (res.status === 409 && !data.code) {
          // Another admin decided it first — refresh so the stale row leaves
          // the list instead of inviting a second click. (A 409 with a code
          // is about THIS decision — a spelling or rename conflict — and the
          // row stays for the admin to act on.)
          fetchPage(page);
        }
      }
    } catch {
      setError(t('common.networkError'));
    } finally {
      setPendingId(null);
    }
  };

  const reject = async (proposal) => {
    const reason = rejectReason.trim();
    if (reason.length < REJECT_REASON_MIN) {
      setError(t('admin.wines.proposals.rejectReasonRequired'));
      return;
    }
    setPendingId(proposal._id);
    setError(null);
    try {
      const moveTo = proposal.kind === 'field_correction' ? rejectMoveTo?._id || null : null;
      const res = await adminRejectWineProposal(apiFetch, proposal._id, reason, moveTo);
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setRejectingId(null);
        setRejectReason('');
        setRejectMoveTo(null);
        removeDecidedRow(proposal._id);
        onChanged?.();
      } else {
        setError(data.error || t('admin.wines.proposals.rejectError'));
        if (res.status === 409) fetchPage(page);
      }
    } catch {
      setError(t('common.networkError'));
    } finally {
      setPendingId(null);
    }
  };

  // ── Bulk selection + decisions (pending view only) ─────────────────────────
  const toggleSelected = (id) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const pendingOnPage = (items || []).filter(x => x.status === 'pending');
  const allOnPageSelected = pendingOnPage.length > 0 && pendingOnPage.every(x => selectedIds.has(x._id));
  const toggleSelectAll = () => {
    setSelectedIds(allOnPageSelected ? new Set() : new Set(pendingOnPage.map(x => x._id)));
  };

  // Shared result handling: successful rows drain in ONE bookkeeping pass;
  // failed rows stay listed AND selected with their per-row reason shown —
  // deliberately no auto-refetch, so nothing the admin was deciding on moves
  // under them.
  const applyBulkResults = (results) => {
    const okIds = results.filter(r => r.ok).map(r => r.proposalId);
    const failed = results.filter(r => !r.ok);
    if (okIds.length) {
      removeDecidedRows(okIds);
      onChanged?.();
    }
    setSelectedIds(new Set(failed.map(f => f.proposalId)));
    // A batch cannot carry a spelling pick: those rows get the choice on the row.
    const splits = failed.filter(f => f.code === 'producer_spelling_split' && Array.isArray(f.spellings));
    if (splits.length) {
      setSpellingSplits(prev => ({
        ...prev,
        ...Object.fromEntries(splits.map(f => [f.proposalId, { proposed: f.proposed, spellings: f.spellings }])),
      }));
    }
    if (failed.length) {
      setRowErrors(Object.fromEntries(failed.map(f => [f.proposalId, f.error])));
      setError(t('admin.wines.proposals.bulkPartial', { ok: okIds.length, failed: failed.length }));
    } else {
      setRowErrors({});
    }
  };

  const bulkApprove = async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    setPendingId('bulk');
    setError(null);
    try {
      const res = await adminBulkApproveWineProposals(apiFetch, ids);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || t('admin.wines.proposals.approveError'));
        return;
      }
      applyBulkResults(data.results || []);
    } catch {
      setError(t('common.networkError'));
    } finally {
      setPendingId(null);
    }
  };

  const bulkReject = async () => {
    const ids = [...selectedIds];
    const reason = bulkReason.trim();
    if (ids.length === 0) return;
    if (reason.length < REJECT_REASON_MIN) {
      setError(t('admin.wines.proposals.rejectReasonRequired'));
      return;
    }
    setPendingId('bulk');
    setError(null);
    try {
      const res = await adminBulkRejectWineProposals(apiFetch, ids, reason);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || t('admin.wines.proposals.rejectError'));
        return;
      }
      setBulkRejecting(false);
      setBulkReason('');
      applyBulkResults(data.results || []);
    } catch {
      setError(t('common.networkError'));
    } finally {
      setPendingId(null);
    }
  };

  const kindBadgeStyle = {
    fontSize: '0.7rem', fontWeight: 600, padding: '0.1rem 0.45rem',
    borderRadius: 'var(--radius-sm)', background: 'var(--color-warning-bg)',
    border: '1px solid var(--color-warning-border)', whiteSpace: 'nowrap',
  };
  const boxStyle = {
    border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)',
    padding: '0.65rem 0.85rem',
  };
  const diffRowStyle = {
    display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline',
    padding: '0.15rem 0', fontSize: '0.85rem',
  };
  const mutedStyle = { color: 'var(--color-text-muted)' };

  // A producer change the registry already spells differently: from a 409 or
  // a bulk result, else from the list's own diff row.
  const splitOf = (p) => spellingSplits[p._id]
    || (p.status === 'pending' && p.diff?.producer?.otherSpellings?.length
      ? { proposed: p.diff.producer.proposed, spellings: p.diff.producer.otherSpellings }
      : null);
  const spellingLabel = (s) => t('admin.wines.proposals.spellingCount', { spelling: s.spelling, count: s.count });

  return (
    <Modal title={t('admin.wines.proposals.title')} onClose={onClose} wide>
      <p style={{ ...mutedStyle, fontSize: '0.85rem', marginTop: 0 }}>
        {t('admin.wines.proposals.explainer')}
      </p>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <button
          type="button"
          className={`btn ${statusView === 'pending' ? 'btn-primary' : 'btn-secondary'} btn-small`}
          disabled={!!pendingId}
          onClick={() => switchView('pending')}
        >
          {t('admin.wines.proposals.viewPending', { count: pendingCount })}
        </button>
        <button
          type="button"
          className={`btn ${statusView === 'decided' ? 'btn-primary' : 'btn-secondary'} btn-small`}
          disabled={!!pendingId}
          onClick={() => switchView('decided')}
        >
          {t('admin.wines.proposals.viewDecided')}
        </button>
        {items !== null && !loading && (
          <span style={{ fontSize: '0.85rem', marginLeft: 'auto' }}>
            {t('admin.wines.proposals.count', { count: total })}
          </span>
        )}
      </div>

      {statusView === 'pending' && pendingOnPage.length > 0 && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
          marginBottom: 12, padding: '0.45rem 0.65rem',
          border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)',
        }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.85rem', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={allOnPageSelected}
              disabled={!!pendingId}
              onChange={toggleSelectAll}
            />
            {t('admin.wines.proposals.selectAllPage')}
          </label>
          <span style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
            {t('admin.wines.proposals.selectedCount', { count: selectedIds.size })}
          </span>
          <button
            type="button"
            className="btn btn-primary btn-small"
            disabled={!!pendingId || selectedIds.size === 0}
            onClick={bulkApprove}
          >
            {pendingId === 'bulk' && !bulkRejecting
              ? t('admin.wines.proposals.bulkApproving')
              : t('admin.wines.proposals.approveSelected', { count: selectedIds.size })}
          </button>
          {bulkRejecting ? (
            <>
              <input
                type="text"
                value={bulkReason}
                onChange={(e) => setBulkReason(e.target.value)}
                placeholder={t('admin.wines.proposals.bulkRejectPlaceholder')}
                maxLength={REJECT_REASON_MAX}
                disabled={!!pendingId}
                style={{ flex: '1 1 220px', minWidth: 180 }}
              />
              <button
                type="button"
                className="btn btn-secondary btn-small"
                disabled={!!pendingId || selectedIds.size === 0}
                onClick={bulkReject}
              >
                {pendingId === 'bulk'
                  ? t('admin.wines.proposals.bulkRejecting')
                  : t('admin.wines.proposals.rejectConfirm')}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-small"
                disabled={!!pendingId}
                onClick={() => { setBulkRejecting(false); setBulkReason(''); }}
              >
                {t('common.cancel')}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-secondary btn-small"
              disabled={!!pendingId || selectedIds.size === 0}
              onClick={() => setBulkRejecting(true)}
            >
              {t('admin.wines.proposals.rejectSelected', { count: selectedIds.size })}
            </button>
          )}
        </div>
      )}

      {error && <div className="alert alert-error" style={{ marginBottom: 12 }}>{error}</div>}

      {loading || items === null ? (
        <div className="loading">{t('common.loading')}</div>
      ) : items.length === 0 ? (
        <div className="empty-state">
          <p>
            {statusView === 'pending'
              ? t('admin.wines.proposals.emptyPending')
              : t('admin.wines.proposals.emptyDecided')}
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {items.map(p => (
            <div key={p._id} style={boxStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                {p.status === 'pending' && (
                  <input
                    type="checkbox"
                    checked={selectedIds.has(p._id)}
                    disabled={!!pendingId}
                    onChange={() => toggleSelected(p._id)}
                    aria-label={t('admin.wines.proposals.selectRow')}
                  />
                )}
                <span style={kindBadgeStyle}>{t(KIND_KEYS[p.kind] || KIND_KEYS.field_correction)}</span>
                {p.wineDefinition ? (
                  <Link to={`/wines/${p.wineDefinition._id}`} target="_blank" rel="noopener noreferrer">
                    <strong>{wineLabel(p.wineDefinition)}</strong>
                  </Link>
                ) : (
                  <strong style={mutedStyle}>
                    {wineLabel(p.currentSnapshot) || t('admin.wines.proposals.wineGone')}
                  </strong>
                )}
                {p.status !== 'pending' && (
                  <span style={{ ...kindBadgeStyle, background: 'var(--color-surface, #f4f4f4)', border: '1px solid var(--color-border)' }}>
                    {p.status === 'approved'
                      ? t('admin.wines.proposals.statusApproved')
                      : p.status === 'closed'
                        ? t('admin.wines.proposals.statusClosed')
                        : t('admin.wines.proposals.statusRejected')}
                  </span>
                )}
              </div>

              {p.kind === 'field_correction' && p.diff && Object.entries(p.diff).map(([field, d]) => (
                <div key={field} style={diffRowStyle}>
                  <span style={{ ...mutedStyle, minWidth: 90 }}>{t(FIELD_KEYS[field] || field)}</span>
                  <span style={{ textDecoration: 'line-through', ...mutedStyle }}>{d.current || '—'}</span>
                  <span aria-hidden="true">→</span>
                  <strong>{d.proposed}</strong>
                  {/* A sweetness style names its page: the reviewer opens it
                      to see that it uses the term for this wine. */}
                  {d.url && (
                    <a href={d.url} target="_blank" rel="noopener noreferrer nofollow" style={{ fontSize: '0.78rem' }}>
                      {t('admin.wines.proposals.styleSource', 'the page that names it')}
                    </a>
                  )}
                  {/* Drift: the wine changed since the somm looked at it — the
                      snapshot is what they judged, so flag the difference. */}
                  {p.currentSnapshot && p.currentSnapshot[field] !== d.current && (
                    <em style={{ ...mutedStyle, fontSize: '0.78rem' }}>
                      {t('admin.wines.proposals.drift', { value: p.currentSnapshot[field] || '—' })}
                    </em>
                  )}
                  {/* A variety the submitter knowingly added as new: approving
                      refuses it until the taxonomy has it, so say so up front. */}
                  {Array.isArray(d.unknown) && d.unknown.length > 0 && (
                    <em style={{ flexBasis: '100%', fontSize: '0.78rem', color: 'var(--color-warning)' }}>
                      {t('admin.wines.proposals.unknownGrapes', 'Not in the grape taxonomy yet: {{names}} — add it under Taxonomy first, then approve.', { names: d.unknown.join(', ') })}
                    </em>
                  )}
                  {/* Approving would spell this producer two ways in the
                      registry — say so here, the pick is on the buttons below. */}
                  {field === 'producer' && splitOf(p) && (
                    <em style={{ flexBasis: '100%', fontSize: '0.78rem', color: 'var(--color-warning)' }}>
                      {t('admin.wines.proposals.otherSpellings', { spellings: splitOf(p).spellings.map(spellingLabel).join(', ') })}
                    </em>
                  )}
                </div>
              ))}

              {p.kind === 'merge' && (
                <div style={diffRowStyle}>
                  <span style={mutedStyle}>{t('admin.wines.proposals.mergeInto')}</span>
                  {p.mergeTarget ? (
                    <Link to={`/wines/${p.mergeTarget._id}`} target="_blank" rel="noopener noreferrer">
                      <strong>{wineLabel(p.mergeTarget)}</strong>
                    </Link>
                  ) : (
                    <em style={mutedStyle}>{t('admin.wines.proposals.wineGone')}</em>
                  )}
                </div>
              )}

              {p.kind === 'non_wine' && (
                <div style={{ ...diffRowStyle, ...mutedStyle }}>
                  {t('admin.wines.proposals.nonWineLine')}
                </div>
              )}

              <div style={{ fontSize: '0.85rem', margin: '0.35rem 0' }}>
                {p.reason}
              </div>

              {/* Later filings by the same proposer (each with its own reason and
                  evidence) — the reason above backs the original fields only. */}
              {(p.amendments || []).map((a, i) => (
                <div key={i} className="wp-amendment" style={{ fontSize: '0.85rem', margin: '0.35rem 0 0.35rem 0.75rem', paddingLeft: '0.5rem', borderLeft: '2px solid var(--color-border, #ccc)' }}>
                  <div style={mutedStyle}>
                    {t('admin.wines.proposals.amendment', {
                      date: formatDate(a.at),
                      fields: (a.fields || []).map((f) => t(FIELD_KEYS[f] || f, f)).join(', '),
                    })}
                    {a.evidenceUrl && (
                      <>
                        {' · '}
                        <a href={a.evidenceUrl} target="_blank" rel="noopener noreferrer">
                          {t('admin.wines.proposals.evidence')}
                        </a>
                      </>
                    )}
                  </div>
                  <div>{a.reason}</div>
                </div>
              ))}

              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: '0.8rem', ...mutedStyle }}>
                {p.evidenceUrl && (
                  <a href={p.evidenceUrl} target="_blank" rel="noopener noreferrer">
                    {t('admin.wines.proposals.evidence')}
                  </a>
                )}
                <span>
                  {t('admin.wines.proposals.proposedBy', {
                    name: p.proposer?.username || '—',
                    date: formatDate(p.createdAt),
                  })}
                </span>
                {p.status === 'approved' && p.appliedNote && <span>{p.appliedNote}</span>}
                {p.status === 'rejected' && p.rejectReason && (
                  <span>{t('admin.wines.proposals.rejectedWith', { reason: p.rejectReason })}</span>
                )}
                {p.status === 'rejected' && p.moveBottleTo && (
                  <span>{t('admin.wines.proposals.rejectedMoveTo', { wine: [p.moveBottleTo.producer, p.moveBottleTo.name].filter(Boolean).join(' — ') })}</span>
                )}
                {/* Closed by a merge or a delete, not by a reviewer: the reason
                    already reads "Closed automatically: …" and names the keeper. */}
                {p.status === 'closed' && p.rejectReason && <span>{p.rejectReason}</span>}
              </div>

              {rowErrors[p._id] && (
                <div className="alert alert-error" style={{ marginTop: 6, padding: '0.35rem 0.6rem', fontSize: '0.8rem' }}>
                  {rowErrors[p._id]}
                </div>
              )}

              {p.status === 'pending' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                  {pendingId === p._id && rejectingId !== p._id && splitOf(p) ? (
                    <span style={mutedStyle}>{t('admin.wines.proposals.approving')}</span>
                  ) : splitOf(p) ? (
                    <>
                      {/* One spelling per producer: the registry's, or the
                          proposed one for the wines under a spelling the admin
                          names — never "all of them" blind, because two real
                          estates can share a key — or both kept apart. */}
                      {splitOf(p).spellings.map(s => (
                        <span key={s.spelling} style={{ display: 'contents' }}>
                          <button
                            type="button"
                            className="btn btn-primary btn-small"
                            disabled={!!pendingId}
                            onClick={() => approve(p, { producerSpelling: 'existing', existingSpelling: s.spelling })}
                            title={t('admin.wines.proposals.approveWithExistingTitle')}
                          >
                            {t('admin.wines.proposals.approveWithExisting', { spelling: s.spelling })}
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-small"
                            disabled={!!pendingId}
                            onClick={() => approve(p, { producerSpelling: 'renameAll', renameSpellings: [s.spelling] })}
                            title={t('admin.wines.proposals.approveRenameTitle', { from: s.spelling })}
                          >
                            {t('admin.wines.proposals.approveRename', { from: s.spelling, to: splitOf(p).proposed })}
                          </button>
                        </span>
                      ))}
                      <button
                        type="button"
                        className="btn btn-secondary btn-small"
                        disabled={!!pendingId}
                        onClick={() => approve(p, { producerSpelling: 'proposed' })}
                        title={t('admin.wines.proposals.approveKeepBothTitle')}
                      >
                        {t('admin.wines.proposals.approveKeepBoth')}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary btn-small"
                      disabled={!!pendingId}
                      onClick={() => approve(p)}
                      title={t('admin.wines.proposals.approveTitle')}
                    >
                      {pendingId === p._id && rejectingId !== p._id
                        ? t('admin.wines.proposals.approving')
                        : t('admin.wines.proposals.approve')}
                    </button>
                  )}
                  {rejectingId === p._id ? (
                    <>
                      <input
                        type="text"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder={t('admin.wines.proposals.rejectPlaceholder')}
                        maxLength={REJECT_REASON_MAX}
                        disabled={!!pendingId}
                        style={{ flex: '1 1 220px', minWidth: 180 }}
                      />
                      {/* A member's fix whose bottle is another wine: name it,
                          and their bottle page offers the move in one step. */}
                      {p.kind === 'field_correction' && (
                        <div style={{ flex: '1 1 100%', fontSize: '0.78rem' }}>
                          <span>{t('admin.wines.proposals.rejectMoveToLabel')}</span>
                          <div style={{ marginTop: 3 }}>
                            <WineSearchPicker selected={rejectMoveTo} onSelect={setRejectMoveTo} placeholder={t('admin.wines.ownerInquiries.moveToPlaceholder')} />
                          </div>
                        </div>
                      )}
                      <button
                        type="button"
                        className="btn btn-secondary btn-small"
                        disabled={!!pendingId}
                        onClick={() => reject(p)}
                      >
                        {pendingId === p._id
                          ? t('admin.wines.proposals.rejecting')
                          : t('admin.wines.proposals.rejectConfirm')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-small"
                        disabled={!!pendingId}
                        onClick={() => { setRejectingId(null); setRejectReason(''); setRejectMoveTo(null); }}
                      >
                        {t('common.cancel')}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-secondary btn-small"
                      disabled={!!pendingId}
                      onClick={() => { setRejectingId(p._id); setRejectReason(''); setRejectMoveTo(null); }}
                    >
                      {t('admin.wines.proposals.reject')}
                    </button>
                  )}
                </div>
              )}

              {p.status === 'approved' && p.kind === 'non_wine' && p.wineDefinition && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                  {p.wineDefinition.nonWine ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-small"
                      disabled={!!pendingId}
                      onClick={() => restoreWine(p)}
                      title={t('admin.wines.proposals.restoreWineTitle')}
                    >
                      {pendingId === p._id
                        ? t('admin.wines.proposals.restoringWine')
                        : t('admin.wines.proposals.restoreWine')}
                    </button>
                  ) : (
                    <span style={{ ...mutedStyle, fontSize: '0.8rem' }}>{t('admin.wines.proposals.restoredWine')}</span>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {items !== null && pages > 1 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
          <button type="button" className="btn btn-secondary btn-small"
            disabled={page <= 1 || loading || !!pendingId} onClick={() => setPage(p => p - 1)}>
            {t('common.previous')}
          </button>
          <span style={{ fontSize: '0.85rem' }}>{t('admin.audit.page', { current: page, total: pages })}</span>
          <button type="button" className="btn btn-secondary btn-small"
            disabled={page >= pages || loading || !!pendingId} onClick={() => setPage(p => p + 1)}>
            {t('common.next')}
          </button>
        </div>
      )}
    </Modal>
  );
}

export default WineProposalsModal;
