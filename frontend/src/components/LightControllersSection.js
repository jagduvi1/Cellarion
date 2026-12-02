import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { useFeature } from '../utils/featureFlags';
import { friendlyError, messageForResponse } from '../utils/friendlyError';
import Modal from './Modal';
import SetPasswordNotice from './SetPasswordNotice';
import { listLightControllers, createLightController, updateLightController, deleteLightController, testLightController } from '../api/lights';
import { listCellars } from '../api/cellars';
import { formatDateTime } from '../utils/appLocale';

// Light controllers (Settings card): the devices that drive LED strips behind
// the bottles. Adding one mints its own access token (password-confirmed,
// plaintext shown once), as ClimateDevicesSection does for a sensor. What a
// controller says about itself (its strips, firmware and power budget, when
// it was last seen) is shown as reported; none of it is edited here. While a
// controller is connected, "Test lights" makes the start of each strip pulse.
//
// Early access (flag cellarLights): without it the card is not rendered and
// nothing is fetched.
export default function LightControllersSection() {
  return useFeature('cellarLights') ? <LightControllers /> : null;
}

function LightControllers() {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();

  const [controllers, setControllers] = useState([]);
  const [maxControllers, setMaxControllers] = useState(5);
  const [cellars, setCellars] = useState([]);
  const [listError, setListError] = useState(null);

  // Add
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [cellarId, setCellarId] = useState('');
  const [password, setPassword] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState(null);
  const [newToken, setNewToken] = useState(null); // plaintext — shown exactly once
  const [copied, setCopied] = useState(false);

  // Edit
  const [editTarget, setEditTarget] = useState(null);
  const [editName, setEditName] = useState('');
  const [editCellarId, setEditCellarId] = useState('');
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState(null);

  // Remove
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  // Test lights
  const [testingId, setTestingId] = useState(null);
  const [testNotice, setTestNotice] = useState(null);

  // The latest list request wins; one that answers after a newer one was
  // sent, or after the card is gone, is dropped.
  const listSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++listSeq.current;
    const latest = () => seq === listSeq.current;
    try {
      const res = await listLightControllers(apiFetch);
      const data = await res.json().catch(() => null);
      if (!latest()) return;
      if (!res.ok) {
        setListError(messageForResponse(res, data, undefined, t));
        return;
      }
      setControllers(data?.controllers || []);
      setMaxControllers(data?.maxControllers || 5);
      setListError(null);
    } catch (err) {
      if (latest()) setListError(friendlyError(err, t));
    }
  }, [apiFetch, t]);

  useEffect(() => {
    load();
    return () => { listSeq.current += 1; };
  }, [load]);

  // A controller is connected from its own set-up page, usually in another
  // tab or on a phone: read the list again when this page is shown again, so
  // "Connected" appears without a reload.
  useEffect(() => {
    const onShown = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onShown);
    return () => document.removeEventListener('visibilitychange', onShown);
  }, [load]);

  // The cellar list only fills the dropdown of the two dialogs, which most
  // visitors of Settings never open: fetch it when a dialog first opens.
  const alive = useRef(true);
  useEffect(() => {
    // Set here as well as cleared: StrictMode runs the cleanup and then the
    // effect again, and a ref only cleared would stay false for good.
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const cellarsLoaded = useRef(false);
  const ensureCellars = useCallback(() => {
    if (cellarsLoaded.current) return;
    cellarsLoaded.current = true;
    listCellars(apiFetch)
      .then((r) => r.json())
      .then((d) => { if (alive.current) setCellars(d.cellars || []); })
      .catch(() => { cellarsLoaded.current = false; });
  }, [apiFetch]);

  const closeCreate = () => {
    setShowCreate(false);
    setName('');
    setCellarId('');
    setPassword('');
    setCreateError(null);
    setNewToken(null);
    setCopied(false);
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    setCreating(true);
    setCreateError(null);
    try {
      const res = await createLightController(apiFetch, { name: name.trim(), cellarId, password });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setCreateError(messageForResponse(res, data, undefined, t));
      } else {
        setNewToken(data.token);
        setPassword('');
        await load();
      }
    } catch (err) {
      setCreateError(friendlyError(err, t));
    } finally {
      setCreating(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(newToken);
      setCopied(true);
      setTimeout(() => { if (alive.current) setCopied(false); }, 2000);
    } catch { /* no clipboard: the token is on screen to copy by hand */ }
  };

  const openEdit = (controller) => {
    ensureCellars();
    setEditTarget(controller);
    setEditName(controller.name);
    setEditCellarId(controller.cellar?.id || '');
    setEditError(null);
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!editTarget) return;
    setSaving(true);
    setEditError(null);
    try {
      const res = await updateLightController(apiFetch, editTarget.id, { name: editName.trim(), cellarId: editCellarId || null });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setEditError(messageForResponse(res, data, undefined, t));
      } else {
        setEditTarget(null);
        await load();
      }
    } catch (err) {
      setEditError(friendlyError(err, t));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await deleteLightController(apiFetch, deleteTarget.id);
      const data = await res.json().catch(() => null);
      setDeleteTarget(null);
      if (!res.ok) {
        setListError(messageForResponse(res, data, undefined, t));
        return;
      }
      await load();
    } catch (err) {
      setListError(friendlyError(err, t));
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  const handleTest = async (controller) => {
    setTestingId(controller.id);
    setTestNotice(null);
    setListError(null);
    try {
      const res = await testLightController(apiFetch, controller.id);
      const data = await res.json().catch(() => null);
      if (!alive.current) return;
      if (!res.ok) {
        const reason = messageForResponse(res, data, undefined, t);
        // It went away since the list was read: show it as it is now (a list
        // that reads well clears the card's error), then say why.
        if (res.status === 409) await load();
        if (alive.current) setListError(reason);
        return;
      }
      setTestNotice(t('settings.lightControllers.testSent', 'The first three LEDs of each strip on "{{name}}" pulse green for 30 seconds.', { name: controller.name }));
    } catch (err) {
      if (alive.current) setListError(friendlyError(err, t));
    } finally {
      if (alive.current) setTestingId(null);
    }
  };

  // A controller may be placed where its owner may edit, so a cellar that is
  // only shared for viewing is not offered. One already chosen stays listed.
  const cellarSelect = (value, onChange, id) => (
    <select id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t('settings.lightControllers.noCellar', 'Not placed in a cellar')}</option>
      {cellars.filter((c) => c.userRole !== 'viewer' || c._id === value).map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
    </select>
  );

  // Whether the device is connected now, and what it has said about itself.
  const reported = (controller) => {
    let state = t('settings.lightControllers.notConnected', 'Not connected yet');
    if (controller.connected) state = t('settings.lightControllers.connected', 'Connected');
    else if (controller.lastSeenAt) state = t('settings.lightControllers.lastSeen', 'Last seen {{when}}', { when: formatDateTime(controller.lastSeenAt) });
    const strips = controller.outputs || [];
    const leds = strips.reduce((sum, o) => sum + (o.leds || 0), 0);
    let ledText = null;
    if (strips.length > 1) {
      ledText = t('settings.lightControllers.ledsOnStrips', { count: strips.length, leds, defaultValue: `${leds} LEDs on ${strips.length} strips` });
    } else if (leds > 0) {
      ledText = t('settings.lightControllers.leds', { count: leds, defaultValue: leds === 1 ? '1 LED' : `${leds} LEDs` });
    }
    return [
      state,
      ledText,
      controller.firmware ? t('settings.lightControllers.firmware', 'Firmware {{version}}', { version: controller.firmware }) : null,
      controller.budgetMa != null ? t('settings.lightControllers.budget', 'Power budget {{ma}} mA', { ma: controller.budgetMa }) : null,
    ].filter(Boolean).join(' · ');
  };

  const atCap = controllers.length >= maxControllers;

  return (
    <div className="card settings-card">
      <h2 className="settings-section-title">{t('settings.lightControllers.title', 'Light controllers')}</h2>
      <p className="settings-hint">
        {t('settings.lightControllers.hint', 'A light controller is a small device on your Wi-Fi that drives an LED strip behind your bottles. Adding one here gives it its own access token, shown once. That token cannot read or change anything in your cellars.')}
      </p>

      {listError && <div className="alert alert-error">{listError}</div>}
      {testNotice && <div className="alert alert-success" role="status">{testNotice}</div>}

      {controllers.length === 0 ? (
        <p className="settings-hint">{t('settings.lightControllers.empty', 'No light controllers yet.')}</p>
      ) : (
        <ul className="api-token-list">
          {controllers.map((controller) => (
            <li key={controller.id} className="api-token-row api-token-row--three">
              <div className="api-token-info">
                <strong>{controller.name}</strong>
                <span className="api-token-meta">
                  {controller.cellar?.name || t('settings.lightControllers.noCellar', 'Not placed in a cellar')}
                  {' · '}
                  {reported(controller)}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={() => handleTest(controller)}
                disabled={!controller.connected || testingId !== null}
                title={controller.connected ? undefined : t('settings.lightControllers.testNeedsConnection', 'The controller must be connected to test its lights.')}
              >
                {testingId === controller.id ? t('settings.lightControllers.testingBtn', 'Testing…') : t('settings.lightControllers.testBtn', 'Test lights')}
              </button>
              <button type="button" className="btn btn-secondary btn-small" onClick={() => openEdit(controller)}>
                {t('settings.lightControllers.editBtn', 'Edit')}
              </button>
              <button type="button" className="btn btn-danger btn-small" onClick={() => setDeleteTarget(controller)}>
                {t('settings.lightControllers.deleteBtn', 'Remove')}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="settings-actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => { ensureCellars(); setShowCreate(true); }}
          disabled={atCap}
        >
          {t('settings.lightControllers.addBtn', 'Add controller')}
        </button>
      </div>
      {atCap && (
        <p className="settings-hint">
          {t('settings.lightControllers.atCap', 'An account can have {{max}} light controllers. Remove one to add another.', { max: maxControllers })}
        </p>
      )}

      {showCreate && (
        <Modal title={t('settings.lightControllers.createTitle', 'Add light controller')} onClose={creating ? undefined : closeCreate} showClose={!creating}>
          {newToken ? (
            <>
              <p>{t('settings.lightControllers.createdShowOnce', 'Copy the controller\'s token now. It is not shown again. Enter it on the controller\'s own set-up page.')}</p>
              <code className="api-token-plain">{newToken}</code>
              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={handleCopy}>
                  {copied ? t('settings.lightControllers.copiedBtn', 'Copied!') : t('settings.lightControllers.copyBtn', 'Copy')}
                </button>
                <button type="button" className="btn btn-primary" onClick={closeCreate}>
                  {t('settings.lightControllers.doneBtn', 'Done')}
                </button>
              </div>
            </>
          ) : (
            <form onSubmit={handleCreate}>
              <div className="form-group">
                <label htmlFor="light-controller-name">{t('settings.lightControllers.nameLabel', 'Name')}</label>
                <input
                  id="light-controller-name"
                  type="text"
                  className="input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('settings.lightControllers.namePlaceholder', 'e.g. Cellar rack')}
                  maxLength={100}
                  required
                />
              </div>
              <div className="form-group">
                <label htmlFor="light-controller-cellar">{t('settings.lightControllers.cellarLabel', 'Cellar')}</label>
                {cellarSelect(cellarId, setCellarId, 'light-controller-cellar')}
              </div>
              {user?.hasPassword === false ? (
                // An account that signs in through a provider has no password
                // to confirm with: offer the set-password email, not a field
                // it cannot fill in.
                <SetPasswordNotice />
              ) : (
                <div className="form-group">
                  <label htmlFor="light-controller-password">{t('settings.lightControllers.passwordLabel', 'Confirm with your password')}</label>
                  <input
                    id="light-controller-password"
                    type="password"
                    className="input"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                  <p className="settings-hint">{t('settings.lightControllers.passwordHint', 'Adding a controller creates an access token, so it asks for your account password.')}</p>
                </div>
              )}

              {createError && <div className="alert alert-error">{createError}</div>}

              <div className="modal-actions">
                <button type="button" className="btn btn-secondary" onClick={closeCreate} disabled={creating}>
                  {t('common.cancel')}
                </button>
                <button type="submit" className="btn btn-primary" disabled={creating || user?.hasPassword === false}>
                  {creating ? t('settings.lightControllers.creatingBtn', 'Adding…') : t('settings.lightControllers.createConfirmBtn', 'Add controller')}
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}

      {editTarget && (
        <Modal title={t('settings.lightControllers.editTitle', 'Edit light controller')} onClose={saving ? undefined : () => setEditTarget(null)} showClose={!saving}>
          <form onSubmit={handleSaveEdit}>
            <div className="form-group">
              <label htmlFor="light-controller-edit-name">{t('settings.lightControllers.nameLabel', 'Name')}</label>
              <input
                id="light-controller-edit-name"
                type="text"
                className="input"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                maxLength={100}
                required
              />
            </div>
            <div className="form-group">
              <label htmlFor="light-controller-edit-cellar">{t('settings.lightControllers.cellarLabel', 'Cellar')}</label>
              {cellarSelect(editCellarId, setEditCellarId, 'light-controller-edit-cellar')}
            </div>

            {editError && <div className="alert alert-error">{editError}</div>}

            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setEditTarget(null)} disabled={saving}>
                {t('common.cancel')}
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? t('settings.lightControllers.savingBtn', 'Saving…') : t('settings.lightControllers.saveBtn', 'Save')}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <Modal title={t('settings.lightControllers.deleteTitle', 'Remove light controller')} onClose={deleting ? undefined : () => setDeleteTarget(null)}>
          <p>{t('settings.lightControllers.deleteConfirm', 'Remove "{{name}}"? Its token stops working at once.', { name: deleteTarget.name })}</p>
          <div className="modal-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setDeleteTarget(null)} disabled={deleting}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn btn-danger" onClick={handleDelete} disabled={deleting}>
              {deleting ? t('settings.lightControllers.deletingBtn', 'Removing…') : t('settings.lightControllers.deleteBtn', 'Remove')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
