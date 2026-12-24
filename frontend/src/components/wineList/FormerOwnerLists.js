import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { getFormerOwnerWineLists, unpublishWineList } from '../../api/wineLists';
import { httpError } from '../../utils/friendlyError';
import ConfirmModal from '../ConfirmModal';

/**
 * Below the owner's own lists on the Wine lists page: the published lists of
 * the cellar's former owner. They stay with the person who wrote them, so the
 * owner can look at them and take them offline, and nothing else.
 *
 * Nothing at all when there are none, which is nearly always; so a read that
 * fails says nothing either, instead of an error about a section the owner has
 * no reason to expect.
 */
function FormerOwnerLists({ cellarId }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [lists, setLists] = useState([]);
  const [target, setTarget] = useState(null);

  useEffect(() => {
    let current = true;
    setLists([]);
    setTarget(null);
    (async () => {
      try {
        const res = await getFormerOwnerWineLists(apiFetch, cellarId);
        const data = res.ok ? await res.json() : null;
        if (current && Array.isArray(data)) setLists(data);
      } catch { /* the page is whole without this section */ }
    })();
    return () => { current = false; };
  }, [apiFetch, cellarId]);

  // Throws for ConfirmModal, which stays open and shows the reason.
  const takeOffline = async () => {
    const res = await unpublishWineList(apiFetch, target._id);
    if (!res.ok) throw httpError(res, await res.json().catch(() => null));
    setLists((prev) => prev.filter((l) => l._id !== target._id));
    // Only this list's question: another may have been asked while it ran.
    setTarget((asked) => (asked === target ? null : asked));
  };

  if (lists.length === 0) return null;

  return (
    <section className="former-owner-lists">
      <h2>{t('wineLists.formerOwnerTitle')}</h2>
      <p className="text-muted-sm">{t('wineLists.formerOwnerDesc')}</p>
      <div className="wine-lists-grid">
        {lists.map((list) => (
          <div key={list._id} className="wine-list-card">
            <div className="wine-list-card-body">
              <h3>{list.name}</h3>
            </div>
            <div className="wine-list-card-actions">
              <a href={`/menu/${list.shareToken}`} target="_blank" rel="noopener noreferrer" className="btn btn-small btn-secondary">
                {t('wineLists.formerOwnerOpen')}
              </a>
              <button type="button" className="btn btn-small btn-danger" onClick={() => setTarget(list)}>
                {t('wineLists.unpublish')}
              </button>
            </div>
          </div>
        ))}
      </div>

      {target && (
        <ConfirmModal
          title={t('wineLists.unpublish')}
          message={t('wineLists.formerOwnerConfirm', { name: target.name })}
          confirmLabel={t('wineLists.unpublish')}
          onConfirm={takeOffline}
          onCancel={() => setTarget(null)}
        />
      )}
    </section>
  );
}

export default FormerOwnerLists;
