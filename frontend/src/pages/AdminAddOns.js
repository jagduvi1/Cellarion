import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import Modal from '../components/Modal';
import AddOnCheckDialog from '../components/AddOnCheckDialog';
import { adminGetAddOns, adminStopAddOn, adminStartAddOn, adminRemoveAddOn, adminTakeMarkBack } from '../api/admin';
import { checkedLabel } from '../config/addOnPlatforms';
import { addOnFieldLabel, addOnRightText, hostOf } from '../config/addOnRights';
import { formatDate, formatNumber } from '../utils/appLocale';
import { friendlyError, messageForResponse } from '../utils/friendlyError';
// The two admin pages that list whose keys are used, and end them, look the same.
import './AdminBridge.css';

// Admin → Add-ons: every add-on with who built it and how much it is used, the switch
// that stops one, and the check of one that asks for it. The builder, and for a stop also
// the members who have it connected, are told the reason. The rules are the server's
// (backend services/addOnAdmin and services/addOnCheck).

const DAYS = 30;
const REASON = { min: 10, max: 300 };

/** The check: whether it waits, when Cellarion said yes, that it is shown as coming soon, or that it has become another one since. */
function Check({ addOn }) {
  const { t } = useTranslation();
  const { state, isShown, isChecked, checkedAt } = addOn.check;
  if (addOn.builtIn || addOn.incomplete) return null;
  return (
    <span className="admin-bridge-sub">
      {state === 'waiting' && <strong>{t('adminAddOns.waits', 'Waits for the check')}<br /></strong>}
      {isChecked && checkedLabel(t, checkedAt)}
      {isShown && !isChecked && t('adminAddOns.soon', 'Shown as coming soon')}
      {state === 'changed' && t('adminAddOns.changed', 'Changed since the check, so it is not shown')}
    </span>
  );
}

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
  const isComing = addOn.check.isShown && !addOn.check.isChecked;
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
        {t('adminAddOns.usage', '{{checks}} questions, {{adds}} added, {{newWines}} new wines, {{drinks}} marked as drunk, {{changes}} changed', {
          checks: formatNumber(addOn.usage.checks), adds: formatNumber(addOn.usage.adds), newWines: formatNumber(addOn.usage.newWines), drinks: formatNumber(addOn.usage.drinks), changes: formatNumber(addOn.usage.changes),
        })}
        {addOn.mostWinesInADay !== null && (
          <span className="admin-bridge-sub">{t('adminAddOns.mostWines', 'At most {{number}} different wines in a day', { number: formatNumber(addOn.mostWinesInADay) })}</span>
        )}
      </td>
      <td className={addOn.stopped ? 'admin-bridge-text' : undefined}><Status addOn={addOn} /><Check addOn={addOn} /></td>
      <td className="admin-bridge-buttons">
        {!addOn.builtIn && !addOn.stopped && addOn.check.state === 'waiting' && button('check', 'btn-primary', t('adminAddOns.look', 'Look at it'))}
        {!addOn.builtIn && isComing && button('unlist', 'btn-secondary', t('adminAddOns.unlist', 'Take it off the list'))}
        {!addOn.builtIn && !isComing && addOn.check.checkedAt && button('unmark', 'btn-secondary', t('adminAddOns.unmark', 'Take the mark back'))}
        {!addOn.incomplete && !addOn.stopped && button('stop', 'btn-danger', t('adminAddOns.stop', 'Stop'))}
        {addOn.stopped && button('start', 'btn-secondary', t('adminAddOns.start', 'Start again'))}
        {!addOn.builtIn && (addOn.stopped || addOn.incomplete) && button('remove', 'btn-danger', t('adminAddOns.remove', 'Remove for good'))}
      </td>
    </tr>
  );
}

/** What needs a reason that somebody reads. */
const WITH_REASON = ['stop', 'unmark', 'unlist'];

/** Stopping, starting or removing one, or taking its mark back or its page off the list: what it does, the reason, and the answer when it did not work. */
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
    unmark: {
      title: t('adminAddOns.unmarkTitle', 'Take the mark back'),
      text: t('adminAddOns.unmarkText', 'Nobody sees its page any more, and it can have no more than 25 members again. Whoever is connected stays connected. The builder reads your reason.'),
      submit: t('adminAddOns.unmark', 'Take the mark back'),
      send: () => adminTakeMarkBack(apiFetch, addOn.clientId, reason.trim()),
    },
    unlist: {
      title: t('adminAddOns.unlistTitle', 'Take this add-on off the list'),
      text: t('adminAddOns.unlistText', 'Nobody sees its page any more. Whoever is connected stays connected. The builder reads your reason.'),
      submit: t('adminAddOns.unlist', 'Take it off the list'),
      send: () => adminTakeMarkBack(apiFetch, addOn.clientId, reason.trim()),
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
        {WITH_REASON.includes(kind) && (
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
          <button type="submit" className={`btn ${kind === 'start' ? 'btn-primary' : 'btn-danger'}`} disabled={busy || (WITH_REASON.includes(kind) && length < REASON.min)}>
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
      // Those that wait for an answer first.
      const waits = (addOn) => (addOn.check.state === 'waiting' ? 0 : 1);
      setAddOns([...body.addOns].sort((a, b) => waits(a) - waits(b)));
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
      {action?.kind === 'check' && <AddOnCheckDialog addOn={action.addOn} onDone={done} onClose={done} />}
      {action && action.kind !== 'check' && <ActionDialog kind={action.kind} addOn={action.addOn} onDone={done} onClose={() => setAction(null)} />}
    </div>
  );
}

export default AdminAddOns;
