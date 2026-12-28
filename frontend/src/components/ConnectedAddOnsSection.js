import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { friendlyError, messageForResponse } from '../utils/friendlyError';
import { formatDate } from '../utils/appLocale';
import { addOnFieldLabel, addOnRightText, hostOf } from '../config/addOnRights';
import { listConnectedAddOns, disconnectAddOn } from '../api/addOns';
import Modal from './Modal';

// Connected add-ons (Settings card): what a member has allowed on the approve
// screen (pages/ConnectAddOn), and where they take it back.
//
// It shows itself only when there is one, and it does not ask whether the
// add-ons feature is on: that switch must not hide a connection that is still
// there. The server answers these two calls either way.

/** Its name, and who runs it when that is known: the builder's words, on lines of their own. */
function Facts({ addOn }) {
  const { t } = useTranslation();
  return (
    <>
      <strong>{addOn.name}</strong>
      {addOn.operator && (
        <span className="api-token-meta">
          {addOnFieldLabel(t, 'operator')}: {addOn.operator}
          {addOn.website && <>{' · '}<a href={addOn.website} target="_blank" rel="noopener noreferrer">{hostOf(addOn.website)}</a></>}
        </span>
      )}
    </>
  );
}

function AddOnRow({ addOn, onRemove }) {
  const { t } = useTranslation();
  const facts = [
    t('addOns.connected.since', 'Connected {{date}}', { date: formatDate(addOn.connectedAt) }),
    addOn.lastUsedAt
      ? `${t('settings.apiTokens.lastUsed', 'Last used')} ${formatDate(addOn.lastUsedAt)}`
      : t('settings.apiTokens.neverUsed', 'Never used'),
  ];
  return (
    <li className="api-token-row">
      <div className="api-token-info">
        <Facts addOn={addOn} />
        <span className="api-token-meta">
          {addOnFieldLabel(t, 'rights')}: {addOn.rights.map((right) => addOnRightText(t, right).label).join(' · ')}
        </span>
        <span className="api-token-meta">{facts.join(' · ')}</span>
        {addOn.stopped && (
          <span className="api-token-meta">
            {t('addOns.connected.stopped', 'Cellarion has stopped this add-on. It cannot reach your account now. The reason: {{reason}}', { replace: { reason: addOn.stopped } })}
          </span>
        )}
      </div>
      <button type="button" className="btn btn-danger btn-small" onClick={onRemove}>
        {t('settings.lightControllers.deleteBtn', 'Remove')}
      </button>
    </li>
  );
}

function RemoveDialog({ addOn, onRemoved, onClose }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  // The pressed button is off while the server works, and loses the focus.
  const errorRef = useRef(null);
  useEffect(() => { errorRef.current?.focus(); }, [error]);

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await disconnectAddOn(apiFetch, addOn.clientId);
      // 404: the connection had ended already, which is what was asked for.
      if (res.ok || res.status === 404) {
        onRemoved();
        return;
      }
      setError(messageForResponse(res, await res.json().catch(() => null), undefined, t));
    } catch (err) {
      setError(friendlyError(err, t));
    }
    setBusy(false);
  };

  return (
    <Modal title={t('settings.addOns.removeTitle', 'Remove add-on')} trapFocus onClose={busy ? undefined : onClose} showClose={!busy}>
      {/* Beside our sentences and not in them: a builder could name the add-on so
          that the question says it cannot be removed. */}
      <div className="add-on-list"><div className="api-token-info"><Facts addOn={addOn} /></div></div>
      <p>{t('addOns.connected.removeConfirm', 'Remove this add-on? It loses access to your account at once. What it has added stays.')}</p>
      <p>{t('addOns.connected.keeps', 'What it has received stays with whoever runs it: ask them to delete it.')}</p>
      {error && <div className="alert alert-error" role="alert" ref={errorRef} tabIndex={-1}>{error}</div>}
      <div className="modal-actions">
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
          {t('common.cancel', 'Cancel')}
        </button>
        <button type="button" className="btn btn-danger" onClick={remove} disabled={busy}>
          {busy ? t('settings.lightControllers.deletingBtn', 'Removing…') : t('settings.lightControllers.deleteBtn', 'Remove')}
        </button>
      </div>
    </Modal>
  );
}

export default function ConnectedAddOnsSection() {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();

  const [connected, setConnected] = useState([]);
  const [target, setTarget] = useState(null); // the one the dialog is about

  // The latest read wins; an older answer would bring back what was removed. A
  // read that fails changes nothing, so a first one shows no card.
  const listSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++listSeq.current;
    try {
      const res = await listConnectedAddOns(apiFetch);
      const data = res.ok ? await res.json() : null;
      if (data && seq === listSeq.current) setConnected(data.connected);
    } catch { /* what was read before stays */ }
  }, [apiFetch]);

  useEffect(() => {
    load();
    return () => { listSeq.current += 1; };
  }, [load]);

  const removed = () => {
    setConnected((list) => list.filter((addOn) => addOn.clientId !== target.clientId));
    setTarget(null);
    load();
  };

  if (connected.length === 0) return null;

  return (
    <div className="card settings-card">
      <h2 className="settings-section-title">{t('addOns.connected.title', 'Connected add-ons')}</h2>
      <ul className="api-token-list add-on-list">
        {connected.map((addOn) => (
          <AddOnRow key={addOn.clientId} addOn={addOn} onRemove={() => setTarget(addOn)} />
        ))}
      </ul>
      {target && <RemoveDialog addOn={target} onRemoved={removed} onClose={() => setTarget(null)} />}
    </div>
  );
}
