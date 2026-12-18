import { useState, useEffect, useRef } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { adminGetSupportTickets, adminRespondToTicket, adminUpdateTicketStatus } from '../api/admin';
import './AdminSupportTickets.css';
import Icon from '../components/Icon';
import { X } from 'lucide-react';
import { formatDate, formatDateTime } from '../utils/appLocale';

const CATEGORY_LABELS = {
  bug: 'Bug',
  help: 'Help',
  feature: 'Feature',
  other: 'Other',
  beta: 'Beta',
};
const CATEGORY_OPTIONS = ['bug', 'help', 'feature', 'other', 'beta'];

const STATUS_OPTIONS = ['open', 'in_progress', 'closed'];
const STATUS_LABELS = { open: 'Open', in_progress: 'In Progress', closed: 'Closed' };

const CATEGORY_COLOR = {
  bug: 'badge--bug',
  help: 'badge--help',
  feature: 'badge--feature',
  other: 'badge--other',
  beta: 'badge--beta',
};

// Beta feedback names the early-access feature it is about (the server adds
// its English title); the badge says which.
const categoryLabel = (ticket) => (ticket.category === 'beta' && (ticket.featureTitle || ticket.feature)
  ? `Beta · ${ticket.featureTitle || ticket.feature}`
  : CATEGORY_LABELS[ticket.category]);

function AdminSupportTickets() {
  const { apiFetch } = useAuth();
  // ?category=beta&feature=<key> (the link from SuperAdmin → Feature flags)
  // opens the queue on that feature's feedback, every status. Read once, on
  // arrival; the filters below take over from there.
  const [searchParams] = useState(() => new URLSearchParams(window.location.search));
  const [tickets, setTickets] = useState([]);
  const [total, setTotal] = useState(0);
  const [categoryFilter, setCategoryFilter] = useState(() => (CATEGORY_OPTIONS.includes(searchParams.get('category')) ? searchParams.get('category') : ''));
  const [featureFilter, setFeatureFilter] = useState(() => searchParams.get('feature') || '');
  const [statusFilter, setStatusFilter] = useState(() => (searchParams.get('category') ? '' : 'open'));
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [responseText, setResponseText] = useState('');
  const [responseStatus, setResponseStatus] = useState('in_progress');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);
  const detailRef = useRef(null);

  const LIMIT = 20;

  // On a phone the list sits above the detail (one grid column at 768px and
  // below), so a tap on a ticket rendered the conversation below the fold and
  // nothing visibly happened. Bring the panel up under the sticky navbar (the
  // CSS sets scroll-margin-top for it). Keyed on the id so a reply or a status
  // change on the open ticket does not scroll again; desktop keeps both
  // columns in view and never scrolls.
  useEffect(() => {
    const el = detailRef.current;
    if (!selected || !el || typeof el.scrollIntoView !== 'function' || !window.matchMedia) return;
    if (!window.matchMedia('(max-width: 768px)').matches) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
  }, [selected?._id]);

  useEffect(() => {
    fetchTickets();
  }, [statusFilter, categoryFilter, featureFilter, page, apiFetch]); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchTickets = async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page, limit: LIMIT });
      if (statusFilter) params.set('status', statusFilter);
      if (categoryFilter) params.set('category', categoryFilter);
      if (categoryFilter === 'beta' && featureFilter) params.set('feature', featureFilter);
      const res = await adminGetSupportTickets(apiFetch, params.toString());
      const data = await res.json();
      if (!res.ok) return setError(data.error || 'Failed to load tickets');
      setTickets(data.tickets || []);
      setTotal(data.total || 0);
    } catch {
      setError('Network error.');
    } finally {
      setLoading(false);
    }
  };

  const openTicket = (ticket) => {
    setSelected(ticket);
    // Responses APPEND to the conversation now — start each reply blank
    // instead of pre-filling the previous response (which would tempt
    // re-sending the same text as a new thread entry).
    setResponseText('');
    setResponseStatus(ticket.status === 'open' ? 'in_progress' : ticket.status);
    setError(null);
    setSuccess(null);
  };

  const handleRespond = async () => {
    if (!responseText.trim()) return setError('Response is required');
    setSubmitting(true);
    setError(null);
    try {
      const res = await adminRespondToTicket(apiFetch, selected._id, {
        adminResponse: responseText,
        status: responseStatus,
      });
      const data = await res.json();
      if (!res.ok) return setError(data.error || 'Failed to respond');
      setSuccess('Response sent.');
      setSelected(data.ticket);
      fetchTickets();
    } catch {
      setError('Network error.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusOnly = async (ticketId, status) => {
    try {
      const res = await adminUpdateTicketStatus(apiFetch, ticketId, status);
      const data = await res.json();
      if (!res.ok) return;
      if (selected?._id === ticketId) setSelected(data.ticket);
      fetchTickets();
    } catch {
      // silent
    }
  };

  const totalPages = Math.ceil(total / LIMIT);

  return (
    <div className="admin-support">
      <h1>Support Tickets</h1>

      <div className="admin-support-filters">
        <div className="admin-support-tabs">
          {['', ...STATUS_OPTIONS].map(s => (
            <button
              key={s}
              className={statusFilter === s ? 'active' : ''}
              onClick={() => { setStatusFilter(s); setPage(1); setSelected(null); }}
            >
              {s ? STATUS_LABELS[s] : 'All'}
            </button>
          ))}
        </div>
        <select
          className="admin-support-category"
          aria-label="Category"
          value={categoryFilter}
          onChange={e => { setCategoryFilter(e.target.value); setFeatureFilter(''); setPage(1); setSelected(null); }}
        >
          <option value="">All categories</option>
          {CATEGORY_OPTIONS.map(c => <option key={c} value={c}>{c === 'beta' ? 'Beta feedback' : CATEGORY_LABELS[c]}</option>)}
        </select>
        {categoryFilter === 'beta' && featureFilter && (
          <button type="button" className="chip admin-support-feature-chip" onClick={() => { setFeatureFilter(''); setPage(1); setSelected(null); }}>
            Feature: {featureFilter} <Icon icon={X} size="sm" />
          </button>
        )}
        <span className="admin-support-count">{total} ticket{total !== 1 ? 's' : ''}</span>
      </div>

      <div className="admin-support-layout">
        <div className="admin-support-list">
          {loading && <p className="admin-support-loading">Loading…</p>}
          {!loading && tickets.length === 0 && (
            <p className="admin-support-empty">No tickets found.</p>
          )}
          {tickets.map(ticket => (
            <div
              key={ticket._id}
              className={`admin-support-item ${selected?._id === ticket._id ? 'selected' : ''}`}
              onClick={() => openTicket(ticket)}
              role="button"
              tabIndex={0}
              onKeyDown={e => e.key === 'Enter' && openTicket(ticket)}
            >
              <div className="admin-support-item-top">
                <span className={`badge admin-support-badge ${CATEGORY_COLOR[ticket.category]}`}>
                  {categoryLabel(ticket)}
                </span>
                <span className={`badge admin-support-badge status-${ticket.status}`}>
                  {STATUS_LABELS[ticket.status]}
                </span>
              </div>
              <div className="admin-support-item-subject">{ticket.subject}</div>
              <div className="admin-support-item-meta">
                <span>{ticket.user?.username || ticket.user?.email}</span>
                <span>{formatDate(ticket.createdAt)}</span>
              </div>
            </div>
          ))}

          {totalPages > 1 && (
            <div className="admin-support-pagination">
              <button disabled={page === 1} onClick={() => setPage(p => p - 1)}>Prev</button>
              <span>{page} / {totalPages}</span>
              <button disabled={page === totalPages} onClick={() => setPage(p => p + 1)}>Next</button>
            </div>
          )}
        </div>

        <div className="admin-support-detail" ref={detailRef}>
          {!selected ? (
            <p className="admin-support-placeholder">Select a ticket to view details</p>
          ) : (
            <>
              <div className="admin-support-detail-header">
                <h2>{selected.subject}</h2>
                <div className="admin-support-detail-badges">
                  <span className={`badge admin-support-badge ${CATEGORY_COLOR[selected.category]}`}>
                    {categoryLabel(selected)}
                  </span>
                  <span className={`badge admin-support-badge status-${selected.status}`}>
                    {STATUS_LABELS[selected.status]}
                  </span>
                </div>
              </div>

              <div className="admin-support-detail-meta">
                <span>From: <strong>{selected.user?.username}</strong> ({selected.user?.email})</span>
                <span>{formatDate(selected.createdAt)}</span>
              </div>

              <div className="admin-support-message">
                <h4>User message</h4>
                <p>{selected.message}</p>
              </div>

              {(selected.replies || []).length > 0 ? (
                // The conversation thread (admin responses + user follow-ups).
                // Pre-thread tickets fall back to the single-response block.
                (selected.replies || []).map((reply, i) => (
                  <div key={i} className={reply.author === 'admin' ? 'admin-support-existing-response' : 'admin-support-message'}>
                    <h4>{reply.author === 'admin' ? 'Support response' : 'User reply'}</h4>
                    <p>{reply.message}</p>
                    <span className="admin-support-reply-date">
                      {reply.createdAt ? formatDateTime(reply.createdAt) : ''}
                    </span>
                  </div>
                ))
              ) : selected.adminResponse ? (
                <div className="admin-support-existing-response">
                  <h4>Previous response</h4>
                  <p>{selected.adminResponse}</p>
                </div>
              ) : null}

              <div className="admin-support-respond">
                <h4>Reply to user</h4>
                <textarea
                  value={responseText}
                  onChange={e => { setResponseText(e.target.value); setError(null); setSuccess(null); }}
                  rows={5}
                  placeholder="Write your response to the user…"
                  maxLength={5000}
                />
                <div className="admin-support-respond-controls">
                  <select
                    value={responseStatus}
                    onChange={e => setResponseStatus(e.target.value)}
                  >
                    {STATUS_OPTIONS.map(s => (
                      <option key={s} value={s}>{STATUS_LABELS[s]}</option>
                    ))}
                  </select>
                  <button
                    className="btn btn-primary"
                    onClick={handleRespond}
                    disabled={submitting}
                  >
                    {submitting ? 'Sending…' : 'Send Response'}
                  </button>
                  {selected.status !== 'closed' && (
                    <button
                      className="btn btn-secondary"
                      onClick={() => handleStatusOnly(selected._id, 'closed')}
                    >
                      Close ticket
                    </button>
                  )}
                </div>
                {error && <p className="admin-support-error">{error}</p>}
                {success && <p className="admin-support-success">{success}</p>}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default AdminSupportTickets;
