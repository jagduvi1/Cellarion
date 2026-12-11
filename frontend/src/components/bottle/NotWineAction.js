import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { markNotWine } from '../../api/wines';

/**
 * "Not a wine? Move it to Other": the member's own word moves a cider or a
 * beer out of the shared wine registry (few holders) or asks a curator
 * (POST /api/wines/:id/not-wine; its MCP twin is mark_not_wine). It lives in
 * the bottle's edit form and, for a bottle already drunk, in the editor of
 * its rating and note — the caller decides who may edit.
 *
 * The creator's own private draft (`draftMine`) moves in one tap: nothing is
 * shared yet and the draft's editor takes it back, so there is no question.
 * Shows nothing for a bottle without a registry wine, someone else's draft
 * (the server says it does not exist), a wine already in Other and a demo
 * account (the route is requireNonDemo). `onMoved({ draft })` runs once the
 * row is in Other, so the page can show the bottle as Other without a reload.
 */
function NotWineAction({ wine, draftMine = false, onMoved }) {
  const { t } = useTranslation();
  const { user, apiFetch } = useAuth();
  const [state, setState] = useState({ busy: false, status: null, confirming: false });

  // The block outlives the move: it stays for the message even though the
  // row is now in Other.
  const isDraft = wine?.draft === true;
  if (!state.status && (!wine?._id || (isDraft && !draftMine) || wine.nonWine === true || user?.isDemo)) return null;

  const move = async () => {
    // The question (a draft has none) stays up, its buttons disabled, until
    // the answer is back.
    setState({ busy: true, status: null, confirming: !isDraft });
    try {
      const res = await markNotWine(apiFetch, wine._id);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setState({ busy: false, status: 'error', confirming: false }); return; }
      setState({ busy: false, status: data.status || 'error', confirming: false, draft: data.draft === true });
      if ((data.status === 'applied' || data.status === 'already') && onMoved) onMoved({ draft: data.draft === true });
    } catch {
      setState({ busy: false, status: 'error', confirming: false });
    }
  };

  const applied = state.draft
    ? t('bottleDetail.notWineAppliedDraft', 'Moved to Other. It stays in your cellar and never enters the shared wine registry.')
    : t('bottleDetail.notWineApplied', 'Moved to Other. It stays in your cellar and is no longer in the shared wine registry.');
  const messages = {
    applied,
    already: applied,
    filed: t('bottleDetail.notWineFiled', 'Several members hold this one, so a curator will look at it.'),
    pending: t('bottleDetail.notWinePending', 'A curator is already looking at this one.'),
    error: t('bottleDetail.notWineError', 'That did not work. Please try again later.'),
  };

  return (
    <div className="bd-not-wine">
      {state.status ? (
        <p className="bd-not-wine-note" role="status">{messages[state.status] || messages.error}</p>
      ) : state.confirming ? (
        // A shared registry row leaves search, its vectors and its queued
        // drink windows for everyone who holds it: ask once before doing it.
        <div className="bd-not-wine-confirm">
          <p className="bd-not-wine-note">{t('bottleDetail.notWineConfirm', 'Move it to Other? It leaves the shared wine registry for everyone who holds it, and an admin would have to bring it back.')}</p>
          <button type="button" className="btn btn-secondary btn-small" disabled={state.busy} onClick={move}>
            {t('bottleDetail.notWineConfirmAction', 'Yes, it is not wine')}
          </button>
          <button type="button" className="btn btn-secondary btn-small" disabled={state.busy} onClick={() => setState((s) => ({ ...s, confirming: false }))}>
            {t('common.cancel', 'Cancel')}
          </button>
        </div>
      ) : (
        <button type="button" className="btn btn-secondary btn-small" disabled={state.busy}
          onClick={isDraft ? move : () => setState((s) => ({ ...s, confirming: true }))}>
          {t('bottleDetail.notWineAction', 'Not a wine? Move it to Other')}
        </button>
      )}
    </div>
  );
}

export default NotWineAction;
