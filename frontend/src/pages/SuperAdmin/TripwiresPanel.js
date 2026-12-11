import { useState, useEffect } from 'react';
import { adminGetTripwires, adminAddTripwire, adminRemoveTripwire } from '../../api/admin';
import { fmtDate } from './helpers';

// Tripwire accounts (backend services/tripwires): member accounts nobody uses,
// kept as bait. The security watch emails the contact address at once about
// whatever such an account does and every try at its credentials.
export default function TripwiresPanel({ apiFetch }) {
  const [state, setState] = useState(null);
  const [username, setUsername] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    let current = true;
    adminGetTripwires(apiFetch)
      .then(async (r) => {
        // An error page (a proxy's 502) is not JSON: say it failed, not why it would not parse.
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d?.error || 'Failed to load');
        if (current) setState(d);
      })
      .catch((err) => { if (current) setMsg({ ok: false, text: err?.message || 'Failed to load' }); });
    return () => { current = false; };
  }, [apiFetch]);

  const change = async (request, done) => {
    setSaving(true);
    setMsg(null);
    try {
      const res = await request();
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg({ ok: false, text: d.error || 'Save failed' });
      } else {
        setState(d);
        setMsg({ ok: true, text: done });
        setUsername('');
      }
    } catch {
      setMsg({ ok: false, text: 'Network error' });
    } finally {
      setSaving(false);
    }
  };

  const add = (e) => {
    e.preventDefault();
    if (!username.trim()) return;
    change(() => adminAddTripwire(apiFetch, username.trim()), 'Added. Sign in to it once to see the email arrive.');
  };
  const remove = (account) => change(() => adminRemoveTripwire(apiFetch, account.id), 'Removed');

  const accounts = state?.accounts || [];

  return (
    <div className="sa-panel" style={{ marginBottom: 16 }}>
      <div className="sa-panel-header">
        <span className="sa-panel-title">Tripwire accounts</span>
        {state && <span style={{ fontSize: 10, color: 'var(--sa-text-dim)' }}>{accounts.length} set</span>}
      </div>
      <div className="sa-panel-body">
        <div style={{ fontSize: 11, color: 'var(--sa-text-dim)', marginBottom: 12 }}>
          A member account that nobody uses, kept as bait. Nobody has a reason to sign in to it, ask for its
          password or use its API token, so when someone does, they found its name, password or token where only
          an intruder looks: the database, a backup, a file on the server. Whatever the account does, and every
          attempt to sign in to it or reset its password, is emailed to the contact address at once. Make an
          ordinary account with a name nobody would guess, give it a password and an API token, leave those where
          an intruder would find them, then add it here. After that, do not use it yourself. An account that
          holds a role cannot be a tripwire, and a tripwire account is never deleted for being unused.
        </div>
        {state && (
          <form onSubmit={add} style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <input
              className="sa-input"
              aria-label="Username of the account"
              placeholder="Username of the account"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="off"
            />
            <button className="sa-btn" type="submit" disabled={saving || !username.trim()}>
              {saving ? 'Saving...' : 'Add'}
            </button>
          </form>
        )}
        {state?.lost > 0 && (
          <div style={{ fontSize: 11, color: 'var(--sa-red)', marginBottom: 8 }}>
            {state.lost === 1 ? 'One tripwire account no longer exists' : `${state.lost} tripwire accounts no longer exist`}:
            deleted, or the server&apos;s JWT secret changed. Add a new one.
          </div>
        )}
        {state && (accounts.length === 0 ? (
          <div className="sa-empty">No tripwire account is set</div>
        ) : (
          <div className="sa-table-wrap">
            <table className="sa-table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Watched since</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id}>
                    <td className="mono">{a.username}</td>
                    <td className="mono" style={{ whiteSpace: 'nowrap' }}>{fmtDate(a.setAt)}</td>
                    <td style={{ textAlign: 'right' }}>
                      <button className="sa-btn sa-btn-danger" type="button" disabled={saving} onClick={() => remove(a)}>
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        {msg && <div style={{ marginTop: 8, fontSize: 11, color: msg.ok ? 'var(--sa-green)' : 'var(--sa-red)' }}>{msg.text}</div>}
      </div>
    </div>
  );
}
