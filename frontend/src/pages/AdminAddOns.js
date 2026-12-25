import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import Modal from '../components/Modal';
import { adminGetAddOns, adminStopAddOn, adminStartAddOn, adminRemoveAddOn } from '../api/admin';
import { addOnFieldLabel, addOnRightText, hostOf } from '../config/addOnRights';
import { formatDate, formatNumber } from '../utils/appLocale';
import { friendlyError, messageForResponse } from '../utils/friendlyError';
// The two admin pages that list whose keys are used, and end them, look the same.
import './AdminBridge.css';

// Admin → Add-ons: every add-on with who built it and how much it is used, and the
// switch that stops one. The builder and the members who have it connected are told
// the reason. The rules are the server's (backend services/addOnAdmin).

const DAYS = 30;
const REASON = { min: 10, max: 300 };

function Status({ addOn }) {
  const { t } = useTranslation();
  if (addOn.incomplete) return <span className="badge admin-bridge-pill admin-bridge-pill--revoked">{t('adminAddOns.incomplete', 'Half removed')}</span>;
  if (!addOn.stopped) return <span className="badge admin-bridge-pill admin-bridge-pill--active">{t('adminAddOns.works', 'Works')}</span>;
  return (
    <>
      <span className="badge admin-bridge-pill admin-bridge-pill--revoked">{t('adminAddOns.stopped', 'Stopped')}</span>
      <span className="admin-bridge-sub">
        {formatDate(addOn.stopped.at)}
        <br />
        <span className="admin-bridge-reason">{addOn.stopped.reason}</span>
      </span>
    </>
  );
}

function AddOnRow({ addOn, onAction }) {
  const { t } = useTranslation();
  const link = (address) => <a href={address} target="_blank" rel="noopener noreferrer">{hostOf(address)}</a>;
  const button = (kind, style, label) => (
    <button type="button" className={`btn ${style} btn-small`} onClick={() => onAction({ kind, addOn })}>{label}</button>
  );
  return (
    <tr>
      <td className="admin-bridge-text">
        <strong>{addOn.name}</strong>
        <span className="admin-bridge-sub">{addOn.purpose}</span>
        <span className="admin-bridge-sub">
          {addOn.operator} · {link(addOn.website)} · {addOn.cost}
        </span>
        <details className="admin-bridge-sub">
          <summary>{addOnFieldLabel(t, 'rights')} ({addOn.rights.length})</summary>
          <ul>{addOn.rights.map((right) => <li key={right}>{addOnRightText(t, right).label}</li>)}</ul>
        </details>
      </td>
      <td>
        {addOn.builtIn && t('adminAddOns.ours', 'Our own app')}
        {addOn.owner && (
          <>
            {addOn.owner.username}
            <span className="admin-bridge-sub">{addOn.owner.email}</span>
            {addOn.contactEmail !== addOn.owner.email && <span className="admin-bridge-sub">{addOn.contactEmail}</span>}
          </>
        )}
      </td>
      <td>
        {formatNumber(addOn.members)}
        <span className="admin-bridge-sub">
          {addOn.lastUsedAt ? t('adminAddOns.lastUsed', 'Last used {{date}}', { date: formatDate(addOn.lastUsedAt) }) : t('adminAddOns.neverUsed', 'Never used')}
        </span>
      </td>
      <td>
        {t('adminAddOns.usage', '{{checks}} questions, {{adds}} added, {{newWines}} new wines', {
          checks: formatNumber(addOn.usage.checks), adds: formatNumber(addOn.usage.adds), newWines: formatNumber(addOn.usage.newWines),
        })}
        {addOn.mostWinesInADay !== null && (
          <span className="admin-bridge-sub">{t('adminAddOns.mostWines', 'At most {{number}} different wines in a day', { number: formatNumber(addOn.mostWinesInADay) })}</span>
        )}
      </td>
      <td className={addOn.stopped ? 'admin-bridge-text' : undefined}><Status addOn={addOn} /></td>
      <td className="admin-bridge-buttons">
        {!addOn.incomplete && !addOn.stopped && button('stop', 'btn-danger', t('adminAddOns.stop', 'Stop'))}
        {addOn.stopped && button('start', 'btn-secondary', t('adminAddOns.start', 'Start again'))}
        {!addOn.builtIn && (addOn.stopped || addOn.incomplete) && button('remove', 'btn-danger', t('adminAddOns.remove', 'Remove for good'))}
      </td>
    </tr>
  );
}

/** Stopping, starting or removing one: what it does, the reason for a stop, and the answer when it did not work. */
function ActionDialog({ kind, addOn, onDone, onClose }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const length = reason.trim().length;

  const { title, text, submit, send } = {
    stop: {
      title: t('adminAddOns.stopTitle', 'Stop this add-on'),
      text: t('adminAddOns.stopText', 'It cannot reach any account from now on, and nobody can connect it. Its builder and everybody who has it connected are told, with your reason. You can start it again.'),
      submit: t('adminAddOns.stop', 'Stop'),
      send: () => adminStopAddOn(apiFetch, addOn.clientId, reason.trim()),
    },
    start: {
      title: t('adminAddOns.startTitle', 'Start this add-on again'),
      text: t('adminAddOns.startText', 'It works again at once for everybody who has it connected, and they are told.'),
      submit: t('adminAddOns.start', 'Start again'),
      send: () => adminStartAddOn(apiFetch, addOn.clientId),
    },
    remove: {
      title: t('adminAddOns.removeTitle', 'Remove this add-on for good'),
      text: t('adminAddOns.removeText', 'All its connections end, and somebody else can take its name. This cannot be undone.'),
      submit: t('adminAddOns.remove', 'Remove for good'),
      send: () => adminRemoveAddOn(apiFetch, addOn.clientId),
    },
  }[kind];

  const confirm = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await send();
      if (res.ok) {
        onDone();
        return;
      }
      setError(messageForResponse(res, await res.json().catch(() => null), undefined, t));
    } catch (err) {
      setError(friendlyError(err, t));
    }
    setBusy(false);
  };

  return (
    <Modal title={title} trapFocus onClose={busy ? undefined : onClose} showClose={!busy}>
      <form onSubmit={confirm}>
        <p><strong>{addOn.name}</strong></p>
        <p>{text}</p>
        {kind === 'stop' && (
          <div className="form-group">
            <label htmlFor="add-on-stop-reason">{t('adminAddOns.reason', 'The reason they read')}</label>
            <textarea
              id="add-on-stop-reason"
              className="admin-bridge-textarea"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={REASON.max}
            />
            <div className="admin-bridge-counter">{length}/{REASON.max}</div>
          </div>
        )}
        {error && <div className="admin-bridge-error" role="alert">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>{t('common.cancel', 'Cancel')}</button>
          <button type="submit" className={`btn ${kind === 'start' ? 'btn-primary' : 'btn-danger'}`} disabled={busy || (kind === 'stop' && length < REASON.min)}>
            {submit}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function AdminAddOns() {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [addOns, setAddOns] = useState(null);
  const [error, setError] = useState(null);
  const [action, setAction] = useState(null); // { kind, addOn }: the open dialog

  // The latest read wins; an older answer would show a switch as it was.
  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const res = await adminGetAddOns(apiFetch, DAYS);
      const body = await res.json().catch(() => null);
      if (mine !== seq.current) return;
      if (!res.ok || !body) {
        setError(messageForResponse(res, body, undefined, t));
        return;
      }
      setError(null);
      setAddOns(body.addOns);
    } catch (err) {
      if (mine === seq.current) setError(friendlyError(err, t));
    }
  }, [apiFetch, t]);

  useEffect(() => {
    load();
    return () => { seq.current += 1; };
  }, [load]);

  const done = () => {
    setAction(null);
    load();
  };

  return (
    <div className="admin-bridge-page">
      <div className="admin-bridge-header"><h1>{t('adminAddOns.title', 'Add-ons')}</h1></div>
      <p className="admin-bridge-note">
        {t('adminAddOns.intro', 'Apps and services that members can connect to their account. The use is that of the last {{count}} days.', { count: DAYS })}
      </p>
      {error && <div className="admin-bridge-error" role="alert">{error}</div>}
      {!addOns && !error && <div className="admin-bridge-loading">{t('common.loading', 'Loading...')}</div>}
      {addOns && (
        <div className="admin-bridge-panel">
          {addOns.length === 0 ? (
            <p className="admin-bridge-empty">{t('adminAddOns.none', 'There are no add-ons yet.')}</p>
          ) : (
            <table className="admin-bridge-table">
              <thead>
                <tr>
                  <th>{t('adminAddOns.addOn', 'Add-on')}</th>
                  <th>{t('adminAddOns.builder', 'Builder')}</th>
                  <th>{t('adminAddOns.members', 'Members')}</th>
                  <th>{t('adminAddOns.use', 'Use')}</th>
                  <th>{t('adminAddOns.status', 'Status')}</th>
                  <th>{t('adminAddOns.actions', 'Actions')}</th>
                </tr>
              </thead>
              <tbody>
                {addOns.map((addOn) => <AddOnRow key={addOn.clientId} addOn={addOn} onAction={setAction} />)}
              </tbody>
            </table>
          )}
        </div>
      )}
      {action && <ActionDialog kind={action.kind} addOn={action.addOn} onDone={done} onClose={() => setAction(null)} />}
    </div>
  );
}

export default AdminAddOns;
