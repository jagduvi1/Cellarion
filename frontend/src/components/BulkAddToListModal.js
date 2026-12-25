import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { getWineLists, getWineList, createWineList, addBottlesToWineList } from '../api/wineLists';
import { apiJson } from '../utils/apiJson';
import { friendlyError } from '../utils/friendlyError';
import { listCurrency } from '../config/currencies';
import Modal from './Modal';
import BulkOutcome from './BulkOutcome';

const NEW_LIST = '__new__';

/**
 * Bulk "Add to a wine list": the wines of every selected bottle go on one of
 * this cellar's lists (or a list created right here). Entries are wine +
 * vintage + size, so a case collapses into one line; wines already on the
 * list come back as skipped, and so does another member's private draft (a wine
 * still awaiting identification goes on like any other). A custom-structured
 * list needs a section — pick one, or type a new name. For the cellar's owner
 * and editors: they alone reach the select mode this opens from.
 */
export default function BulkAddToListModal({ bottleIds, cellarId, onClose, onDone }) {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();
  const count = bottleIds.length;
  const [lists, setLists] = useState(null); // null while loading
  const [target, setTarget] = useState('');
  const [newName, setNewName] = useState('');
  const [sections, setSections] = useState([]); // titles, for a custom list
  const [section, setSection] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  useEffect(() => {
    let active = true;
    apiJson(getWineLists(apiFetch, cellarId))
      .then((data) => {
        if (!active) return;
        const arr = Array.isArray(data) ? data : [];
        setLists(arr);
        if (arr.length === 0) setTarget(NEW_LIST);
      })
      .catch(() => { if (active) { setLists([]); setTarget(NEW_LIST); setError(t('bulk.listLoadError')); } });
    return () => { active = false; };
  }, [apiFetch, cellarId, t]);

  const chosen = (lists || []).find((l) => String(l._id) === String(target));
  const isCustom = chosen?.structureMode === 'custom';

  // A custom list's sections come from its detail endpoint (the listing is a summary).
  useEffect(() => {
    if (!isCustom) { setSections([]); setSection(''); return; }
    let active = true;
    getWineList(apiFetch, target)
      .then((r) => r.json())
      .then((data) => {
        if (!active) return;
        const titles = (data.sections || []).map((s) => s.title);
        setSections(titles);
        setSection(titles.length === 1 ? titles[0] : '');
      })
      .catch(() => { if (active) setSections([]); });
    return () => { active = false; };
  }, [apiFetch, target, isCustom]);

  const canSubmit = target && (target !== NEW_LIST || newName.trim()) && (!isCustom || section.trim());

  const submit = async (e) => {
    e.preventDefault();
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      let listId = target;
      if (target === NEW_LIST) {
        const created = await apiJson(createWineList(apiFetch, {
          cellar: cellarId,
          name: newName.trim(),
          ...listCurrency(user?.preferences?.currency),
        }));
        listId = created._id;
      }
      const data = await apiJson(addBottlesToWineList(apiFetch, listId, bottleIds, isCustom ? section.trim() : undefined));
      const skipped = data.skipped || [];
      setResult({
        added: data.added ?? 0,
        skipped: skipped.length,
        skippedKey: skipped.every((s) => s.reason === 'already_on_list') ? 'bulk.listSkippedInfo' : 'bulk.listSkippedMixed',
        listName: data.list?.name || newName.trim() || chosen?.name || '',
      });
    } catch (err) {
      setError(friendlyError(err, t));
      setSubmitting(false);
    }
  };

  if (result) {
    return (
      <BulkOutcome
        title={t('bulk.listDoneTitle')}
        done={result.added}
        skipped={result.skipped}
        skippedKey={result.skippedKey}
        extra={<p className="move-bottle-wine"><strong>{result.listName}</strong></p>}
        onClose={onDone}
      />
    );
  }

  return (
    <Modal title={t('bulk.listTitle', { count })} onClose={onClose} showClose trapFocus>
      <p>{t('bulk.listIntro')}</p>
      <form onSubmit={submit} className="bulk-form">
        {lists === null ? (
          <p className="loading">{t('moveBottle.loading')}</p>
        ) : (
          <>
            {lists.length === 0 && !error && <p className="empty-state">{t('bulk.listNone')}</p>}
            {lists.length > 0 && (
              <label className="form-group">
                <span>{t('bulk.listLabel')}</span>
                <select className="form-select" value={target} onChange={(e) => setTarget(e.target.value)} disabled={submitting}>
                  <option value="">{t('bulk.listSelect')}</option>
                  {lists.map((l) => <option key={l._id} value={l._id}>{l.name}</option>)}
                  <option value={NEW_LIST}>{t('bulk.listNew')}</option>
                </select>
              </label>
            )}
            {target === NEW_LIST && (
              <label className="form-group">
                <span>{t('bulk.listNewName')}</span>
                <input type="text" value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={200} disabled={submitting} />
              </label>
            )}
            {isCustom && (
              <label className="form-group">
                <span>{t('bulk.listSection')}</span>
                <input type="text" list="bulk-list-sections" value={section} onChange={(e) => setSection(e.target.value)} maxLength={200} disabled={submitting} />
                <datalist id="bulk-list-sections">
                  {sections.map((s) => <option key={s} value={s} />)}
                </datalist>
                <small>{t('bulk.listSectionHint')}</small>
              </label>
            )}
          </>
        )}

        {error && <p className="error-message" role="alert">{error}</p>}

        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn btn-primary" disabled={submitting || !canSubmit}>
            {submitting ? t('common.saving') : t('bulk.listSubmit')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
