import { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { listCellars } from '../api/cellars';
import { friendlyError } from '../utils/friendlyError';
import CellarColorPicker from '../components/CellarColorPicker';
import CellarOrderEditor from '../components/cellars/CellarOrderEditor';
import LoadError from '../components/LoadError';
import './Cellars.css';
import { Plus, Star } from 'lucide-react';
import Icon from '../components/Icon';

function Cellars() {
  const { t } = useTranslation();
  const { user, apiFetch, updatePreferences } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [cellars, setCellars] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  // The list itself could not be loaded — kept apart from `error` (a refused
  // create) so a failed load never renders as "You have no cellars yet".
  const [loadFailed, setLoadFailed] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newCellar, setNewCellar] = useState({ name: '', description: '', color: null });
  const [creating, setCreating] = useState(false);
  const [ordering, setOrdering] = useState(false);
  const [savingOrder, setSavingOrder] = useState(false);
  const [orderError, setOrderError] = useState(null);

  const showAll = searchParams.get('all') === '1';
  const defaultCellarId = user?.preferences?.defaultCellarId || null;

  useEffect(() => {
    fetchCellars();
  }, [apiFetch]);

  const fetchCellars = async () => {
    setLoadFailed(false);
    try {
      const res = await listCellars(apiFetch);
      const data = await res.json();
      if (res.ok) {
        setCellars(data.cellars);
      } else {
        setLoadFailed(true);
      }
    } catch {
      // Network failure, or a proxy's HTML error page during a deploy.
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const retryLoad = () => {
    setLoading(true);
    fetchCellars();
  };

  // A new account arrives here with nothing. Open the create form with a name
  // already in it, so the first cellar is one tap on Create — before, the only
  // way forward was an unlabelled + button and an empty, required name field.
  const firstCellarOffered = useRef(false);
  useEffect(() => {
    if (loading || loadFailed || cellars.length > 0 || firstCellarOffered.current) return;
    firstCellarOffered.current = true;
    setNewCellar((prev) => (prev.name ? prev : { ...prev, name: t('cellars.firstCellarName', 'My cellar') }));
    setShowCreateForm(true);
  }, [loading, loadFailed, cellars.length, t]);

  // Auto-redirect: single cellar or default cellar set
  useEffect(() => {
    if (loading || showAll || cellars.length === 0) return;

    if (cellars.length === 1) {
      navigate(`/cellars/${cellars[0]._id}`, { replace: true });
      return;
    }

    if (defaultCellarId && cellars.some(c => c._id === defaultCellarId)) {
      navigate(`/cellars/${defaultCellarId}`, { replace: true });
    }
  }, [loading, cellars, defaultCellarId, showAll, navigate]);

  const toggleDefault = useCallback(async (e, cellarId) => {
    e.preventDefault();
    e.stopPropagation();
    const newId = defaultCellarId === cellarId ? null : cellarId;
    const result = await updatePreferences({ defaultCellarId: newId });
    // The starred cellar comes first (backend utils/cellarOrder does the same on the next load).
    if (newId && result?.success) {
      setCellars((list) => [...list.filter((c) => c._id === newId), ...list.filter((c) => c._id !== newId)]);
    }
  }, [defaultCellarId, updatePreferences]);

  const saveOrder = async (ids) => {
    setSavingOrder(true);
    setOrderError(null);
    const result = await updatePreferences({ cellarOrder: ids });
    setSavingOrder(false);
    if (!result.success) {
      setOrderError(friendlyError(new Error(result.error), t));
      return;
    }
    setCellars((list) => [...list].sort((a, b) => ids.indexOf(a._id) - ids.indexOf(b._id)));
    setOrdering(false);
  };

  const ownedCellars = cellars.filter(c => c.userRole === 'owner');
  // With a star there must be two others for an order to choose.
  const canOrder = cellars.filter(c => c._id !== defaultCellarId).length > 1;

  const handleCreateCellar = async (e) => {
    e.preventDefault();
    setCreating(true);
    setError(null);


    try {
      const res = await apiFetch('/api/cellars', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newCellar)
      });

      const data = await res.json();
      if (res.ok) {
        // Where the next load puts it: after the starred cellar.
        const isStarred = (c) => c._id === defaultCellarId;
        setCellars([...cellars.filter(isStarred), data.cellar, ...cellars.filter((c) => !isStarred(c))]);
        setNewCellar({ name: '', description: '', color: null });
        setShowCreateForm(false);
      } else {
        setError(data.error || 'Failed to create cellar');
      }
    } catch (err) {
      setError('Network error');
    } finally {
      setCreating(false);
    }
  };

  if (loading) {
    return <div className="loading">{t('cellars.loadingCellars')}</div>;
  }

  return (
    <div className="cellars-page">
      <div className="page-header">
        <div>
          <h1>{t('cellars.title')}</h1>
          {cellars.length > 0 && (
            <p className="page-subtitle">
              {t('cellars.ownedCount', { count: ownedCellars.length })}{cellars.length > ownedCellars.length ? `, ${t('cellars.sharedCount', { count: cellars.length - ownedCellars.length })}` : ''}
            </p>
          )}
        </div>
        <div className="header-actions">
          <Link
            to="/import-cellar"
            className="btn btn-secondary btn-small"
            title={t('cellars.importTooltip')}
          >
            {/* "Import" sent people with a CSV here, to a page that only
                restores a Cellarion backup; the explanation was a hover
                tooltip, which phones never show. Wine-list import lives in
                a cellar (its ⋯ menu, and its empty state). */}
            {t('cellars.restoreBackup', 'Restore backup')}
          </Link>
          {canOrder && !ordering && (
            <button
              type="button"
              className="btn btn-secondary btn-small"
              onClick={() => { setOrderError(null); setShowCreateForm(false); setOrdering(true); }}
            >
              {t('cellars.order.change', 'Change order')}
            </button>
          )}
          <button
            onClick={() => {

              setShowCreateForm(!showCreateForm);
            }}
            className="btn btn-primary btn-small cellars-desktop-create"
          >
            {showCreateForm ? t('common.cancel') : `+ ${t('cellars.newCellar')}`}
          </button>
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {showCreateForm && (
        <div className="card create-form">
          <h2>{t('cellars.createTitle')}</h2>
          <form onSubmit={handleCreateCellar}>
            <div className="form-group">
              <label>{t('cellars.cellarName')}</label>
              <input
                type="text"
                value={newCellar.name}
                onChange={(e) => setNewCellar({ ...newCellar, name: e.target.value })}
                required
                placeholder={t('cellars.cellarNamePlaceholder')}
              />
            </div>
            <div className="form-group">
              <label>{t('common.description')}</label>
              <textarea
                value={newCellar.description}
                onChange={(e) => setNewCellar({ ...newCellar, description: e.target.value })}
                placeholder={t('cellars.descriptionPlaceholder')}
                rows="3"
              />
            </div>
            <div className="form-group">
              <label>{t('common.color')}</label>
              <CellarColorPicker
                value={newCellar.color}
                onChange={color => setNewCellar({ ...newCellar, color })}
              />
            </div>
            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={creating}>
                {creating ? t('common.creating') : t('cellars.createBtn')}
              </button>
              <button
                type="button"
                onClick={() => { setShowCreateForm(false); setNewCellar({ name: '', description: '', color: null }); }}
                className="btn btn-secondary"
              >
                {t('common.cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {loadFailed ? (
        <LoadError onRetry={retryLoad} />
      ) : cellars.length === 0 ? (
        <div className="empty-state">
          <p>{t('cellars.emptyCellars')}</p>
          <p>{t('cellars.emptyCallToAction')}</p>
          {/* Someone arriving with an existing collection has no way to learn
              that importing is possible: bottle import lives inside a cellar's
              ⋯ menu, which cannot be reached before a cellar exists, and the
              header's Import button is for a Cellarion backup, not a wine
              list. Say both things here, where a new user actually is. */}
          <p className="empty-state-import">
            {t('cellars.emptyImportHint')}
          </p>
        </div>
      ) : ordering ? (
        <CellarOrderEditor
          cellars={cellars}
          starredId={defaultCellarId}
          saving={savingOrder}
          error={orderError}
          onSave={saveOrder}
          onCancel={() => setOrdering(false)}
        />
      ) : (
        <div className="cellars-grid">
          {cellars.map(cellar => (
            <Link
              key={cellar._id}
              to={`/cellars/${cellar._id}`}
              className="cellar-card"
              style={{ borderLeft: `3px solid ${cellar.userColor || 'transparent'}` }}
            >
              <div className="cellar-card-header">
                <h3>{cellar.name}</h3>
                {cellars.length > 1 && (
                  <button
                    className={`cellar-default-btn${defaultCellarId === cellar._id ? ' cellar-default-btn--active' : ''}`}
                    onClick={(e) => toggleDefault(e, cellar._id)}
                    title={defaultCellarId === cellar._id ? t('cellars.removeDefault') : t('cellars.setDefault')}
                    aria-label={defaultCellarId === cellar._id ? t('cellars.removeDefault') : t('cellars.setDefault')}
                  >
                    <Icon icon={Star} fill={defaultCellarId === cellar._id ? 'currentColor' : 'none'} />
                  </button>
                )}
                {cellar.userRole && cellar.userRole !== 'owner' && (
                  <span className={`badge role-badge role-badge--${cellar.userRole}`}>
                    {cellar.userRole === 'editor' ? t('cellars.editRole') : t('cellars.viewRole')}
                  </span>
                )}
              </div>
              {cellar.description && <p className="description">{cellar.description}</p>}
              <div className="cellar-footer">
                <span className="view-link">{t('cellars.viewCellar')}</span>
              </div>
            </Link>
          ))}
        </div>
      )}

      {/* FAB: New Cellar (mobile only) */}
      <button
        className="fab cellars-fab"
        onClick={() => {
      
          setShowCreateForm(!showCreateForm);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        aria-label={t('cellars.newCellar')}
      >
        <Icon icon={Plus} size={24} strokeWidth={2.5} />
      </button>
    </div>
  );
}

export default Cellars;
