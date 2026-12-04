import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import Modal from './Modal';
import SetPasswordNotice from './SetPasswordNotice';
import { listBridgeKeys, createBridgeKey, revokeBridgeKey } from '../api/bridge';
import { messageForResponse } from '../utils/friendlyError';
import { formatDate } from '../utils/appLocale';

// App keys for the Registry API (Settings card, cellarion.app only). Another
// app or service presents one to read the registry's open layer
// (backend services/registryAppView, /developers/registry). Same keys and
// routes as the install keys of SelfHostedBridgeSection, with kind 'app' and
// the app's website: create (terms + password, plaintext shown once with the
// API address), list with today's use, revoke. Each kind has its own cap.
export const APP_DOCS_PATH = '/developers/registry';

function RegistryAppKeysSection() {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();

  const [keys, setKeys] = useState([]);
  const [maxActive, setMaxActive] = useState(2);
  const [terms, setTerms] = useState({ version: null, accepted: false, url: '/terms' });
  const [listError, setListError] = useState(null);

  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [appUrl, setAppUrl] = useState('');
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [password, setPassword] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState(null);
  const [created, setCreated] = useState(null); // { key, baseUrl } — plaintext, shown exactly once
  const [copied, setCopied] = useState(false);

  const [revokeTarget, setRevokeTarget] = useState(null);
  const [revoking, setRevoking] = useState(false);

  // The latest list request wins; an answer that arrives after a newer request
  // or after the card left the page is dropped.
  const loadGen = useRef(0);
  const load = useCallback(async () => {
    const gen = ++loadGen.current;
    try {
      const res = await listBridgeKeys(apiFetch);
      if (!res.ok) throw new Error('list failed');
      const data = await res.json();
      if (gen !== loadGen.current) return;
      setKeys((data.keys || []).filter((k) => k.kind === 'app'));
      setMaxActive(data.maxActive || 2);
      setTerms(data.terms || { version: null, accepted: false, url: '/terms' });
      setListError(null);
    } catch {
      if (gen === loadGen.current) setListError(t('settings.registryApps.errorLoad', 'Failed to load app keys.'));
    }
  }, [apiFetch, t]);

  useEffect(() => {
    load();
    return () => { loadGen.current += 1; };
  }, [load]);

  const closeCreate = () => {
    setShowCreate(false);
    setName('');
    setAppUrl('');
    setAcceptTerms(false);
    setPassword('');
    setCreateError(null);
    setCreated(null);
    setCopied(false);
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!terms.accepted && !acceptTerms) {
      setCreateError(t('settings.bridge.errorTerms', 'Accept the Registry Data Terms to create a key.'));
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const res = await createBridgeKey(apiFetch, {
        name: name.trim(), password, acceptTerms: terms.accepted || acceptTerms, kind: 'app', appUrl: appUrl.trim(),
      });
      const data = await res.json().catch(() => null);
      if (res.status === 403) {
        setCreateError(t('settings.bridge.errorWrongPassword', 'Your password is incorrect.'));
      } else if (!res.ok) {
        setCreateError(messageForResponse(res, data, t('settings.bridge.errorGeneric', 'Something went wrong. Please try again.'), t));
      } else {
        setCreated({ key: data.key, baseUrl: data.api?.baseUrl || '' });
        setPassword('');
        await load();
      }
    } catch {
      setCreateError(t('settings.bridge.errorGeneric', 'Something went wrong. Please try again.'));
    } finally {
      setCreating(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(created.key);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  };

  const handleRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      const res = await revokeBridgeKey(apiFetch, revokeTarget.id);
      if (!res.ok) throw new Error('revoke failed');
      setRevokeTarget(null);
      await load();
    } catch {
      setListError(t('settings.bridge.errorGeneric', 'Something went wrong. Please try again.'));
      setRevokeTarget(null);
    } finally {
      setRevoking(false);
    }
  };

  const usageLine = (k) => {
    const u = k.usage?.used || {}; const c = k.usage?.caps || {};
    return t('settings.bridge.usage', 'Today: {{searches}}/{{searchCap}} searches · {{fetches}}/{{fetchCap}} wines', {
      searches: u.searches || 0, searchCap: c.searches || 0, fetches: u.fetches || 0, fetchCap: c.fetches || 0,
    });
  };

  return (
    <div className="card settings-card">
      <h2 className="settings-section-title">{t('settings.registryApps.title', 'Build an app on the registry')}</h2>
      <p className="settings-hint">
        {t('settings.registryApps.hint', 'An app key lets your own app or service read the shared wine registry: wine identities, descriptions and public values, as open data under the ODbL, one wine at a time. Keys are tied to your account, count against daily quotas, and can be revoked here. The key is shown only once.')}
        {' '}
        {/* A full page load: the API guide's viewer cannot be unmounted (pages/Developers.js). */}
        <a href={APP_DOCS_PATH}>{t('settings.registryApps.docsLink', 'Registry API guide')}</a>
        {' · '}
        <Link to={terms.url || '/terms'}>{t('settings.bridge.termsLink', 'Registry Data Terms')}</Link>
      </p>

      {listError && <div className="alert alert-error">{listError}</div>}

      {keys.length === 0 ? (
        <p className="settings-hint">{t('settings.registryApps.empty', 'No app keys yet.')}</p>
      ) : (
        <ul className="api-token-list">
          {keys.map((k) => (
            <li key={k.id} className="api-token-row">
              <div className="api-token-info">
                <strong>{k.name}</strong>
                <span className="api-token-meta">
                  <code>{k.prefix}…</code>
                  {k.appUrl ? ` · ${k.appUrl}` : ''}
                  {' — '}
                  {t('settings.bridge.created', 'Created')} {formatDate(k.createdAt)}
                  {' · '}
                  {k.lastUsedAt
                    ? `${t('settings.bridge.lastUsed', 'Last used')} ${formatDate(k.lastUsedAt)}`
                    : t('settings.bridge.neverUsed', 'Never used')}
                </span>
                <span className="api-token-meta">{usageLine(k)}</span>
              </div>
              <div className="settings-actions">
                <button type="button" className="btn btn-danger btn-small" onClick={() => setRevokeTarget(k)}>
                  {t('settings.bridge.revokeBtn', 'Revoke')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="settings-actions">
        <button type="button" className="btn btn-secondary" onClick={() => setShowCreate(true)} disabled={keys.length >= maxActive}>
          {t('settings.registryApps.createBtn', 'Create app key')}
        </button>
        {keys.length >= maxActive && (
          <span className="settings-hint">{t('settings.registryApps.capReached', 'Two app keys per account. Revoke one to create another.')}</span>
        )}
      </div>

      {/* As with an install key: once the plaintext is on screen only "Done" closes the dialog. */}
      {showCreate && (
        <Modal
          title={t('settings.registryApps.createTitle', 'Create app key')}
          onClose={creating || created ? undefined : closeCreate}
          showClose={!creating && !created}
        >
          {created ? (
            <>
              <p>{t('settings.registryApps.createdShowOnce', 'Copy the key now: it will not be shown again. Your app sends it in the Authorization header, as Bearer followed by the key, to the address below.')}</p>
              <code className="api-token-plain" style={{ whiteSpace: 'pre-wrap' }}>{created.key}</code>
              <p className="settings-hint">
                {t('settings.registryApps.baseUrlLabel', 'API address')}: <code>{created.baseUrl}</code>
                {' · '}
                <a href={APP_DOCS_PATH}>{t('settings.registryApps.docsLink', 'Registry API guide')}</a>
              </p>
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={handleCopy}>
                  {copied ? t('settings.bridge.copiedBtn', 'Copied!') : t('settings.bridge.copyBtn', 'Copy')}
                </button>
                <button type="button" className="btn btn-primary" onClick={closeCreate}>
                  {t('settings.bridge.doneBtn', 'Done')}
                </button>
              </div>
            </>
          ) : (
            <form onSubmit={handleCreate}>
              <div className="form-group">
                <label htmlFor="app-key-name">{t('settings.registryApps.nameLabel', 'Name of the app')}</label>
                <input
                  id="app-key-name" type="text" className="input" value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('settings.registryApps.namePlaceholder', 'e.g. My tasting app')}
                  maxLength={60} required
                />
              </div>
              <div className="form-group">
                <label htmlFor="app-key-url">{t('settings.registryApps.urlLabel', 'The app\'s website')}</label>
                <input
                  id="app-key-url" type="url" className="input" value={appUrl}
                  onChange={(e) => setAppUrl(e.target.value)}
                  placeholder="https://"
                  maxLength={300} required
                />
                <p className="settings-hint">{t('settings.registryApps.urlHint', 'Kept with the key, so we know whose app is reading.')}</p>
              </div>
              {!terms.accepted && (
                <div className="form-group">
                  <label className="api-token-scope-option">
                    <input type="checkbox" checked={acceptTerms} onChange={(e) => setAcceptTerms(e.target.checked)} />
                    {' '}
                    {t('settings.bridge.acceptTerms', 'I accept the Registry Data Terms')}
                    {terms.version ? ` (${terms.version})` : ''}
                    {' '}
                    <Link to={terms.url || '/terms'} target="_blank" rel="noopener noreferrer">{t('settings.bridge.readTerms', 'read them')}</Link>
                  </label>
                </div>
              )}
              {user?.hasPassword === false ? (
                <SetPasswordNotice />
              ) : (
                <div className="form-group">
                  <label htmlFor="app-key-password">{t('settings.bridge.passwordLabel', 'Confirm with your password')}</label>
                  <input
                    id="app-key-password" type="password" className="input" autoComplete="current-password"
                    value={password} onChange={(e) => setPassword(e.target.value)} required
                  />
                  <p className="settings-hint">{t('settings.bridge.passwordHint', 'Creating a key requires your account password.')}</p>
                </div>
              )}

              {createError && <div className="alert alert-error">{createError}</div>}

              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={closeCreate} disabled={creating}>
                  {t('common.cancel')}
                </button>
                <button type="submit" className="btn btn-primary" disabled={creating || user?.hasPassword === false}>
                  {creating ? t('settings.bridge.creatingBtn', 'Creating…') : t('settings.bridge.createConfirmBtn', 'Create key')}
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}

      {revokeTarget && (
        <Modal title={t('settings.registryApps.revokeTitle', 'Revoke app key')} onClose={revoking ? undefined : () => setRevokeTarget(null)}>
          <p>{t('settings.registryApps.revokeConfirm', 'Revoke "{{name}}"? The app using it loses registry access at once; wines it already stored stay with it.', { name: revokeTarget.name })}</p>
          <div className="modal-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setRevokeTarget(null)} disabled={revoking}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn btn-danger" onClick={handleRevoke} disabled={revoking}>
              {revoking ? t('settings.bridge.revokingBtn', 'Revoking…') : t('settings.bridge.revokeBtn', 'Revoke')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export default RegistryAppKeysSection;
