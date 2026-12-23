import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { useFeature } from '../../utils/featureFlags';
import { createTasting, getTastings, respondToTasting } from '../../api/tastings';
import { friendlyError, messageForResponse } from '../../utils/friendlyError';
import { formatDateTime } from '../../utils/appLocale';
import { LIMITS, modeText, statusText } from '../../config/tastings';
import './Tastings.css';

/**
 * Tastings: the ones the member hosts and the ones they are in or invited
 * to. The page lists them by stage and starts a new one; a tasting itself is
 * pages/tastings/Tasting.
 *
 * The `tastings` flag decides who is offered "New tasting" (and the menu
 * entry). A member who was invited sees their tastings here either way.
 */
export default function Tastings() {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const navigate = useNavigate();
  const canHost = useFeature('tastings');
  const [tastings, setTastings] = useState(null);
  const [error, setError] = useState('');
  const [closedHere, setClosedHere] = useState(false);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const res = await getTastings(apiFetch);
      const body = await res.json().catch(() => null);
      if (mine !== seq.current) return;
      // The server does not offer tastings at all (the flag is off there).
      if (res.status === 404) { setClosedHere(true); return; }
      if (!res.ok) { setError(messageForResponse(res, body, null, t)); setTastings([]); return; }
      setError('');
      setTastings(body.tastings || []);
    } catch (err) {
      if (mine !== seq.current) return;
      setError(friendlyError(err, t));
      setTastings([]);
    }
  }, [apiFetch, t]);

  useEffect(() => {
    load();
    return () => { seq.current += 1; };
  }, [load]);

  const create = async (e) => {
    e.preventDefault();
    if (!name.trim() || creating) return;
    setCreating(true);
    setError('');
    try {
      const res = await createTasting(apiFetch, { name: name.trim() });
      const body = await res.json().catch(() => null);
      if (!res.ok) { setError(messageForResponse(res, body, null, t)); setCreating(false); return; }
      navigate(`/tastings/${body.tasting.id}`);
    } catch (err) {
      setError(friendlyError(err, t));
      setCreating(false);
    }
  };

  const respond = async (id, accept) => {
    setError('');
    try {
      const res = await respondToTasting(apiFetch, id, accept);
      if (!res.ok) { setError(messageForResponse(res, await res.json().catch(() => null), null, t)); return; }
      if (accept) navigate(`/tastings/${id}`);
      else load();
    } catch (err) {
      setError(friendlyError(err, t));
    }
  };

  if (closedHere) return <Navigate to="/cellars" replace />;

  const list = tastings || [];
  const groups = [
    { key: 'invited', title: t('tastings.list.invitations', 'Invitations'), rows: list.filter((row) => row.state === 'invited') },
    { key: 'running', title: t('tastings.list.now', 'Under way'), rows: list.filter((row) => row.state !== 'invited' && row.status === 'running') },
    { key: 'planned', title: t('tastings.list.planned', 'Coming up'), rows: list.filter((row) => row.state !== 'invited' && row.status === 'planned') },
    { key: 'past', title: t('tastings.list.past', 'Past'), rows: list.filter((row) => row.state !== 'invited' && (row.status === 'revealed' || row.status === 'closed')) },
  ].filter((group) => group.rows.length);

  return (
    <div className="tastings-page">
      <div className="page-header">
        <div>
          <h1>{t('tastings.title', 'Tastings')}</h1>
          <p className="page-subtitle">
            {t('tastings.intro', 'Taste alone or with a group, open or blind. Everyone scores from their own phone, guests join by link without an account, and the results are worked out for you.')}
          </p>
        </div>
      </div>

      {error && <p className="alert alert-error" role="alert">{error}</p>}

      {canHost && (
        <form className="tastings-new" onSubmit={create}>
          <label>
            <span>{t('tastings.list.newName', 'Name of a new tasting')}</span>
            <input
              className="input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={LIMITS.name}
              placeholder={t('tastings.list.namePlaceholder', 'e.g. Barolo night')}
              disabled={creating}
            />
          </label>
          <button type="submit" className="btn btn-primary" disabled={!name.trim() || creating}>{t('tastings.list.create', 'New tasting')}</button>
        </form>
      )}

      {tastings === null ? (
        <p className="loading">{t('common.loading', 'Loading…')}</p>
      ) : groups.length === 0 ? (
        <p className="empty-state">{t('tastings.list.none', 'No tastings yet.')}</p>
      ) : groups.map((group) => (
        <section key={group.key} className="tastings-group">
          <h2>{group.title}</h2>
          <ul className="tastings-index">
            {group.rows.map((row) => (
              <li key={row.id}>
                <Link to={`/tastings/${row.id}`} className="tastings-index-link">
                  <span className="tastings-index-name">{row.name}</span>
                  <span className="tastings-index-meta">
                    {[
                      row.date ? formatDateTime(row.date) : null,
                      row.place || null,
                      modeText(t, row.mode).name,
                      t('tastings.wineCount', { count: row.wines, defaultValue: '{{count}} wines' }),
                      row.role !== 'host' && row.host.name ? t('tastings.hostedBy', { name: row.host.name, defaultValue: 'Hosted by {{name}}' }) : null,
                    ].filter(Boolean).join(' · ')}
                  </span>
                  {group.key !== 'invited' && <span className={`tasting-status tasting-status--${row.status}`}>{statusText(t, row.status)}</span>}
                </Link>
                {group.key === 'invited' && (
                  <span className="tastings-index-answer">
                    <button type="button" className="btn btn-primary btn-small" onClick={() => respond(row.id, true)}>{t('tastings.lobby.accept', 'Join')}</button>
                    <button type="button" className="btn btn-secondary btn-small" onClick={() => respond(row.id, false)}>{t('tastings.lobby.decline', 'Decline')}</button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
