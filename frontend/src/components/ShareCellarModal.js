import { useState, useEffect, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { transferCellarOwnership } from '../api/cellars';
import { useDialogA11y } from '../utils/useDialogA11y';
import { messageForResponse } from '../utils/friendlyError';
import './ShareCellarModal.css';

function ShareCellarModal({ cellarId, cellarName, onClose }) {
  const { apiFetch } = useAuth();
  const { t } = useTranslation();
  // Two-step rather than window.confirm: handing over a cellar is not something
  // to do on a mis-click, and a native confirm is neither styleable nor
  // reliably announced to a screen reader.
  const [confirmTransfer, setConfirmTransfer] = useState(null);
  const [transferring, setTransferring] = useState(false);
  const [members, setMembers] = useState([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('viewer');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);
  const titleId = useId();
  const boxRef = useDialogA11y(onClose);

  useEffect(() => {
    fetchMembers();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchMembers = async () => {
    try {
      const res = await apiFetch(`/api/cellars/${cellarId}/members`);
      const data = await res.json();
      if (res.ok) setMembers(data.members);
    } catch {}
  };

  const handleAdd = async (e) => {
    e.preventDefault();
    setAdding(true);
    setError(null);
    setSuccess(null);

    try {
      const res = await apiFetch(`/api/cellars/${cellarId}/members`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), role })
      });
      const data = await res.json();
      if (res.ok || (res.status === 202 && data.invited)) {
        if (data.invited) {
          // The server's message is English; say the same in the person's language.
          setSuccess(t('shareCellar.invited', { email: email.trim() }));
          setEmail('');
        } else {
          setMembers(data.members);
          setEmail('');
          setSuccess(t('shareCellar.added', 'Member added.'));
        }
      } else {
        setError(messageForResponse(res, data, t('shareCellar.addFailed', 'Could not add this person.'), t));
      }
    } catch {
      setError(t('errors.network', 'Cellarion could not be reached. Check your connection and try again.'));
    } finally {
      setAdding(false);
    }
  };

  const handleRoleChange = async (userId, newRole) => {
    setError(null);
    try {
      const res = await apiFetch(`/api/cellars/${cellarId}/members/${userId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: newRole })
      });
      const data = await res.json();
      if (res.ok) setMembers(data.members);
      else setError(messageForResponse(res, data, t('shareCellar.roleFailed', 'Could not change the role.'), t));
    } catch {
      setError(t('errors.network', 'Cellarion could not be reached. Check your connection and try again.'));
    }
  };

  const handleRemove = async (userId) => {
    setError(null);
    try {
      const res = await apiFetch(`/api/cellars/${cellarId}/members/${userId}`, {
        method: 'DELETE'
      });
      if (res.ok) {
        setMembers(prev => prev.filter(m => m.user._id !== userId));
      } else {
        const data = await res.json().catch(() => ({}));
        setError(messageForResponse(res, data, t('shareCellar.removeFailed', 'Could not remove this person.'), t));
      }
    } catch {
      setError(t('errors.network', 'Cellarion could not be reached. Check your connection and try again.'));
    }
  };

  const handleTransfer = async (userId) => {
    setTransferring(true);
    setError(null);
    try {
      const res = await transferCellarOwnership(apiFetch, cellarId, userId);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(messageForResponse(res, data, t('shareCellar.transferFailed', 'Failed to transfer ownership'), t));
        return;
      }
      // Ownership is gone, so this modal's own controls no longer apply to us.
      // Reloading is blunt but honest: every screen behind it is now showing a
      // cellar we merely edit.
      window.location.reload();
    } catch {
      setError(t('shareCellar.transferFailed', 'Failed to transfer ownership'));
    } finally {
      setTransferring(false);
      setConfirmTransfer(null);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="share-modal" onClick={e => e.stopPropagation()} ref={boxRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <div className="share-modal-header">
          <h2 id={titleId}>{t('shareCellar.title', 'Share "{{name}}"', { name: cellarName })}</h2>
          <button className="modal-close-btn" onClick={onClose} aria-label={t('common.close', 'Close')}>{'\u2715'}</button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}
        {success && <div className="alert alert-success">{success}</div>}

        <form onSubmit={handleAdd} className="share-add-form">
          <label className="share-form-label">{t('shareCellar.addByEmail', 'Add a person by email')}</label>
          <div className="share-input-row">
            <input
              type="email"
              className="share-email-input"
              placeholder="friend@example.com"
              value={email}
              onChange={e => setEmail(e.target.value)}
              required
            />
            <select
              className="share-role-select"
              value={role}
              onChange={e => setRole(e.target.value)}
            >
              <option value="viewer">{t('roles.viewer', 'Viewer')}</option>
              <option value="editor">{t('roles.editor', 'Editor')}</option>
            </select>
            <button type="submit" className="btn btn-primary" disabled={adding}>
              {adding ? t('shareCellar.adding', 'Adding…') : t('shareCellar.add', 'Add')}
            </button>
          </div>
          <p className="share-role-hint">
            <strong>{t('roles.viewer', 'Viewer')}</strong> — {t('shareCellar.viewerHint', 'can browse bottles and racks.')}{' '}
            <strong>{t('roles.editor', 'Editor')}</strong> — {t('shareCellar.editorHint', 'can also add and remove bottles.')}
          </p>
          <p className="share-role-hint">
            {t('shareCellar.transferHint',
              'You can also hand a cellar over entirely: "Make owner" transfers it, along with its bottles and racks, to that person. You stay on as an editor — but you cannot take it back.')}
          </p>
        </form>

        {members.length > 0 && (
          <div className="share-members">
            <h3 className="share-members-title">{t('shareCellar.sharedWith', 'Shared with')}</h3>
            <ul className="share-members-list">
              {members.map(m => (
                <li key={m.user._id} className="share-member-item">
                  <div className="share-member-info">
                    <span className="share-member-name">{m.user.username}</span>
                    <span className="share-member-email">{m.user.email}</span>
                  </div>
                  <div className="share-member-controls">
                    <select
                      className="share-role-select share-role-select--sm"
                      value={m.role}
                      onChange={e => handleRoleChange(m.user._id, e.target.value)}
                    >
                      <option value="viewer">{t('roles.viewer', 'Viewer')}</option>
                      <option value="editor">{t('roles.editor', 'Editor')}</option>
                    </select>
                    <button
                      className="btn-remove-member"
                      onClick={() => handleRemove(m.user._id)}
                      aria-label={t('shareCellar.removeLabel', 'Remove {{name}}', { name: m.user.username })}
                    >
                      {t('shareCellar.remove', 'Remove')}
                    </button>
                    {confirmTransfer === m.user._id ? (
                      <div className="share-transfer-confirm">
                        <p className="share-transfer-warning">
                          {t('shareCellar.transferWarning',
                            'You cannot undo this yourself — afterwards only the new owner can transfer it back. Export a copy first if you want your own record of this cellar.')}
                          {' '}
                          <a href="/export-cellar" target="_blank" rel="noopener noreferrer">
                            {t('shareCellar.transferExportLink', 'Export this cellar')}
                          </a>
                        </p>
                        <p className="share-transfer-warning">
                          {t('shareCellar.transferWineLists',
                            'Wine lists you published for it stay online: unpublish them first if you do not want that. Afterwards only the new owner can take them down in the app.')}
                        </p>
                        <div className="share-transfer-actions">
                          <button
                            className="btn-transfer-owner btn-transfer-owner--confirm"
                            onClick={() => handleTransfer(m.user._id)}
                            disabled={transferring}
                          >
                            {transferring
                              ? t('shareCellar.transferring', 'Transferring…')
                              : t('shareCellar.transferConfirm', 'Confirm — give away this cellar')}
                          </button>
                          <button
                            className="btn-transfer-cancel"
                            onClick={() => setConfirmTransfer(null)}
                            disabled={transferring}
                          >
                            {t('shareCellar.transferCancel', 'Cancel')}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        className="btn-transfer-owner"
                        onClick={() => setConfirmTransfer(m.user._id)}
                        aria-label={t('shareCellar.transferLabel', 'Make {{name}} the owner of this cellar', { name: m.user.username })}
                      >
                        {t('shareCellar.transfer', 'Make owner')}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {members.length === 0 && (
          <p className="share-empty">{t('shareCellar.empty', 'Not shared with anyone yet.')}</p>
        )}
      </div>
    </div>
  );
}

export default ShareCellarModal;
