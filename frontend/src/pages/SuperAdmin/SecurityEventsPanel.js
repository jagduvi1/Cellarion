import { useState, useEffect } from 'react';
import { adminGetSecurityEvents } from '../../api/admin';
import { fmtDate } from './helpers';

// What the security watch reported (backend services/securityWatch): actions
// only an admin takes, and events on accounts that hold a role. The same lines
// go to the contact address by email; the panel says when they cannot.
export default function SecurityEventsPanel({ apiFetch }) {
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let current = true;
    adminGetSecurityEvents(apiFetch)
      .then(async (r) => {
        // An error page (a proxy's 502) is not JSON: say it failed, not why it would not parse.
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d?.error || 'Failed to load');
        if (current) setState(d);
      })
      .catch((err) => { if (current) setError(err?.message || 'Failed to load'); });
    return () => { current = false; };
  }, [apiFetch]);

  const events = state?.events || [];

  return (
    <div className="sa-panel" style={{ marginBottom: 16 }}>
      <div className="sa-panel-header">
        <span className="sa-panel-title">Security watch</span>
        {state && (
          <span style={{ fontSize: 10, color: 'var(--sa-text-dim)' }}>
            {events.length} in the last {state.days} days
          </span>
        )}
      </div>
      <div className="sa-panel-body">
        <div style={{ fontSize: 11, color: 'var(--sa-text-dim)', marginBottom: 12 }}>
          Actions only an admin takes (a role given or taken away, an install setting changed) and what happens
          to accounts that hold a role: a sign-in from a new address, a password change or reset, a new API token,
          a connected assistant. Each one is emailed to the contact address within about a minute. The address a
          request came from is in the audit log below, never in the email.
        </div>
        {state && !state.emailed.mailConfigured && (
          <div style={{ fontSize: 11, color: 'var(--sa-red)', marginBottom: 8 }}>
            Not emailed: no mail server is configured.
          </div>
        )}
        {state && !state.emailed.contactEmailSet && (
          <div style={{ fontSize: 11, color: 'var(--sa-red)', marginBottom: 8 }}>
            Not emailed: no contact address is set (Settings).
          </div>
        )}
        {error && <div style={{ fontSize: 11, color: 'var(--sa-red)' }}>{error}</div>}
        {state && (events.length === 0 ? (
          <div className="sa-empty">Nothing in the last {state.days} days</div>
        ) : (
          <div className="sa-table-wrap">
            <table className="sa-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>What happened</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e, i) => (
                  <tr key={`${e.at}-${i}`}>
                    <td className="mono" style={{ whiteSpace: 'nowrap' }}>{fmtDate(e.at)}</td>
                    {/* A sentence, not a value: it wraps where the table's cells do not. */}
                    <td style={{ whiteSpace: 'normal' }}>{e.text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </div>
  );
}
