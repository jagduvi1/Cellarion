import { useState, useEffect } from 'react';
import { adminGetTicketEmails, adminSaveTicketEmails } from '../../api/admin';

// The email the contact address gets when a support ticket needs an answer
// (backend services/supportTicketNotice). On until turned off here; nothing
// is sent without a mail server and a contact address, and the panel says
// which of the two is missing.
export default function TicketEmailsPanel({ apiFetch }) {
  const [state, setState] = useState(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    let current = true;
    adminGetTicketEmails(apiFetch)
      .then(async (r) => {
        // An error page (a proxy's 502) is not JSON: say it failed, not why it would not parse.
        const d = await r.json().catch(() => ({}));
        // An error body is not a state: no switch is shown for it.
        if (!r.ok) throw new Error(d?.error || 'Failed to load');
        if (current) setState(d);
      })
      .catch((err) => { if (current) setMsg({ ok: false, text: err?.message || 'Failed to load' }); });
    return () => { current = false; };
  }, [apiFetch]);

  const toggle = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const res = await adminSaveTicketEmails(apiFetch, !state.enabled);
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg({ ok: false, text: d.error || 'Save failed' });
      } else {
        setState(prev => ({ ...prev, ...d }));
        setMsg({ ok: true, text: d.enabled ? 'Turned on' : 'Turned off' });
      }
    } catch {
      setMsg({ ok: false, text: 'Network error' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="sa-panel" style={{ marginTop: 16 }}>
      <div className="sa-panel-header">
        <span className="sa-panel-title">Support ticket emails</span>
        {state && (
          <button className="sa-btn" onClick={toggle} disabled={saving}>
            {saving ? 'Saving...' : state.enabled ? 'Turn off' : 'Turn on'}
          </button>
        )}
      </div>
      <div className="sa-panel-body">
        <div style={{ fontSize: 11, color: 'var(--sa-text-dim)', marginBottom: 12 }}>
          One short email to the contact address when a support ticket arrives or its author replies, so a
          ticket never waits unseen. A member's ticket is named by its category only: what they wrote stays
          in the app. A ticket from an admin or sommelier account also names its subject. At most 20 emails
          an hour for member tickets.
        </div>
        {state && (
          <div className="sa-kv">
            <div className="sa-kv-row">
              <span className="sa-kv-key">Status</span>
              <span>{state.enabled ? 'On' : 'Off'}</span>
            </div>
            {!state.mailConfigured && (
              <div className="sa-kv-row">
                <span className="sa-kv-key">Mail</span>
                <span style={{ color: 'var(--sa-red)' }}>Not configured: nothing is sent</span>
              </div>
            )}
            {!state.contactEmailSet && (
              <div className="sa-kv-row">
                <span className="sa-kv-key">Contact address</span>
                <span style={{ color: 'var(--sa-red)' }}>Not set: nothing is sent</span>
              </div>
            )}
          </div>
        )}
        {msg && <div style={{ marginTop: 8, fontSize: 11, color: msg.ok ? 'var(--sa-green)' : 'var(--sa-red)' }}>{msg.text}</div>}
      </div>
    </div>
  );
}
